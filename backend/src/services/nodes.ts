import { AxiosError } from 'axios';
import { getClient, query } from '../database/index.js';
import { decryptJson, decryptSecret, encryptJson, encryptSecret } from '../utils/crypto.js';
import { logger } from '../utils/logger.js';
import {
  asAdminOn,
  asTokenFor,
  HOST_RE,
  pveClient,
  pveError,
  TOKEN_RE,
  waitTask,
  type AdminSession,
  type Pve,
} from './proxmox.js';
import { LAB_ZONE } from './readiness.js';
import { saveSettings, setInMemoryPrimary, settings } from './settings.js';

export type NodeSchedState = 'online' | 'draining' | 'maintenance';
export type NodePowerState = 'online' | 'waking' | 'shutting_down' | 'offline' | 'error';
export type PowerDriver = 'none' | 'wol' | 'redfish' | 'ipmi' | 'webhook';

export interface WolPowerConfig {
  mac: string; // AA:BB:CC:DD:EE:FF
  broadcastIp?: string; // default 255.255.255.255
  port?: number; // default 9
  relayViaPrimary?: boolean; // optional webhook/relay hint
}

export interface RedfishPowerConfig {
  bmcUrl: string; // https://192.168.1.50 or full Reset action path
  username: string;
  password: string;
  systemId?: string; // default "1" or auto-discovered
}

export interface IpmiPowerConfig {
  host: string;
  port?: number; // default 623
  username: string;
  password: string;
}

export interface WebhookPowerConfig {
  wakeUrl: string;
  method?: 'POST' | 'GET' | 'PUT';
  headers?: Record<string, string>;
  body?: string;
}

export type PowerConfig = WolPowerConfig | RedfishPowerConfig | IpmiPowerConfig | WebhookPowerConfig;

export interface ProxmoxNode {
  id: number;
  slug: string;
  name: string;
  host: string;
  port: number;
  pve_node: string;
  api_token_enc: string | null;
  token_id: string | null;
  is_primary: boolean;
  priority: number;
  sched_state: NodeSchedState;
  power_state: NodePowerState;
  max_ram_ratio: number;
  power_driver: PowerDriver;
  power_config_enc: string | null;
  cached_maxmem: number;
  cached_mem: number;
  cached_maxcpu: number;
  cached_cpu: number;
  foreign_guests: number;
  last_error: string | null;
  last_seen_at: string | null;
  last_boot_at: string | null;
  wake_sent_at: string | null;
  idle_since: string | null;
  monthly_cost_inr?: number;
  watts?: number;
  kwh_rate_inr?: number;
  created_at: string;
}

export interface PublicProxmoxNode {
  id: number;
  slug: string;
  name: string;
  host: string;
  port: number;
  pve_node: string;
  token_id: string | null;
  has_token: boolean;
  is_primary: boolean;
  priority: number;
  sched_state: NodeSchedState;
  power_state: NodePowerState;
  max_ram_ratio: number;
  power_driver: PowerDriver;
  power_summary: Record<string, unknown> | null;
  cached_maxmem: number;
  cached_mem: number;
  cached_maxcpu: number;
  cached_cpu: number;
  foreign_guests: number;
  last_error: string | null;
  last_seen_at: string | null;
  last_boot_at: string | null;
  wake_sent_at: string | null;
  idle_since: string | null;
  monthly_cost_inr: number;
  watts: number;
  kwh_rate_inr: number;
}

export const NODE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const MAC_RE = /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/;
export const CONTROLLER_ROLE = 'ExamLabController';

/**
 * Least-privilege controller role for unattended on-demand lab cloning, SDN VNet isolation,
 * student VNC/xterm console proxying, idle lab reclamation, and graceful host shutdown.
 */
export const CONTROLLER_PRIVS = [
  'VM.Allocate',
  'VM.Audit',
  'VM.Clone',
  'VM.Config.CDROM',
  'VM.Config.CPU',
  'VM.Config.Cloudinit',
  'VM.Config.Disk',
  'VM.Config.HWType',
  'VM.Config.Memory',
  'VM.Config.Network',
  'VM.Config.Options',
  'VM.Console',
  'VM.PowerMgmt',
  'VM.Snapshot',
  'VM.Snapshot.Rollback',
  'Pool.Allocate',
  'Pool.Audit',
  'SDN.Allocate',
  'SDN.Audit',
  'SDN.Use',
  'Datastore.AllocateSpace',
  'Datastore.AllocateTemplate',
  'Datastore.Audit',
  'Sys.Audit',
  'Sys.PowerMgmt',
] as const;

export const CONTROLLER_SHELL = `pveum role add ${CONTROLLER_ROLE} --privs "${CONTROLLER_PRIVS.join(' ')}"
pveum user add examlab@pve --comment "Exam Lab multi-node controller"
pveum acl modify / --users examlab@pve --roles ${CONTROLLER_ROLE} --propagate 1
pveum user token add examlab@pve controller --privsep 0`;

/* ── Pure validation & formatting helpers (unit-tested) ───────────────── */

export function slugifyNodeName(input: string): string {
  const s = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return NODE_SLUG_RE.test(s) ? s : 'node-1';
}

