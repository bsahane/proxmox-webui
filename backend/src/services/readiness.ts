import { settings } from './settings.js';
import { query } from '../database/index.js';
import { pveError, waitTask, type AdminSession, type Pve } from './proxmox.js';
import { asNodeClient, asNodeToken, getPrimaryNode, listNodes, nodeDecryptedToken, type ProxmoxNode } from './nodes.js';

/** What a student may do on their own lab pool. No VM.Config.*, so nobody can move a NIC to another lab's network. */
export const LAB_ROLE = 'LabStudent';
export const LAB_ROLE_PRIVS = ['VM.Audit', 'VM.Console', 'VM.PowerMgmt', 'VM.Snapshot.Rollback'];
/** SDN zone holding one isolated VNet per lab (zone ids max 8 chars). */
export const LAB_ZONE = 'examlab';

export type CheckId = 'role' | 'sdn-zone' | 'token' | 'templates' | 'grading';
export interface Check {
  id: CheckId;
  label: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
  fixable: boolean;
}

export interface TemplateInfo {
  vmid: number;
  name: string;
  node: string;
  pveNode?: string;
  nodeId?: number;
  nodeSlug?: string;
  type: 'qemu' | 'lxc';
  storages: string[];
  linkedClone: boolean;
  agent: boolean | null; // null for containers
  cloudinit: boolean | null;
  /** Made by "Create temporary templates" (tagged examlab-placeholder), so the app may replace it. */
  placeholder?: boolean;
}

export interface NodeInfo {
  node: string;
  pveNode?: string;
  nodeId?: number;
  nodeSlug?: string;
  nodeName?: string;
  isPrimary?: boolean;
  priority?: number;
  schedState?: string;
  powerState?: string;
  maxRamRatio?: number;
  minStorageAvailBytes?: number;
  status: string;
  cpu: number;
  maxcpu: number;
  mem: number;
  maxmem: number;
}

export const QEMU_DISK = /^(scsi|virtio|sata|ide|efidisk|tpmstate)\d+$/;
const LXC_DISK = /^(rootfs|mp\d+)$/;
// Storage types where Proxmox can make linked clones of a template.
const LINKED_ANY = new Set(['lvmthin', 'zfspool', 'rbd', 'btrfs']);
const LINKED_QCOW2 = new Set(['dir', 'nfs', 'cifs', 'glusterfs', 'cephfs']);

/** Read a template's config: which storages its disks use, and whether linked clones, the guest agent and cloud-init are set up. */
export function analyzeTemplate(type: 'qemu' | 'lxc', config: Record<string, unknown>, storageTypes: Map<string, string>) {
  const vols: string[] = [];
  let cloudinit = false;
  for (const [key, raw] of Object.entries(config)) {
    if (!(type === 'qemu' ? QEMU_DISK : LXC_DISK).test(key)) continue;
    const vol = String(raw).split(',')[0];
    if (String(raw).includes('cloudinit')) {
      cloudinit = true;
      continue;
    }
    if (String(raw).includes('media=cdrom') || vol === 'none' || vol.startsWith('/')) continue; // ISOs, empty drives, bind mounts
    vols.push(vol);
  }
  const linkedClone =
    vols.length > 0 &&
    vols.every((vol) => {
      const kind = storageTypes.get(vol.split(':')[0]) ?? '';
      return LINKED_ANY.has(kind) || (type === 'qemu' && LINKED_QCOW2.has(kind) && vol.endsWith('.qcow2'));
    });
  return {
    storages: [...new Set(vols.map((v) => v.split(':')[0]))],
    linkedClone,
    agent: type === 'qemu' ? /^(1|enabled=1)\b/.test(String(config.agent ?? '')) : null,
    cloudinit: type === 'qemu' ? cloudinit : null,
  };
}

async function roleCheck(api: Pve): Promise<Check> {
  const base = { id: 'role' as const, label: `Student role “${LAB_ROLE}”`, fixable: true };
  const roles: { roleid: string }[] = (await api.get('access/roles')).data.data;
  if (!roles.some((r) => r.roleid === LAB_ROLE)) return { ...base, status: 'fail', detail: 'Missing. Students can’t be given access to their labs until it exists.' };
  const privs = Object.keys((await api.get(`access/roles/${LAB_ROLE}`)).data.data ?? {});
  const missing = LAB_ROLE_PRIVS.filter((p) => !privs.includes(p));
  const extra = privs.filter((p) => !LAB_ROLE_PRIVS.includes(p));
  if (!missing.length && !extra.length) return { ...base, status: 'ok', detail: LAB_ROLE_PRIVS.join(', '), fixable: false };
  return {
    ...base,
    status: 'warn',
    detail: [missing.length && `missing ${missing.join(', ')}`, extra.length && `also grants ${extra.join(', ')}`].filter(Boolean).join('; '),
  };
}

