import { defineJob } from './jobs.js';
import { pveError, waitTask, type Pve } from './proxmox.js';

/**
 * Temporary templates, so a blueprint can be provisioned and tried end to end before the real RHEL
 * templates are built. Each missing template VMID becomes a small VM booted from the Rocky Linux 9
 * cloud image (cloud-init, guest agent), converted to a template.
 *
 * VMs rather than containers: a qcow2 disk snapshots and makes linked clones even on plain
 * directory storage (where containers can do neither, so their labs could never get a Rebuild
 * point), and students get a real kernel for disk, LVM, swap and SELinux tasks.
 *
 * Only creates guests at free VMIDs, and only ever replaces or deletes guests tagged PLACEHOLDER_TAG.
 */

export const PLACEHOLDER_TAG = 'examlab-placeholder';
/** Classic Red Hat classroom password, so students can sign in on the console. */
export const PLACEHOLDER_PASSWORD = 'redhat';

const IMAGE = {
  label: 'Rocky Linux 9 cloud image',
  url: 'https://dl.rockylinux.org/pub/rocky/9/images/x86_64/Rocky-9-GenericCloud-Base.latest.x86_64.qcow2',
  filename: 'examlab-rocky-9.qcow2',
};
const DISK_GIB = 20;

// Disk storage, best first. Block storages snapshot natively; file storages do it through qcow2.
const BLOCK = ['lvmthin', 'zfspool', 'rbd', 'btrfs'];
const FILE = ['dir', 'nfs', 'cifs', 'cephfs', 'glusterfs'];
// Storages that can hold an "import" image (file-based).
const IMPORTABLE = ['dir', 'btrfs', 'nfs', 'cifs', 'cephfs'];

export interface PlaceholderPlan {
  node: string;
  diskStorage: string;
  /** qcow2 on file storage (keeps snapshots and linked clones working); null on block storage. */
  diskFormat: 'qcow2' | null;
  importStorage: string;
  /** Content list to set on importStorage when it doesn't allow "import" yet; null = already allowed. */
  enableImport: string | null;
  imageVolid: string;
  haveImage: boolean;
  bridge: string | null;
  items: { vmid: number; hostname: string; replace: 'lxc' | 'qemu' | null }[];
}

type Resource = { type: string; vmid?: number; node: string; name?: string; template?: number; tags?: string; status?: string; mem?: number; maxmem?: number };
type Storage = { storage: string; type: string; content: string; avail?: number; active?: number; shared?: number };

const hostnameFor = (vmid: number, names: string[]) => `tpl-${(names[0] || String(vmid)).replace(/[^a-z0-9-]/g, '')}`.slice(0, 40);
const isPlaceholder = (r: { tags?: unknown }) => String(r.tags ?? '').split(/[;,\s]+/).includes(PLACEHOLDER_TAG);
const has = (s: Storage, c: string) => s.content.split(',').includes(c);