export function normalizeMac(mac: string): string {
  return mac.trim().replace(/-/g, ':').toUpperCase();
}

export function validatePowerConfig(
  driver: PowerDriver,
  raw: Record<string, any> | null | undefined,
  existing?: PowerConfig | null,
): { config: PowerConfig | null; error?: string } {
  if (driver === 'none') return { config: null };
  const r = raw ?? {};

  if (driver === 'wol') {
    const mac = String(r.mac ?? (existing as WolPowerConfig | null)?.mac ?? '').trim();
    if (!MAC_RE.test(mac)) return { config: null, error: 'Wake-on-LAN needs a MAC address like AA:BB:CC:DD:EE:FF.' };
    const broadcastIp = String(r.broadcastIp ?? (existing as WolPowerConfig | null)?.broadcastIp ?? '255.255.255.255').trim() || '255.255.255.255';
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(broadcastIp)) return { config: null, error: 'Broadcast IP must be a valid IPv4 address (for example 192.168.1.255).' };
    const port = r.port !== undefined && r.port !== '' ? Number(r.port) : ((existing as WolPowerConfig | null)?.port ?? 9);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { config: null, error: 'Wake-on-LAN UDP port must be 1–65535 (usually 9 or 7).' };
    return { config: { mac: normalizeMac(mac), broadcastIp, port, relayViaPrimary: Boolean(r.relayViaPrimary) } };
  }

  if (driver === 'redfish') {
    const prev = existing as RedfishPowerConfig | null;
    const bmcUrl = String(r.bmcUrl ?? prev?.bmcUrl ?? '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^\s/]+/.test(bmcUrl)) return { config: null, error: 'Redfish BMC URL must start with https:// or http:// (for example https://192.168.1.50).' };
    const username = String(r.username ?? prev?.username ?? '').trim();
    const password = String(r.password || prev?.password || '');
    if (!username || !password) return { config: null, error: 'Redfish needs a BMC username and password.' };
    const systemId = String(r.systemId ?? prev?.systemId ?? '').trim() || undefined;
    return { config: { bmcUrl, username, password, ...(systemId && { systemId }) } };
  }

  if (driver === 'ipmi') {
    const prev = existing as IpmiPowerConfig | null;
    const host = String(r.host ?? prev?.host ?? '').trim();
    if (!HOST_RE.test(host)) return { config: null, error: 'IPMI needs a valid BMC hostname or IPv4 address.' };
    const port = r.port !== undefined && r.port !== '' ? Number(r.port) : (prev?.port ?? 623);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { config: null, error: 'IPMI port must be 1–65535 (default 623).' };
    const username = String(r.username ?? prev?.username ?? '').trim();
    const password = String(r.password || prev?.password || '');
    if (!username || !password) return { config: null, error: 'IPMI needs a BMC username and password.' };
    return { config: { host, port, username, password } };
  }

  if (driver === 'webhook') {
    const prev = existing as WebhookPowerConfig | null;
    const wakeUrl = String(r.wakeUrl ?? prev?.wakeUrl ?? '').trim();
    if (!/^https?:\/\/[^\s/]+/.test(wakeUrl)) return { config: null, error: 'Webhook wake URL must start with https:// or http://.' };
    const methodRaw = String(r.method ?? prev?.method ?? 'POST').toUpperCase();
    const method = methodRaw === 'GET' || methodRaw === 'PUT' ? methodRaw : 'POST';
    let headers: Record<string, string> | undefined = prev?.headers;
    if (r.headers !== undefined) {
      if (typeof r.headers === 'object' && r.headers !== null && !Array.isArray(r.headers)) {
        headers = Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [String(k).trim(), String(v)]).filter(([k]) => Boolean(k)));
      } else if (typeof r.headers === 'string' && r.headers.trim()) {
        try {
          const parsed = JSON.parse(r.headers);
          if (typeof parsed !== 'object' || !parsed || Array.isArray(parsed)) throw new Error('not object');
          headers = Object.fromEntries(Object.entries(parsed).map(([k, v]) => [String(k).trim(), String(v)]));
        } catch {
          return { config: null, error: 'Webhook headers must be valid JSON (for example {"Authorization":"Bearer ..."}).' };
        }
      } else {
        headers = undefined;
      }
    }
    const body = r.body !== undefined ? String(r.body) : prev?.body;
    return { config: { wakeUrl, method, ...(headers && Object.keys(headers).length ? { headers } : {}), ...(body ? { body } : {}) } };
  }

  return { config: null, error: `Unknown power driver: ${driver}` };
}