async function zoneCheck(api: Pve): Promise<Check> {
  const base = { id: 'sdn-zone' as const, label: `Lab network zone “${LAB_ZONE}”`, fixable: true };
  let zones: { zone: string; type: string; state?: string }[];
  try {
    zones = (await api.get('cluster/sdn/zones', { params: { pending: 1 } })).data.data;
  } catch (e) {
    return { ...base, status: 'fail', fixable: false, detail: `Proxmox SDN isn’t available (${pveError(e)}). It ships with Proxmox VE 8.1 and later.` };
  }
  const zone = zones.find((z) => z.zone === LAB_ZONE);
  if (!zone) return { ...base, status: 'fail', detail: 'Missing. Each lab gets its own isolated network inside this zone.' };
  if (zone.state) return { ...base, status: 'warn', detail: 'Created but not applied yet.' };
  const detail = zone.type === 'simple' ? 'Simple zone: one isolated network per lab, on the lab’s node.' : `Type ${zone.type}.`;
  return { ...base, status: 'ok', fixable: false, detail };
}

async function tokenCheck(): Promise<Check> {
  const id = settings().apiToken.split('=')[0];
  if (id) return { id: 'token', label: 'Auto-stop API token', status: 'ok', fixable: false, detail: id };
  const ended = Number((await query(`SELECT count(*) AS n FROM labs WHERE ends_at <= NOW() AND status = 'ready'`)).rows[0].n);
  return ended
    ? { id: 'token', label: 'Auto-stop API token', status: 'fail', fixable: false, detail: `${ended} lab${ended === 1 ? ' is' : 's are'} past ${ended === 1 ? 'its' : 'their'} end date, but machines can’t be turned off without a token. Add one under Settings.` }
    : { id: 'token', label: 'Auto-stop API token', status: 'warn', fixable: false, detail: 'Not set, so labs never stop on their own. Add one under Settings.' };
}

function templatesCheck(templates: TemplateInfo[]): Check {
  const base = { id: 'templates' as const, label: 'Lab templates', fixable: false };
  if (!templates.length)
    return { ...base, status: 'fail', detail: 'None yet. Build RHEL server, workstation and utility images in Proxmox and convert them to templates.' };
  const slow = templates.filter((t) => !t.linkedClone).length;
  const noAgent = templates.filter((t) => t.agent === false).length;
  const notes = [
    slow && `${slow} on storage without linked clones (full copies per student)`,
    noAgent && `${noAgent} without the QEMU guest agent`,
  ].filter(Boolean);
  return { ...base, status: notes.length ? 'warn' : 'ok', detail: notes.length ? `${notes.join('; ')}.` : `${templates.length} ready.` };
}

/** Templates (with their clone/agent/cloud-init state) and nodes, read live from Proxmox. */
export async function inventory(api: Pve): Promise<{ templates: TemplateInfo[]; nodes: NodeInfo[] }> {
  const resources: Record<string, any>[] = (await api.get('cluster/resources')).data.data;
  const storageTypes = new Map<string, string>(
    resources.filter((r) => r.type === 'storage').map((r) => [r.storage as string, r.plugintype as string]),
  );

  const templates: TemplateInfo[] = await Promise.all(
    resources
      .filter((r) => (r.type === 'qemu' || r.type === 'lxc') && r.template)
      .map(async (r) => {
        const config = (await api.get(`nodes/${r.node}/${r.type}/${r.vmid}/config`)).data.data;
        return {
          vmid: r.vmid,
          name: r.name ?? `${r.type}-${r.vmid}`,
          node: r.node,
          type: r.type,
          ...analyzeTemplate(r.type, config, storageTypes),
          placeholder: String(r.tags ?? '').split(/[;,\s]+/).includes('examlab-placeholder'),
        };
      }),
  );
  templates.sort((a, b) => a.vmid - b.vmid);

  const nodes: NodeInfo[] = resources
    .filter((r) => r.type === 'node')
    .map((r) => ({ node: r.node, status: r.status, cpu: r.cpu ?? 0, maxcpu: r.maxcpu ?? 0, mem: r.mem ?? 0, maxmem: r.maxmem ?? 0 }))
    .sort((a, b) => a.node.localeCompare(b.node));

  return { templates, nodes };
}

