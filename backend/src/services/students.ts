import { randomInt } from 'node:crypto';
import { asAdmin, pveError, type Pve } from './proxmox.js';
import { PHONE_HELP, normalizePhone } from './whatsapp.js';

/**
 * Students are Proxmox users in the `pve` realm; cohorts are Proxmox groups named `cohort-<name>`.
 * A student is any @pve user in a cohort group, so the app keeps no user table of its own and
 * the same picture shows in the Proxmox UI.
 */

export const COHORT_PREFIX = 'cohort-';
export const COHORT_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const USERNAME_RE = /^[a-z][a-z0-9._-]{1,31}$/;
export const USERID_RE = /^[a-z][a-z0-9._-]{1,31}@pve$/;
const RESERVED = new Set(['root', 'admin', 'administrator', 'autostop']);
const EMAIL_RE = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;
const MAX_NAME = 64;

export interface Cohort {
  id: string; // without the prefix
  comment: string;
}

export interface Student {
  userid: string;
  username: string;
  firstname: string;
  lastname: string;
  email: string;
  enabled: boolean;
  expire: number; // epoch seconds; 0 = never
  cohort: string;
  groups: string[]; // all Proxmox groups, so a cohort move keeps the others
}

export interface NewStudent {
  username: string;
  firstname?: string;
  lastname?: string;
  email?: string;
  phone?: string; // WhatsApp; kept by the app, Proxmox has no field for it
}

// No look-alike characters (0/O, 1/l/I), so passwords read off a printout work first time.
const ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const generatePassword = (length = 14) => Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

/** Proxmox returns group lists as "a,b" from some endpoints and arrays from others. */
export const groupList = (g: unknown): string[] => (Array.isArray(g) ? g.map(String) : String(g ?? '').split(',').filter(Boolean));

export const cohortOf = (groups: string[]) => groups.find((g) => g.startsWith(COHORT_PREFIX))?.slice(COHORT_PREFIX.length) ?? null;

/** The user's groups with their cohort swapped, keeping any groups the app doesn't manage. */
export const withCohort = (groups: string[], cohort: string) => [...groups.filter((g) => !g.startsWith(COHORT_PREFIX)), COHORT_PREFIX + cohort];

/** Problems with one row of a student import, in words an admin can fix; empty when fine. */
export function studentProblems(s: NewStudent): string[] {
  const p: string[] = [];
  if (!USERNAME_RE.test(s.username ?? '')) p.push('username must be 2–32 lowercase letters, digits, . _ or -, starting with a letter');
  else if (RESERVED.has(s.username)) p.push(`“${s.username}” is reserved`);
  if (s.email && !EMAIL_RE.test(s.email)) p.push('email doesn’t look valid');
  if (s.phone && normalizePhone(s.phone) === null) p.push(`WhatsApp number ${PHONE_HELP}`);
  for (const k of ['firstname', 'lastname'] as const) if ((s[k] ?? '').length > MAX_NAME) p.push(`${k} is longer than ${MAX_NAME} characters`);
  return p;
}

export async function listCohorts(api: Pve): Promise<Cohort[]> {
  const groups: { groupid: string; comment?: string }[] = (await api.get('access/groups')).data.data;
  return groups
    .filter((g) => g.groupid.startsWith(COHORT_PREFIX))
    .map((g) => ({ id: g.groupid.slice(COHORT_PREFIX.length), comment: g.comment ?? '' }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function listStudents(api: Pve): Promise<Student[]> {
  const users: Record<string, any>[] = (await api.get('access/users', { params: { full: 1 } })).data.data;
  const students: Student[] = [];
  for (const u of users) {
    const groups = groupList(u.groups);
    const cohort = cohortOf(groups);
    if (!USERID_RE.test(u.userid) || !cohort) continue;
    students.push({
      userid: u.userid,
      username: u.userid.slice(0, -'@pve'.length),
      firstname: u.firstname ?? '',
      lastname: u.lastname ?? '',
      email: u.email ?? '',
      enabled: u.enable !== 0,
      expire: Number(u.expire ?? 0),
      cohort,
      groups,
    });
  }
  return students.sort((a, b) => a.cohort.localeCompare(b.cohort) || a.username.localeCompare(b.username));
}

/** Can sign in right now: enabled and not past the expiry date. */
export const isActive = (s: Pick<Student, 'enabled' | 'expire'>, now = Date.now()) => s.enabled && (!s.expire || s.expire * 1000 > now);

/** The caller's own cohorts, asked with their own ticket: Proxmox always lists the signed-in user, groups included. */
export async function ownCohorts(ticket: string, userid: string): Promise<string[]> {
  const users: Record<string, any>[] = (await asAdmin({ ticket, csrf: '' }).get('access/users', { params: { full: 1 } })).data.data;
  return groupList(users.find((u) => u.userid === userid)?.groups)
    .filter((g) => g.startsWith(COHORT_PREFIX))
    .map((g) => g.slice(COHORT_PREFIX.length));
}

export async function createCohort(api: Pve, id: string, comment: string): Promise<void> {
  await api.post('access/groups', new URLSearchParams({ groupid: COHORT_PREFIX + id, comment }));
}

export async function deleteCohort(api: Pve, id: string): Promise<void> {
  await api.delete(`access/groups/${COHORT_PREFIX}${id}`);
}

/**
 * Create students one by one, each with a fresh password. Returns the passwords exactly once;
 * they are never stored or logged. An existing account is reported, never overwritten.
 */
export async function createStudents(api: Pve, cohort: string, expire: number, rows: NewStudent[]) {
  const created: { userid: string; password: string }[] = [];
  const failed: { username: string; error: string }[] = [];
  for (const r of rows) {
    const password = generatePassword();
    const params = new URLSearchParams({ userid: `${r.username}@pve`, password, groups: COHORT_PREFIX + cohort, expire: String(expire) });
    if (r.firstname) params.set('firstname', r.firstname);
    if (r.lastname) params.set('lastname', r.lastname);
    if (r.email) params.set('email', r.email);
    try {
      await api.post('access/users', params);
      created.push({ userid: `${r.username}@pve`, password });
    } catch (e) {
      const msg = pveError(e);
      failed.push({ username: r.username, error: /already exists/i.test(msg) ? 'already exists' : msg });
    }
  }
  return { created, failed };
}

/** Change enabled / expiry / cohort on one student. */
export async function updateStudent(api: Pve, s: Student, change: { enable?: boolean; expire?: number; cohort?: string }): Promise<void> {
  const params = new URLSearchParams();
  if (change.enable !== undefined) params.set('enable', change.enable ? '1' : '0');
  if (change.expire !== undefined) params.set('expire', String(change.expire));
  if (change.cohort !== undefined) params.set('groups', withCohort(s.groups, change.cohort).join(','));
  await api.put(`access/users/${encodeURIComponent(s.userid)}`, params);
}

/**
 * Give a student a new generated password. Newer Proxmox versions may want the admin's own
 * password as confirmation; `null` means "ask the admin for it and call again".
 */
export async function resetPassword(api: Pve, userid: string, confirmation?: string): Promise<string | null> {
  const password = generatePassword();
  const params = new URLSearchParams({ userid, password });
  if (confirmation) params.set('confirmation-password', confirmation);
  try {
    await api.put('access/password', params);
  } catch (e) {
    if (!confirmation && /confirmation-password/i.test(pveError(e))) return null;
    throw e;
  }
  return password;
}

export async function deleteStudent(api: Pve, userid: string): Promise<void> {
  await api.delete(`access/users/${encodeURIComponent(userid)}`);
}