/** Safe summary for UI responses: masks passwords and authorization header secrets. */
export function summarizePowerConfig(driver: PowerDriver, cfg: PowerConfig | null): Record<string, unknown> | null {
  if (!cfg || driver === 'none') return null;
  if (driver === 'wol') {
    const c = cfg as WolPowerConfig;
    return { mac: c.mac, broadcastIp: c.broadcastIp ?? '255.255.255.255', port: c.port ?? 9, relayViaPrimary: Boolean(c.relayViaPrimary) };
  }
  if (driver === 'redfish') {
    const c = cfg as RedfishPowerConfig;
    return { bmcUrl: c.bmcUrl, username: c.username, hasPassword: Boolean(c.password), systemId: c.systemId ?? '' };
  }
  if (driver === 'ipmi') {
    const c = cfg as IpmiPowerConfig;
    return { host: c.host, port: c.port ?? 623, username: c.username, hasPassword: Boolean(c.password) };
  }
  if (driver === 'webhook') {
    const c = cfg as WebhookPowerConfig;
    return {
      wakeUrl: c.wakeUrl,
      method: c.method ?? 'POST',
      headerKeys: c.headers ? Object.keys(c.headers) : [],
      hasBody: Boolean(c.body),
    };
  }
  return null;
}

function hydrateRow(r: any): ProxmoxNode {
  return {
    ...r,
    id: Number(r.id),
    port: Number(r.port),
    priority: Number(r.priority),
    max_ram_ratio: Number(r.max_ram_ratio),
    cached_maxmem: Number(r.cached_maxmem ?? 0),
    cached_mem: Number(r.cached_mem ?? 0),
    cached_maxcpu: Number(r.cached_maxcpu ?? 0),
    cached_cpu: Number(r.cached_cpu ?? 0),
    foreign_guests: Number(r.foreign_guests ?? 0),
    monthly_cost_inr: Number(r.monthly_cost_inr ?? 0),
    watts: Number(r.watts ?? 0),
    kwh_rate_inr: Number(r.kwh_rate_inr ?? 8.5),
    is_primary: Boolean(r.is_primary),
  };
}

export function toPublicNode(n: ProxmoxNode): PublicProxmoxNode {
  let cfg: PowerConfig | null = null;
  try {
    cfg = decryptJson<PowerConfig>(n.power_config_enc);
  } catch {
    cfg = null;
  }
  return {
    id: n.id,
    slug: n.slug,
    name: n.name,
    host: n.host,
    port: n.port,
    pve_node: n.pve_node,
    token_id: n.token_id,
    has_token: Boolean(n.api_token_enc),
    is_primary: n.is_primary,
    priority: n.priority,
    sched_state: n.sched_state,
    power_state: n.power_state,
    max_ram_ratio: n.max_ram_ratio,
    power_driver: n.power_driver,
    power_summary: summarizePowerConfig(n.power_driver, cfg),
    cached_maxmem: n.cached_maxmem,
    cached_mem: n.cached_mem,
    cached_maxcpu: n.cached_maxcpu,
    cached_cpu: n.cached_cpu,
    foreign_guests: n.foreign_guests,
    last_error: n.last_error,
    last_seen_at: n.last_seen_at,
    last_boot_at: n.last_boot_at,
    wake_sent_at: n.wake_sent_at,
    idle_since: n.idle_since,
    monthly_cost_inr: Number(n.monthly_cost_inr ?? 0),
    watts: Number(n.watts ?? 0),
    kwh_rate_inr: Number(n.kwh_rate_inr ?? 8.5),
  };
}

/* ── Live Proxmox Node Verification & Probing ─────────────────────────── */

export interface NodeProbeResult {
  version: string;
  pveNode: string;
  status: string;
  maxmem: number;
  mem: number;
  maxcpu: number;
  cpu: number;
  foreignRunning: number;
  examLabRunning: number;
  missingPrivs: string[];
  hasSdnZone: boolean;
}

const isExamLabTagged = (tags: unknown) =>
  String(tags ?? '')
    .split(/[;,\s]+/)
    .some((t) => t === 'examlab' || t === 'examlab-placeholder');

export async function verifyAndProbeHost(
  host: string,
  port: number,
  token: string,
  opts: { preferredPveNode?: string; requireFullController?: boolean } = {},
): Promise<NodeProbeResult> {
  const api = asTokenFor(host, port, token, 12000);
  let version: string;
  try {
    version = String((await api.get('version')).data.data.version ?? 'unknown');
  } catch (err) {
    const e = err as AxiosError;
    if (!e.response) throw new Error(`Can’t reach a Proxmox server at ${host}:${port}.`);
    throw new Error(`Proxmox at ${host}:${port} rejected that API token. Check the token ID (user@realm!name) and secret.`);
  }

  let perms: Record<string, unknown> = {};
  try {
    perms = (await api.get('access/permissions', { params: { path: '/' } })).data?.data?.['/'] ?? {};
  } catch {
    /* handled by missingPrivs below */
  }
  const required = opts.requireFullController !== false
    ? CONTROLLER_PRIVS
    : (['VM.Audit', 'VM.PowerMgmt'] as const);
  const missingPrivs = required.filter((p) => !(p in perms));
  if (opts.requireFullController !== false && missingPrivs.length) {
    throw new Error(
      `Token signs in on ${host}:${port} but is missing privileges on /: ${missingPrivs.slice(0, 6).join(', ')}${missingPrivs.length > 6 ? '…' : ''}. ` +
        `Run the ${CONTROLLER_ROLE} setup commands on that Proxmox node (with --privsep 0).`,
    );
  }

  const resources: Record<string, any>[] = (await api.get('cluster/resources')).data.data ?? [];
  const nodeRows = resources.filter((r) => r.type === 'node');
  const chosen =
    (opts.preferredPveNode && nodeRows.find((n) => n.node === opts.preferredPveNode)) ||
    nodeRows.find((n) => n.status === 'online') ||
    nodeRows[0];
  if (!chosen?.node) throw new Error(`No Proxmox node found on ${host}:${port}.`);

  const pveNode = String(chosen.node);
  const guestsOnNode = resources.filter((r) => (r.type === 'qemu' || r.type === 'lxc') && !r.template && r.node === pveNode);
  const runningGuests = guestsOnNode.filter((g) => g.status === 'running' || g.status === 'paused');
  const examLabRunning = runningGuests.filter((g) => isExamLabTagged(g.tags)).length;
  const foreignRunning = runningGuests.length - examLabRunning;

  let hasSdnZone = false;
  try {
    const zones: { zone: string; state?: string }[] = (await api.get('cluster/sdn/zones', { params: { pending: 1 } })).data.data ?? [];
    hasSdnZone = zones.some((z) => z.zone === LAB_ZONE && !z.state);
  } catch {
    hasSdnZone = false;
  }

  return {
    version,
    pveNode,
    status: String(chosen.status ?? 'online'),
    maxmem: Number(chosen.maxmem ?? 0),
    mem: Number(chosen.mem ?? 0),
    maxcpu: Number(chosen.maxcpu ?? 0),
    cpu: Number(chosen.cpu ?? 0),
    foreignRunning,
    examLabRunning,
    missingPrivs: CONTROLLER_PRIVS.filter((p) => !(p in perms)),
    hasSdnZone,
  };
}

