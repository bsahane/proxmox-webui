import { query } from '../database/index.js';
import { asAdmin, asToken, type Pve } from './proxmox.js';
import { settings } from './settings.js';
import {
  COHORT_PREFIX,
  COHORT_RE,
  USERID_RE,
  cohortOf,
  groupList,
  listCohorts,
  listStudents,
  studentProblems,
  type Cohort,
  type NewStudent,
  type Student,
} from './students.js';
import { normalizePhone, saveContacts } from './whatsapp.js';

/**
 * App-owned roster mirror (`people` and `batches`) merged with live Proxmox users/groups when available.
 * Lets counsellors, trainers, accountants and placement officers view cohorts & students and admit
 * walk-in students (`has_pve_account = FALSE`) without a Proxmox cluster-admin ticket.
 */

export interface RosterStudent extends Student {
  has_pve_account: boolean;
  is_alumni?: boolean;
  phone: string | null;
}

export interface WalkInStudentInput {
  username?: unknown;
  firstname?: unknown;
  lastname?: unknown;
  email?: unknown;
  phone?: unknown;
  cohort?: unknown;
  expire?: unknown;
}

interface PersonRow {
  userid: string;
  username: string;
  firstname: string;
  lastname: string;
  email: string;
  phone: string | null;
  cohort: string;
  enabled: boolean;
  expire: string | number;
  has_pve_account: boolean;
  is_alumni?: boolean;
  password_hash?: string | null;
}

function rowToStudent(r: PersonRow): RosterStudent {
  return {
    userid: r.userid,
    username: r.username,
    firstname: r.firstname ?? '',
    lastname: r.lastname ?? '',
    email: r.email ?? '',
    phone: r.phone ?? null,
    enabled: Boolean(r.enabled),
    expire: Number(r.expire ?? 0),
    cohort: r.cohort ?? '',
    groups: r.cohort ? [COHORT_PREFIX + r.cohort] : [],
    has_pve_account: Boolean(r.has_pve_account),
    ...(r.is_alumni !== undefined ? { is_alumni: Boolean(r.is_alumni) } : {}),
  };
}

/** Pick the best available Proxmox client for roster reads: caller's Proxmox ticket if present, else `asToken()`. */
export function rosterPve(locals?: { ticket?: string | null; csrf?: string | null } | null): Pve | null {
  if (locals?.ticket && settings().host) {
    return asAdmin({ ticket: locals.ticket, csrf: locals.csrf ?? '' });
  }
  return asToken();
}

/** Upsert Proxmox cohorts into `batches`. */
export async function syncCohortsToDb(cohorts: Cohort[]): Promise<void> {
  if (!cohorts.length) return;
  await query(
    `INSERT INTO batches (id, comment, updated_at)
     SELECT id, comment, NOW()
     FROM unnest($1::text[], $2::text[]) AS t(id, comment)
     ON CONFLICT (id) DO UPDATE SET comment = EXCLUDED.comment, updated_at = NOW()`,
    [cohorts.map((c) => c.id), cohorts.map((c) => c.comment ?? '')],
  );
}

/** Upsert Proxmox students into `people` with `has_pve_account = TRUE` (preserving any app-saved `phone`). */
export async function syncStudentsToDb(students: Student[]): Promise<void> {
  if (!students.length) return;
  const distinctCohorts = [...new Set(students.map((s) => s.cohort).filter(Boolean))];
  if (distinctCohorts.length) {
    await query(
      `INSERT INTO batches (id)
       SELECT unnest($1::text[])
       ON CONFLICT (id) DO NOTHING`,
      [distinctCohorts],
    );
  }
  await query(
    `INSERT INTO people (userid, username, firstname, lastname, email, cohort, enabled, expire, has_pve_account, updated_at)
     SELECT userid, username, firstname, lastname, email, cohort, enabled, expire, TRUE, NOW()
     FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::boolean[], $8::bigint[])
       AS t(userid, username, firstname, lastname, email, cohort, enabled, expire)
     ON CONFLICT (userid) DO UPDATE SET
       username = EXCLUDED.username,
       firstname = EXCLUDED.firstname,
       lastname = EXCLUDED.lastname,
       email = EXCLUDED.email,
       cohort = EXCLUDED.cohort,
       enabled = EXCLUDED.enabled,
       expire = EXCLUDED.expire,
       has_pve_account = TRUE,
       updated_at = NOW()`,
    [
      students.map((s) => s.userid),
      students.map((s) => s.username),
      students.map((s) => s.firstname ?? ''),
      students.map((s) => s.lastname ?? ''),
      students.map((s) => s.email ?? ''),
      students.map((s) => s.cohort ?? ''),
      students.map((s) => Boolean(s.enabled)),
      students.map((s) => Number(s.expire ?? 0)),
    ],
  );
}

