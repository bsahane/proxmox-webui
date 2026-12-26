import { createHash, createHmac, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { getClient, query } from '../database/index.js';
import { decryptSecret, encryptSecret } from '../utils/crypto.js';
import { logger } from '../utils/logger.js';
import { audit } from './audit.js';
import { asNodeToken, getPrimaryNode, nodeDecryptedToken } from './nodes.js';
import { gateway, listNumbers, type WaNumber } from './openwa.js';
import { getPersonAuth } from './people.js';
import { asToken, renewSession, verifyTicketIdentity } from './proxmox.js';
import { isOwner, settings } from './settings.js';
import { USERID_RE } from './students.js';
import { PHONE_HELP, createBroadcast, getContact, normalizePhone, readySender } from './whatsapp.js';

/* ── Staff roles & role matrix ────────────────────────────────────────── */

export const STAFF_ROLES = ['owner', 'counsellor', 'trainer', 'accountant', 'placement', 'lab_admin'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

const ROLE_SET = new Set<string>(STAFF_ROLES);

export function isStaffRole(v: unknown): v is StaffRole {
  return typeof v === 'string' && ROLE_SET.has(v);
}

/** Validate and deduplicate an array of staff roles; returns `null` if any element is invalid. */
export function normalizeRoles(raw: unknown): StaffRole[] | null {
  if (!Array.isArray(raw)) return null;
  const out = new Set<StaffRole>();
  for (const item of raw) {
    if (!isStaffRole(item)) return null;
    out.add(item);
  }
  return [...out];
}

/**
 * Role check across staff workspaces.
 * `'owner'` always passes any `hasRole` check (cluster mutations additionally check `requirePveAdmin`).
 */
export function hasRole(caller: { roles: readonly StaffRole[] } | null | undefined, ...allowed: StaffRole[]): boolean {
  if (!caller || !caller.roles.length) return false;
  if (caller.roles.includes('owner')) return true;
  if (!allowed.length) return caller.roles.length > 0;
  return allowed.some((r) => caller.roles.includes(r));
}

/* ── Scrypt password hashing & constant-time comparison ───────────────── */

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;
const SCRYPT_KEYLEN = 64;

function runScrypt(password: string, salt: Buffer, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, SCRYPT_PARAMS, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export function passwordProblem(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length < 8 || raw.length > 200) {
    return 'Use a password between 8 and 200 characters.';
  }
  return null;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await runScrypt(password, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string | null | undefined): Promise<boolean> {
  if (typeof password !== 'string' || !password || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, saltHex, hashHex] = parts;
  if (!/^[0-9a-f]{16,128}$/i.test(saltHex) || !/^[0-9a-f]{128}$/i.test(hashHex)) return false;
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  if (expected.length !== SCRYPT_KEYLEN) return false;
  const derived = await runScrypt(password, salt, expected.length);
  return timingSafeEqual(derived, expected);
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/* ── RFC 6238 TOTP (SHA-1, 30s step, 6 digits) ────────────────────────── */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(encoded: string): Buffer {
  const clean = encoded.toUpperCase().replace(/[\s=-]+/g, '');
  if (!clean) return Buffer.alloc(0);
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error('Invalid base32 TOTP secret.');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(bytes = 20): string {
  return base32Encode(randomBytes(bytes));
}

export function totpAt(secretBase32: string, step: bigint): string {
  const key = base32Decode(secretBase32);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(step);
  const digest = createHmac('sha1', key).update(msg).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

export function verifyTotp(secretBase32: string, token: unknown, nowMs = Date.now(), window = 1): boolean {
  const clean = String(token ?? '').trim().replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean) || !secretBase32) return false;
  let keyCheck: Buffer;
  try {
    keyCheck = base32Decode(secretBase32);
  } catch {
    return false;
  }
  if (!keyCheck.length) return false;
  const currentStep = BigInt(Math.max(0, Math.floor(nowMs / 30_000)));
  for (let d = -window; d <= window; d++) {
    const step = currentStep + BigInt(d);
    if (step < 0n) continue;
    if (timingSafeStringEqual(totpAt(secretBase32, step), clean)) return true;
  }
  return false;
}

/* ── App-owned sessions (`el_session` cookie -> `app_sessions`) ───────── */

export const SESSION_COOKIE = 'el_session';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours for staff, Proxmox admins, and students
export const PVE_RENEW_INTERVAL_MS = 15 * 60 * 1000; // auto-renew server-held Proxmox ticket every 15 min

export type SessionKind = 'staff' | 'pve_admin' | 'student';

export interface AppSession {
  id: string;
  actor: string;
  displayName: string;
  kind: SessionKind;
  roles: StaffRole[];
  isStudent: boolean;
  hasPveAdmin: boolean;
  pveTicket: string | null;
  pveCsrf: string | null;
  pveRenewedAt: Date | null;
  csrfToken: string;
  expiresAt: Date;
}

export function sessionCookie(cookieHeader?: string): string | null {
  const m = cookieHeader?.match(/(?:^|;\s*)el_session=([^;]+)/);
  if (!m) return null;
  try {
    const val = decodeURIComponent(m[1]).trim();
    return /^[A-Za-z0-9_-]{32,128}$/.test(val) ? val : null;
  } catch {
    return null;
  }
}

export function staffActorOf(username: string): string {
  const u = username.trim().toLowerCase();
  return u.includes('@') ? u : `${u}@staff`;
}

function mergeSessionRoles(storedRoles: unknown, actor: string): StaffRole[] {
  const roles = new Set<StaffRole>();
  if (Array.isArray(storedRoles)) {
    for (const r of storedRoles) if (isStaffRole(r)) roles.add(r);
  }
  if (isOwner(actor)) roles.add('owner');
  return [...roles];
}

export async function isOwnerClaimed(): Promise<boolean> {
  if (settings().owners.length > 0) return true;
  const r = await query("SELECT 1 FROM staff_users WHERE enabled = TRUE AND 'owner' = ANY(roles) LIMIT 1");
  return Boolean(r.rows[0]);
}

export async function createAppSession(input: {
  actor: string;
  displayName: string;
  kind: SessionKind;
  roles: StaffRole[];
  isStudent: boolean;
  hasPveAdmin: boolean;
  pveTicket?: string | null;
  pveCsrf?: string | null;
  ttlMs?: number;
}): Promise<{ token: string; session: AppSession }> {
  const token = randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(token);
  const csrfToken = randomBytes(24).toString('hex');
  const expiresAt = new Date(Date.now() + (input.ttlMs ?? SESSION_TTL_MS));
  const pveTicket = input.pveTicket || null;
  const pveCsrf = input.pveCsrf || null;
  const pveTicketEnc = pveTicket ? encryptSecret(pveTicket) : null;
  const pveCsrfEnc = pveCsrf ? encryptSecret(pveCsrf) : null;
  const pveRenewedAt = pveTicket ? new Date() : null;
  const roles = mergeSessionRoles(input.roles, input.actor);

  // Best-effort cleanup of expired rows so the table stays compact without a separate cron.
  void query('DELETE FROM app_sessions WHERE expires_at <= NOW()').catch(() => {});

  const r = await query(
    `INSERT INTO app_sessions (
       token_hash, actor, display_name, kind, roles, is_student, has_pve_admin,
       pve_ticket_enc, pve_csrf_enc, pve_renewed_at, csrf_token, expires_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING id`,
    [
      tokenHash,
      input.actor,
      input.displayName,
      input.kind,
      roles,
      input.isStudent,
      input.hasPveAdmin,
      pveTicketEnc,
      pveCsrfEnc,
      pveRenewedAt,
      csrfToken,
      expiresAt,
    ],
  );

  return {
    token,
    session: {
      id: String(r.rows[0].id),
      actor: input.actor,
      displayName: input.displayName,
      kind: input.kind,
      roles,
      isStudent: input.isStudent,
      hasPveAdmin: input.hasPveAdmin,
      pveTicket,
      pveCsrf,
      pveRenewedAt,
      csrfToken,
      expiresAt,
    },
  };
}

export async function getAppSession(
  rawToken: string,
  opts?: { forceRenewPve?: boolean; now?: Date },
): Promise<AppSession | null> {
  if (!rawToken) return null;
  const now = opts?.now ?? new Date();
  const r = await query(
    `SELECT id, actor, display_name, kind, roles, is_student, has_pve_admin,
            pve_ticket_enc, pve_csrf_enc, pve_renewed_at, csrf_token, expires_at, last_seen_at
     FROM app_sessions
     WHERE token_hash = $1 AND expires_at > $2`,
    [sha256Hex(rawToken), now],
  );
  const row = r.rows[0];
  if (!row) return null;

  let pveTicket = row.pve_ticket_enc ? decryptSecret(row.pve_ticket_enc) : null;
  let pveCsrf = row.pve_csrf_enc ? decryptSecret(row.pve_csrf_enc) : null;
  let pveRenewedAt = row.pve_renewed_at ? new Date(row.pve_renewed_at) : null;
  const lastSeenAt = row.last_seen_at ? new Date(row.last_seen_at).getTime() : 0;

  const needsPveRenew =
    Boolean(pveTicket && settings().host) &&
    (opts?.forceRenewPve === true || !pveRenewedAt || now.getTime() - pveRenewedAt.getTime() > PVE_RENEW_INTERVAL_MS);

  if (needsPveRenew && pveTicket) {
    try {
      const fresh = await renewSession({
        username: row.actor,
        ticket: pveTicket,
        csrf: pveCsrf ?? '',
        renewedAt: pveRenewedAt?.getTime() ?? 0,
      });
      pveTicket = fresh.ticket;
      pveCsrf = fresh.csrf;
      pveRenewedAt = new Date(fresh.renewedAt);
      await query(
        `UPDATE app_sessions
         SET pve_ticket_enc = $1, pve_csrf_enc = $2, pve_renewed_at = $3, last_seen_at = NOW()
         WHERE id = $4`,
        [encryptSecret(pveTicket), pveCsrf ? encryptSecret(pveCsrf) : null, pveRenewedAt, row.id],
      );
    } catch {
      // If Proxmox rejected renewal AND the old ticket no longer verifies, invalidate pure Proxmox sessions.
      const stillValid = await verifyTicketIdentity(pveTicket);
      if (!stillValid && (row.kind === 'student' || row.kind === 'pve_admin')) {
        await query('DELETE FROM app_sessions WHERE id = $1', [row.id]);
        return null;
      }
    }
  } else if (opts?.forceRenewPve || now.getTime() - lastSeenAt > 60_000) {
    void query('UPDATE app_sessions SET last_seen_at = NOW() WHERE id = $1', [row.id]).catch(() => {});
  }

  return {
    id: String(row.id),
    actor: String(row.actor),
    displayName: String(row.display_name),
    kind: row.kind as SessionKind,
    roles: mergeSessionRoles(row.roles, String(row.actor)),
    isStudent: Boolean(row.is_student),
    hasPveAdmin: Boolean(row.has_pve_admin),
    pveTicket,
    pveCsrf,
    pveRenewedAt,
    csrfToken: String(row.csrf_token),
    expiresAt: new Date(row.expires_at),
  };
}

export function validateSessionCsrf(session: Pick<AppSession, 'csrfToken'>, supplied: string | null | undefined): boolean {
  if (!supplied) return false;
  return timingSafeStringEqual(supplied, session.csrfToken);
}

export async function deleteAppSession(rawToken: string): Promise<void> {
  if (!rawToken) return;
  await query('DELETE FROM app_sessions WHERE token_hash = $1', [sha256Hex(rawToken)]);
}

export async function deleteSessionsForActor(usernameOrActor: string, exceptSessionId?: string | null): Promise<void> {
  const clean = usernameOrActor.trim().toLowerCase();
  const slug = clean.endsWith('@staff') ? clean.slice(0, -'@staff'.length) : clean;
  const actor = staffActorOf(slug);
  if (exceptSessionId) {
    await query('DELETE FROM app_sessions WHERE (LOWER(actor) = $1 OR LOWER(actor) = $2) AND id <> $3', [clean, actor, exceptSessionId]);
  } else {
    await query('DELETE FROM app_sessions WHERE LOWER(actor) = $1 OR LOWER(actor) = $2', [clean, actor]);
  }
}

/* ── Staff users CRUD & authentication ────────────────────────────────── */

const STAFF_SLUG_RE = /^[a-z][a-z0-9._-]{1,31}$/;
const PVE_STAFF_ID_RE = /^[a-z0-9._-]{1,60}@[a-z0-9.-]{1,32}$/;
const MAX_DISPLAY_NAME = 80;

export interface StaffRow {
  id: number;
  username: string;
  display_name: string;
  phone: string | null;
  password_hash: string | null;
  totp_secret_enc: string | null;
  roles: StaffRole[];
  enabled: boolean;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublicStaffUser {
  id: number;
  username: string;
  actor: string;
  display_name: string;
  phone: string | null;
  roles: StaffRole[];
  enabled: boolean;
  has_password: boolean;
  has_totp: boolean;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

function rowToStaff(r: Record<string, unknown>): StaffRow {
  return {
    id: Number(r.id),
    username: String(r.username),
    display_name: String(r.display_name),
    phone: r.phone ? String(r.phone) : null,
    password_hash: r.password_hash ? String(r.password_hash) : null,
    totp_secret_enc: r.totp_secret_enc ? String(r.totp_secret_enc) : null,
    roles: Array.isArray(r.roles) ? r.roles.filter(isStaffRole) : [],
    enabled: Boolean(r.enabled),
    last_login_at: r.last_login_at ? new Date(String(r.last_login_at)).toISOString() : null,
    created_at: new Date(String(r.created_at)).toISOString(),
    updated_at: new Date(String(r.updated_at)).toISOString(),
  };
}

export function toPublicStaff(r: StaffRow): PublicStaffUser {
  return {
    id: r.id,
    username: r.username,
    actor: staffActorOf(r.username),
    display_name: r.display_name,
    phone: r.phone,
    roles: r.roles,
    enabled: r.enabled,
    has_password: Boolean(r.password_hash),
    has_totp: Boolean(r.totp_secret_enc),
    last_login_at: r.last_login_at,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

export function normalizeStaffUsername(raw: unknown): string | null {
  let u = String(raw ?? '').trim().toLowerCase();
  if (!u) return null;
  if (u.endsWith('@staff')) u = u.slice(0, -'@staff'.length);
  if (u.includes('@')) {
    return PVE_STAFF_ID_RE.test(u) && !u.endsWith('@staff') ? u : null;
  }
  return STAFF_SLUG_RE.test(u) ? u : null;
}

export async function listStaffUsers(): Promise<PublicStaffUser[]> {
  const rows = (await query('SELECT * FROM staff_users ORDER BY username')).rows;
  return rows.map((r) => toPublicStaff(rowToStaff(r)));
}

export async function getStaffById(id: number): Promise<StaffRow | null> {
  const r = (await query('SELECT * FROM staff_users WHERE id = $1', [id])).rows[0];
  return r ? rowToStaff(r) : null;
}

export async function getStaffByUsername(rawUsername: string): Promise<StaffRow | null> {
  const clean = rawUsername.trim().toLowerCase();
  const slug = clean.endsWith('@staff') ? clean.slice(0, -'@staff'.length) : clean;
  const r = (await query('SELECT * FROM staff_users WHERE LOWER(username) = $1 OR LOWER(username) = $2 LIMIT 1', [clean, slug])).rows[0];
  return r ? rowToStaff(r) : null;
}

export async function markStaffLogin(id: number): Promise<void> {
  await query('UPDATE staff_users SET last_login_at = NOW() WHERE id = $1', [id]);
}

async function countOtherActiveOwners(excludeStaffId: number, excludeActor: string): Promise<number> {
  const dbCount: number = (
    await query(
      "SELECT COUNT(*)::int AS n FROM staff_users WHERE id <> $1 AND enabled = TRUE AND 'owner' = ANY(roles)",
      [excludeStaffId],
    )
  ).rows[0].n;
  const settingsOwners = settings().owners.filter((o) => o.toLowerCase() !== excludeActor.toLowerCase());
  return dbCount + settingsOwners.length;
}

export async function createStaffUser(
  raw: Record<string, unknown>,
  opts?: { requireOwnerRole?: boolean },
): Promise<{ staff: PublicStaffUser; totpSecret?: string } | { error: string; status?: number }> {
  const username = normalizeStaffUsername(raw?.username);
  if (!username) {
    return {
      error: 'Username must be 2–32 lowercase letters, digits, . _ or - (or a Proxmox user like root@pam).',
    };
  }
  const displayName = String(raw?.displayName ?? raw?.display_name ?? '').trim();
  if (!displayName || displayName.length > MAX_DISPLAY_NAME) {
    return { error: `Enter a display name (up to ${MAX_DISPLAY_NAME} characters).` };
  }
  const roles = normalizeRoles(raw?.roles);
  if (!roles || !roles.length) {
    return { error: 'Assign at least one valid staff role.' };
  }
  if (opts?.requireOwnerRole && !roles.includes('owner')) {
    return { error: 'The first staff account created during owner setup must include the owner role.' };
  }
  const enabled = raw?.enabled === undefined ? true : Boolean(raw.enabled);
  if (opts?.requireOwnerRole && !enabled) {
    return { error: 'The initial owner account must be enabled.' };
  }

  let phone: string | null = null;
  if (raw?.phone !== undefined && raw?.phone !== null && String(raw.phone).trim() !== '') {
    const norm = normalizePhone(raw.phone);
    if (!norm) return { error: `WhatsApp number ${PHONE_HELP}.` };
    phone = norm;
  }

  let passwordHash: string | null = null;
  const hasPassInput = raw?.password !== undefined && raw?.password !== null && String(raw.password) !== '';
  if (!username.includes('@') && !hasPassInput) {
    return { error: 'App staff accounts require an initial password of at least 8 characters.' };
  }
  if (hasPassInput) {
    const prob = passwordProblem(raw.password);
    if (prob) return { error: prob };
    passwordHash = await hashPassword(String(raw.password));
  }

  let totpSecret: string | undefined;
  let totpSecretEnc: string | null = null;
  if (raw?.totp === true) {
    totpSecret = generateTotpSecret();
    totpSecretEnc = encryptSecret(totpSecret);
  }

  try {
    const inserted = await query(
      `INSERT INTO staff_users (username, display_name, phone, password_hash, totp_secret_enc, roles, enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [username, displayName, phone, passwordHash, totpSecretEnc, roles, enabled],
    );
    const staff = toPublicStaff(rowToStaff(inserted.rows[0]));
    return totpSecret ? { staff, totpSecret } : { staff };
  } catch (e) {
    if ((e as { code?: string }).code === '23505') {
      return { error: `A staff account for “${username}” already exists.`, status: 409 };
    }
    throw e;
  }
}

export async function updateStaffUser(
  id: number,
  raw: Record<string, unknown>,
): Promise<{ staff: PublicStaffUser; totpSecret?: string } | { error: string; status?: number }> {
  const existing = await getStaffById(id);
  if (!existing) return { error: 'That staff account does not exist.', status: 404 };

  let displayName = existing.display_name;
  if (raw?.displayName !== undefined || raw?.display_name !== undefined) {
    displayName = String(raw.displayName ?? raw.display_name ?? '').trim();
    if (!displayName || displayName.length > MAX_DISPLAY_NAME) {
      return { error: `Enter a display name (up to ${MAX_DISPLAY_NAME} characters).` };
    }
  }

  let phone = existing.phone;
  if (raw?.phone !== undefined) {
    if (raw.phone === null || String(raw.phone).trim() === '') {
      phone = null;
    } else {
      const norm = normalizePhone(raw.phone);
      if (!norm) return { error: `WhatsApp number ${PHONE_HELP}.` };
      phone = norm;
    }
  }

  let roles = existing.roles;
  if (raw?.roles !== undefined) {
    const parsed = normalizeRoles(raw.roles);
    if (!parsed || !parsed.length) return { error: 'Assign at least one valid staff role.' };
    roles = parsed;
  }

  const enabled = raw?.enabled !== undefined ? Boolean(raw.enabled) : existing.enabled;
  const actor = staffActorOf(existing.username);

  const wasActiveOwner = existing.enabled && existing.roles.includes('owner');
  const remainsActiveOwner = enabled && roles.includes('owner');
  if (wasActiveOwner && !remainsActiveOwner) {
    if ((await countOtherActiveOwners(existing.id, actor)) === 0) {
      return { error: 'Cannot remove or disable the last active institute owner.', status: 409 };
    }
  }

  let totpSecret: string | undefined;
  let totpSecretEnc = existing.totp_secret_enc;
  if (raw?.totp === false) {
    totpSecretEnc = null;
  } else if (raw?.totp === true && !totpSecretEnc) {
    totpSecret = generateTotpSecret();
    totpSecretEnc = encryptSecret(totpSecret);
  }

  const updated = await query(
    `UPDATE staff_users
     SET display_name = $2, phone = $3, roles = $4, enabled = $5, totp_secret_enc = $6, updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [id, displayName, phone, roles, enabled, totpSecretEnc],
  );
  const staff = toPublicStaff(rowToStaff(updated.rows[0]));

  if (!enabled) {
    await deleteSessionsForActor(existing.username);
  } else {
    // Keep live staff sessions aligned with updated roles and display name.
    await query(
      `UPDATE app_sessions
       SET display_name = $2,
           roles = CASE WHEN has_pve_admin THEN (SELECT ARRAY(SELECT DISTINCT unnest($3::text[] || ARRAY['lab_admin']))) ELSE $3::text[] END
       WHERE LOWER(actor) = $1 OR LOWER(actor) = $4`,
      [existing.username.toLowerCase(), displayName, roles, actor.toLowerCase()],
    );
  }

  return totpSecret ? { staff, totpSecret } : { staff };
}

export async function setStaffUserPassword(
  id: number,
  rawPassword: unknown,
  keepSessionId?: string | null,
): Promise<{ staff: PublicStaffUser } | { error: string; status?: number }> {
  const existing = await getStaffById(id);
  if (!existing) return { error: 'That staff account does not exist.', status: 404 };
  const prob = passwordProblem(rawPassword);
  if (prob) return { error: prob };
  const hashed = await hashPassword(String(rawPassword));
  const updated = await query(
    'UPDATE staff_users SET password_hash = $2, updated_at = NOW() WHERE id = $1 RETURNING *',
    [id, hashed],
  );
  await deleteSessionsForActor(existing.username, keepSessionId);
  return { staff: toPublicStaff(rowToStaff(updated.rows[0])) };
}

export async function deleteStaffUser(
  id: number,
  callerActor: string,
): Promise<{ actor: string } | { error: string; status?: number }> {
  const existing = await getStaffById(id);
  if (!existing) return { error: 'That staff account does not exist.', status: 404 };
  const actor = staffActorOf(existing.username);
  if (actor.toLowerCase() === callerActor.toLowerCase() || existing.username.toLowerCase() === callerActor.toLowerCase()) {
    return { error: 'You cannot delete your own account.', status: 409 };
  }
  if (existing.enabled && existing.roles.includes('owner')) {
    if ((await countOtherActiveOwners(existing.id, actor)) === 0) {
      return { error: 'Cannot delete the last active institute owner.', status: 409 };
    }
  }
  await query('DELETE FROM staff_users WHERE id = $1', [id]);
  await deleteSessionsForActor(existing.username);
  return { actor };
}

export async function changeOwnStaffPassword(
  actor: string,
  currentPassword: string,
  newPassword: string,
  currentSessionId?: string | null,
): Promise<{ ok: true } | { error: string; status: number }> {
  const prob = passwordProblem(newPassword);
  if (prob) return { error: prob, status: 400 };
  const staff = await getStaffByUsername(actor);
  if (!staff || !staff.enabled || !staff.password_hash) {
    return { error: 'This account does not have an app password.', status: 400 };
  }
  if (!(await verifyPassword(currentPassword, staff.password_hash))) {
    return { error: 'Your current password is incorrect.', status: 401 };
  }
  const hashed = await hashPassword(newPassword);
  await query('UPDATE staff_users SET password_hash = $2, updated_at = NOW() WHERE id = $1', [staff.id, hashed]);
  await deleteSessionsForActor(staff.username, currentSessionId);
  return { ok: true };
}

/* ── WhatsApp Forgot-Password OTP for staff ───────────────────────────── */

export const NEUTRAL_RESET_MESSAGE =
  'If an active staff account with a registered WhatsApp number matches, a 6-digit reset code has been sent.';
const MAX_RESET_CODES_PER_15M = 3;
const MAX_RESET_ATTEMPTS = 5;
const RESET_CODE_TTL_MINUTES = 10;

async function pickOtpWhatsappSender(): Promise<Pick<WaNumber, 'id' | 'name'> | { error: string }> {
  if (!gateway()) {
    return { error: 'WhatsApp isn’t connected yet. Ask the institute owner to reset your password.' };
  }
  const preferred = [settings().institute.enquiryNumberId, settings().classAlerts.numberId].filter(Boolean);
  for (const id of preferred) {
    const r = await readySender(id).catch(() => ({ error: 'unavailable' }));
    if (!('error' in r)) return r;
  }
  try {
    const numbers = await listNumbers();
    const candidate = numbers.find((n) => n.status === 'ready' && !settings().waNumbers[n.id]?.off);
    if (!candidate) {
      return { error: 'No connected WhatsApp number is ready right now. Ask the institute owner to reset your password.' };
    }
    return { id: candidate.id, name: candidate.name };
  } catch (e) {
    return { error: (e as Error).message || 'WhatsApp gateway is unreachable right now.' };
  }
}

export type OtpDeliveryFn = (
  target: { actor: string; displayName: string; phone: string },
  code: string,
) => Promise<{ ok: true } | { error: string; status: number }>;

export async function requestStaffPasswordReset(
  rawUsername: unknown,
  deliverOtp?: OtpDeliveryFn,
): Promise<{ status: number; message: string }> {
  const typed = String(rawUsername ?? '').trim().toLowerCase();
  if (!typed) return { status: 400, message: 'Enter your staff username.' };

  const staff = await getStaffByUsername(typed);
  if ((typed.endsWith('@pve') || typed.endsWith('@pam')) && (!staff || !staff.password_hash)) {
    return {
      status: 400,
      message: 'Proxmox lab accounts cannot be reset by WhatsApp code. Ask your instructor or lab administrator to reset your password.',
    };
  }

  let sender: Pick<WaNumber, 'id' | 'name'> | null = null;
  if (!deliverOtp) {
    const picked = await pickOtpWhatsappSender();
    if ('error' in picked) return { status: 503, message: picked.error };
    sender = picked;
  }

  if (!staff || !staff.enabled || !staff.phone) {
    return { status: 200, message: NEUTRAL_RESET_MESSAGE };
  }

  const recentCount: number = (
    await query(
      `SELECT COUNT(*)::int AS n
       FROM staff_password_resets
       WHERE staff_id = $1 AND created_at > NOW() - INTERVAL '15 minutes'`,
      [staff.id],
    )
  ).rows[0].n;
  if (recentCount >= MAX_RESET_CODES_PER_15M) {
    return { status: 429, message: 'Too many reset codes were requested recently. Wait 15 minutes and try again.' };
  }

  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const codeHash = sha256Hex(code);
  const expiresAt = new Date(Date.now() + RESET_CODE_TTL_MINUTES * 60_000);
  await query(
    'INSERT INTO staff_password_resets (staff_id, code_hash, expires_at) VALUES ($1, $2, $3)',
    [staff.id, codeHash, expiresAt],
  );

  const actor = staffActorOf(staff.username);
  if (deliverOtp) {
    const d = await deliverOtp({ actor, displayName: staff.display_name, phone: staff.phone }, code);
    if ('error' in d) return { status: d.status, message: d.error };
  } else if (sender) {
    const school = settings().institute.name || 'Exam Lab';
    const text = `${code} is your ${school} staff password reset code. It expires in ${RESET_CODE_TTL_MINUTES} minutes. Ignore this message if you didn’t request it.`;
    await createBroadcast(sender, text, [{ userid: actor, name: staff.display_name, phone: staff.phone, body: text }], 'system');
  }

  return { status: 200, message: NEUTRAL_RESET_MESSAGE };
}

export async function completeStaffPasswordReset(
  rawUsername: unknown,
  rawCode: unknown,
  rawNewPassword: unknown,
): Promise<{ ok: true } | { error: string; status: number }> {
  const typed = String(rawUsername ?? '').trim().toLowerCase();
  const code = String(rawCode ?? '').trim().replace(/\s+/g, '');
  if (!typed || !/^\d{6}$/.test(code)) {
    return { error: 'Enter your username and the 6-digit reset code.', status: 400 };
  }
  const prob = passwordProblem(rawNewPassword);
  if (prob) return { error: prob, status: 400 };

  const staff = await getStaffByUsername(typed);
  if (!staff || !staff.enabled) {
    return { error: 'Invalid or expired reset code.', status: 400 };
  }

  const r = await query(
    `SELECT id, code_hash, attempts
     FROM staff_password_resets
     WHERE staff_id = $1 AND used_at IS NULL AND expires_at > NOW()
     ORDER BY id DESC
     LIMIT 1`,
    [staff.id],
  );
  const reset = r.rows[0];
  if (!reset || Number(reset.attempts) >= MAX_RESET_ATTEMPTS) {
    return { error: 'Invalid or expired reset code. Request a new code.', status: 400 };
  }

  if (!timingSafeStringEqual(sha256Hex(code), String(reset.code_hash))) {
    await query('UPDATE staff_password_resets SET attempts = attempts + 1 WHERE id = $1', [reset.id]);
    return { error: 'Invalid or expired reset code.', status: 400 };
  }

  const newHash = await hashPassword(String(rawNewPassword));
  const actor = staffActorOf(staff.username);
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const claimed = await client.query(
      `UPDATE staff_password_resets
       SET used_at = NOW()
       WHERE id = $1 AND used_at IS NULL AND attempts < $2
       RETURNING id`,
      [reset.id, MAX_RESET_ATTEMPTS],
    );
    if (!claimed.rowCount) {
      await client.query('ROLLBACK');
      return { error: 'Invalid or expired reset code. Request a new code.', status: 400 };
    }
    await client.query('UPDATE staff_password_resets SET used_at = NOW() WHERE staff_id = $1 AND used_at IS NULL', [staff.id]);
    await client.query('UPDATE staff_users SET password_hash = $2, updated_at = NOW() WHERE id = $1', [staff.id, newHash]);
    await client.query('DELETE FROM app_sessions WHERE LOWER(actor) = $1 OR LOWER(actor) = $2', [
      staff.username.toLowerCase(),
      actor.toLowerCase(),
    ]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  await audit(actor, 'staff.password_reset', actor);
  return { ok: true };
}

/* ── WhatsApp Forgot-Password OTP & Self-Service Password for Students / Alumni ── */

export const NEUTRAL_STUDENT_RESET_MESSAGE =
  'If an active account with a registered WhatsApp number matches, a 6-digit reset code has been sent.';

export type PvePasswordSyncFn = (userid: string, newPassword: string) => Promise<boolean>;

async function trySyncProxmoxStudentPassword(userid: string, newPassword: string): Promise<boolean> {
  try {
    const primary = await getPrimaryNode();
    const api =
      primary && nodeDecryptedToken(primary)
        ? asNodeToken(primary)
        : asToken();
    if (!api) return false;
    await api.put('access/password', new URLSearchParams({ userid, password: newPassword }));
    return true;
  } catch (e) {
    // ponytail: unattended controller tokens normally omit User.Modify; app/alumni password_hash still works.
    logger.info(`Student password reset saved in app; Proxmox password sync skipped for ${userid}: ${(e as Error).message}`);
    return false;
  }
}

export async function changeOwnStudentPassword(
  userid: string,
  currentPassword: string,
  newPassword: string,
  currentSessionId?: string | null,
): Promise<{ ok: true } | { error: string; status: number }> {
  const prob = passwordProblem(newPassword);
  if (prob) return { error: prob, status: 400 };
  const person = await getPersonAuth(userid);
  if (!person || !person.enabled || !person.password_hash) {
    return { error: 'This account does not have an app password yet. Use Forgot password first.', status: 400 };
  }
  if (!(await verifyPassword(currentPassword, person.password_hash))) {
    return { error: 'Your current password is incorrect.', status: 401 };
  }
  const hashed = await hashPassword(newPassword);
  await query('UPDATE people SET password_hash = $2, updated_at = NOW() WHERE userid = $1', [person.userid, hashed]);
  if (currentSessionId) {
    await query('DELETE FROM app_sessions WHERE LOWER(actor) = LOWER($1) AND id <> $2', [person.userid, currentSessionId]);
  } else {
    await query('DELETE FROM app_sessions WHERE LOWER(actor) = LOWER($1)', [person.userid]);
  }
  return { ok: true };
}

export async function requestStudentPasswordReset(
  rawUsername: unknown,
  deliverOtp?: OtpDeliveryFn,
): Promise<{ status: number; message: string }> {
  const typed = String(rawUsername ?? '').trim().toLowerCase();
  if (!typed) return { status: 400, message: 'Enter your username.' };

  const studentUserid = typed.includes('@') ? typed : `${typed}@pve`;
  if (!USERID_RE.test(studentUserid)) {
    return { status: 200, message: NEUTRAL_STUDENT_RESET_MESSAGE };
  }

  let sender: Pick<WaNumber, 'id' | 'name'> | null = null;
  if (!deliverOtp) {
    const picked = await pickOtpWhatsappSender();
    if ('error' in picked) return { status: 503, message: picked.error };
    sender = picked;
  }

  const person = await getPersonAuth(studentUserid);
  if (!person || !person.enabled) {
    return { status: 200, message: NEUTRAL_STUDENT_RESET_MESSAGE };
  }

  const contact = await getContact(person.userid);
  const rawPhone = contact.phone || person.phone || '';
  const phone = /^[1-9]\d{7,14}$/.test(rawPhone) ? rawPhone : normalizePhone(rawPhone);
  if (!phone) {
    return { status: 200, message: NEUTRAL_STUDENT_RESET_MESSAGE };
  }

  const recentCount: number = (
    await query(
      `SELECT COUNT(*)::int AS n
       FROM student_password_resets
       WHERE userid = $1 AND created_at > NOW() - INTERVAL '15 minutes'`,
      [person.userid],
    )
  ).rows[0].n;
  if (recentCount >= MAX_RESET_CODES_PER_15M) {
    return { status: 429, message: 'Too many reset codes were requested recently. Wait 15 minutes and try again.' };
  }

  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const codeHash = sha256Hex(code);
  const expiresAt = new Date(Date.now() + RESET_CODE_TTL_MINUTES * 60_000);
  await query(
    'INSERT INTO student_password_resets (userid, code_hash, expires_at) VALUES ($1, $2, $3)',
    [person.userid, codeHash, expiresAt],
  );

  const displayName = `${person.firstname} ${person.lastname}`.trim() || person.username;
  if (deliverOtp) {
    const d = await deliverOtp({ actor: person.userid, displayName, phone }, code);
    if ('error' in d) return { status: d.status, message: d.error };
  } else if (sender) {
    const school = settings().institute.name || 'Exam Lab';
    const text = `${code} is your ${school} password reset code. It expires in ${RESET_CODE_TTL_MINUTES} minutes. Ignore this message if you didn’t request it.`;
    await createBroadcast(
      sender,
      text,
      [{ userid: person.userid, name: displayName, phone, body: text }],
      'system',
    );
  }

  return { status: 200, message: NEUTRAL_STUDENT_RESET_MESSAGE };
}

export async function completeStudentPasswordReset(
  rawUsername: unknown,
  rawCode: unknown,
  rawNewPassword: unknown,
  opts?: { syncPvePassword?: PvePasswordSyncFn },
): Promise<{ ok: true; pveSynced: boolean } | { error: string; status: number }> {
  const typed = String(rawUsername ?? '').trim().toLowerCase();
  const code = String(rawCode ?? '').trim().replace(/\s+/g, '');
  if (!typed || !/^\d{6}$/.test(code)) {
    return { error: 'Enter your username and the 6-digit reset code.', status: 400 };
  }
  const prob = passwordProblem(rawNewPassword);
  if (prob) return { error: prob, status: 400 };

  const studentUserid = typed.includes('@') ? typed : `${typed}@pve`;
  if (!USERID_RE.test(studentUserid)) {
    return { error: 'Invalid or expired reset code.', status: 400 };
  }

  const person = await getPersonAuth(studentUserid);
  if (!person || !person.enabled) {
    return { error: 'Invalid or expired reset code.', status: 400 };
  }

  const r = await query(
    `SELECT id, code_hash, attempts
     FROM student_password_resets
     WHERE userid = $1 AND used_at IS NULL AND expires_at > NOW()
     ORDER BY id DESC
     LIMIT 1`,
    [person.userid],
  );
  const reset = r.rows[0];
  if (!reset || Number(reset.attempts) >= MAX_RESET_ATTEMPTS) {
    return { error: 'Invalid or expired reset code. Request a new code.', status: 400 };
  }

  if (!timingSafeStringEqual(sha256Hex(code), String(reset.code_hash))) {
    await query('UPDATE student_password_resets SET attempts = attempts + 1 WHERE id = $1', [reset.id]);
    return { error: 'Invalid or expired reset code.', status: 400 };
  }

  const newPassword = String(rawNewPassword);
  const newHash = await hashPassword(newPassword);
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const claimed = await client.query(
      `UPDATE student_password_resets
       SET used_at = NOW()
       WHERE id = $1 AND used_at IS NULL AND attempts < $2
       RETURNING id`,
      [reset.id, MAX_RESET_ATTEMPTS],
    );
    if (!claimed.rowCount) {
      await client.query('ROLLBACK');
      return { error: 'Invalid or expired reset code. Request a new code.', status: 400 };
    }
    await client.query(
      'UPDATE student_password_resets SET used_at = NOW() WHERE userid = $1 AND used_at IS NULL',
      [person.userid],
    );
    await client.query(
      'UPDATE people SET password_hash = $2, updated_at = NOW() WHERE userid = $1',
      [person.userid, newHash],
    );
    await client.query('DELETE FROM app_sessions WHERE LOWER(actor) = LOWER($1)', [person.userid]);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  let pveSynced = false;
  if (person.has_pve_account) {
    const syncFn = opts?.syncPvePassword ?? trySyncProxmoxStudentPassword;
    pveSynced = await syncFn(person.userid, newPassword).catch(() => false);
  }

  await audit(person.userid, 'student.password_reset', person.userid, { pveSynced });
  return { ok: true, pveSynced };
}

/**
 * Unified forgot-password dispatcher for `/api/auth/forgot-password`:
 * routes `@staff`, `@pam`, or matching `staff_users` handles to staff OTP reset,
 * and bare usernames / `@pve` student or alumni handles to student OTP reset.
 */
export async function requestPasswordReset(
  rawUsername: unknown,
  deliverOtp?: OtpDeliveryFn,
): Promise<{ status: number; message: string }> {
  const typed = String(rawUsername ?? '').trim().toLowerCase();
  if (!typed) return { status: 400, message: 'Enter your username.' };
  if (typed.endsWith('@staff') || typed.endsWith('@pam')) {
    return requestStaffPasswordReset(typed, deliverOtp);
  }
  if (!typed.includes('@')) {
    const staff = await getStaffByUsername(typed);
    if (staff) return requestStaffPasswordReset(typed, deliverOtp);
  }
  return requestStudentPasswordReset(typed, deliverOtp);
}

/**
 * Unified reset-password dispatcher for `/api/auth/reset-password`:
 * routes staff accounts to `completeStaffPasswordReset` and student/alumni accounts to `completeStudentPasswordReset`.
 */
export async function completePasswordReset(
  rawUsername: unknown,
  rawCode: unknown,
  rawNewPassword: unknown,
  opts?: { syncPvePassword?: PvePasswordSyncFn },
): Promise<{ ok: true; pveSynced?: boolean } | { error: string; status: number }> {
  const typed = String(rawUsername ?? '').trim().toLowerCase();
  if (!typed) return { error: 'Enter your username and the 6-digit reset code.', status: 400 };
  if (typed.endsWith('@staff') || typed.endsWith('@pam')) {
    return completeStaffPasswordReset(typed, rawCode, rawNewPassword);
  }
  if (!typed.includes('@')) {
    const staff = await getStaffByUsername(typed);
    if (staff) return completeStaffPasswordReset(typed, rawCode, rawNewPassword);
  }
  return completeStudentPasswordReset(typed, rawCode, rawNewPassword, opts);
}
