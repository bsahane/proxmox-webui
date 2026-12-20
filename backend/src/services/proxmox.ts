import axios, { AxiosError } from 'axios';
import https from 'https';
import { settings } from './settings.js';

// Proxmox ships a self-signed cert by default; the host is set by a verified admin, not by students.
export const pveHttpsAgent = new https.Agent({ rejectUnauthorized: false });

export function pveClient(host = settings().host, port = settings().port, timeout = 10000) {
  return axios.create({ baseURL: `https://${host}:${port}/api2/json/`, httpsAgent: pveHttpsAgent, timeout });
}

const pve = pveClient;

export const NODE_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/;
// Hostname or IPv4 only: it ends up in nginx's proxy_pass.
export const HOST_RE = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
export const TOKEN_RE = /^[^\s@=]+@[^\s@!=]+![^\s=]+=\S+$/;

export function authCookie(cookieHeader?: string): string | null {
  const m = cookieHeader?.match(/(?:^|;\s*)PVEAuthCookie=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

async function can(api: ReturnType<typeof pve>, ticket: string, path: string, priv: string): Promise<boolean> {
  try {
    const res = await api.get('access/permissions', {
      params: { path },
      headers: { Cookie: `PVEAuthCookie=${encodeURIComponent(ticket)}` },
    });
    // The value is the propagate flag (0 or 1), not a yes/no: a privilege inherited from a pool comes back as 0.
    return res.data?.data?.[path]?.[priv] !== undefined;
  } catch {
    return false;
  }
}

/** Ask Proxmox whether the ticket holder has `priv` on `path` (pool ACLs included). */
export const userCan = (ticket: string, path: string, priv: string) => can(pve(), ticket, path, priv);

/** Admins are whoever Proxmox lets change the datacenter config. */
export const isAdmin = (ticket: string) => userCan(ticket, '/', 'Sys.Modify');

/** Proxmox puts its reason in the HTTP status text, and per-parameter problems in `errors`. */
export function pveError(e: unknown): string {
  const r = (e as AxiosError<{ errors?: Record<string, string>; message?: string }>).response;
  if (!r) return (e as Error).message || String(e);
  const params = r.data?.errors ? ` (${Object.entries(r.data.errors).map(([k, v]) => `${k}: ${v.trim()}`).join('; ')})` : '';
  return `${r.statusText || r.data?.message || `HTTP ${r.status}`}${params}`;
}

/** "PVE:root@pam:65A1B2C3::sig" → "root@pam". Only call on a ticket Proxmox has already accepted. */
export const usernameFromTicket = (ticket: string) => ticket.split(':')[1] ?? 'unknown';

export interface AdminSession {
  username: string;
  ticket: string;
  csrf: string;
  renewedAt: number;
}

export type Pve = ReturnType<typeof pve>;

/** A Proxmox client that acts as the signed-in admin (their cookie + CSRF token), so Proxmox checks every call. */
export function asAdminOn(host: string, port: number, s: Pick<AdminSession, 'ticket' | 'csrf'>): Pve {
  const api = pve(host, port);
  api.defaults.headers.common.Cookie = `PVEAuthCookie=${encodeURIComponent(s.ticket)}`;
  if (s.csrf) api.defaults.headers.common.CSRFPreventionToken = s.csrf;
  return api;
}

export const asAdmin = (s: Pick<AdminSession, 'ticket' | 'csrf'>): Pve => asAdminOn(settings().host, settings().port, s);

export function asTokenFor(host: string, port: number, token: string, timeout = 15000): Pve {
  const api = pve(host, port, timeout);
  api.defaults.headers.common.Authorization = `PVEAPIToken=${token}`;
  return api;
}

/** A Proxmox client acting as the scheduler's API token (no admin signed in). Null when none is set. */
export function asToken(): Pve | null {
  const { host, port, apiToken } = settings();
  if (!host || !apiToken) return null;
  return asTokenFor(host, port, apiToken);
}

/* ── Short-lived Primary Ticket Verification Cache ───────────────────── */

export interface VerifiedTicket {
  username: string;
  isAdmin: boolean;
  checkedAt: number;
}

const TICKET_CACHE_TTL_MS = 30_000;
const ticketCache = new Map<string, VerifiedTicket>();

/**
 * Cryptographically verify a caller's PVEAuthCookie against the Primary Proxmox host.
 * Cached for 30s so student dashboard & console proxy checks stay instant.
 */
export async function verifyTicketIdentity(ticket: string): Promise<VerifiedTicket | null> {
  if (!ticket || !settings().host) return null;
  const now = Date.now();
  const hit = ticketCache.get(ticket);
  if (hit && now - hit.checkedAt < TICKET_CACHE_TTL_MS) return hit;

  try {
    const res = await pve().get('access/permissions', {
      params: { path: '/' },
      headers: { Cookie: `PVEAuthCookie=${encodeURIComponent(ticket)}` },
    });
    const rootPerms = res.data?.data?.['/'] ?? {};
    const entry: VerifiedTicket = {
      username: usernameFromTicket(ticket),
      isAdmin: rootPerms['Sys.Modify'] !== undefined,
      checkedAt: now,
    };
    if (ticketCache.size > 500) {
      for (const [k, v] of ticketCache) if (now - v.checkedAt >= TICKET_CACHE_TTL_MS) ticketCache.delete(k);
    }
    ticketCache.set(ticket, entry);
    return entry;
  } catch {
    ticketCache.delete(ticket);
    return null;
  }
}

/** Swap a ticket for a fresh one (Proxmox accepts the old ticket as the password). Tickets last 2 h. */
export async function renewSession(s: AdminSession): Promise<AdminSession> {
  const res = await pve().post('access/ticket', new URLSearchParams({ username: s.username, password: s.ticket }));
  const t = res.data.data as { ticket: string; CSRFPreventionToken: string };
  return { username: s.username, ticket: t.ticket, csrf: t.CSRFPreventionToken, renewedAt: Date.now() };
}

/** Wait for a Proxmox task (UPID) to finish; throws with Proxmox's exit status if it failed. */
export async function waitTask(api: Pve, upid: string, timeoutMs = 30 * 60_000): Promise<void> {
  const node = upid.split(':')[1]; // UPID:<node>:...
  if (!upid.startsWith('UPID:') || !node || !NODE_RE.test(node)) throw new Error(`Not a Proxmox task id: ${upid}`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const s = (await api.get(`nodes/${node}/tasks/${encodeURIComponent(upid)}/status`)).data.data;
    if (s.status === 'stopped') {
      if (s.exitstatus !== 'OK' && !String(s.exitstatus).startsWith('WARNINGS')) throw new Error(`Proxmox task failed: ${s.exitstatus}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Proxmox task still running after ${Math.round(timeoutMs / 60_000)} min: ${upid}`);
}

/**
 * Sign in to a (possibly new) Proxmox host and confirm the account is an admin there.
 * Runs before pointing the whole app at that host, so a typo can't lock everyone out.
 */
export async function verifyAdminOn(host: string, port: number, username: string, password: string): Promise<string> {
  const api = pve(host, port);
  let ticket: { ticket: string; username: string };
  try {
    ticket = (await api.post('access/ticket', new URLSearchParams({ username, password }))).data.data;
  } catch (err) {
    const e = err as AxiosError;
    if (!e.response) throw new Error(`Can’t reach a Proxmox server at ${host}:${port}.`);
    if (e.response.status === 401) throw new Error('Wrong username or password for that Proxmox server.');
    throw new Error(`${host}:${port} answered ${e.response.status}. Is that the Proxmox web port?`);
  }
  if (ticket.ticket.startsWith('PVE:!tfa!')) {
    throw new Error('That account uses two-factor sign-in. Use an admin account without it for this step.');
  }
  if (!(await can(api, ticket.ticket, '/', 'Sys.Modify'))) {
    throw new Error(`${ticket.username} isn’t an administrator on that server (needs Sys.Modify on /).`);
  }
  return ticket.username;
}

/** Check an API token against the current host; returns the Proxmox version. */
/** What the auto-stop scheduler needs on /vms: find machines (Audit) and shut them down (PowerMgmt). */
export const TOKEN_PRIVS = ['VM.Audit', 'VM.PowerMgmt'] as const;

/** Checks the token signs in AND holds TOKEN_PRIVS on /vms, so a saved token never fails silently later. */
export async function checkToken(token: string): Promise<string> {
  const headers = { Authorization: `PVEAPIToken=${token}` };
  let version: string;
  try {
    version = (await pve().get('version', { headers })).data.data.version;
  } catch (err) {
    if (!(err as AxiosError).response) throw new Error('Can’t reach the Proxmox server to check the token.');
    throw new Error('Proxmox rejected that API token. Check the token ID (user@realm!name) and that the secret was copied in full.');
  }
  let perms: Record<string, unknown> = {};
  try {
    perms = (await pve().get('access/permissions', { params: { path: '/vms' }, headers })).data?.data?.['/vms'] ?? {};
  } catch {
    // Older Proxmox may refuse this for tokens; fall through and report everything as missing.
  }
  const missing = TOKEN_PRIVS.filter((p) => !(p in perms)); // values are propagate flags; 0 still means held
  if (missing.length)
    throw new Error(
      `The token signs in but is missing ${missing.join(' and ')} on /vms. Give its user a role with VM.Audit and VM.PowerMgmt on /vms. ` +
        'If “Privilege Separation” was ticked when the token was made, add the same permission for the token itself (Add → API Token Permission), or recreate it unticked.',
    );
  return version;
}

/** Graceful shutdown on a given Proxmox client that falls back to a hard stop after 2 minutes. */
export async function shutdownVmOn(api: Pve, node: string, type: 'qemu' | 'lxc', vmid: number): Promise<void> {
  await api.post(
    `nodes/${node}/${type}/${vmid}/status/shutdown`,
    new URLSearchParams({ forceStop: '1', timeout: '120' }),
  );
}

/** Graceful shutdown on the primary host using the primary scheduler token. */
export async function shutdownVm(node: string, type: 'qemu' | 'lxc', vmid: number): Promise<void> {
  const api = asToken();
  if (!api) throw new Error('No auto-stop API token is configured');
  await shutdownVmOn(api, node, type, vmid);
}