/**
 * Aggregate templates and node capacity across all registered standalone Proxmox servers.
 * Sleeping/offline worker nodes appear with their cached capacity and `status = power_state`,
 * while online nodes are queried live in parallel.
 */
export async function fleetInventory(
  adminFallback?: Pick<AdminSession, 'ticket' | 'csrf'>,
): Promise<{ templates: TemplateInfo[]; nodes: NodeInfo[]; registered: ProxmoxNode[] }> {
  const registered = await listNodes();
  if (!registered.length && adminFallback) {
    const single = await inventory((await import('./proxmox.js')).asAdmin(adminFallback));
    return { ...single, registered: [] };
  }

  const allTemplates: TemplateInfo[] = [];
  const allNodes: NodeInfo[] = [];

  await Promise.all(
    registered.map(async (reg) => {
      if (reg.power_state === 'offline' || reg.power_state === 'shutting_down' || reg.power_state === 'waking') {
        allNodes.push({
          node: reg.slug,
          pveNode: reg.pve_node,
          nodeId: reg.id,
          nodeSlug: reg.slug,
          nodeName: reg.name,
          isPrimary: reg.is_primary,
          priority: reg.priority,
          schedState: reg.sched_state,
          powerState: reg.power_state,
          maxRamRatio: reg.max_ram_ratio,
          status: reg.power_state,
          cpu: reg.cached_cpu,
          maxcpu: reg.cached_maxcpu,
          mem: reg.cached_mem,
          maxmem: reg.cached_maxmem,
        });
        return;
      }

      try {
        const api = asNodeClient(reg, adminFallback, 10000);
        const resources: Record<string, any>[] = (await api.get('cluster/resources')).data.data ?? [];
        const storageRows = resources.filter((r) => r.type === 'storage' && (!r.node || r.node === reg.pve_node));
        const storageTypes = new Map<string, string>(storageRows.map((r) => [r.storage as string, r.plugintype as string]));
        const storageAvail = new Map<string, number>(
          storageRows.map((r) => [r.storage as string, Number(r.maxdisk ? (r.maxdisk - (r.disk ?? 0)) : (r.avail ?? Infinity))]),
        );

        const tplRows = resources.filter((r) => (r.type === 'qemu' || r.type === 'lxc') && r.template && r.node === reg.pve_node);
        const tpls: TemplateInfo[] = await Promise.all(
          tplRows.map(async (r) => {
            const cfg = (await api.get(`nodes/${r.node}/${r.type}/${r.vmid}/config`)).data.data;
            return {
              vmid: r.vmid,
              name: r.name ?? `${r.type}-${r.vmid}`,
              node: reg.slug,
              pveNode: r.node,
              nodeId: reg.id,
              nodeSlug: reg.slug,
              type: r.type,
              ...analyzeTemplate(r.type, cfg, storageTypes),
              placeholder: String(r.tags ?? '').split(/[;,\s]+/).includes('examlab-placeholder'),
            };
          }),
        );
        allTemplates.push(...tpls);

        const usedStorages = [...new Set(tpls.flatMap((t) => t.storages))];
        const minStorageAvailBytes = usedStorages.length
          ? Math.min(...usedStorages.map((s) => storageAvail.get(s) ?? Infinity))
          : Math.max(0, ...storageRows.map((r) => Number(r.maxdisk ? r.maxdisk - (r.disk ?? 0) : 0)));

        const pveRow = resources.find((r) => r.type === 'node' && r.node === reg.pve_node) ?? resources.find((r) => r.type === 'node');
        allNodes.push({
          node: reg.slug,
          pveNode: String(pveRow?.node ?? reg.pve_node),
          nodeId: reg.id,
          nodeSlug: reg.slug,
          nodeName: reg.name,
          isPrimary: reg.is_primary,
          priority: reg.priority,
          schedState: reg.sched_state,
          powerState: pveRow?.status === 'online' ? 'online' : reg.power_state,
          maxRamRatio: reg.max_ram_ratio,
          minStorageAvailBytes: Number.isFinite(minStorageAvailBytes) ? minStorageAvailBytes : undefined,
          status: reg.sched_state === 'maintenance' ? 'maintenance' : String(pveRow?.status ?? 'online'),
          cpu: Number(pveRow?.cpu ?? reg.cached_cpu),
          maxcpu: Number(pveRow?.maxcpu ?? reg.cached_maxcpu),
          mem: Number(pveRow?.mem ?? reg.cached_mem),
          maxmem: Number(pveRow?.maxmem ?? reg.cached_maxmem),
        });
      } catch {
        allNodes.push({
          node: reg.slug,
          pveNode: reg.pve_node,
          nodeId: reg.id,
          nodeSlug: reg.slug,
          nodeName: reg.name,
          isPrimary: reg.is_primary,
          priority: reg.priority,
          schedState: reg.sched_state,
          powerState: 'offline',
          maxRamRatio: reg.max_ram_ratio,
          status: 'offline',
          cpu: 0,
          maxcpu: reg.cached_maxcpu,
          mem: 0,
          maxmem: reg.cached_maxmem,
        });
      }
    }),
  );

  allTemplates.sort((a, b) => (a.node.localeCompare(b.node)) || (a.vmid - b.vmid));
  allNodes.sort((a, b) => (Number(b.isPrimary ?? 0) - Number(a.isPrimary ?? 0)) || ((a.priority ?? 100) - (b.priority ?? 100)) || a.node.localeCompare(b.node));
  return { templates: allTemplates, nodes: allNodes, registered };
}