/**
 * Sync a single student's record and cohorts into `people`/`batches` right after Proxmox login,
 * using their own freshly issued ticket (`GET access/users?full=1` always includes the caller).
 */
export async function syncOwnStudentOnLogin(ticket: string, userid: string): Promise<{ displayName: string; cohort: string }> {
  const fallbackName = userid.replace(/@[^@]+$/, '');
  if (!USERID_RE.test(userid) || !settings().host) {
    const dbPerson = await getPerson(userid);
    const full = dbPerson ? `${dbPerson.firstname} ${dbPerson.lastname}`.trim() : '';
    return { displayName: full || fallbackName, cohort: dbPerson?.cohort ?? '' };
  }
  try {
    const users: Record<string, unknown>[] =
      (await asAdmin({ ticket, csrf: '' }).get('access/users', { params: { full: 1 } })).data?.data ?? [];
    const me = users.find((u) => u.userid === userid);
    if (me) {
      const groups = groupList(me.groups);
      const cohort = cohortOf(groups) ?? '';
      const firstname = String(me.firstname ?? '').trim();
      const lastname = String(me.lastname ?? '').trim();
      if (cohort) {
        await syncStudentsToDb([
          {
            userid,
            username: userid.slice(0, -'@pve'.length),
            firstname,
            lastname,
            email: String(me.email ?? '').trim(),
            enabled: me.enable !== 0,
            expire: Number(me.expire ?? 0),
            cohort,
            groups,
          },
        ]);
      }
      return { displayName: `${firstname} ${lastname}`.trim() || fallbackName, cohort };
    }
  } catch {
    /* ignore Proxmox read failure and fall back to DB */
  }
  const dbPerson = await getPerson(userid);
  const full = dbPerson ? `${dbPerson.firstname} ${dbPerson.lastname}`.trim() : '';
  return { displayName: full || fallbackName, cohort: dbPerson?.cohort ?? '' };
}

async function listBatchesFromDb(): Promise<Cohort[]> {
  const rows: { id: string; comment: string }[] = (
    await query(
      `SELECT id, comment FROM batches
       UNION
       SELECT DISTINCT cohort AS id, '' AS comment FROM people
       WHERE cohort <> '' AND cohort NOT IN (SELECT id FROM batches)
       ORDER BY id`,
    )
  ).rows;
  return rows.map((r) => ({ id: r.id, comment: r.comment ?? '' }));
}

async function listPeopleFromDb(): Promise<RosterStudent[]> {
  const rows: PersonRow[] = (
    await query(
      `SELECT userid, username, firstname, lastname, email, phone, cohort, enabled, expire, has_pve_account
       FROM people
       WHERE cohort <> ''
       ORDER BY cohort, username`,
    )
  ).rows;
  return rows.map(rowToStudent);
}

/**
 * List cohorts: when `pveApiOrNull` can read Proxmox `access/groups`, syncs them to `batches` and merges
 * any app-only `batches` rows; otherwise reads directly from Postgres `batches`.
 */
export async function listRosterCohorts(pveApiOrNull?: Pve | null): Promise<Cohort[]> {
  if (pveApiOrNull) {
    try {
      const pveCohorts = await listCohorts(pveApiOrNull);
      await syncCohortsToDb(pveCohorts);
      const dbCohorts = await listBatchesFromDb();
      const byId = new Map<string, Cohort>(dbCohorts.map((c) => [c.id, c]));
      for (const c of pveCohorts) byId.set(c.id, c);
      return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
    } catch {
      // ponytail: narrow scheduler tokens lack access/groups; fall back to Postgres batches.
    }
  }
  return listBatchesFromDb();
}

/**
 * List students: when `pveApiOrNull` can read Proxmox `access/users`, syncs them (`has_pve_account = TRUE`)
 * to `people` and merges in app-only walk-in rows (`has_pve_account = FALSE`); otherwise reads directly from `people`.
 */