/** Ensure the `examlab` Simple SDN zone exists and is applied on a standalone node. */
export async function ensureNodeSdnZone(api: Pve): Promise<boolean> {
  const zones: { zone: string; state?: string }[] = (await api.get('cluster/sdn/zones', { params: { pending: 1 } })).data.data ?? [];
  const existing = zones.find((z) => z.zone === LAB_ZONE);
  if (existing && !existing.state) return false;
  if (!existing) await api.post('cluster/sdn/zones', new URLSearchParams({ zone: LAB_ZONE, type: 'simple' }));
  const upid: string = (await api.put('cluster/sdn')).data.data;
  if (upid) await waitTask(api, upid, 5 * 60_000);
  return true;
}

/* ── Clients for a ProxmoxNode ────────────────────────────────────────── */

export function nodeDecryptedToken(node: Pick<ProxmoxNode, 'api_token_enc' | 'is_primary'>): string {
  const tok = decryptSecret(node.api_token_enc);
  if (tok) return tok;
  if (node.is_primary && settings().apiToken) return settings().apiToken;
  return '';
}

export function nodePowerConfig(node: Pick<ProxmoxNode, 'power_config_enc'>): PowerConfig | null {
  return decryptJson<PowerConfig>(node.power_config_enc);
}

/** Build an API-token-authenticated Proxmox client for a registered node. */
export function asNodeToken(node: Pick<ProxmoxNode, 'name' | 'host' | 'port' | 'api_token_enc' | 'is_primary'>, timeout = 15000): Pve {
  const token = nodeDecryptedToken(node);
  if (!token) {
    throw new Error(`Node “${node.name}” (${node.host}) has no controller API token configured. Add one under Admin → Nodes.`);
  }
  return asTokenFor(node.host, node.port, token, timeout);
}

/**
 * Check whether an API client holds the core controller privileges (`Pool.Audit`, `VM.Allocate`,
 * `VM.Clone`, `SDN.Allocate`) on `/`, distinguishing `ExamLabController` from a narrow `/vms`-only
 * auto-stop token (`autostop@pve!scheduler`).
 */
export async function hasControllerPrivs(api: Pve): Promise<boolean> {
  try {
    const perms: Record<string, unknown> = (await api.get('access/permissions', { params: { path: '/' } })).data?.data?.['/'] ?? {};
    return ['Pool.Audit', 'VM.Allocate', 'VM.Clone', 'SDN.Allocate'].every((p) => p in perms);
  } catch {
    return false;
  }
}

/**
 * Use the node's controller API token if configured; on the Primary node, fall back to the
 * calling admin's browser session so first-run setup works even before a token is added.
 */
export function asNodeClient(
  node: Pick<ProxmoxNode, 'name' | 'host' | 'port' | 'api_token_enc' | 'is_primary'>,
  adminFallback?: Pick<AdminSession, 'ticket' | 'csrf'>,
  timeout = 15000,
): Pve {
  const token = nodeDecryptedToken(node);
  if (token) return asTokenFor(node.host, node.port, token, timeout);
  if (node.is_primary && adminFallback?.ticket) return asAdminOn(node.host, node.port, adminFallback);
  throw new Error(`Node “${node.name}” (${node.host}) needs an ExamLabController API token.`);
}

/* ── Database CRUD & Boot Migration ───────────────────────────────────── */

export async function listNodes(): Promise<ProxmoxNode[]> {
  const r = await query('SELECT * FROM proxmox_nodes ORDER BY is_primary DESC, priority ASC, id ASC');
  return r.rows.map(hydrateRow);
}

