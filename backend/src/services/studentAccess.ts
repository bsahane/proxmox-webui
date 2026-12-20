import { query } from '../database/index.js';
import { resolveLabNetwork, type BlueprintSpec } from './blueprints.js';
import { guestsByPool } from './labs.js';
import { getStudentPoints, secondsToPoints, type StudentPointsSummary } from './points.js';
import {
  asNodeClient,
  getNodeBySlug,
  getPrimaryNode,
  listNodes,
  nodeDecryptedToken,
  type ProxmoxNode,
} from './nodes.js';
import { asAdminOn, userCan, verifyTicketIdentity, type Pve, type VerifiedTicket } from './proxmox.js';

export interface ResolvedGuestAccess {
  caller: VerifiedTicket;
  node: ProxmoxNode;
  api: Pve;
  pveNode: string;
  guest: {
    vmid: number;
    node: string;
    type: 'qemu' | 'lxc';
    name: string;
    status: string;
    pool?: string;
    tags?: string;
  };
  labId: number | null;
  pool: string | null;
}

export interface StudentLabSummary {
  id: number;
  username: string;
  blueprint_id: number;
  slug: string;
  blueprint_name: string;
  pool: string;
  subnet_index: number;
  node: string | null;
  node_slug: string | null;
  node_name: string | null;
  node_power_state: string | null;
  status: string;
  pinned: boolean;
  ends_at: string | null;
  launch_error: string | null;
  quota_seconds: number | null;
  quota_points: number | null;
  used_seconds: number;
  used_points: number;
  network: {
    cidr: string;
    domain: string;
    dns: string | null;
    gateway: string | null;
    mode: 'isolated' | 'nat';
    addressing: 'per_student' | 'shared';
  };
  planned_machines: { name: string; ip: string | null; cores: number; memory: number }[];
}

export interface StudentFleetMachine {
  id: string; // "<nodeSlug>/<type>/<vmid>"
  vmid: number;
  name: string;
  node: string; // unique node slug ("primary", "worker-1")
  pveNode: string; // internal Proxmox node ("pve")
  nodeId: number;
  labId: number | null;
  type: 'qemu' | 'lxc';
  status: string;
  pool?: string;
  lock?: string;
  cpu?: number;
  maxcpu?: number;
  mem?: number;
  maxmem?: number;
  uptime?: number;
}

/** Resolve a registered node by slug, falling back to matching `pve_node` or the Primary node for legacy URLs. */
export async function resolveRegisteredNode(nodeSlugOrName: string): Promise<ProxmoxNode | null> {
  const bySlug = await getNodeBySlug(nodeSlugOrName);
  if (bySlug) return bySlug;
  const all = await listNodes();
  const byPve = all.find((n) => n.pve_node === nodeSlugOrName);
  if (byPve) return byPve;
  return getPrimaryNode();
}

/**
 * Verify that `ticket` belongs to a valid Primary-node user AND that user is allowed to act on
 * `(nodeSlugOrName, vmid)` — either because they own the Exam Lab pool hosting `vmid` on that node,
 * because they are a Proxmox admin, or (on the Primary node) because Proxmox grants `fallbackPriv` on `/vms/<vmid>`.
 */