export async function listRosterStudents(pveApiOrNull?: Pve | null): Promise<RosterStudent[]> {
  if (pveApiOrNull) {
    try {
      const pveStudents = await listStudents(pveApiOrNull);
      await syncStudentsToDb(pveStudents);
      const dbRows: PersonRow[] = (
        await query(
          `SELECT userid, username, firstname, lastname, email, phone, cohort, enabled, expire, has_pve_account
           FROM people WHERE cohort <> ''`,
        )
      ).rows;
      const dbByUserid = new Map(dbRows.map((r) => [r.userid, r]));
      const pveIds = new Set(pveStudents.map((s) => s.userid));
      const merged: RosterStudent[] = pveStudents.map((s) => ({
        ...s,
        has_pve_account: true,
        phone: dbByUserid.get(s.userid)?.phone ?? null,
      }));
      for (const r of dbRows) {
        if (!r.has_pve_account && !pveIds.has(r.userid)) {
          merged.push(rowToStudent(r));
        }
      }
      return merged.sort((a, b) => a.cohort.localeCompare(b.cohort) || a.username.localeCompare(b.username));
    } catch {
      // ponytail: narrow scheduler tokens lack access/users; fall back to Postgres people.
    }
  }
  return listPeopleFromDb();
}

export async function getPerson(userid: string): Promise<RosterStudent | null> {
  const r: PersonRow | undefined = (
    await query(
      `SELECT userid, username, firstname, lastname, email, phone, cohort, enabled, expire, has_pve_account, is_alumni
       FROM people WHERE userid = $1`,
      [userid],
    )
  ).rows[0];
  return r ? rowToStudent(r) : null;
}

export interface PersonAuthRecord {
  userid: string;
  username: string;
  firstname: string;
  lastname: string;
  phone: string | null;
  cohort: string;
  enabled: boolean;
  expire: number;
  has_pve_account: boolean;
  is_alumni: boolean;
  password_hash: string | null;
}

export async function getPersonAuth(userid: string): Promise<PersonAuthRecord | null> {
  const r: PersonRow | undefined = (
    await query(
      `SELECT userid, username, firstname, lastname, email, phone, cohort, enabled, expire,
              has_pve_account, is_alumni, password_hash
       FROM people WHERE LOWER(userid) = LOWER($1) LIMIT 1`,
      [userid],
    )
  ).rows[0];
  if (!r) return null;
  return {
    userid: r.userid,
    username: r.username,
    firstname: r.firstname ?? '',
    lastname: r.lastname ?? '',
    phone: r.phone ?? null,
    cohort: r.cohort ?? '',
    enabled: Boolean(r.enabled),
    expire: Number(r.expire ?? 0),
    has_pve_account: Boolean(r.has_pve_account),
    is_alumni: Boolean(r.is_alumni),
    password_hash: r.password_hash ? String(r.password_hash) : null,
  };
}

/**
 * Save a student's `scrypt` password hash on `people` so alumni and expired lab accounts retain app sign-in.
 */
export async function savePersonPasswordHash(userid: string, passwordHash: string): Promise<void> {
  if (!USERID_RE.test(userid)) return;
  const username = userid.slice(0, -'@pve'.length);
  await query(
    `INSERT INTO people (userid, username, password_hash, has_pve_account, updated_at)
     VALUES ($1, $2, $3, TRUE, NOW())
     ON CONFLICT (userid) DO UPDATE
     SET password_hash = EXCLUDED.password_hash,
         updated_at = NOW()`,
    [userid, username, passwordHash],
  );
}

/** Pure alumni status predicate shared by `/api/auth/session` and `/api/me/today`. */
export function isPersonAlumni(
  person: Pick<PersonAuthRecord, 'has_pve_account' | 'expire' | 'is_alumni'> | null | undefined,
  hasLivePveTicket: boolean,
  nowMs = Date.now(),
): boolean {
  if (!person) return !hasLivePveTicket;
  return Boolean(person.is_alumni || !person.has_pve_account || (person.expire > 0 && person.expire * 1000 <= nowMs));
}

/**
 * Admit a walk-in student into `people` (`has_pve_account = FALSE`, `userid = '${username}@pve'`)
 * and optional `student_contacts` before a Proxmox account or lab exists.
 */