export async function getNode(id: number): Promise<ProxmoxNode | null> {
  const r = await query('SELECT * FROM proxmox_nodes WHERE id = $1', [id]);
  return r.rows[0] ? hydrateRow(r.rows[0]) : null;
}

export async function getNodeBySlug(slug: string): Promise<ProxmoxNode | null> {
  const r = await query('SELECT * FROM proxmox_nodes WHERE slug = $1', [slug]);
  return r.rows[0] ? hydrateRow(r.rows[0]) : null;
}

export async function getPrimaryNode(): Promise<ProxmoxNode | null> {
  const r = await query('SELECT * FROM proxmox_nodes WHERE is_primary = TRUE LIMIT 1');
  return r.rows[0] ? hydrateRow(r.rows[0]) : null;
}

/**
 * Keep legacy single-host `app_settings` and `proxmox_nodes` aligned on startup and host changes:
 * - If `proxmox_nodes` is empty and `settings().host` is set, seed `primary` automatically.
 * - Backfill `labs.node_id` and `autostop_schedules.node_id` where missing.
 * - Ensure `settings().host` / `port` reflect the primary node in memory.
 */
export async function syncPrimaryNode(): Promise<void> {
  const s = settings();
  let primary = await getPrimaryNode();

  if (!primary && s.host) {
    let pveNode = 'pve';
    let maxmem = 0;
    let mem = 0;
    let maxcpu = 0;
    let cpu = 0;
    if (s.apiToken) {
      try {
        const probe = await verifyAndProbeHost(s.host, s.port, s.apiToken, { requireFullController: false });
        pveNode = probe.pveNode;
        maxmem = probe.maxmem;
        mem = probe.mem;
        maxcpu = probe.maxcpu;
        cpu = probe.cpu;
      } catch (e) {
        logger.warn(`Primary node initial probe skipped (${pveError(e)}); using default pve_node='pve' until next check`);
      }
    } else {
      // Check existing labs table for any known pve_node name
      const known = await query(`SELECT node FROM labs WHERE node IS NOT NULL AND node <> '' LIMIT 1`);
      if (known.rows[0]?.node) pveNode = String(known.rows[0].node);
    }

    const tokenEnc = s.apiToken ? encryptSecret(s.apiToken) : null;
    const tokenId = s.apiToken ? s.apiToken.split('=')[0] : null;
    const inserted = await query(
      `INSERT INTO proxmox_nodes
         (slug, name, host, port, pve_node, api_token_enc, token_id, is_primary, priority, sched_state, power_state,
          cached_maxmem, cached_mem, cached_maxcpu, cached_cpu, last_seen_at)
       VALUES ('primary', 'Primary Proxmox', $1, $2, $3, $4, $5, TRUE, 10, 'online', 'online', $6, $7, $8, $9, $10)
       ON CONFLICT (host, port) DO UPDATE SET is_primary = TRUE
       RETURNING *`,
      [s.host, s.port, pveNode, tokenEnc, tokenId, maxmem, mem, maxcpu, cpu, maxmem ? new Date() : null],
    );
    primary = hydrateRow(inserted.rows[0]);
    logger.info(`Seeded primary Proxmox node (${primary.host}:${primary.port}, pve_node=${primary.pve_node}) into proxmox_nodes`);
  }

  if (primary) {
    const dec = decryptSecret(primary.api_token_enc);
    setInMemoryPrimary({
      host: primary.host,
      port: primary.port,
      ...(dec ? { apiToken: dec } : {}),
    });
    // Backfill legacy labs and schedules that predate node_id
    await query(`UPDATE labs SET node_id = $1 WHERE node_id IS NULL AND status <> 'assigned' AND status <> 'waiting_for_node'`, [primary.id]);
    await query(`UPDATE autostop_schedules SET node_id = $1, node_slug = $2 WHERE node_id IS NULL`, [primary.id, primary.slug]);
  }
}

/** Update or insert the Primary Node when an admin changes host/port or token on the legacy Settings page. */
export async function upsertPrimaryFromSettings(opts: { host?: string; port?: number; apiToken?: string; pveNode?: string }): Promise<void> {
  const s = settings();
  const host = opts.host ?? s.host;
  const port = opts.port ?? s.port;
  if (!host) return;
  const token = opts.apiToken !== undefined ? opts.apiToken : s.apiToken;
  const tokenEnc = token ? encryptSecret(token) : null;
  const tokenId = token ? token.split('=')[0] : null;

  let pveNode = opts.pveNode ?? '';
  if (!pveNode && token) {
    try {
      pveNode = (await verifyAndProbeHost(host, port, token, { requireFullController: false })).pveNode;
    } catch {
      /* fallback below */
    }
  }

  const existing = await getPrimaryNode();
  if (existing) {
    await query(
      `UPDATE proxmox_nodes
       SET host = $2, port = $3, pve_node = COALESCE(NULLIF($4, ''), pve_node),
           api_token_enc = $5, token_id = $6, updated_at = NOW()
       WHERE id = $1`,
      [existing.id, host, port, pveNode, tokenEnc, tokenId],
    ).catch(async () => {
      // proxmox_nodes has no updated_at column; run exact update
      await query(
        `UPDATE proxmox_nodes
         SET host = $2, port = $3, pve_node = COALESCE(NULLIF($4, ''), pve_node),
             api_token_enc = $5, token_id = $6
         WHERE id = $1`,
        [existing.id, host, port, pveNode, tokenEnc, tokenId],
      );
    });
  } else {
    await syncPrimaryNode();
  }
}