/** Works out where and from what to build, and refuses early (with a clear reason) if it can't. Changes nothing. */
export async function planPlaceholders(api: Pve, machines: { name: string; template: number }[]): Promise<PlaceholderPlan> {
  const version = String((await api.get('version')).data.data.version ?? '0');
  const [major, minor] = version.split('.').map(Number);
  if (major < 8 || (major === 8 && minor < 2)) throw new Error(`Temporary templates need Proxmox VE 8.2 or later (this server runs ${version}).`);

  const byVmid = new Map<number, string[]>();
  for (const m of machines) {
    if (!Number.isInteger(m.template) || m.template < 100 || m.template > 999_999_999) throw new Error(`${m.name}: ${m.template} isn’t a valid VMID.`);
    byVmid.set(m.template, [...(byVmid.get(m.template) ?? []), m.name]);
  }

  const resources: Resource[] = (await api.get('cluster/resources')).data.data;
  const guests = new Map(resources.filter((r) => r.type === 'qemu' || r.type === 'lxc').map((r) => [r.vmid as number, r]));

  // All of a lab's templates must sit on one node: reuse the node of a real template the blueprint already has.
  const existingNode = [...byVmid.keys()].map((id) => guests.get(id)).find((g) => g?.template && !isPlaceholder(g))?.node;
  const online = resources.filter((r) => r.type === 'node' && r.status === 'online');
  const free = (r: Resource) => (r.maxmem ?? 0) - (r.mem ?? 0);
  const node = existingNode ?? online.sort((a, b) => free(b) - free(a))[0]?.node;
  if (!node) throw new Error('No Proxmox node is online.');

  const storages: Storage[] = (await api.get(`nodes/${node}/storage`, { params: { enabled: 1 } })).data.data.filter((s: Storage) => s.active !== 0);

  const rank = (s: Storage) => (BLOCK.includes(s.type) ? 0 : FILE.includes(s.type) ? 1 : 9);
  const disk = storages.filter((s) => has(s, 'images') && rank(s) < 9).sort((a, b) => rank(a) - rank(b) || (b.avail ?? 0) - (a.avail ?? 0))[0];
  if (!disk) throw new Error(`No storage on ${node} can hold VM disks with snapshots. Enable “Disk image” content on local-lvm, a ZFS pool or a directory storage.`);

  const importable = storages.filter((s) => IMPORTABLE.includes(s.type)).sort((a, b) => Number(has(b, 'import')) - Number(has(a, 'import')) || Number(b.storage === 'local') - Number(a.storage === 'local'));
  const imp = importable[0];
  if (!imp) throw new Error(`No directory-type storage on ${node} to download the cloud image to.`);

  const imageVolid = `${imp.storage}:import/${IMAGE.filename}`;
  let haveImage = false;
  if (has(imp, 'import')) {
    const content: { volid: string }[] = (await api.get(`nodes/${node}/storage/${imp.storage}/content`, { params: { content: 'import' } })).data.data;
    haveImage = content.some((c) => c.volid === imageVolid);
  }

  const items: PlaceholderPlan['items'] = [];
  for (const [vmid, names] of byVmid) {
    const g = guests.get(vmid);
    const hostname = hostnameFor(vmid, names);
    if (!g) {
      items.push({ vmid, hostname, replace: null });
      continue;
    }
    if (!isPlaceholder(g)) {
      if (g.template) continue; // a real template: leave it alone
      throw new Error(`VMID ${vmid} is already used by “${g.name ?? vmid}” on ${g.node}, which isn’t a template. Point ${names.join(', ')} at a free VMID instead.`);
    }
    if (g.node !== node) throw new Error(`Temporary template ${vmid} is on ${g.node}, but the others belong on ${node}. Delete it in Proxmox, then try again.`);
    // Ours: containers are always replaced (they were the old kind); a finished VM template stays.
    if (g.type === 'qemu' && g.template) continue;
    items.push({ vmid, hostname, replace: g.type as 'lxc' | 'qemu' });
  }
  if (!items.length) throw new Error('Every template in this layout already exists.');

  type Iface = { iface: string };
  const bridges: Iface[] = (await api.get(`nodes/${node}/network`, { params: { type: 'any_bridge' } })).data.data;
  const bridge = (bridges.find((b) => b.iface === 'vmbr0') ?? bridges[0])?.iface ?? null;

  return {
    node,
    diskStorage: disk.storage,
    diskFormat: BLOCK.includes(disk.type) ? null : 'qcow2',
    importStorage: imp.storage,
    enableImport: has(imp, 'import') ? null : [...imp.content.split(',').filter(Boolean), 'import'].join(','),
    imageVolid,
    haveImage,
    bridge,
    items,
  };
}

const listIds = async (api: Pve, node: string, type: 'qemu' | 'lxc') =>
  ((await api.get(`nodes/${node}/${type}`)).data.data as { vmid: number | string }[]).map((g) => Number(g.vmid));

async function config(api: Pve, node: string, type: 'qemu' | 'lxc', vmid: number): Promise<Record<string, unknown> | null> {
  if (!(await listIds(api, node, type)).includes(vmid)) return null;
  return (await api.get(`nodes/${node}/${type}/${vmid}/config`)).data.data;
}

const maybeWait = async (api: Pve, r: unknown, ms: number) => {
  if (typeof r === 'string' && r.startsWith('UPID:')) await waitTask(api, r, ms);
};