export async function authorizeGuestAccess(
  ticket: string,
  nodeSlugOrName: string,
  vmid: number,
  fallbackPriv: 'VM.Audit' | 'VM.Console' | 'VM.PowerMgmt' | 'VM.Snapshot.Rollback',
  csrf = '',
): Promise<ResolvedGuestAccess | null> {
  const caller = await verifyTicketIdentity(ticket);
  if (!caller) return null;

  const node = await resolveRegisteredNode(nodeSlugOrName);
  if (!node || node.power_state === 'offline' || node.power_state === 'shutting_down') return null;

  let api: Pve;
  try {
    api = nodeDecryptedToken(node)
      ? asNodeClient(node)
      : node.is_primary
        ? asAdminOn(node.host, node.port, { ticket, csrf })
        : asNodeClient(node);
  } catch {
    return null;
  }

  // Load labs on this node owned by caller (or all labs on this node if admin).
  const labRows: { id: number; pool: string; username: string }[] = (
    await query(
      caller.isAdmin
        ? 'SELECT id, pool, username FROM labs WHERE node_id = $1'
        : 'SELECT id, pool, username FROM labs WHERE node_id = $1 AND username = $2',
      caller.isAdmin ? [node.id] : [node.id, caller.username],
    )
  ).rows;
  const labByPool = new Map(labRows.map((l) => [l.pool, l]));

  const resources: any[] = (await api.get('cluster/resources', { params: { type: 'vm' } })).data.data ?? [];
  const g = resources.find((r) => !r.template && Number(r.vmid) === vmid && (!r.node || r.node === node.pve_node));
  if (!g) return null;

  const matchedLab = g.pool ? labByPool.get(String(g.pool)) : undefined;
  if (caller.isAdmin || matchedLab) {
    return {
      caller,
      node,
      api,
      pveNode: String(g.node || node.pve_node),
      guest: g,
      labId: matchedLab?.id ?? null,
      pool: g.pool ? String(g.pool) : null,
    };
  }

  // Legacy unmanaged pool/VM on the Primary node: defer to Proxmox ACL directly.
  if (node.is_primary && (await userCan(ticket, `/vms/${vmid}`, fallbackPriv))) {
    // Use caller's own ticket on Primary for unmanaged VMs so Proxmox enforces their exact ACL.
    const callerApi = asAdminOn(node.host, node.port, { ticket, csrf });
    return {
      caller,
      node,
      api: callerApi,
      pveNode: String(g.node || node.pve_node),
      guest: g,
      labId: null,
      pool: g.pool ? String(g.pool) : null,
    };
  }

  return null;
}

/**
 * Unified student (or admin) view across all registered standalone Proxmox servers:
 * - Every assigned lab (including unmaterialized `assigned` and `waiting_for_node` on-demand labs)
 * - Live machines across every online node hosting the caller's materialized labs
 */