export interface CreateNodeInput {
  slug?: string;
  name: string;
  host: string;
  port?: number;
  apiToken: string;
  priority?: number;
  maxRamRatio?: number;
  isPrimary?: boolean;
  powerDriver?: PowerDriver;
  powerConfig?: Record<string, any> | null;
  autoSetupSdn?: boolean;
}

export async function createNode(input: CreateNodeInput): Promise<ProxmoxNode> {
  const name = String(input.name ?? '').trim();
  if (!name || name.length > 64) throw new Error('Give the node a display name (1–64 characters).');
  const slug = input.slug ? String(input.slug).trim().toLowerCase() : slugifyNodeName(name);
  if (!NODE_SLUG_RE.test(slug)) {
    throw new Error('Node ID must be 1–32 lowercase letters, digits or hyphens, starting with a letter or digit.');
  }
  const host = String(input.host ?? '').trim();
  const port = Number(input.port ?? 8006);
  if (!HOST_RE.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Enter a valid hostname or IPv4 address and a port between 1 and 65535.');
  }
  const token = String(input.apiToken ?? '').trim();
  if (!TOKEN_RE.test(token)) {
    throw new Error('API tokens look like examlab@pve!controller=secret-uuid.');
  }
  const priority = input.priority !== undefined ? Number(input.priority) : (input.isPrimary ? 10 : 100);
  if (!Number.isInteger(priority) || priority < 1 || priority > 10000) {
    throw new Error('Priority must be a whole number between 1 and 10000 (lower fills first).');
  }
  const maxRamRatio = input.maxRamRatio !== undefined ? Number(input.maxRamRatio) : 0.85;
  if (!Number.isFinite(maxRamRatio) || maxRamRatio < 0.3 || maxRamRatio > 0.98) {
    throw new Error('Max RAM limit must be between 30% (0.30) and 98% (0.98).');
  }
  const driver: PowerDriver = input.powerDriver ?? 'none';
  const pwr = validatePowerConfig(driver, input.powerConfig);
  if (pwr.error) throw new Error(pwr.error);

  const probe = await verifyAndProbeHost(host, port, token, { requireFullController: true });
  if (input.autoSetupSdn !== false && !probe.hasSdnZone) {
    try {
      await ensureNodeSdnZone(asTokenFor(host, port, token, 30000));
    } catch (e) {
      logger.warn(`Auto SDN zone setup on ${host}:${port} skipped: ${pveError(e)}`);
    }
  }

  const existingNodes = await listNodes();
  const makePrimary = Boolean(input.isPrimary) || existingNodes.length === 0;

  const client = await getClient();
  let created: ProxmoxNode;
  try {
    await client.query('BEGIN');
    if (makePrimary) {
      await client.query('UPDATE proxmox_nodes SET is_primary = FALSE WHERE is_primary = TRUE');
    }
    const r = await client.query(
      `INSERT INTO proxmox_nodes
         (slug, name, host, port, pve_node, api_token_enc, token_id, is_primary, priority,
          sched_state, power_state, max_ram_ratio, power_driver, power_config_enc,
          cached_maxmem, cached_mem, cached_maxcpu, cached_cpu, foreign_guests, last_seen_at, last_boot_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'online', 'online', $10, $11, $12,
               $13, $14, $15, $16, $17, NOW(), NOW())
       RETURNING *`,
      [
        slug,
        name,
        host,
        port,
        probe.pveNode,
        encryptSecret(token),
        token.split('=')[0],
        makePrimary,
        priority,
        maxRamRatio,
        driver,
        encryptJson(pwr.config),
        probe.maxmem,
        probe.mem,
        probe.maxcpu,
        probe.cpu,
        probe.foreignRunning,
      ],
    );
    await client.query('COMMIT');
    created = hydrateRow(r.rows[0]);
  } catch (e: any) {
    await client.query('ROLLBACK');
    if (e?.code === '23505') {
      throw new Error(`A node with ID “${slug}” or address ${host}:${port} is already registered.`);
    }
    throw e;
  } finally {
    client.release();
  }

  if (created.is_primary) {
    await saveSettings({ host: created.host, port: created.port, apiToken: token });
  }
  return created;
}

export interface UpdateNodeInput {
  name?: string;
  host?: string;
  port?: number;
  apiToken?: string;
  priority?: number;
  maxRamRatio?: number;
  schedState?: NodeSchedState;
  isPrimary?: boolean;
  powerDriver?: PowerDriver;
  powerConfig?: Record<string, any> | null;
  monthlyCostInr?: number;
  monthly_cost_inr?: number;
  watts?: number;
  kwhRateInr?: number;
  kwh_rate_inr?: number;
}