defineJob('placeholder-templates', async (ctx) => {
  const plan = ctx.job.payload.plan as PlaceholderPlan;
  const { node } = plan;

  if (plan.enableImport) {
    await ctx.step(`Allow disk imports on ${plan.importStorage}`, async () => {
      const api = await ctx.api();
      const cfg = (await api.get(`storage/${plan.importStorage}`)).data.data as { content?: string };
      const content = String(cfg.content ?? '').split(',').filter(Boolean);
      if (!content.includes('import')) await api.put(`storage/${plan.importStorage}`, new URLSearchParams({ content: [...content, 'import'].join(',') }));
    });
  }

  if (!plan.haveImage) {
    await ctx.step(`Download ${IMAGE.label}`, async () => {
      const api = await ctx.api();
      const content: { volid: string }[] = (await api.get(`nodes/${node}/storage/${plan.importStorage}/content`, { params: { content: 'import' } })).data.data;
      if (content.some((c) => c.volid === plan.imageVolid)) return;
      try {
        const upid = (await api.post(`nodes/${node}/storage/${plan.importStorage}/download-url`, new URLSearchParams({ content: 'import', filename: IMAGE.filename, url: IMAGE.url }))).data.data;
        await waitTask(api, upid, 45 * 60_000);
      } catch (e) {
        throw new Error(`Downloading ${IMAGE.url} on ${node} failed (${pveError(e)}). The node needs internet access.`);
      }
    });
  }

  for (const { vmid, hostname, replace } of plan.items) {
    if (replace) {
      await ctx.step(`Remove old temporary ${replace === 'lxc' ? 'container' : 'VM'} ${vmid}`, async () => {
        const api = await ctx.api();
        const cfg = await config(api, node, replace, vmid);
        if (!cfg) return;
        if (!isPlaceholder(cfg)) throw new Error(`${vmid} isn’t a temporary template any more; leaving it alone.`);
        const st = (await api.get(`nodes/${node}/${replace}/${vmid}/status/current`)).data.data;
        if (st.status === 'running') await maybeWait(api, (await api.post(`nodes/${node}/${replace}/${vmid}/status/stop`)).data.data, 5 * 60_000);
        try {
          await maybeWait(api, (await api.delete(`nodes/${node}/${replace}/${vmid}`, { params: { purge: 1, 'destroy-unreferenced-disks': 1 } })).data.data, 10 * 60_000);
        } catch (e) {
          throw new Error(`Couldn’t delete ${vmid} (${pveError(e)}). If labs were cloned from it, delete those labs first.`);
        }
      });
    }

    await ctx.step(`Create VM ${vmid} (${hostname})`, async () => {
      const api = await ctx.api();
      const existing = await config(api, node, 'qemu', vmid);
      if (existing) {
        if (!isPlaceholder(existing)) throw new Error(`VMID ${vmid} was taken by something else meanwhile.`);
        return; // made by an earlier run of this job
      }
      if (await config(api, node, 'lxc', vmid)) throw new Error(`VMID ${vmid} is used by a container.`);
      const fmt = plan.diskFormat ? `,format=${plan.diskFormat}` : '';
      const params: Record<string, string> = {
        vmid: String(vmid),
        name: hostname,
        ostype: 'l26',
        cpu: 'x86-64-v2-AES', // RHEL 9 needs x86-64-v2
        cores: '1',
        memory: '2048',
        scsihw: 'virtio-scsi-single',
        scsi0: `${plan.diskStorage}:0,import-from=${plan.imageVolid}${fmt},discard=on`,
        ide2: `${plan.diskStorage}:cloudinit${fmt}`,
        boot: 'order=scsi0',
        serial0: 'socket',
        agent: 'enabled=1',
        ciuser: 'root',
        cipassword: PLACEHOLDER_PASSWORD,
        ipconfig0: 'ip=dhcp',
        tags: PLACEHOLDER_TAG,
        description: `Temporary Exam Lab template (${IMAGE.label}). Root password: ${PLACEHOLDER_PASSWORD}. Replace with your real RHEL template when you can.`,
      };
      if (plan.bridge) params.net0 = `virtio,bridge=${plan.bridge}`;
      try {
        await waitTask(api, (await api.post(`nodes/${node}/qemu`, new URLSearchParams(params))).data.data, 20 * 60_000);
        await maybeWait(api, (await api.put(`nodes/${node}/qemu/${vmid}/resize`, new URLSearchParams({ disk: 'scsi0', size: `${DISK_GIB}G` }))).data.data, 10 * 60_000);
      } catch (e) {
        throw new Error(`Creating VM ${vmid} failed: ${pveError(e)}`);
      }
    });

    await ctx.step(`Convert ${vmid} to a template`, async () => {
      const api = await ctx.api();
      const cfg = await config(api, node, 'qemu', vmid);
      if (!cfg) throw new Error(`VM ${vmid} is missing.`);
      if (Number(cfg.template) === 1) return;
      await maybeWait(api, (await api.post(`nodes/${node}/qemu/${vmid}/template`)).data.data, 10 * 60_000);
    });
  }
});