export async function createWalkInStudent(
  raw: WalkInStudentInput,
  actor: string,
): Promise<{ student: RosterStudent } | { error: string; status?: number }> {
  const username = String(raw?.username ?? '').trim().toLowerCase();
  const firstname = String(raw?.firstname ?? '').trim();
  const lastname = String(raw?.lastname ?? '').trim();
  const email = String(raw?.email ?? '').trim();
  const rawPhone = String(raw?.phone ?? '').trim();
  const cohort = String(raw?.cohort ?? '').trim();
  const expire = raw?.expire === undefined || raw?.expire === null || raw?.expire === '' ? 0 : Number(raw.expire);

  if (!COHORT_RE.test(cohort)) {
    return { error: 'Pick a valid batch (lowercase letters, digits, - and _, up to 40 characters).' };
  }
  if (!Number.isInteger(expire) || expire < 0) {
    return { error: 'Expiry must be a date or empty.' };
  }
  const problems = studentProblems({ username, firstname, lastname, email, phone: rawPhone });
  if (problems.length) {
    return { error: `Check student details: ${problems.join('; ')}.` };
  }

  const userid = `${username}@pve`;
  const phone = rawPhone ? normalizePhone(rawPhone) || null : null;

  await query('INSERT INTO batches (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [cohort]);

  const inserted = await query(
    `INSERT INTO people (userid, username, firstname, lastname, email, phone, cohort, enabled, expire, has_pve_account)
     VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, $8, FALSE)
     ON CONFLICT (userid) DO NOTHING
     RETURNING userid, username, firstname, lastname, email, phone, cohort, enabled, expire, has_pve_account`,
    [userid, username, firstname, lastname, email, phone, cohort, expire],
  );
  if (!inserted.rows[0]) {
    return { error: `A student called “${username}” already exists.`, status: 409 };
  }

  if (phone) {
    await saveContacts([{ userid, phone }], actor);
  }

  return { student: rowToStudent(inserted.rows[0] as PersonRow) };
}

/**
 * Record newly provisioned Proxmox students in `people` (`has_pve_account = TRUE`), upgrading any
 * existing walk-in `people` row with the same `userid`.
 */
export async function markStudentsProvisioned(
  cohort: string,
  expire: number,
  rows: NewStudent[],
  createdUserids: string[],
): Promise<void> {
  if (!createdUserids.length) return;
  const createdSet = new Set(createdUserids);
  const provisioned = rows.filter((r) => createdSet.has(`${r.username}@pve`));
  if (!provisioned.length) return;

  await query('INSERT INTO batches (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [cohort]);
  for (const r of provisioned) {
    const userid = `${r.username}@pve`;
    const phone = r.phone ? normalizePhone(r.phone) || null : null;
    await query(
      `INSERT INTO people (userid, username, firstname, lastname, email, phone, cohort, enabled, expire, has_pve_account, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, $8, TRUE, NOW())
       ON CONFLICT (userid) DO UPDATE SET
         username = EXCLUDED.username,
         firstname = CASE WHEN EXCLUDED.firstname <> '' THEN EXCLUDED.firstname ELSE people.firstname END,
         lastname = CASE WHEN EXCLUDED.lastname <> '' THEN EXCLUDED.lastname ELSE people.lastname END,
         email = CASE WHEN EXCLUDED.email <> '' THEN EXCLUDED.email ELSE people.email END,
         phone = COALESCE(EXCLUDED.phone, people.phone),
         cohort = EXCLUDED.cohort,
         enabled = TRUE,
         expire = EXCLUDED.expire,
         has_pve_account = TRUE,
         updated_at = NOW()`,
      [userid, r.username, r.firstname ?? '', r.lastname ?? '', r.email ?? '', phone, cohort, expire],
    );
  }
}

export async function updatePersonInDb(
  userid: string,
  change: { enable?: boolean; expire?: number; cohort?: string; is_alumni?: boolean },
): Promise<void> {
  if (change.cohort) {
    await query('INSERT INTO batches (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [change.cohort]);
  }
  await query(
    `UPDATE people
     SET enabled = COALESCE($2, enabled),
         expire = COALESCE($3, expire),
         cohort = COALESCE($4, cohort),
         is_alumni = COALESCE($5, is_alumni),
         updated_at = NOW()
     WHERE userid = $1`,
    [
      userid,
      change.enable !== undefined ? change.enable : null,
      change.expire !== undefined ? change.expire : null,
      change.cohort !== undefined ? change.cohort : null,
      change.is_alumni !== undefined ? change.is_alumni : null,
    ],
  );
}

export async function removePersonFromDb(userid: string): Promise<void> {
  await query('DELETE FROM student_password_resets WHERE userid = $1', [userid]);
  await query('DELETE FROM student_lesson_progress WHERE userid = $1', [userid]);
  await query('DELETE FROM people WHERE userid = $1', [userid]);
}

export async function removeCohortFromDb(id: string): Promise<void> {
  await query('DELETE FROM batches WHERE id = $1', [id]);
}