export async function updateNode(id: number, patch: UpdateNodeInput): Promise<ProxmoxNode> {
  const existing = await getNode(id);
  if (!existing) throw new Error('No such Proxmox node.');

  const name = patch.name !== undefined ? String(patch.name).trim() : existing.name;
  if (!name || name.length > 64) throw new Error('Give the node a display name (1–64 characters).');

  const host = patch.host !== undefined ? String(patch.host).trim() : existing.host;
  const port = patch.port !== undefined ? Number(patch.port) : existing.port;
  if (!HOST_RE.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Enter a valid hostname or IPv4 address and a port between 1 and 65535.');
  }

  const priority = patch.priority !== undefined ? Number(patch.priority) : existing.priority;
  if (!Number.isInteger(priority) || priority < 1 || priority > 10000) {
    throw new Error('Priority must be a whole number between 1 and 10000.');
  }

  const maxRamRatio = patch.maxRamRatio !== undefined ? Number(patch.maxRamRatio) : existing.max_ram_ratio;
  if (!Number.isFinite(maxRamRatio) || maxRamRatio < 0.3 || maxRamRatio > 0.98) {
    throw new Error('Max RAM limit must be between 30% (0.30) and 98% (0.98).');
  }

  const schedState: NodeSchedState = patch.schedState ?? existing.sched_state;
  if (!['online', 'draining', 'maintenance'].includes(schedState)) {
    throw new Error('Schedule state must be online, draining or maintenance.');
  }

  const rawMonthlyCost = patch.monthlyCostInr ?? patch.monthly_cost_inr;
  const monthlyCostInr = rawMonthlyCost !== undefined ? Number(rawMonthlyCost) : Number(existing.monthly_cost_inr ?? 0);
  if (!Number.isInteger(monthlyCostInr) || monthlyCostInr < 0 || monthlyCostInr > 10_000_000) {
    throw new Error('Monthly fixed cost must be a whole number of rupees from 0 to 1,00,00,000.');
  }

  const watts = patch.watts !== undefined ? Number(patch.watts) : Number(existing.watts ?? 0);
  if (!Number.isInteger(watts) || watts < 0 || watts > 50_000) {
    throw new Error('Power draw must be a whole number of watts between 0 and 50,000.');
  }

  const rawKwhRate = patch.kwhRateInr ?? patch.kwh_rate_inr;
  const kwhRateInr = rawKwhRate !== undefined ? Number(rawKwhRate) : Number(existing.kwh_rate_inr ?? 8.5);
  if (!Number.isFinite(kwhRateInr) || kwhRateInr < 0 || kwhRateInr > 200) {
    throw new Error('Electricity tariff must be between ₹0 and ₹200 per kWh.');
  }

  const driver: PowerDriver = patch.powerDriver ?? existing.power_driver;
  const prevCfg = nodePowerConfig(existing);
  const pwr =
    patch.powerDriver !== undefined || patch.powerConfig !== undefined
      ? validatePowerConfig(driver, patch.powerConfig, patch.powerDriver === existing.power_driver ? prevCfg : null)
      : { config: prevCfg };
  if (pwr.error) throw new Error(pwr.error);

  let apiTokenEnc = existing.api_token_enc;
  let tokenId = existing.token_id;
  let pveNode = existing.pve_node;
  let newPlainToken: string | null = null;

  if (patch.apiToken !== undefined && patch.apiToken.trim() !== '') {
    const tok = patch.apiToken.trim();
    if (!TOKEN_RE.test(tok)) throw new Error('API tokens look like examlab@pve!controller=secret-uuid.');
    const probe = await verifyAndProbeHost(host, port, tok, { preferredPveNode: existing.pve_node, requireFullController: true });
    pveNode = probe.pveNode;
    apiTokenEnc = encryptSecret(tok);
    tokenId = tok.split('=')[0];
    newPlainToken = tok;
  } else if (host !== existing.host || port !== existing.port) {
    const tok = nodeDecryptedToken(existing);
    if (tok) {
      const probe = await verifyAndProbeHost(host, port, tok, { requireFullController: !existing.is_primary });
      pveNode = probe.pveNode;
    }
  }

  if (existing.is_primary && patch.isPrimary === false) {
    throw new Error('Promote another node to Primary instead of unsetting Primary directly.');
  }
  const makePrimary = patch.isPrimary === true && !existing.is_primary;

  const client = await getClient();
  let updated: ProxmoxNode;
  try {
    await client.query('BEGIN');
    if (makePrimary) {
      await client.query('UPDATE proxmox_nodes SET is_primary = FALSE WHERE is_primary = TRUE');
    }
    const r = await client.query(
      `UPDATE proxmox_nodes
       SET name = $2, host = $3, port = $4, pve_node = $5, api_token_enc = $6, token_id = $7,
           is_primary = $8, priority = $9, sched_state = $10, max_ram_ratio = $11,
           power_driver = $12, power_config_enc = $13,
           monthly_cost_inr = $14, watts = $15, kwh_rate_inr = $16
       WHERE id = $1
       RETURNING *`,
      [
        id,
        name,
        host,
        port,
        pveNode,
        apiTokenEnc,
        tokenId,
        makePrimary ? true : existing.is_primary,
        priority,
        schedState,
        maxRamRatio,
        driver,
        encryptJson(pwr.config),
        monthlyCostInr,
        watts,
        Math.round(kwhRateInr * 100) / 100,
      ],
    );
    await client.query('COMMIT');
    updated = hydrateRow(r.rows[0]);
  } catch (e: any) {
    await client.query('ROLLBACK');
    if (e?.code === '23505') throw new Error(`Another node already uses ${host}:${port}.`);
    throw e;
  } finally {
    client.release();
  }

  if (updated.is_primary) {
    const tok = newPlainToken ?? nodeDecryptedToken(updated);
    await saveSettings({ host: updated.host, port: updated.port, ...(tok ? { apiToken: tok } : {}) });
  }
  return updated;
}

