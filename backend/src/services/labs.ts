import { getClient, query } from '../database/index.js';
import { AutoStopScheduleModel } from '../models/AutoStopSchedule.js';
import { logger } from '../utils/logger.js';
import { Cancelled, defineJob, type JobContext } from './jobs.js';
import { pveError, waitTask, type Pve } from './proxmox.js';
import { asNodeToken, getNode, getPrimaryNode, hasControllerPrivs, listNodes, nodeDecryptedToken, type ProxmoxNode } from './nodes.js';
import { LAB_ROLE, LAB_ZONE, fixRole, fleetInventory, QEMU_DISK, inventory, type NodeInfo, type TemplateInfo } from './readiness.js';
import { allocateSubnetIndex, labMemoryMiB, matchAnyTemplate, matchTemplateOnNode, resolveLabNetwork, type BlueprintSpec, type Machine } from './blueprints.js';
import { checkStudentCanRunVm, getStudentPoints, triggerPointsMeterNow } from './points.js';
import { gradingPools } from './grading.js';
import { settings } from './settings.js';

/**
 * A lab is one blueprint cloned for one student: a Proxmox pool `<user>-<slug>` holding the
 * machines, its own SDN VNet (either with a per-student subnet/gateway like 172.24.<n>.0/24 or a
 * bare layer-2 switch in shared mode), and a LabStudent ACL on the pool. Every step below is
 * "ensure", so a resumed job re-runs safely.
 */

export const LAB_TAG = 'examlab';
// ponytail: the NAT uplink is the host's default bridge; make it a setting if a host uses another.
export const UPLINK_BRIDGE = 'vmbr0';

export type LabStatus =
  | 'assigned'
  | 'waiting_for_node'
  | 'provisioning'
  | 'ready'
  | 'reclaiming'
  | 'failed'
  | 'destroying';

export interface Lab {
  id: number;
  username: string; // bob@pve
  blueprint_id: number;
  blueprint_version: number;
  pool: string;
  vnet: string;
  subnet_index: number;
  node: string | null;
  node_id: number | null;
  status: LabStatus;
  pinned: boolean;
  stopped_since: string | null;
  last_active_at: string | null;
  launch_error: string | null;
  job_id: string | null;
  created_at: string;
  ends_at: string | null;
  quota_seconds: number | string | null;
  used_seconds: number | string;
}

type LabRow = Lab & { slug: string; spec: BlueprintSpec; version: number };
type Guest = { vmid: number; node: string; type: 'qemu' | 'lxc'; name: string; status: string; tags?: string; pool?: string; template?: number };
type Config = Record<string, string | number | undefined>;
type SdnSubnet = { id: string; subnet: string; gateway?: string; snat?: number; state?: string };

const form = (o: Record<string, string>) => new URLSearchParams(o);
const MiB = 1024 * 1024;

/* ── Pure helpers (unit-tested) ───────────────────────────────────────── */

/** VNet ids are capped at 8 chars. Lab ids come from a sequence, so a live id is never reused. */
export function vnetId(labId: number): string {
  const id = `l${String(labId).padStart(4, '0')}`;
  if (!Number.isInteger(labId) || labId < 1 || id.length > 8) throw new Error(`Lab id ${labId} can't become a VNet name`);
  return id;
}

export const poolName = (userid: string, slug: string) => `${userid.replace(/@pve$/, '')}-${slug}`;

/** Change keys in a Proxmox NIC string (`virtio=MAC,bridge=vmbr0,tag=5`); null removes a key. Model, MAC and firewall stay. */
export function editNic(net: string | undefined, fallback: string, set: Record<string, string | null>): string {
  const kept = (net || fallback).split(',').filter((p) => p && !Object.hasOwn(set, p.split('=')[0]));
  const added = Object.entries(set).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${v}`);
  return [...kept, ...added].join(',');
}

/**
 * The config to PUT on a fresh clone: lab VNet on net0 and nothing else (a template NIC left on
 * the LAN would break isolation), size, tags, static IP resolved for the student's subnet when
 * set (and inherited template DHCP/IP stripped when null), missing extra disks.
 */
export function machineConfig(opts: {
  type: 'qemu' | 'lxc';
  current: Config;
  template: Config;
  machine: Machine;
  spec: BlueprintSpec;
  vnet: string;
  slug: string;
  subnetIndex?: number;
}): { params: Record<string, string>; remove: string[] } {
  const { type, current, template, machine: rawMachine, spec, vnet, slug, subnetIndex = 0 } = opts;
  const resolved = resolveLabNetwork(spec, subnetIndex);
  const net = resolved.network;
  const m = resolved.machines.find((x) => x.name === rawMachine.name) ?? rawMachine;
  const prefix = net.cidr.split('/')[1];
  const gw = net.gateway && net.gateway !== m.ip ? net.gateway : null;
  // In per_student mode Proxmox SDN handles SNAT directly on the VNet subnet; only shared mode bridges a gateway VM to vmbr0.
  const uplink = net.addressing === 'shared' && net.mode === 'nat' && m.ip !== null && m.ip === net.gateway;
  const params: Record<string, string> = { cores: String(m.cores), memory: String(m.memory), tags: `${LAB_TAG};${slug}` };

  if (type === 'qemu') {
    params.net0 = editNic(current.net0 as string, 'virtio', { bridge: vnet, tag: null, trunks: null });
    if (m.ip) params.ipconfig0 = `ip=${m.ip}/${prefix}${gw ? `,gw=${gw}` : ''}`;
    if (uplink) Object.assign(params, { net1: `virtio,bridge=${UPLINK_BRIDGE}`, ipconfig1: 'ip=dhcp' });
  } else {
    const ip: Record<string, string | null> = m.ip ? { ip: `${m.ip}/${prefix}`, gw } : { ip: null, gw: null };
    params.net0 = editNic(current.net0 as string, 'name=eth0', { bridge: vnet, tag: null, trunks: null, ...ip });
    if (uplink) params.net1 = `name=eth1,bridge=${UPLINK_BRIDGE},ip=dhcp`;
  }
  if (m.ip && net.dns) params.nameserver = net.dns;
  if (m.ip) params.searchdomain = net.domain;

  const remove = Object.keys(current).filter((k) => {
    const nic = /^(net|ipconfig)(\d+)$/.exec(k);
    return nic && nic[2] !== '0' && !(uplink && nic[2] === '1');
  });
  if (!m.ip) {
    // Strip any DHCP or static IP inherited from the template so unconfigured machines stay clean.
    if (type === 'qemu' && Object.hasOwn(current, 'ipconfig0')) remove.push('ipconfig0');
    if (Object.hasOwn(current, 'nameserver')) remove.push('nameserver');
    if (Object.hasOwn(current, 'searchdomain')) remove.push('searchdomain');
  } else if (!net.dns && Object.hasOwn(current, 'nameserver')) {
    remove.push('nameserver');
  }

  if (type === 'qemu' && m.extra_disks.length) {
    const isDisk = (k: string, v: unknown) => QEMU_DISK.test(k) && !/media=cdrom|cloudinit/.test(String(v));
    const present = Object.keys(current).filter((k) => isDisk(k, current[k]) && !Object.hasOwn(template, k)).length;
    const missing = m.extra_disks.slice(present);
    if (missing.length) {
      // New disks go on the storage (and format) of the machine's own first disk; qcow2 keeps snapshots working on directory storage.
      const first = Object.entries(current).find(([k, v]) => isDisk(k, v) && !/^(efidisk|tpmstate)/.test(k));
      const vol = first ? String(first[1]).split(',')[0] : '';
      if (!vol.includes(':')) throw new Error(`${m.name}: the template has no disk to copy a storage from, so extra disks can't be added.`);
      const storage = vol.split(':')[0];
      const fmt = vol.endsWith('.qcow2') ? ',format=qcow2' : '';
      let slot = 0;
      for (const size of missing) {
        while (Object.hasOwn(current, `virtio${slot}`) || Object.hasOwn(params, `virtio${slot}`)) slot++;
        if (slot > 15) throw new Error(`${m.name}: no free virtio slot for another disk.`);
        params[`virtio${slot}`] = `${storage}:${size}${fmt}`;
      }
    }
  }
  return { params, remove };
}

