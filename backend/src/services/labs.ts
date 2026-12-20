import { getClient, query } from '../database/index.js';
import { Cancelled, defineJob, type JobContext } from './jobs.js';
import { pveError, waitTask, type Pve } from './proxmox.js';
import { LAB_ROLE, LAB_ZONE, fixRole, QEMU_DISK, inventory, type NodeInfo, type TemplateInfo } from './readiness.js';
import { allocateSubnetIndex, labMemoryMiB, resolveLabNetwork, type BlueprintSpec, type Machine } from './blueprints.js';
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

export interface Lab {
  id: number;
  username: string; // bob@pve
  blueprint_id: number;
  blueprint_version: number;
  pool: string;
  vnet: string;
  subnet_index: number;
  node: string;
  status: 'provisioning' | 'ready' | 'failed' | 'destroying';
  job_id: string | null;
  created_at: string;
  ends_at: string | null;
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

/** Pick a node for each new lab: online, holding every template, most memory left after labs already placed there. */
export function placeLabs(count: number, spec: BlueprintSpec, templates: TemplateInfo[], nodes: NodeInfo[], planned: Map<string, number>): string[] {
  const byId = new Map(templates.map((t) => [t.vmid, t]));
  const missing = spec.machines.filter((m) => !byId.has(m.template)).map((m) => `${m.name} (template ${m.template})`);
  if (missing.length) throw new Error(`These templates don't exist yet: ${missing.join(', ')}.`);
  const candidates = nodes.filter((n) => n.status === 'online' && spec.machines.every((m) => byId.get(m.template)!.node === n.node));
  if (!candidates.length) throw new Error('No online node holds all of this blueprint’s templates. A lab’s machines must share one node.');
  // ponytail: balances by assigned memory, not live usage; good enough until labs span nodes (VXLAN).
  const left = new Map(candidates.map((n) => [n.node, n.maxmem - (planned.get(n.node) ?? 0)]));
  const need = labMemoryMiB(spec) * MiB;
  return Array.from({ length: count }, () => {
    const [node] = [...left.entries()].sort((a, b) => b[1] - a[1])[0];
    left.set(node, left.get(node)! - need);
    return node;
  });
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
export async function endedLabs(): Promise<(Expirable & { pool: string })[]> {
  return (
    await query(
      `SELECT l.id, l.pool, l.status, l.ends_at, j.kind AS job_kind, j.status AS job_status, j.created_at AS job_created_at
       FROM labs l LEFT JOIN jobs j ON j.id = l.job_id WHERE l.ends_at <= NOW() ORDER BY l.id`,
    )
  ).rows;
}

export async function setEndDate(ids: number[], endsAt: Date | null): Promise<void> {
  await query('UPDATE labs SET ends_at = $2 WHERE id = ANY($1::int[])', [ids, endsAt]);
}

/* ── Database ─────────────────────────────────────────────────────────── */

export async function listLabs(): Promise<(Lab & { slug: string; blueprint_name: string; spec: BlueprintSpec; latest_version: number; job_status: string | null })[]> {
  return (
    await query(
      `SELECT l.*, b.slug, b.name AS blueprint_name, b.spec, b.version AS latest_version, j.status AS job_status
       FROM labs l JOIN blueprints b ON b.id = l.blueprint_id LEFT JOIN jobs j ON j.id = l.job_id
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

async function loadLabs(ids: number[]): Promise<LabRow[]> {
  return (
    await query(
      `SELECT l.*, b.slug, b.spec, b.version FROM labs l JOIN blueprints b ON b.id = l.blueprint_id
       WHERE l.id = ANY($1::int[]) ORDER BY l.id`,
      [ids],
    )
  ).rows;
}

/** Memory already promised to labs on each node (bytes), for placement. */
export async function plannedMemory(): Promise<Map<string, number>> {
  const rows: { node: string; spec: BlueprintSpec }[] = (await query('SELECT l.node, b.spec FROM labs l JOIN blueprints b ON b.id = l.blueprint_id')).rows;
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.node, (m.get(r.node) ?? 0) + labMemoryMiB(r.spec) * MiB);
  return m;
}

/** Reserve lab rows (pool, VNet and sequential per-student subnet) for users who don't have this blueprint yet. */
export async function insertLabs(
  blueprint: { id: number; slug: string; version: number; spec: BlueprintSpec },
  assignments: { userid: string; node: string }[],
  endsAt: Date | null = null,
) {
  const client = await getClient();
  const ids: number[] = [];
  const skipped: string[] = [];
  const perStudent = blueprint.spec.network.addressing === 'per_student';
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
        `INSERT INTO labs (id, vnet, subnet_index, username, blueprint_id, blueprint_version, pool, node, ends_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING RETURNING id`,
        [n, vnetId(n), subnetIndex, a.userid, blueprint.id, blueprint.version, poolName(a.userid, blueprint.slug), a.node, endsAt],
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
  if (!t) throw new Error(`Template ${m.template} doesn't exist (or isn't a template any more).`);
  if (t.node !== lab.node) throw new Error(`Template ${t.vmid} is on ${t.node}, but this lab lives on ${lab.node}.`);
  const newid = String((await api.get('cluster/nextid')).data.data);
  const full = lab.spec.clone === 'full' || !t.linkedClone ? '1' : '0';
  const name: Record<string, string> = t.type === 'qemu' ? { name: m.name } : { hostname: m.name };
  await waitTask(api, (await api.post(`nodes/${t.node}/${t.type}/${t.vmid}/clone`, form({ newid, pool: lab.pool, full, ...name }))).data.data);
  // Tag straight away: destroy only ever deletes tagged guests.
  await api.put(`nodes/${t.node}/${t.type}/${newid}/config`, form({ tags: `${LAB_TAG};${lab.slug}` }));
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

async function removeMachines(api: Pve, lab: Lab) {
  const guests = await guestsIn(api, lab.pool);
  const foreign = guests.filter((g) => !tagged(g));
  if (foreign.length)
    throw new Error(`${foreign.map((g) => `${g.name} (${g.vmid})`).join(', ')} in pool ${lab.pool} wasn't created by Exam Lab, so nothing was deleted. Move it out of the pool in Proxmox, then retry.`);
  for (const g of guests) {
    if (g.status === 'running') await waitTask(api, (await api.post(`${guestPath(g)}/status/stop`)).data.data);
    await waitTask(api, (await api.delete(guestPath(g), { params: { purge: 1, 'destroy-unreferenced-disks': 1 } })).data.data);
  }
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

/* ── Jobs ─────────────────────────────────────────────────────────────── */

const labIds = (ctx: JobContext) => (ctx.job.payload.labIds as number[]) ?? [];

/** Provision (or, with `fresh`, wipe and re-provision) labs. One bad lab doesn't stop the others. */
async function provision(ctx: JobContext, fresh: boolean) {
  const labs = await loadLabs(labIds(ctx));
  await query(`UPDATE labs SET status = 'provisioning', job_id = $2 WHERE id = ANY($1::int[])`, [labs.map((l) => l.id), ctx.job.id]);
  const { templates } = await inventory(await ctx.api());
  const byId = new Map(templates.map((t) => [t.vmid, t]));
  const tplConfigs = new Map<number, Promise<Config>>();
  const templateConfig = async (t: TemplateInfo) => {
    if (!tplConfigs.has(t.vmid)) tplConfigs.set(t.vmid, ctx.api().then(async (api) => (await api.get(`nodes/${t.node}/${t.type}/${t.vmid}/config`)).data.data));
    return tplConfigs.get(t.vmid)!;
  };

  for (const lab of labs) {
    await ctx.step(`${lab.pool}: create pool`, async () => ensurePool(await ctx.api(), lab));
    await ctx.step(`${lab.pool}: create network ${lab.vnet}`, async () => ensureVnet(await ctx.api(), lab));
  }
  await ctx.step('Apply network changes', async () => applySdn(await ctx.api()));

  let failed = 0;
  for (const lab of labs) {
    try {
      if (fresh) await ctx.step(`${lab.pool}: remove old machines`, async () => removeMachines(await ctx.api(), lab));
      // ponytail: one clone at a time; linked clones take seconds. Parallelise per node if full clones get slow.
      for (const m of lab.spec.machines) {
        const t = byId.get(m.template);
        await ctx.step(`${lab.pool}: clone ${m.name}`, async () => ensureClone(await ctx.api(), lab, m, t));
        await ctx.step(`${lab.pool}: configure ${m.name}`, async () => configure(await ctx.api(), lab, m, t, templateConfig));
        await ctx.step(`${lab.pool}: snapshot ${m.name}`, async () => snapshot(await ctx.api(), lab, m));
      }
      await ctx.step(`${lab.pool}: give ${lab.username} access`, async () => {
        const api = await ctx.api();
        await fixRole(api); // fresh hosts have no student role yet; creates or corrects it
        await api.put('access/acl', acl(lab));
      });
      await query(`UPDATE labs SET status = 'ready', blueprint_version = $2 WHERE id = $1`, [lab.id, lab.version]);
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      failed++;
      await query(`UPDATE labs SET status = 'failed' WHERE id = $1`, [lab.id]);
    }
  }
  if (failed) throw new Error(`${failed} of ${labs.length} labs failed. Fix the cause shown on the failed step, then press Retry.`);
}

defineJob('provision', (ctx) => provision(ctx, false));
defineJob('reprovision', (ctx) => provision(ctx, true));

/** Reverse of provision. The student's Proxmox account stays. */
defineJob('destroy', async (ctx) => {
  const labs = await loadLabs(labIds(ctx));
  await query(`UPDATE labs SET status = 'destroying', job_id = $2 WHERE id = ANY($1::int[])`, [labs.map((l) => l.id), ctx.job.id]);
  const removed: number[] = [];
  for (const lab of labs) {
    try {
      await ctx.step(`${lab.pool}: revoke ${lab.username}’s access`, async () => {
        await (await ctx.api()).put('access/acl', acl(lab, true));
      });
      await ctx.step(`${lab.pool}: delete machines`, async () => removeMachines(await ctx.api(), lab));
      await ctx.step(`${lab.pool}: delete pool`, async () => removePool(await ctx.api(), lab));
      await ctx.step(`${lab.pool}: delete network ${lab.vnet}`, async () => removeVnet(await ctx.api(), lab));
      removed.push(lab.id);
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      await query(`UPDATE labs SET status = 'failed' WHERE id = $1`, [lab.id]);
    }
  }
  // Not a named step: after a retry there may be new deletions to apply, and it's a no-op when nothing is pending.
  await applySdn(await ctx.api());
  await query('DELETE FROM labs WHERE id = ANY($1::int[])', [removed]);
  if (removed.length < labs.length) throw new Error(`${labs.length - removed.length} of ${labs.length} labs couldn’t be removed. Fix the cause shown on the failed step, then press Retry.`);
});

/** Point labs at the job now responsible for them, so the busy check sees it before the job starts. */
export async function claimLabs(ids: number[], jobId: string): Promise<void> {
  await query('UPDATE labs SET job_id = $2 WHERE id = ANY($1::int[])', [ids, jobId]);
}

export async function labCount(userid: string): Promise<number> {
  return Number((await query('SELECT count(*) AS n FROM labs WHERE username = $1', [userid])).rows[0].n);
}

/* ── Idle labs ────────────────────────────────────────────────────────── */

/**
 * When each lab's machines were last started, from Proxmox's own task log (students power machines
 * straight through the Proxmox API, so the app never sees those starts). Newest start across the
 * lab's machines, in ms; null = never started (or the start has rotated out of the task log).
 * Class-wide Start by an admin counts as a start too.
 */
// ponytail: one tasks call per machine, 10 at a time. Fine for a few hundred machines; batch with nodes/{node}/tasks?since= if it gets slow.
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

/** What each class action does to one machine. Each is a no-op when the machine is already there, so re-running is safe. */
export const CLASS_ACTIONS: Record<'start' | 'stop' | 'rebuild', (api: Pve, g: Guest) => Promise<void>> = {
  start: async (api, g) => {
    if (g.status === 'stopped') await task(api, g, 'status/start');
  },
  // A hard stop: the lab is rebuilt before it matters, and a guest ignoring ACPI would stall the whole class.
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

/** Run `fn` on every machine of a lab at once; the error names each machine that failed. */
async function eachGuest(api: Pve, pool: string, fn: (g: Guest) => Promise<void>) {
  const guests = await guestsIn(api, pool);
  const results = await Promise.allSettled(guests.map(fn));
  const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`${guests[i].name}: ${pveError(r.reason)}`] : []));
  if (failed.length) throw new Error(failed.join('; '));
}

// ponytail: labs one after another, a lab's machines in parallel; ~30 labs take a few minutes. Batch labs if classes grow.
for (const [kind, fn] of Object.entries(CLASS_ACTIONS)) {
  defineJob(kind, async (ctx) => {
    const labs = await loadLabs(labIds(ctx));
    let failed = 0;
    for (const lab of labs) {
      try {
        await ctx.step(`${lab.pool}: ${kind}`, async () => {
          const api = await ctx.api();
          await eachGuest(api, lab.pool, (g) => fn(api, g));
        });
      } catch (e) {
        if (e instanceof Cancelled) throw e;
        failed++;
      }
    }
    if (failed) throw new Error(`${failed} of ${labs.length} labs failed. Fix the cause shown on the failed step, then press Retry.`);
  });
}