async function gradingCheck(): Promise<Check> {
  const base = { id: 'grading' as const, label: 'Auto-graded exam agent access', fixable: false };
  const papers = Number((await query(`SELECT count(*) AS n FROM notes WHERE kind = 'paper' AND checks IS NOT NULL AND length(trim(checks)) > 0`)).rows[0].n);
  const primary = await getPrimaryNode();
  if (!primary || !nodeDecryptedToken(primary)) {
    return papers > 0
      ? { ...base, status: 'warn', detail: 'Exams can’t be graded on this server yet: add a controller token on the primary node.' }
      : { ...base, status: 'ok', detail: 'Optional until you add checks to a question paper.' };
  }
  try {
    const perms: Record<string, unknown> = (await asNodeToken(primary).get('access/permissions', { params: { path: '/' } })).data?.data?.['/'] ?? {};
    const canExec = 'VM.GuestAgent.Unrestricted' in perms || 'VM.Monitor' in perms;
    if (canExec) return { ...base, status: 'ok', detail: 'Controller token can run read-only checks through the QEMU guest agent.' };
    return papers > 0
      ? { ...base, status: 'warn', detail: 'Exams can’t be graded on this server yet: grant VM.GuestAgent.Unrestricted (PVE 9) or VM.Monitor (PVE 8) to ExamLabController, and set PVEAuditor on non-lab VMs.' }
      : { ...base, status: 'ok', detail: 'Not needed yet (no question paper has auto-grading checks).' };
  } catch {
    return { ...base, status: papers > 0 ? 'warn' : 'ok', detail: 'Couldn’t check guest-agent permissions on the primary node.' };
  }
}

export async function readiness(api: Pve, adminFallback?: Pick<AdminSession, 'ticket' | 'csrf'>) {
  const { templates, nodes } = await fleetInventory(adminFallback);
  const checks = [await roleCheck(api), await zoneCheck(api), await tokenCheck(), templatesCheck(templates), await gradingCheck()];
  return { checks, templates, nodes };
}

/** Create or correct the student role. */
export async function fixRole(api: Pve): Promise<void> {
  const roles: { roleid: string }[] = (await api.get('access/roles')).data.data;
  const privs = LAB_ROLE_PRIVS.join(',');
  if (roles.some((r) => r.roleid === LAB_ROLE)) await api.put(`access/roles/${LAB_ROLE}`, new URLSearchParams({ privs }));
  else await api.post('access/roles', new URLSearchParams({ roleid: LAB_ROLE, privs }));
}

/** Create the lab zone if needed, then apply pending SDN config (reloads networking on every node). */
export async function fixZone(api: Pve): Promise<void> {
  const zones: { zone: string }[] = (await api.get('cluster/sdn/zones')).data.data;
  if (!zones.some((z) => z.zone === LAB_ZONE)) await api.post('cluster/sdn/zones', new URLSearchParams({ zone: LAB_ZONE, type: 'simple' }));
  const upid: string = (await api.put('cluster/sdn')).data.data;
  if (upid) await waitTask(api, upid, 5 * 60_000);
}