export async function studentFleetView(
  ticket: string,
  csrf = '',
): Promise<{ caller: VerifiedTicket; labs: StudentLabSummary[]; machines: StudentFleetMachine[]; points: StudentPointsSummary | null } | null> {
  const caller = await verifyTicketIdentity(ticket);
  if (!caller) return null;

  const nodes = await listNodes();
  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  const rows: {
    id: number;
    username: string;
    blueprint_id: number;
    pool: string;
    subnet_index: number;
    node: string | null;
    node_id: number | null;
    status: string;
    pinned: boolean;
    ends_at: string | null;
    launch_error: string | null;
    quota_seconds: number | string | null;
    used_seconds: number | string | null;
    slug: string;
    blueprint_name: string;
    spec: BlueprintSpec;
  }[] = (
    await query(
      caller.isAdmin
        ? `SELECT l.id, l.username, l.blueprint_id, l.pool, l.subnet_index, l.node, l.node_id, l.status,
                  l.pinned, l.ends_at, l.launch_error, l.quota_seconds, l.used_seconds,
                  b.slug, b.name AS blueprint_name, b.spec
           FROM labs l JOIN blueprints b ON b.id = l.blueprint_id
           ORDER BY l.pool`
        : `SELECT l.id, l.username, l.blueprint_id, l.pool, l.subnet_index, l.node, l.node_id, l.status,
                  l.pinned, l.ends_at, l.launch_error, l.quota_seconds, l.used_seconds,
                  b.slug, b.name AS blueprint_name, b.spec
           FROM labs l JOIN blueprints b ON b.id = l.blueprint_id
           WHERE l.username = $1
           ORDER BY l.pool`,
      caller.isAdmin ? [] : [caller.username],
    )
  ).rows;

  const labs: StudentLabSummary[] = rows.map((r) => {
    const resolved = resolveLabNetwork(r.spec, r.subnet_index);
    const n = r.node_id ? nodeById.get(r.node_id) : undefined;
    const quotaSec = r.quota_seconds !== null && r.quota_seconds !== undefined ? Number(r.quota_seconds) : null;
    const usedSec = Math.max(0, Number(r.used_seconds) || 0);
    return {
      id: r.id,
      username: r.username,
      blueprint_id: r.blueprint_id,
      slug: r.slug,
      blueprint_name: r.blueprint_name,
      pool: r.pool,
      subnet_index: r.subnet_index,
      node: r.node,
      node_slug: n?.slug ?? null,
      node_name: n?.name ?? null,
      node_power_state: n?.power_state ?? null,
      status: r.status,
      pinned: Boolean(r.pinned),
      ends_at: r.ends_at,
      launch_error: r.launch_error,
      quota_seconds: quotaSec,
      quota_points: quotaSec !== null ? secondsToPoints(quotaSec) : null,
      used_seconds: usedSec,
      used_points: secondsToPoints(usedSec),
      network: {
        cidr: resolved.network.cidr,
        domain: resolved.network.domain,
        dns: resolved.network.dns,
        gateway: resolved.network.gateway,
        mode: resolved.network.mode,
        addressing: resolved.network.addressing,
      },
      planned_machines: resolved.machines.map((m) => ({
        name: m.name,
        ip: m.ip,
        cores: m.cores,
        memory: m.memory,
      })),
    };
  });

  // Group materialized labs by node_id so we query each online node at most once.
  const activeNodeIds = new Set<number>();
  for (const r of rows) {
    if (r.node_id && ['ready', 'provisioning', 'reclaiming'].includes(r.status)) {
      activeNodeIds.add(r.node_id);
    }
  }
  const primary = nodes.find((n) => n.is_primary);
  if (primary) activeNodeIds.add(primary.id); // also check primary for legacy unmanaged pools visible to caller

  const labByNodeAndPool = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    if (r.node_id) labByNodeAndPool.set(`${r.node_id}:${r.pool}`, r);
  }

  const machines: StudentFleetMachine[] = [];

  await Promise.all(
    [...activeNodeIds].map(async (nodeId) => {
      const node = nodeById.get(nodeId);
      if (!node || node.power_state === 'offline' || node.power_state === 'shutting_down') return;

      // Primary unmanaged check uses caller's own ticket; managed labs use controller token
      const token = nodeDecryptedToken(node);
      if (token) {
        try {
          const api = asNodeClient(node);
          const byPool = await guestsByPool(api);
          for (const [pool, guests] of byPool) {
            const ownedLab = labByNodeAndPool.get(`${node.id}:${pool}`);
            if (!ownedLab) continue;
            for (const g of guests as any[]) {
              machines.push({
                id: `${node.slug}/${g.type}/${g.vmid}`,
                vmid: g.vmid,
                name: g.name || `${g.type}-${g.vmid}`,
                node: node.slug,
                pveNode: g.node || node.pve_node,
                nodeId: node.id,
                labId: ownedLab.id,
                type: g.type,
                status: g.status,
                pool: g.pool,
                lock: g.lock,
                cpu: g.cpu,
                maxcpu: g.maxcpu,
                mem: g.mem,
                maxmem: g.maxmem,
                uptime: g.uptime,
              });
            }
          }
        } catch {
          /* node temporarily unreachable */
        }
      }

      // On Primary node, also surface any unmanaged guests Proxmox lets this caller's ticket see directly.
      if (node.is_primary) {
        try {
          const callerApi = asAdminOn(node.host, node.port, { ticket, csrf });
          const raw: any[] = (await callerApi.get('cluster/resources', { params: { type: 'vm' } })).data.data ?? [];
          const seenKeys = new Set(machines.filter((m) => m.nodeId === node.id).map((m) => m.vmid));
          for (const g of raw) {
            if (g.template || seenKeys.has(g.vmid)) continue;
            // If this pool belongs to another student's managed lab and caller is NOT admin, Proxmox ACL won't return it anyway.
            const ownedLab = g.pool ? labByNodeAndPool.get(`${node.id}:${g.pool}`) : undefined;
            machines.push({
              id: `${node.slug}/${g.type}/${g.vmid}`,
              vmid: g.vmid,
              name: g.name || `${g.type}-${g.vmid}`,
              node: node.slug,
              pveNode: g.node || node.pve_node,
              nodeId: node.id,
              labId: ownedLab?.id ?? null,
              type: g.type,
              status: g.status,
              pool: g.pool,
              lock: g.lock,
              cpu: g.cpu,
              maxcpu: g.maxcpu,
              mem: g.mem,
              maxmem: g.maxmem,
              uptime: g.uptime,
            });
          }
        } catch {
          /* ignore */
        }
      }
    }),
  );

  machines.sort((a, b) => (a.pool ?? '').localeCompare(b.pool ?? '') || a.name.localeCompare(b.name));
  const runningCount = machines.filter((m) => m.status === 'running' || m.status === 'paused').length;
  const points = caller.isAdmin ? null : await getStudentPoints(caller.username, runningCount);
  return { caller, labs, machines, points };
}