export async function deleteNode(id: number): Promise<ProxmoxNode> {
  const existing = await getNode(id);
  if (!existing) throw new Error('No such Proxmox node.');
  const all = await listNodes();
  if (existing.is_primary && all.length > 1) {
    throw new Error('Promote another node to Primary before removing this one.');
  }
  const labsOnNode = Number((await query('SELECT count(*) AS n FROM labs WHERE node_id = $1', [id])).rows[0].n);
  if (labsOnNode > 0) {
    throw new Error(
      `Node “${existing.name}” still hosts ${labsOnNode} materialized lab${labsOnNode === 1 ? '' : 's'}. Drain or delete those labs first.`,
    );
  }
  await query('DELETE FROM autostop_schedules WHERE node_id = $1', [id]);
  await query('DELETE FROM proxmox_nodes WHERE id = $1', [id]);
  return existing;
}

/** Live-probe a registered node, refresh its cached RAM/CPU/foreign-VM counts and power_state, and return the updated node. */
export async function refreshNodeStatus(node: ProxmoxNode, adminFallback?: Pick<AdminSession, 'ticket' | 'csrf'>): Promise<ProxmoxNode> {
  const token = nodeDecryptedToken(node);
  try {
    let pveNode = node.pve_node;
    let maxmem = node.cached_maxmem;
    let mem = node.cached_mem;
    let maxcpu = node.cached_maxcpu;
    let cpu = node.cached_cpu;
    let foreignRunning = node.foreign_guests;
    let online = true;

    if (token) {
      const probe = await verifyAndProbeHost(node.host, node.port, token, {
        preferredPveNode: node.pve_node,
        requireFullController: false,
      });
      pveNode = probe.pveNode;
      maxmem = probe.maxmem;
      mem = probe.mem;
      maxcpu = probe.maxcpu;
      cpu = probe.cpu;
      foreignRunning = probe.foreignRunning;
      online = probe.status === 'online';
    } else if (node.is_primary && adminFallback?.ticket) {
      const api = asAdminOn(node.host, node.port, adminFallback);
      const resources: Record<string, any>[] = (await api.get('cluster/resources')).data.data ?? [];
      const chosen = resources.find((r) => r.type === 'node' && r.node === node.pve_node) ?? resources.find((r) => r.type === 'node');
      if (chosen) {
        pveNode = String(chosen.node);
        maxmem = Number(chosen.maxmem ?? 0);
        mem = Number(chosen.mem ?? 0);
        maxcpu = Number(chosen.maxcpu ?? 0);
        cpu = Number(chosen.cpu ?? 0);
        online = chosen.status === 'online';
      }
    } else {
      // Unauthenticated TCP/HTTPS reachability check via /version fails 401 if online, ECONNREFUSED/ETIMEDOUT if powered off
      try {
        await pveClient(node.host, node.port, 5000).get('version');
        online = true;
      } catch (err) {
        online = Boolean((err as AxiosError).response);
      }
    }

    const nextPower: NodePowerState = online ? 'online' : 'offline';
    const bootedNow = online && node.power_state !== 'online';
    const r = await query(
      `UPDATE proxmox_nodes
       SET pve_node = $2, power_state = $3, cached_maxmem = $4, cached_mem = $5,
           cached_maxcpu = $6, cached_cpu = $7, foreign_guests = $8,
           last_error = NULL, last_seen_at = CASE WHEN $9 THEN NOW() ELSE last_seen_at END,
           last_boot_at = CASE WHEN $10 THEN NOW() ELSE COALESCE(last_boot_at, NOW()) END,
           wake_sent_at = CASE WHEN $9 THEN NULL ELSE wake_sent_at END
       WHERE id = $1
       RETURNING *`,
      [node.id, pveNode, nextPower, maxmem, mem, maxcpu, cpu, foreignRunning, online, bootedNow],
    );
    return hydrateRow(r.rows[0]);
  } catch (err) {
    const e = err as AxiosError;
    const unreachable = !e.response && /(ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ECONNABORTED|socket hang up|Can’t reach)/i.test(String((err as Error).message));
    const nextPower: NodePowerState = unreachable
      ? node.power_state === 'waking'
        ? 'waking'
        : 'offline'
      : 'error';
    const r = await query(
      `UPDATE proxmox_nodes
       SET power_state = $2, last_error = $3
       WHERE id = $1
       RETURNING *`,
      [node.id, nextPower, unreachable && nextPower === 'offline' ? null : pveError(err)],
    );
    return hydrateRow(r.rows[0]);
  }
}