export interface NodePlacement {
  node: string; // NodeInfo.node (nodeSlug on registered multi-node setups, pveNode on legacy)
  pveNode: string;
  nodeId: number | null;
}

const MIN_FREE_STORAGE_BYTES = 5 * 1024 ** 3; // 5 GiB safety floor on local disk

/**
 * Priority Bin-Packing placement across registered Proxmox servers:
 * 1. Excludes offline, waking, shutting_down, draining and maintenance nodes.
 * 2. Requires all blueprint templates on the node (matched by VMID or template_name) and >= 5 GiB local disk free.
 * 3. Fills Primary first, then lowest `priority` worker nodes, breaking ties by tightest fit (`avail ASC`),
 *    so higher-numbered worker nodes stay empty and can power down when active student count drops.
 * 4. When `strictCapacity` is true (on-demand launch & autoscaler), refuses to exceed `maxmem * maxRamRatio`
 *    and reports `unplaced` count so the autoscaler can wake a standby node.
 */
export function selectNodesForLabs(
  count: number,
  spec: BlueprintSpec,
  templates: TemplateInfo[],
  nodes: NodeInfo[],
  planned: Map<string, number>,
  opts: { strictCapacity?: boolean } = {},
): { placements: NodePlacement[]; unplaced: number } {
  const missing = spec.machines
    .filter((m) => matchAnyTemplate(m, templates).length === 0)
    .map((m) => `${m.name} (template ${m.template}${m.template_name ? ` / ${m.template_name}` : ''})`);
  if (missing.length) throw new Error(`These templates don't exist yet: ${missing.join(', ')}.`);

  const candidates = nodes.filter(
    (n) =>
      n.status === 'online' &&
      (n.powerState ?? 'online') === 'online' &&
      (n.schedState ?? 'online') === 'online' &&
      (n.minStorageAvailBytes === undefined || n.minStorageAvailBytes >= MIN_FREE_STORAGE_BYTES) &&
      spec.machines.every((m) => Boolean(matchTemplateOnNode(m, n.node, templates))),
  );

  if (!candidates.length) {
    throw new Error('No online, schedulable node holds all of this blueprint’s templates. A lab’s machines must share one node.');
  }

  const need = labMemoryMiB(spec) * MiB;
  const avail = new Map<string, number>();
  const byKey = new Map<string, NodeInfo>();
  for (const n of candidates) {
    const ceiling = Math.floor(n.maxmem * (n.maxRamRatio ?? 1));
    const used = Math.max(n.mem ?? 0, planned.get(n.node) ?? 0);
    avail.set(n.node, ceiling - used);
    byKey.set(n.node, n);
  }

  const rankNodes = (requireFit: boolean) =>
    [...avail.entries()]
      .filter(([, left]) => !requireFit || left >= need)
      .sort(([ak, aLeft], [bk, bLeft]) => {
        const an = byKey.get(ak)!;
        const bn = byKey.get(bk)!;
        const aPrim = an.isPrimary ? 0 : 1;
        const bPrim = bn.isPrimary ? 0 : 1;
        if (aPrim !== bPrim) return aPrim - bPrim;
        const aPrio = an.priority ?? 100;
        const bPrio = bn.priority ?? 100;
        if (aPrio !== bPrio) return aPrio - bPrio;
        // Equal priority: when fitting within budget, bin-pack tightest fit first; on overflow fallback, pick most headroom.
        return requireFit ? aLeft - bLeft : bLeft - aLeft;
      });

  const placements: NodePlacement[] = [];
  let unplaced = 0;

  for (let i = 0; i < count; i++) {
    let ranked = rankNodes(true);
    if (!ranked.length) {
      if (opts.strictCapacity) {
        unplaced++;
        continue;
      }
      ranked = rankNodes(false);
    }
    const [chosenKey] = ranked[0];
    const info = byKey.get(chosenKey)!;
    avail.set(chosenKey, avail.get(chosenKey)! - need);
    placements.push({
      node: info.node,
      pveNode: info.pveNode ?? info.node,
      nodeId: info.nodeId ?? null,
    });
  }

  return { placements, unplaced };
}

/** Pick a node key for each new lab (priority bin-packed across online nodes holding the blueprint's templates). */
export function placeLabs(count: number, spec: BlueprintSpec, templates: TemplateInfo[], nodes: NodeInfo[], planned: Map<string, number>): string[] {
  return selectNodesForLabs(count, spec, templates, nodes, planned).placements.map((p) => p.node);
}

/* ── End dates ────────────────────────────────────────────────────────── */

/** Days between a lab's end date and the app proposing to delete it (env override for testing). */
const graceEnv = Number(process.env.LAB_END_GRACE_DAYS ?? 7);
export const END_GRACE_DAYS = Number.isFinite(graceEnv) && graceEnv >= 0 ? graceEnv : 7;
const DAY = 86_400_000;

export interface Expirable {
  id: number;
  status: Lab['status'];
  ends_at: string | Date | null;
  job_kind?: string | null;
  job_status?: string | null;
  job_created_at?: string | Date | null;
}

/**
 * Which labs are past their end date: `toStop` (ready labs, machines should be off) and `toDelete`
 * (past the grace period, not busy with another job, and not already offered for deletion: a delete
 * job created after the grace ran out that the admin cancelled or that failed is not offered again;
 * moving the end date later re-arms it).
 */
export function expiredLabs<T extends Expirable>(labs: T[], now: number, graceDays: number): { toStop: T[]; toDelete: T[] } {
  const toStop: T[] = [];
  const toDelete: T[] = [];
  for (const l of labs) {
    if (!l.ends_at) continue;
    const end = new Date(l.ends_at).getTime();
    if (end > now) continue;
    if (l.status === 'ready') toStop.push(l);
    const deleteAt = end + graceDays * DAY;
    if (deleteAt > now) continue;
    const busy = l.job_status === 'queued' || l.job_status === 'running' || l.job_status === 'waiting_for_admin';
    const offered = l.job_kind === 'destroy' && l.job_created_at != null && new Date(l.job_created_at).getTime() >= deleteAt;
    if (!busy && !offered) toDelete.push(l);
  }
  return { toStop, toDelete };
}

/** Labs whose end date has passed, with the job they last belonged to. */
export async function endedLabs(): Promise<(Expirable & { pool: string; node_id: number | null })[]> {
  return (
    await query(
      `SELECT l.id, l.pool, l.node_id, l.status, l.ends_at, j.kind AS job_kind, j.status AS job_status, j.created_at AS job_created_at
       FROM labs l LEFT JOIN jobs j ON j.id = l.job_id WHERE l.ends_at <= NOW() ORDER BY l.id`,
    )
  ).rows;
}

export async function setEndDate(ids: number[], endsAt: Date | null): Promise<void> {
  await query('UPDATE labs SET ends_at = $2 WHERE id = ANY($1::int[])', [ids, endsAt]);
}

export async function setLabsPinned(ids: number[], pinned: boolean): Promise<void> {
  await query('UPDATE labs SET pinned = $2 WHERE id = ANY($1::int[])', [ids, pinned]);
}

/* ── Idle Reclaim Selection (pure, unit-tested) ───────────────────────── */

export interface ReclaimCandidate {
  id: number;
  status: LabStatus;
  pinned: boolean;
  node_id: number | null;
  stopped_since: string | Date | null;
  job_status?: string | null;
}

/**
 * Ready, non-pinned, materialized labs whose machines have all been stopped for at least
 * `reclaimAfterMinutes`, and which are not currently locked by an active admin job.
 */
export function pickLabsToReclaim<T extends ReclaimCandidate>(labs: T[], nowMs: number, reclaimAfterMinutes: number): T[] {
  if (!Number.isFinite(reclaimAfterMinutes) || reclaimAfterMinutes <= 0) return [];
  const thresholdMs = reclaimAfterMinutes * 60_000;
  return labs.filter((l) => {
    if (l.status !== 'ready' || l.pinned || !l.node_id || !l.stopped_since) return false;
    const busy = l.job_status === 'queued' || l.job_status === 'running' || l.job_status === 'waiting_for_admin';
    if (busy) return false;
    const stoppedAt = new Date(l.stopped_since).getTime();
    return Number.isFinite(stoppedAt) && nowMs - stoppedAt >= thresholdMs;
  });
}

/* ── Database ─────────────────────────────────────────────────────────── */

export async function listLabs(): Promise<
  (Lab & {
    slug: string;
    blueprint_name: string;
    spec: BlueprintSpec;
    latest_version: number;
    job_status: string | null;
    node_slug: string | null;
    node_name: string | null;
  })[]
> {
  return (
    await query(
      `SELECT l.*, b.slug, b.name AS blueprint_name, b.spec, b.version AS latest_version,
              j.status AS job_status, n.slug AS node_slug, n.name AS node_name
       FROM labs l
       JOIN blueprints b ON b.id = l.blueprint_id
       LEFT JOIN jobs j ON j.id = l.job_id
       LEFT JOIN proxmox_nodes n ON n.id = l.node_id
       ORDER BY l.username, b.slug`,
    )
  ).rows;
}

/** Resolved network & per-machine IPs for the given pool names (used by the student Lab page). */
export async function labsByPools(pools: string[]): Promise<{ pool: string; subnet_index: number; spec: BlueprintSpec }[]> {
  if (!pools.length) return [];
  return (
    await query(
      `SELECT l.pool, l.subnet_index, b.spec
       FROM labs l JOIN blueprints b ON b.id = l.blueprint_id
       WHERE l.pool = ANY($1::text[])`,
      [pools],
    )
  ).rows;
}

async function loadLabs(ids: number[]): Promise<(LabRow & { node_slug?: string | null })[]> {
  return (
    await query(
      `SELECT l.*, b.slug, b.spec, b.version, n.slug AS node_slug
       FROM labs l
       JOIN blueprints b ON b.id = l.blueprint_id
       LEFT JOIN proxmox_nodes n ON n.id = l.node_id
       WHERE l.id = ANY($1::int[]) ORDER BY l.id`,
      [ids],
    )
  ).rows;
}

/** Memory already promised to materialized labs on each node (bytes), keyed by node slug (and legacy pve_node). */
export async function plannedMemory(): Promise<Map<string, number>> {
  const rows: { node: string | null; slug: string | null; spec: BlueprintSpec }[] = (
    await query(
      `SELECT l.node, n.slug, b.spec
       FROM labs l
       JOIN blueprints b ON b.id = l.blueprint_id
       LEFT JOIN proxmox_nodes n ON n.id = l.node_id
       WHERE l.status IN ('provisioning', 'ready', 'reclaiming')`,
    )
  ).rows;
  const m = new Map<string, number>();
  for (const r of rows) {
    const bytes = labMemoryMiB(r.spec) * MiB;
    const key = r.slug || r.node;
    if (key) m.set(key, (m.get(key) ?? 0) + bytes);
    if (r.node && r.slug && r.node !== r.slug) m.set(r.node, (m.get(r.node) ?? 0) + bytes);
  }
  return m;
}

/** Reserve lab rows (pool, VNet and sequential per-student subnet) for users who don't have this blueprint yet. */
export async function insertLabs(
  blueprint: { id: number; slug: string; version: number; spec: BlueprintSpec },
  assignments: { userid: string; node: string | null; nodeId?: number | null }[],
  endsAt: Date | null = null,
  opts: { status?: 'assigned' | 'provisioning'; pinned?: boolean; quotaSeconds?: number | null } = {},
) {
  const client = await getClient();
  const ids: number[] = [];
  const skipped: string[] = [];
  const perStudent = blueprint.spec.network.addressing === 'per_student';
  const initialStatus = opts.status ?? 'provisioning';
  const pinned = Boolean(opts.pinned);
  const quotaSeconds = opts.quotaSeconds !== undefined ? opts.quotaSeconds : null;
  try {
    await client.query('BEGIN');
    // Serialize subnet index selection so concurrent assignments can't pick overlapping CIDRs.
    await client.query('SELECT pg_advisory_xact_lock(742001)');
    const existing = new Set<string>(
      (await client.query('SELECT username FROM labs WHERE blueprint_id = $1', [blueprint.id])).rows.map((r: { username: string }) => r.username),
    );
    const usedCidrs: string[] = [];
    if (perStudent) {
      const live: { subnet_index: number; spec: BlueprintSpec }[] = (
        await client.query('SELECT l.subnet_index, b.spec FROM labs l JOIN blueprints b ON b.id = l.blueprint_id')
      ).rows;
      for (const r of live) {
        if (r.spec?.network?.addressing === 'per_student') {
          usedCidrs.push(resolveLabNetwork(r.spec, r.subnet_index).network.cidr);
        }
      }
    }
    for (const a of assignments) {
      if (existing.has(a.userid)) {
        skipped.push(a.userid);
        continue;
      }
      const subnetIndex = perStudent ? allocateSubnetIndex(blueprint.spec.network.cidr, usedCidrs) : 0;
      if (perStudent) usedCidrs.push(resolveLabNetwork(blueprint.spec, subnetIndex).network.cidr);
      const n = Number((await client.query("SELECT nextval('labs_id_seq') AS n")).rows[0].n);
      const r = await client.query(
        `INSERT INTO labs (id, vnet, subnet_index, username, blueprint_id, blueprint_version, pool, node, node_id, status, pinned, ends_at, quota_seconds)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT DO NOTHING RETURNING id`,
        [
          n,
          vnetId(n),
          subnetIndex,
          a.userid,
          blueprint.id,
          blueprint.version,
          poolName(a.userid, blueprint.slug),
          initialStatus === 'assigned' ? null : a.node,
          initialStatus === 'assigned' ? null : (a.nodeId ?? null),
          initialStatus,
          pinned,
          endsAt,
          quotaSeconds,
        ],
      );
      if (r.rowCount) {
        ids.push(n);
        existing.add(a.userid);
      } else {
        skipped.push(a.userid);
      }
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  return { ids, skipped };
}

/** Labs that a queued, running or paused job is still working on. */
export async function busyLabs(ids: number[]): Promise<number[]> {
  const r = await query(
    `SELECT l.id FROM labs l JOIN jobs j ON j.id = l.job_id
     WHERE l.id = ANY($1::int[]) AND j.status IN ('queued','running','waiting_for_admin')`,
    [ids],
  );
  return r.rows.map((x) => x.id);
}

/* ── Proxmox steps (each safe to re-run) ──────────────────────────────── */

export async function guestsByPool(api: Pve): Promise<Map<string, Guest[]>> {
  const all: Guest[] = (await api.get('cluster/resources', { params: { type: 'vm' } })).data.data;
  const m = new Map<string, Guest[]>();
  for (const g of all) if (g.pool && !g.template) m.set(g.pool, [...(m.get(g.pool) ?? []), g]);
  return m;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Guests in a lab pool. Pool membership updates as soon as a clone finishes, but cluster/resources
 * (which has names, tags, status) lags a few seconds; wait until it has caught up, so a resumed job
 * never misses a fresh clone and clones it twice.
 */
async function guestsIn(api: Pve, pool: string): Promise<Guest[]> {
  const all: { poolid: string }[] = (await api.get('pools')).data.data;
  if (!all.some((p) => p.poolid === pool)) return []; // never created, or already gone
  for (let tries = 0; tries < 30; tries++) {
    const pools: { members?: { vmid?: number; type: string }[] }[] = (await api.get('pools', { params: { poolid: pool } })).data.data;
    const vmids = (pools[0]?.members ?? []).filter((m) => m.type === 'qemu' || m.type === 'lxc').map((m) => m.vmid);
    const guests = (await guestsByPool(api)).get(pool) ?? [];
    if (vmids.every((id) => guests.some((g) => g.vmid === id && g.name))) return guests;
    await sleep(2000);
  }
  throw new Error(`Proxmox's resource list hasn't caught up with pool ${pool} after a minute. Retry shortly.`);
}
const guestPath = (g: Pick<Guest, 'node' | 'type' | 'vmid'>) => `nodes/${g.node}/${g.type}/${g.vmid}`;
export const tagged = (g: Guest) => String(g.tags ?? '').split(/[;,\s]+/).includes(LAB_TAG);

async function ensurePool(api: Pve, lab: LabRow) {
  const pools: { poolid: string }[] = (await api.get('pools')).data.data;
  if (!pools.some((p) => p.poolid === lab.pool)) await api.post('pools', form({ poolid: lab.pool, comment: `Exam Lab: ${lab.slug} for ${lab.username}` }));
}

async function sdnVnets(api: Pve): Promise<{ vnet: string; zone: string; state?: string }[]> {
  return (await api.get('cluster/sdn/vnets', { params: { pending: 1 } })).data.data;
}

async function sdnSubnets(api: Pve, vnet: string): Promise<SdnSubnet[]> {
  return (await api.get(`cluster/sdn/vnets/${vnet}/subnets`, { params: { pending: 1 } })).data.data;
}

export async function ensureVnet(api: Pve, lab: Pick<LabRow, 'vnet' | 'pool' | 'subnet_index' | 'spec'>) {
  // A fresh host has no lab zone yet; create it (pending) so the VNet can attach. applySdn commits both.
  const zones: { zone: string }[] = (await api.get('cluster/sdn/zones', { params: { pending: 1 } })).data.data;
  if (!zones.some((z) => z.zone === LAB_ZONE)) await api.post('cluster/sdn/zones', form({ zone: LAB_ZONE, type: 'simple' }));
  const v = (await sdnVnets(api)).find((x) => x.vnet === lab.vnet);
  if (v && v.zone !== LAB_ZONE) throw new Error(`VNet ${lab.vnet} already exists in zone ${v.zone}. Rename or remove it in Proxmox, then retry.`);
  if (!v) await api.post('cluster/sdn/vnets', form({ vnet: lab.vnet, zone: LAB_ZONE, alias: lab.pool }));

  const resolved = resolveLabNetwork(lab.spec, lab.subnet_index);
  const existing = (await sdnSubnets(api, lab.vnet)).filter((s) => s.state !== 'deleted');
  if (resolved.network.addressing === 'per_student') {
    const wantCidr = resolved.network.cidr;
    const wantGw = resolved.network.gateway ?? '';
    const wantSnat = resolved.network.mode === 'nat' ? 1 : 0;
    for (const s of existing) {
      if (s.subnet !== wantCidr) await api.delete(`cluster/sdn/vnets/${lab.vnet}/subnets/${encodeURIComponent(s.id)}`);
    }
    const match = existing.find((s) => s.subnet === wantCidr);
    if (!match) {
      const body: Record<string, string> = { subnet: wantCidr, type: 'subnet' };
      if (wantGw) body.gateway = wantGw;
      if (wantSnat) body.snat = '1';
      await api.post(`cluster/sdn/vnets/${lab.vnet}/subnets`, form(body));
    } else if ((match.gateway ?? '') !== wantGw || Number(match.snat ?? 0) !== wantSnat) {
      const body: Record<string, string> = { snat: String(wantSnat) };
      if (wantGw) body.gateway = wantGw;
      else body.delete = 'gateway';
      await api.put(`cluster/sdn/vnets/${lab.vnet}/subnets/${encodeURIComponent(match.id)}`, form(body));
    }
  } else {
    for (const s of existing) await api.delete(`cluster/sdn/vnets/${lab.vnet}/subnets/${encodeURIComponent(s.id)}`);
  }
}

/** Apply pending SDN changes (reloads networking on every node), only if there are any. */
export async function applySdn(api: Pve) {
  const zones: { state?: string }[] = (await api.get('cluster/sdn/zones', { params: { pending: 1 } })).data.data;
  const vnets = await sdnVnets(api);
  let dirty = zones.some((z) => z.state) || vnets.some((v) => v.state);
  if (!dirty) {
    for (const v of vnets.filter((x) => x.zone === LAB_ZONE)) {
      if ((await sdnSubnets(api, v.vnet)).some((s) => s.state)) {
        dirty = true;
        break;
      }
    }
  }
  if (!dirty) return;
  const upid: string = (await api.put('cluster/sdn')).data.data;
  if (upid) await waitTask(api, upid, 5 * 60_000);
}

/* ── Per-node SDN Lock (prevents overlapping PUT /cluster/sdn reloads on one standalone host) ── */

const sdnLocks = new Map<string, Promise<void>>();

export async function withNodeSdnLock<T>(nodeKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = sdnLocks.get(nodeKey) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((r) => {
    release = r;
  });
  sdnLocks.set(nodeKey, prev.then(() => current, () => current));
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (sdnLocks.get(nodeKey) === current) sdnLocks.delete(nodeKey);
  }
}

/** A clone cut off by a backend restart keeps running in Proxmox; wait for its lock to clear before touching it. */
async function waitUnlocked(api: Pve, g: Guest) {
  const deadline = Date.now() + 30 * 60_000;
  while ((await api.get(`${guestPath(g)}/config`)).data.data.lock) {
    if (Date.now() > deadline) throw new Error(`${g.name} (${g.vmid}) is still locked after 30 min.`);
    await sleep(2000);
  }
}

async function ensureClone(api: Pve, lab: LabRow, m: Machine, t: TemplateInfo | undefined) {
  const existing = (await guestsIn(api, lab.pool)).find((g) => g.name === m.name);
  if (existing) return waitUnlocked(api, existing);
  if (!t) throw new Error(`Template ${m.template} doesn't exist on this node (or isn't a template any more).`);
  const pveNode = t.pveNode ?? t.node;
  if (lab.node && pveNode !== lab.node && t.node !== lab.node) {
    throw new Error(`Template ${t.vmid} is on ${pveNode}, but this lab lives on ${lab.node}.`);
  }
  const newid = String((await api.get('cluster/nextid')).data.data);
  const full = lab.spec.clone === 'full' || !t.linkedClone ? '1' : '0';
  const name: Record<string, string> = t.type === 'qemu' ? { name: m.name } : { hostname: m.name };
  await waitTask(api, (await api.post(`nodes/${pveNode}/${t.type}/${t.vmid}/clone`, form({ newid, pool: lab.pool, full, ...name }))).data.data);
  // Tag straight away: destroy only ever deletes tagged guests.
  await api.put(`nodes/${pveNode}/${t.type}/${newid}/config`, form({ tags: `${LAB_TAG};${lab.slug}` }));
}

async function findMachine(api: Pve, lab: LabRow, m: Machine): Promise<Guest> {
  const g = (await guestsIn(api, lab.pool)).find((x) => x.name === m.name);
  if (!g) throw new Error(`${m.name} is missing from pool ${lab.pool}.`);
  return g;
}

async function configure(api: Pve, lab: LabRow, m: Machine, t: TemplateInfo | undefined, templateConfig: (t: TemplateInfo) => Promise<Config>) {
  const g = await findMachine(api, lab, m);
  const current: Config = (await api.get(`${guestPath(g)}/config`)).data.data;
  const template = t ? await templateConfig(t) : {};
  const { params, remove } = machineConfig({
    type: g.type,
    current,
    template,
    machine: m,
    spec: lab.spec,
    vnet: lab.vnet,
    slug: lab.slug,
    subnetIndex: lab.subnet_index,
  });
  await api.put(`${guestPath(g)}/config`, form(remove.length ? { ...params, delete: remove.join(',') } : params));
}

async function snapshot(api: Pve, lab: LabRow, m: Machine) {
  const g = await findMachine(api, lab, m);
  const name = settings().labSnapshot;
  const snaps: { name: string }[] = (await api.get(`${guestPath(g)}/snapshot`)).data.data;
  if (snaps.some((s) => s.name === name)) return;
  await waitTask(api, (await api.post(`${guestPath(g)}/snapshot`, form({ snapname: name, description: 'Starting point for Rebuild (Exam Lab)' }))).data.data);
}

const acl = (lab: Lab, remove = false) =>
  form({ path: `/pool/${lab.pool}`, users: lab.username, roles: LAB_ROLE, propagate: '1', ...(remove ? { delete: '1' } : {}) });

async function removeMachines(api: Pve, lab: Lab): Promise<number[]> {
  const guests = await guestsIn(api, lab.pool);
  const foreign = guests.filter((g) => !tagged(g));
  if (foreign.length)
    throw new Error(`${foreign.map((g) => `${g.name} (${g.vmid})`).join(', ')} in pool ${lab.pool} wasn't created by Exam Lab, so nothing was deleted. Move it out of the pool in Proxmox, then retry.`);
  const deletedIds: number[] = [];
  for (const g of guests) {
    if (g.status === 'running') await waitTask(api, (await api.post(`${guestPath(g)}/status/stop`)).data.data);
    await waitTask(api, (await api.delete(guestPath(g), { params: { purge: 1, 'destroy-unreferenced-disks': 1 } })).data.data);
    deletedIds.push(g.vmid);
  }
  return deletedIds;
}

async function removePool(api: Pve, lab: Lab) {
  const pools: { poolid: string }[] = (await api.get('pools')).data.data;
  if (pools.some((p) => p.poolid === lab.pool)) await api.delete('pools', { params: { poolid: lab.pool } });
}

export async function removeVnet(api: Pve, lab: Pick<Lab, 'vnet'>) {
  const v = (await sdnVnets(api)).find((x) => x.vnet === lab.vnet);
  if (v && v.zone === LAB_ZONE && v.state !== 'deleted') {
    for (const s of (await sdnSubnets(api, lab.vnet)).filter((x) => x.state !== 'deleted')) {
      await api.delete(`cluster/sdn/vnets/${lab.vnet}/subnets/${encodeURIComponent(s.id)}`);
    }
    await api.delete(`cluster/sdn/vnets/${lab.vnet}`);
  }
}

/* ── Node Resolution for Labs ─────────────────────────────────────────── */

async function resolveLabTargetNode(lab: Pick<Lab, 'node_id' | 'node'>, fallbackPrimary = true): Promise<ProxmoxNode | null> {
  if (lab.node_id) {
    const byId = await getNode(lab.node_id);
    if (byId) return byId;
  }
  if (lab.node) {
    const all = await listNodes();
    const bySlugOrPve = all.find((n) => n.slug === lab.node || n.pve_node === lab.node);
    if (bySlugOrPve) return bySlugOrPve;
  }
  return fallbackPrimary ? getPrimaryNode() : null;
}

export async function clientForLab(lab: Pick<Lab, 'node_id' | 'node'>, ctx?: JobContext): Promise<{ api: Pve; regNode: ProxmoxNode | null; nodeKey: string }> {
  const regNode = await resolveLabTargetNode(lab, true);
  if (regNode && nodeDecryptedToken(regNode)) {
    const tokenApi = asNodeToken(regNode, 30_000);
    if (await hasControllerPrivs(tokenApi)) {
      return { api: tokenApi, regNode, nodeKey: regNode.slug };
    }
    if (ctx && regNode.is_primary) {
      return { api: await ctx.api(), regNode, nodeKey: regNode.slug };
    }
    throw new Error(
      `Node “${regNode.name}” only has a narrow auto-stop token (${regNode.token_id ?? 'missing Pool.Audit / VM.Allocate'}). Add an ExamLabController API token under Admin → Nodes.`,
    );
  }
  if (ctx && (!regNode || regNode.is_primary)) {
    return { api: await ctx.api(), regNode, nodeKey: regNode?.slug ?? lab.node ?? 'primary' };
  }
  if (regNode) {
    throw new Error(`Node “${regNode.name}” needs an ExamLabController API token under Admin → Nodes.`);
  }
  if (ctx) return { api: await ctx.api(), regNode: null, nodeKey: lab.node ?? 'primary' };
  throw new Error('No Proxmox node is configured.');
}

/* ── Jobs (multi-node aware) ──────────────────────────────────────────── */

const labIds = (ctx: JobContext) => (ctx.job.payload.labIds as number[]) ?? [];

/** Provision (or, with `fresh`, wipe and re-provision) labs across any registered nodes. */
async function provision(ctx: JobContext, fresh: boolean) {
  let labs = await loadLabs(labIds(ctx));

  // If any lab was still unplaced (`assigned` / `waiting_for_node`), assign it a node now via priority bin-packing.
  const unplacedLabs = labs.filter((l) => !l.node_id && !l.node);
  if (unplacedLabs.length) {
    const inv = await fleetInventory();
    const planned = await plannedMemory();
    for (const ul of unplacedLabs) {
      const { placements } = selectNodesForLabs(1, ul.spec, inv.templates, inv.nodes, planned);
      const chosen = placements[0];
      await query('UPDATE labs SET node_id = $2, node = $3 WHERE id = $1', [ul.id, chosen.nodeId, chosen.pveNode]);
      const need = labMemoryMiB(ul.spec) * MiB;
      planned.set(chosen.node, (planned.get(chosen.node) ?? 0) + need);
    }
    labs = await loadLabs(labIds(ctx));
  }

  await query(`UPDATE labs SET status = 'provisioning', launch_error = NULL, job_id = $2 WHERE id = ANY($1::int[])`, [
    labs.map((l) => l.id),
    ctx.job.id,
  ]);

  // Cache templates & template configs per nodeKey
  const templatesByNode = new Map<string, TemplateInfo[]>();
  const tplConfigs = new Map<string, Promise<Config>>();
  const getNodeTemplates = async (nodeKey: string, api: Pve) => {
    if (!templatesByNode.has(nodeKey)) {
      const { templates } = await inventory(api);
      templatesByNode.set(
        nodeKey,
        templates.map((t) => ({ ...t, pveNode: t.node, node: nodeKey })),
      );
    }
    return templatesByNode.get(nodeKey)!;
  };
  const getTemplateConfig = (nodeKey: string, api: Pve, t: TemplateInfo) => {
    const cacheKey = `${nodeKey}:${t.vmid}`;
    const pveNode = t.pveNode ?? t.node;
    if (!tplConfigs.has(cacheKey)) {
      tplConfigs.set(
        cacheKey,
        api.get(`nodes/${pveNode}/${t.type}/${t.vmid}/config`).then((r) => r.data.data),
      );
    }
    return tplConfigs.get(cacheKey)!;
  };

  const touchedNodes = new Map<string, Pve>();
  for (const lab of labs) {
    const { api, nodeKey } = await clientForLab(lab, ctx);
    touchedNodes.set(nodeKey, api);
    await ctx.step(`${lab.pool}: create pool on ${nodeKey}`, async () => ensurePool(api, lab));
    await ctx.step(`${lab.pool}: create network ${lab.vnet} on ${nodeKey}`, async () => ensureVnet(api, lab));
  }
  for (const [nodeKey, api] of touchedNodes) {
    await ctx.step(`Apply network changes on ${nodeKey}`, async () => withNodeSdnLock(nodeKey, () => applySdn(api)));
  }

  let failed = 0;
  for (const lab of labs) {
    try {
      const { api, regNode, nodeKey } = await clientForLab(lab, ctx);
      const nodeTemplates = await getNodeTemplates(nodeKey, api);
      if (fresh) await ctx.step(`${lab.pool}: remove old machines`, async () => { await removeMachines(api, lab); });
      for (const m of lab.spec.machines) {
        const t = matchTemplateOnNode(m, nodeKey, nodeTemplates);
        await ctx.step(`${lab.pool}: clone ${m.name}`, async () => ensureClone(api, lab, m, t));
        await ctx.step(`${lab.pool}: configure ${m.name}`, async () => configure(api, lab, m, t, (tpl) => getTemplateConfig(nodeKey, api, tpl)));
        await ctx.step(`${lab.pool}: snapshot ${m.name}`, async () => snapshot(api, lab, m));
      }
      // Only Primary node holds student @pve user accounts; standalone workers mediate access through Exam Lab.
      if (!regNode || regNode.is_primary) {
        await ctx.step(`${lab.pool}: give ${lab.username} access`, async () => {
          await fixRole(api);
          await api.put('access/acl', acl(lab));
        });
      }
      await query(`UPDATE labs SET status = 'ready', blueprint_version = $2, launch_error = NULL WHERE id = $1`, [lab.id, lab.version]);
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      failed++;
      await query(`UPDATE labs SET status = 'failed', launch_error = $2 WHERE id = $1`, [lab.id, pveError(e)]);
    }
  }
  if (failed) throw new Error(`${failed} of ${labs.length} labs failed. Fix the cause shown on the failed step, then press Retry.`);
}

defineJob('provision', (ctx) => provision(ctx, false));
defineJob('reprovision', (ctx) => provision(ctx, true));

/** Reverse of provision across any registered nodes. Unmaterialized `assigned` rows delete directly. */
defineJob('destroy', async (ctx) => {
  const labs = await loadLabs(labIds(ctx));
  await query(`UPDATE labs SET status = 'destroying', job_id = $2 WHERE id = ANY($1::int[])`, [labs.map((l) => l.id), ctx.job.id]);
  const removed: number[] = [];
  const touchedNodes = new Map<string, Pve>();

  for (const lab of labs) {
    if (!lab.node_id && !lab.node) {
      removed.push(lab.id);
      continue;
    }
    try {
      const { api, regNode, nodeKey } = await clientForLab(lab, ctx);
      touchedNodes.set(nodeKey, api);
      if (!regNode || regNode.is_primary) {
        await ctx.step(`${lab.pool}: revoke ${lab.username}’s access`, async () => {
          await api.put('access/acl', acl(lab, true));
        });
      }
      await ctx.step(`${lab.pool}: delete machines`, async () => {
        const deletedIds = await removeMachines(api, lab);
        for (const vmid of deletedIds) await AutoStopScheduleModel.cancel(vmid, nodeKey);
      });
      await ctx.step(`${lab.pool}: delete pool`, async () => removePool(api, lab));
      await ctx.step(`${lab.pool}: delete network ${lab.vnet}`, async () => removeVnet(api, lab));
      removed.push(lab.id);
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      await query(`UPDATE labs SET status = 'failed' WHERE id = $1`, [lab.id]);
    }
  }
  for (const [nodeKey, api] of touchedNodes) {
    await withNodeSdnLock(nodeKey, () => applySdn(api));
  }
  await query('DELETE FROM labs WHERE id = ANY($1::int[])', [removed]);
  if (removed.length < labs.length) throw new Error(`${labs.length - removed.length} of ${labs.length} labs couldn’t be removed. Fix the cause shown on the failed step, then press Retry.`);
});

/** Reclaim materialized labs back to `assigned` (frees node VMs, pool and VNet while preserving the student's assignment & subnet). */
defineJob('reclaim', async (ctx) => {
  const labs = await loadLabs(labIds(ctx));
  let failed = 0;
  for (const lab of labs) {
    if (!lab.node_id && !lab.node) {
      await query(`UPDATE labs SET status = 'assigned', stopped_since = NULL, job_id = NULL WHERE id = $1`, [lab.id]);
      continue;
    }
    try {
      await ctx.step(`${lab.pool}: reclaim resources to on-demand`, async () => {
        await reclaimLabToAssigned(lab.id, ctx);
      });
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      failed++;
    }
  }
  if (failed) throw new Error(`${failed} of ${labs.length} labs couldn’t be reclaimed.`);
});

/* ── Unattended On-Demand Student Launch & Background Idle Reclaim ─────── */

let scaleUpHook: (() => void) | null = null;
export function registerScaleUpTrigger(fn: () => void): void {
  scaleUpHook = fn;
}

const inFlightLaunches = new Set<number>();

/**
 * Unattended materialization of a single lab on its reserved `node_id` using that node's controller token.
 * Optionally boots all machines and arms their initial auto-stop schedule right after snapshotting.
 */
export async function materializeLabDirect(labId: number, opts: { boot?: boolean } = {}): Promise<void> {
  if (inFlightLaunches.has(labId)) return;
  inFlightLaunches.add(labId);
  try {
    const [lab] = await loadLabs([labId]);
    if (!lab) return;
    const { api, regNode, nodeKey } = await clientForLab(lab);
    const { templates: rawTpls } = await inventory(api);
    const nodeTemplates = rawTpls.map((t) => ({ ...t, pveNode: t.node, node: nodeKey }));
    const tplConfigs = new Map<number, Promise<Config>>();
    const getTplCfg = (t: TemplateInfo) => {
      const pveNode = t.pveNode ?? t.node;
      if (!tplConfigs.has(t.vmid)) {
        tplConfigs.set(t.vmid, api.get(`nodes/${pveNode}/${t.type}/${t.vmid}/config`).then((r) => r.data.data));
      }
      return tplConfigs.get(t.vmid)!;
    };

    await ensurePool(api, lab);
    await withNodeSdnLock(nodeKey, async () => {
      await ensureVnet(api, lab);
      await applySdn(api);
    });

    for (const m of lab.spec.machines) {
      const t = matchTemplateOnNode(m, nodeKey, nodeTemplates);
      await ensureClone(api, lab, m, t);
      await configure(api, lab, m, t, getTplCfg);
      await snapshot(api, lab, m);
    }

    if (!regNode || regNode.is_primary) {
      try {
        await fixRole(api);
        await api.put('access/acl', acl(lab));
      } catch (e) {
        logger.warn(`Pool ACL skipped on ${nodeKey} for ${lab.pool}: ${pveError(e)}`);
      }
    }

    await query(
      `UPDATE labs SET status = 'ready', blueprint_version = $2, launch_error = NULL, stopped_since = NULL, last_active_at = NOW() WHERE id = $1`,
      [lab.id, lab.version],
    );

    if (opts.boot) {
      const guests = await guestsIn(api, lab.pool);
      const pts = await getStudentPoints(lab.username).catch(() => null);
      const maxWallMinutes =
        pts && guests.length > 0 ? Math.max(1, Math.ceil(pts.balance_seconds / guests.length / 60)) : Infinity;
      const autoStopMin = Math.min(lab.spec.autostop_minutes || 120, maxWallMinutes);
      const stopAt = new Date(Date.now() + autoStopMin * 60_000);
      await Promise.allSettled(
        guests.map(async (g) => {
          if (g.status === 'stopped') {
            await waitTask(api, (await api.post(`${guestPath(g)}/status/start`, form({}))).data.data, 180_000);
          }
          await AutoStopScheduleModel.create({
            vmid: g.vmid,
            node_id: regNode?.id ?? null,
            node_slug: nodeKey,
            node_name: g.node,
            vm_name: g.name,
            vm_type: g.type,
            stop_at: stopAt,
            created_by: lab.username,
          });
        }),
      );
      triggerPointsMeterNow();
    }
    logger.info(`On-demand lab ${lab.pool} materialized on ${nodeKey}${opts.boot ? ' and booted' : ''}`);
  } catch (e) {
    const msg = pveError(e);
    logger.error(`On-demand launch failed for lab ${labId}: ${msg}`);
    await query(`UPDATE labs SET status = 'failed', launch_error = $2 WHERE id = $1`, [labId, msg]);
  } finally {
    inFlightLaunches.delete(labId);
  }
}

/**
 * Student (or admin) requests launching an `assigned` / `failed` / `waiting_for_node` lab on demand.
 * Reserves capacity atomically via priority bin-packing; if online nodes are full, queues `waiting_for_node`
 * and triggers the autoscaler to wake a standby server.
 */
export async function launchLabOnDemand(
  labId: number,
  caller: { username: string; isAdmin: boolean },
): Promise<{ status: LabStatus; nodeSlug?: string; message?: string }> {
  const [initial] = await loadLabs([labId]);
  if (!initial) throw new Error('No such lab.');
  if (!caller.isAdmin && initial.username !== caller.username) {
    throw new Error('You can only launch your own assigned labs.');
  }
  if (initial.ends_at && new Date(initial.ends_at).getTime() <= Date.now()) {
    throw new Error('This lab assignment has ended. Ask your instructor to extend its end date.');
  }
  if (!caller.isAdmin) {
    const blocked = await checkStudentCanRunVm(initial.username, initial.id);
    if (blocked) throw new Error(blocked);
  }
  if (initial.status === 'ready' || initial.status === 'provisioning') {
    return { status: initial.status, nodeSlug: initial.node_slug ?? initial.node ?? undefined };
  }

  const inv = await fleetInventory();
  const hasStandbyNodes = inv.registered.some((n) => n.sched_state === 'online' && (n.power_state === 'offline' || n.power_state === 'waking'));

  const client = await getClient();
  let chosen: NodePlacement | null = null;
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(742002)');
    const row = (await client.query('SELECT status, node_id, node FROM labs WHERE id = $1 FOR UPDATE', [labId])).rows[0];
    if (!row) throw new Error('No such lab.');
    if (row.status === 'ready' || row.status === 'provisioning') {
      await client.query('COMMIT');
      return { status: row.status };
    }

    const planned = await plannedMemory();
    try {
      const sel = selectNodesForLabs(1, initial.spec, inv.templates, inv.nodes, planned, { strictCapacity: true });
      chosen = sel.placements[0] ?? null;
    } catch (e) {
      if (!hasStandbyNodes) throw e;
      chosen = null;
    }

    if (chosen) {
      const targetReg = chosen.nodeId ? inv.registered.find((r) => r.id === chosen!.nodeId) : inv.registered[0];
      if (!targetReg || !nodeDecryptedToken(targetReg)) {
        throw new Error(
          `Node “${targetReg?.name ?? chosen.node}” needs an ExamLabController API token under Admin → Nodes before students can launch labs on demand.`,
        );
      }
      if (!(await hasControllerPrivs(asNodeToken(targetReg)))) {
        throw new Error(
          `Node “${targetReg.name}” only has an auto-stop token (${targetReg.token_id ?? 'no controller privileges'}). An administrator must add an ExamLabController API token under Admin → Nodes (or pre-warm your lab).`,
        );
      }
      await client.query(
        `UPDATE labs
         SET node_id = $2, node = $3, status = 'provisioning', launch_error = NULL, stopped_since = NULL, last_active_at = NOW()
         WHERE id = $1`,
        [labId, chosen.nodeId, chosen.pveNode],
      );
      await client.query('COMMIT');
    } else if (hasStandbyNodes) {
      await client.query(`UPDATE labs SET status = 'waiting_for_node', launch_error = NULL WHERE id = $1`, [labId]);
      await client.query('COMMIT');
    } else {
      throw new Error('All online Proxmox nodes are currently full and no standby nodes are available to wake.');
    }
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  if (chosen) {
    void materializeLabDirect(labId, { boot: true });
    return { status: 'provisioning', nodeSlug: chosen.node };
  }

  if (scaleUpHook) scaleUpHook();
  return {
    status: 'waiting_for_node',
    message: 'All active lab servers are full — waking an extra Proxmox node now. Your machines will start automatically.',
  };
}

/** Place and launch any labs waiting in `waiting_for_node` once a standby node finishes booting or RAM frees up. */
export async function dispatchWaitingLabs(): Promise<number> {
  const waitingRows: { id: number }[] = (
    await query(`SELECT id FROM labs WHERE status = 'waiting_for_node' ORDER BY last_active_at ASC NULLS LAST, id ASC`)
  ).rows;
  if (!waitingRows.length) return 0;

  let launched = 0;
  for (const r of waitingRows) {
    try {
      const res = await launchLabOnDemand(r.id, { username: 'system', isAdmin: true });
      if (res.status === 'provisioning') launched++;
      else break; // still full
    } catch (e) {
      logger.warn(`Waiting lab ${r.id} could not dispatch yet: ${(e as Error).message}`);
      break;
    }
  }
  return launched;
}

/** Cleanly tear down a lab's cloned VMs, pool and VNet on its node and return it to `status = 'assigned'`. */
export async function reclaimLabToAssigned(labId: number, ctx?: JobContext): Promise<void> {
  const [lab] = await loadLabs([labId]);
  if (!lab) return;
  if (!lab.node_id && !lab.node) {
    await query(`UPDATE labs SET status = 'assigned', stopped_since = NULL, job_id = NULL WHERE id = $1`, [labId]);
    return;
  }

  await query(`UPDATE labs SET status = 'reclaiming' WHERE id = $1`, [labId]);
  try {
    const { api, regNode, nodeKey } = await clientForLab(lab, ctx);
    if (!regNode || regNode.is_primary) {
      try {
        await api.put('access/acl', acl(lab, true));
      } catch {
        /* ignore if ACL already gone */
      }
    }
    const deletedIds = await removeMachines(api, lab);
    for (const vmid of deletedIds) await AutoStopScheduleModel.cancel(vmid, nodeKey);
    await removePool(api, lab);
    await withNodeSdnLock(nodeKey, async () => {
      await removeVnet(api, lab);
      await applySdn(api);
    });
    await query(
      `UPDATE labs SET status = 'assigned', node_id = NULL, node = NULL, stopped_since = NULL, launch_error = NULL, job_id = NULL WHERE id = $1`,
      [labId],
    );
    logger.info(`Reclaimed idle lab ${lab.pool} from ${nodeKey} back to on-demand assigned state`);
  } catch (e) {
    await query(`UPDATE labs SET status = 'ready' WHERE id = $1 AND status = 'reclaiming'`, [labId]);
    throw e;
  }
}

/**
 * Inspect `ready` labs across online nodes: track `stopped_since` when all guests in a lab are stopped,
 * clear `stopped_since` when any guest is running, and reclaim non-pinned labs stopped >= `reclaimAfterMinutes`.
 */
export async function syncStoppedAndReclaimIdleLabs(reclaimAfterMinutes: number): Promise<number> {
  const allLabs = await listLabs();
  const readyLabs = allLabs.filter((l) => l.status === 'ready' && l.node_id);
  if (!readyLabs.length) return 0;

  const nodes = await listNodes();
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const poolsByNode = new Map<number, Map<string, Guest[]>>();

  for (const l of readyLabs) {
    const nid = l.node_id!;
    if (poolsByNode.has(nid)) continue;
    const node = nodeById.get(nid);
    if (!node || node.power_state !== 'online' || !nodeDecryptedToken(node)) continue;
    try {
      const api = asNodeToken(node);
      // A narrow auto-stop token lacks Pool.Audit on /pools, causing Proxmox to omit `pool` on all VMs.
      // Never track or reclaim labs using a token that cannot see pool membership.
      if (!(await hasControllerPrivs(api))) continue;
      poolsByNode.set(nid, await guestsByPool(api));
    } catch {
      /* skip unreachable node this tick */
    }
  }

  const nowMs = Date.now();
  const updatedCandidates: typeof readyLabs = [];

  for (const lab of readyLabs) {
    const byPool = poolsByNode.get(lab.node_id!);
    if (!byPool) continue; // node unreachable or lacks controller token; don't guess
    const guests = (byPool.get(lab.pool) ?? []).filter(tagged);
    if (guests.length === 0) continue; // pool empty or out of sync; never treat 0 visible VMs as stopped-and-reclaimable
    const anyRunning = guests.some((g) => g.status === 'running' || g.status === 'paused');

    if (anyRunning) {
      if (lab.stopped_since) {
        await query('UPDATE labs SET stopped_since = NULL, last_active_at = NOW() WHERE id = $1', [lab.id]);
        lab.stopped_since = null;
      }
    } else if (!lab.stopped_since) {
      const iso = new Date(nowMs).toISOString();
      await query('UPDATE labs SET stopped_since = $2 WHERE id = $1', [lab.id, iso]);
      lab.stopped_since = iso;
    }
    updatedCandidates.push(lab);
  }

  const toReclaim = pickLabsToReclaim(updatedCandidates, nowMs, reclaimAfterMinutes);
  const busyPools = toReclaim.length ? await gradingPools() : new Set<string>();
  let reclaimed = 0;
  for (const lab of toReclaim) {
    if (busyPools.has(lab.pool)) continue; // the grader is about to start these machines; reclaiming would delete them
    try {
      await reclaimLabToAssigned(lab.id);
      reclaimed++;
    } catch (e) {
      logger.warn(`Auto-reclaim skipped for ${lab.pool}: ${pveError(e)}`);
    }
  }
  return reclaimed;
}

/** Point labs at the job now responsible for them, so the busy check sees it before the job starts. */
export async function claimLabs(ids: number[], jobId: string): Promise<void> {
  await query('UPDATE labs SET job_id = $2 WHERE id = ANY($1::int[])', [ids, jobId]);
}

export async function labCount(userid: string): Promise<number> {
  return Number((await query('SELECT count(*) AS n FROM labs WHERE username = $1', [userid])).rows[0].n);
}

/* ── Idle labs report (across all online nodes) ───────────────────────── */

export async function lastStarted(api: Pve, pools: string[]): Promise<Map<string, number | null>> {
  const byPool = await guestsByPool(api);
  const guests = pools.flatMap((pool) => (byPool.get(pool) ?? []).map((g) => ({ pool, g })));
  const out = new Map<string, number | null>(pools.map((p) => [p, null]));
  for (let i = 0; i < guests.length; i += 10) {
    await Promise.all(
      guests.slice(i, i + 10).map(async ({ pool, g }) => {
        const tasks: { starttime: number }[] = (
          await api.get(`nodes/${g.node}/tasks`, { params: { vmid: g.vmid, typefilter: g.type === 'qemu' ? 'qmstart' : 'vzstart', limit: 1 } })
        ).data.data;
        const t = tasks[0]?.starttime ? tasks[0].starttime * 1000 : null;
        if (t !== null && t > (out.get(pool) ?? 0)) out.set(pool, t);
      }),
    );
  }
  return out;
}

/* ── Class operations (exam day): power and rebuild across many labs ─── */

const task = async (api: Pve, g: Guest, path: string) => waitTask(api, (await api.post(`${guestPath(g)}/${path}`)).data.data);

export const CLASS_ACTIONS: Record<'start' | 'stop' | 'rebuild', (api: Pve, g: Guest) => Promise<void>> = {
  start: async (api, g) => {
    if (g.status === 'stopped') await task(api, g, 'status/start');
  },
  stop: async (api, g) => {
    if (g.status !== 'stopped') await task(api, g, 'status/stop');
  },
  rebuild: async (api, g) => {
    const name = settings().labSnapshot;
    const snaps: { name: string }[] = (await api.get(`${guestPath(g)}/snapshot`)).data.data;
    if (!snaps.some((s) => s.name === name)) throw new Error(`no “${name}” snapshot to rebuild from`);
    if (g.status !== 'stopped') await task(api, g, 'status/stop');
    await task(api, g, `snapshot/${encodeURIComponent(name)}/rollback`);
  },
};

async function eachGuest(api: Pve, pool: string, fn: (g: Guest) => Promise<void>) {
  const guests = await guestsIn(api, pool);
  const results = await Promise.allSettled(guests.map(fn));
  const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`${guests[i].name}: ${pveError(r.reason)}`] : []));
  if (failed.length) throw new Error(failed.join('; '));
}

for (const [kind, fn] of Object.entries(CLASS_ACTIONS)) {
  defineJob(kind, async (ctx) => {
    const labs = await loadLabs(labIds(ctx));
    let failed = 0;
    for (const lab of labs) {
      try {
        await ctx.step(`${lab.pool}: ${kind}`, async () => {
          const { api } = await clientForLab(lab, ctx);
          await eachGuest(api, lab.pool, (g) => fn(api, g));
          if (kind === 'start') {
            await query('UPDATE labs SET stopped_since = NULL, last_active_at = NOW() WHERE id = $1', [lab.id]);
          }
        });
      } catch (e) {
        if (e instanceof Cancelled) throw e;
        failed++;
      }
    }
    if (failed) throw new Error(`${failed} of ${labs.length} labs failed. Fix the cause shown on the failed step, then press Retry.`);
  });
}
