import { randomInt } from 'node:crypto';
import { getClient, query } from '../database/index.js';
import { logger } from '../utils/logger.js';
import { isDay, standing, today, type Instalment } from './fees.js';
import { NUMBER_ID_RE } from './openwa.js';
import { recordInAppNotification, resolveChannels } from './notify.js';
import { COHORT_RE, USERID_RE } from './students.js';
import { createBroadcast, normalizePhone, readySender, type Recipient } from './whatsapp.js';
import { settings, type Institute } from './settings.js';

/**
 * The institute side of the app: the public course page and its enquiries, each batch's timetable and
 * attendance, and course certificates. A batch is a cohort (a Proxmox group), so there is no second list of students.
 */

export const MODES = ['both', 'online', 'offline'] as const;
export const ENQUIRY_STATUSES = ['new', 'contacted', 'demo', 'joined', 'lost'] as const;
export const MARKS = ['present', 'late', 'absent'] as const;
export const REPEATS = ['none', 'weekly', 'weekdays'] as const;
export type Mode = (typeof MODES)[number];
export type EnquiryStatus = (typeof ENQUIRY_STATUSES)[number];
export type Mark = (typeof MARKS)[number];
export type Repeat = (typeof REPEATS)[number];

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => list.includes(v as T);
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
const LINK_RE = /^https?:\/\/[^\s]{3,300}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/* ── Public course page ───────────────────────────────────────────────── */

export function readInstitute(raw: any): Institute | { error: string } {
  const i = { name: text(raw?.name, 100), tagline: text(raw?.tagline, 200), phone: text(raw?.phone, 40), address: text(raw?.address, 300), signatory: text(raw?.signatory, 100) };
  if (!i.name) return { error: 'Give the institute’s name. It heads the course page and every certificate.' };
  const enquiryNumberId = text(raw?.enquiryNumberId, 80);
  if (enquiryNumberId && !NUMBER_ID_RE.test(enquiryNumberId)) return { error: 'Pick the WhatsApp number that answers enquiries from the list.' };
  const enquiryReply = text(raw?.enquiryReply, 1000);
  const wrong = [...enquiryReply.matchAll(/\{([^{}]*)\}/g)].find((m) => !ENQUIRY_WORDS.includes(m[1]));
  if (wrong) return { error: `The reply can fill in {name}, {course}, {institute}, {mobile} and {preference}, not “{${wrong[1]}}”.` };
  const typed: unknown[] = Array.isArray(raw?.staffPhones) ? raw.staffPhones : String(raw?.staffPhones ?? '').split(/[,\n]/);
  const staffPhones: string[] = [];
  for (const t of typed.map((x) => String(x ?? '').trim()).filter(Boolean)) {
    const p = visitorPhone(t);
    if (!p) return { error: `“${t.slice(0, 40)}” isn’t a number WhatsApp can reach. Write it like 98000 00000 or +91 98000 00000.` };
    if (!staffPhones.includes(p)) staffPhones.push(p);
  }
  if (staffPhones.length > 5) return { error: 'Alert up to 5 staff numbers.' };
  return { ...i, enquiryNumberId, enquiryReply, staffPhones };
}

/** Courses the owner chose to list. The fee only when they chose to show it. */
export const catalogue = async () =>
  (
    await query(
      `SELECT id, name, duration, summary, syllabus, modes,
              CASE WHEN show_fee THEN fee END AS fee, CASE WHEN show_fee THEN instalments END AS instalments
       FROM courses WHERE active AND listed ORDER BY name`,
    )
  ).rows;

/** A phone a visitor typed. A plain 10-digit Indian mobile is accepted as it is usually written. */
export function visitorPhone(raw: unknown): string | null {
  const digits = String(raw ?? '').replace(/[\s().-]/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) return `91${digits}`;
  const n = normalizePhone(raw);
  return n || null;
}

export interface EnquiryInput {
  name: string;
  phone: string;
  email: string;
  courseId: number | null;
  mode: string;
  message: string;
}

export function readEnquiry(raw: any): EnquiryInput | { error: string } {
  const name = text(raw?.name, 80);
  if (name.length < 2) return { error: 'Tell us your name.' };
  const phone = visitorPhone(raw.phone);
  if (!phone) return { error: 'Give a mobile number we can call, for example 98000 00000.' };
  const email = text(raw.email, 200);
  if (email && !EMAIL_RE.test(email)) return { error: 'That email address doesn’t look right. Leave it empty if you prefer.' };
  const courseId = raw.courseId ?? null;
  if (courseId !== null && (!Number.isInteger(courseId) || courseId < 1)) return { error: 'Pick a course from the list.' };
  const mode = raw.mode === 'online' || raw.mode === 'offline' ? raw.mode : '';
  return { name, phone, email, courseId, mode, message: text(raw.message, 1000) };
}

/**
 * Saves an enquiry. The same number again within 10 minutes is a double send, so it updates the first one instead.
 * `isNew` is false for that update: only a new enquiry is answered and announced on WhatsApp.
 */
export async function addEnquiry(e: EnquiryInput): Promise<{ id: number; isNew: boolean; course: string }> {
  const course = e.courseId === null ? null : (await query('SELECT id, name FROM courses WHERE id = $1 AND active AND listed', [e.courseId])).rows[0];
  const again = await query(
    `UPDATE enquiries SET name = $2, email = $3, course_id = $4, course = $5, mode = $6, message = $7, updated_at = NOW()
     WHERE id = (SELECT id FROM enquiries WHERE phone = $1 AND created_at > NOW() - interval '10 minutes' ORDER BY id DESC LIMIT 1)
     RETURNING id`,
    [e.phone, e.name, e.email, course?.id ?? null, course?.name ?? '', e.mode, e.message],
  );
  if (again.rows[0]) return { id: again.rows[0].id, isNew: false, course: course?.name ?? '' };
  const id: number = (
    await query(
      'INSERT INTO enquiries (name, phone, email, course_id, course, mode, message) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [e.name, e.phone, e.email, course?.id ?? null, course?.name ?? '', e.mode, e.message],
    )
  ).rows[0].id;
  return { id, isNew: true, course: course?.name ?? '' };
}

/* Enquiry WhatsApp: a reply to the visitor and an alert to staff, through the outbox. */

const ENQUIRY_WORDS = ['name', 'course', 'institute', 'mobile', 'preference'];
export const STAFF_ALERT = 'New enquiry: {name}, {mobile}, {course}, {preference}';
const PREFERENCE: Record<string, string> = { online: 'Online', offline: 'Classroom' };

/** One pass, so a visitor who types "{course}" as their name gets it back as written. */
export const fillEnquiry = (template: string, words: Record<string, string>) =>
  template.replace(/\{(name|course|institute|mobile|preference)\}/g, (_, w: string) => words[w] ?? '');

export interface SavedEnquiry {
  id: number;
  name: string;
  phone: string;
  course: string;
  mode: string;
}

/** Who gets what about one enquiry. Nothing for an update of a recent one, or when no number is chosen. */
export function enquiryMessages(cfg: Institute, e: SavedEnquiry, isNew: boolean): Recipient[] {
  if (!isNew || !cfg.enquiryNumberId) return [];
  const words = { name: e.name, mobile: `+${e.phone}`, preference: PREFERENCE[e.mode] ?? 'Either', institute: cfg.name || 'our institute' };
  const out: Recipient[] = [];
  if (cfg.enquiryReply.trim()) out.push({ userid: `enquiry:${e.id}`, name: e.name, phone: e.phone, body: fillEnquiry(cfg.enquiryReply, { ...words, course: e.course || 'our courses' }) });
  for (const p of cfg.staffPhones) out.push({ userid: `staff:${p}`, name: 'Staff', phone: p, body: fillEnquiry(STAFF_ALERT, { ...words, course: e.course || 'no course picked' }) });
  return out;
}

/**
 * Queues the enquiry's WhatsApp messages, once: `alerted_at` is stamped first, so a repeat call sends nothing.
 * Callers don't await it for the visitor; a WhatsApp problem is logged, never shown to them.
 */
export async function queueEnquiryAlerts(e: SavedEnquiry, isNew: boolean, cfg = settings().institute, resolveSender = readySender): Promise<number> {
  const ackOn = resolveChannels('enquiry.ack').whatsapp;
  const staffOn = resolveChannels('enquiry.staff_alert').whatsapp;
  let to = enquiryMessages(cfg, e, isNew).filter((r) => (r.userid.startsWith('enquiry:') ? ackOn : staffOn));
  if (!to.length) return 0;
  if (!(await query('UPDATE enquiries SET alerted_at = NOW() WHERE id = $1 AND alerted_at IS NULL', [e.id])).rowCount) return 0;
  const sender = await resolveSender(cfg.enquiryNumberId);
  if ('error' in sender) {
    logger.warn(`Enquiry ${e.id}: no WhatsApp sent. ${sender.error}`);
    return 0;
  }
  // ponytail: visitors have no stop switch of their own; a student who stopped messages erased their number, so this rarely matches.
  if ((await query('SELECT 1 FROM student_contacts WHERE phone = $1 AND opted_out', [e.phone])).rowCount) to = to.filter((r) => !r.userid.startsWith('enquiry:'));
  if (!to.length) return 0;
  await createBroadcast(sender, cfg.enquiryReply.trim() || STAFF_ALERT, to, 'Exam Lab (enquiry)');
  return to.length;
}

// ponytail: the newest 1,000; page by month when a year of enquiries outgrows that.
export const listEnquiries = async () =>
  (
    await query(
      `SELECT id, name, phone, email, course_id, course, mode, message, status, note, follow_up::text AS follow_up, created_at, updated_at, updated_by
       FROM enquiries ORDER BY created_at DESC LIMIT 1000`,
    )
  ).rows;

export interface EnquiryChange {
  status: EnquiryStatus;
  note: string;
  followUp: string | null;
}

export function readEnquiryChange(raw: any): EnquiryChange | { error: string } {
  if (!oneOf(ENQUIRY_STATUSES, raw?.status)) return { error: 'Choose where this enquiry stands.' };
  const followUp = raw.followUp || null;
  if (followUp !== null && !isDay(followUp)) return { error: 'Choose a real date to follow up, or leave it empty.' };
  return { status: raw.status, note: text(raw.note, 1000), followUp };
}

export const changeEnquiry = async (id: number, c: EnquiryChange, by: string) =>
  (
    await query('UPDATE enquiries SET status = $2, note = $3, follow_up = $4, updated_at = NOW(), updated_by = $5 WHERE id = $1 RETURNING name', [
      id, c.status, c.note, c.followUp, by,
    ])
  ).rows[0]?.name as string | undefined;

/** Also forgets the WhatsApp copies of its reply. */
export async function deleteEnquiry(id: number) {
  const name = (await query('DELETE FROM enquiries WHERE id = $1 RETURNING name', [id])).rows[0]?.name as string | undefined;
  if (name !== undefined) await query('DELETE FROM wa_messages WHERE userid = $1', [`enquiry:${id}`]);
  return name;
}

/* ── Timetable ────────────────────────────────────────────────────────── */

export interface SessionInput {
  cohort: string;
  topic: string;
  startsAt: Date;
  minutes: number;
  mode: 'online' | 'offline';
  link: string;
}

export function readSession(raw: any): SessionInput | { error: string } {
  const cohort = text(raw?.cohort, 40);
  if (!COHORT_RE.test(cohort)) return { error: 'Pick a batch from the list.' };
  const topic = text(raw.topic, 160);
  if (!topic) return { error: 'Say what the class covers, for example “Managing storage with LVM”.' };
  const startsAt = new Date(typeof raw.startsAt === 'string' ? raw.startsAt : NaN);
  if (Number.isNaN(startsAt.getTime()) || startsAt.getUTCFullYear() < 2020 || startsAt.getUTCFullYear() > 2100) return { error: 'Choose the date and time the class starts.' };
  if (!Number.isInteger(raw.minutes) || raw.minutes < 15 || raw.minutes > 600) return { error: 'A class lasts 15 minutes to 10 hours.' };
  const mode = raw.mode === 'online' ? 'online' : 'offline';
  const link = text(raw.link, 300);
  if (link && !LINK_RE.test(link)) return { error: 'The meeting link must start with https://' };
  return { cohort, topic, startsAt, minutes: raw.minutes, mode, link };
}

/** Weekday in India, where the classes are (0 = Sunday). */
const weekdayIST = (d: Date) => new Date(d.getTime() + 5.5 * 60 * 60 * 1000).getUTCDay();

/**
 * The start of each class in a series. India keeps one clock all year, so adding whole days keeps the time.
 * `weekdays` skips Saturday and Sunday; a start on a weekend moves to the next Monday.
 */
// ponytail: India-only, like fees.today(); make the zone a setting if a branch opens elsewhere.
export function sessionDates(start: Date, repeat: Repeat, count: number): Date[] {
  if (repeat === 'none') return [start];
  const out: Date[] = [];
  for (let t = start.getTime(); out.length < count; t += repeat === 'weekly' ? 7 * DAY_MS : DAY_MS) {
    const d = new Date(t);
    if (repeat === 'weekdays' && (weekdayIST(d) === 0 || weekdayIST(d) === 6)) continue;
    out.push(d);
  }
  return out;
}

export function readRepeat(raw: any): { repeat: Repeat; count: number } | { error: string } {
  const repeat = raw?.repeat ?? 'none';
  if (!oneOf(REPEATS, repeat)) return { error: 'Choose how the class repeats.' };
  const count = repeat === 'none' ? 1 : raw.count;
  if (!Number.isInteger(count) || count < 1 || count > 120) return { error: 'Add 1 to 120 classes at a time.' };
  return { repeat, count };
}

export async function addSessions(s: SessionInput, dates: Date[], by: string): Promise<number> {
  const r = await query(
    `INSERT INTO class_sessions (cohort, topic, starts_at, minutes, mode, link, created_by)
     SELECT $1, $2, unnest($3::timestamptz[]), $4, $5, $6, $7`,
    [s.cohort, s.topic, dates.map((d) => d.toISOString()), s.minutes, s.mode, s.link, by],
  );
  return r.rowCount ?? 0;
}

/** A batch's classes with how many were marked each way. */
export const listSessions = async (cohort: string) =>
  (
    await query(
      `SELECT s.id, s.cohort, s.topic, s.starts_at, s.minutes, s.mode, s.link, s.cancelled,
              count(a.*) FILTER (WHERE a.status = 'present')::int AS present,
              count(a.*) FILTER (WHERE a.status = 'late')::int AS late,
              count(a.*) FILTER (WHERE a.status = 'absent')::int AS absent
       FROM class_sessions s LEFT JOIN attendance a ON a.session_id = s.id
       WHERE s.cohort = $1 GROUP BY s.id ORDER BY s.starts_at`,
      [cohort],
    )
  ).rows;

export const changeSession = async (id: number, s: SessionInput, cancelled: boolean) =>
  (
    await query('UPDATE class_sessions SET topic = $2, starts_at = $3, minutes = $4, mode = $5, link = $6, cancelled = $7 WHERE id = $1 AND cohort = $8 RETURNING id', [
      id, s.topic, s.startsAt.toISOString(), s.minutes, s.mode, s.link, cancelled, s.cohort,
    ])
  ).rowCount === 1;

export const deleteSession = async (id: number) => (await query('DELETE FROM class_sessions WHERE id = $1 RETURNING topic', [id])).rows[0]?.topic as string | undefined;

/* ── Attendance ───────────────────────────────────────────────────────── */

export type MarkInput = { userid: string; status: Mark | 'none' };

export function readMarks(raw: unknown): MarkInput[] | { error: string } {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 500) return { error: 'Mark at least one student.' };
  const out: MarkInput[] = [];
  for (const m of raw) {
    if (!USERID_RE.test(m?.userid ?? '')) return { error: 'One of the students isn’t valid. Reload the page.' };
    if (m.status !== 'none' && !oneOf(MARKS, m.status)) return { error: 'Mark each student present, late or absent.' };
    out.push({ userid: m.userid, status: m.status });
  }
  return out;
}

export const sessionMarks = async (id: number) =>
  (await query('SELECT userid, status, marked_by, marked_at FROM attendance WHERE session_id = $1', [id])).rows as { userid: string; status: Mark }[];

/** Saves marks for one class; `none` clears a mark. False when the class is gone or cancelled. */
export async function saveMarks(id: number, marks: MarkInput[], by: string): Promise<boolean> {
  const client = await getClient();
  let sessionInfo: { cohort: string; topic: string } | null = null;
  try {
    await client.query('BEGIN');
    const s = (await client.query('SELECT cohort, topic, cancelled FROM class_sessions WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!s || s.cancelled) {
      await client.query('ROLLBACK');
      return false;
    }
    sessionInfo = { cohort: String(s.cohort), topic: String(s.topic) };
    const set = marks.filter((m) => m.status !== 'none');
    const clear = marks.filter((m) => m.status === 'none').map((m) => m.userid);
    if (clear.length) await client.query('DELETE FROM attendance WHERE session_id = $1 AND userid = ANY($2)', [id, clear]);
    if (set.length)
      await client.query(
        `INSERT INTO attendance (session_id, userid, status, marked_by)
         SELECT $1, * , $4 FROM unnest($2::text[], $3::text[])
         ON CONFLICT (session_id, userid) DO UPDATE SET status = EXCLUDED.status, marked_by = EXCLUDED.marked_by, marked_at = NOW()`,
        [id, set.map((m) => m.userid), set.map((m) => m.status), by],
      );
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  if (sessionInfo) {
    for (const m of marks) {
      if (m.status !== 'absent') continue;
      await recordInAppNotification({
        event: 'class.absent',
        userid: m.userid,
        title: `Missed class: ${sessionInfo.topic}`,
        body: `We missed you in today’s ${sessionInfo.cohort} class on “${sessionInfo.topic}”. Check the course notes and your lab, and let your instructor know if you need help catching up.`,
        link: '/course',
        dedupeKey: `class.absent:${id}:${m.userid}`,
      }).catch(() => {});
    }
  }
  return true;
}

/** Late still counts as attended. Classes nobody marked yet don't count either way. */
export function attendanceSummary(marks: { status: Mark }[]) {
  const by = (s: Mark) => marks.filter((m) => m.status === s).length;
  const held = marks.length;
  const attended = by('present') + by('late');
  return { held, attended, late: by('late'), absent: by('absent'), percent: held ? Math.round((attended / held) * 100) : null };
}

/** Each student's attendance in one batch, keyed by userid. */
export async function cohortAttendance(cohort: string) {
  const rows = (
    await query(
      `SELECT a.userid, a.status FROM attendance a JOIN class_sessions s ON s.id = a.session_id WHERE s.cohort = $1 AND NOT s.cancelled`,
      [cohort],
    )
  ).rows as { userid: string; status: Mark }[];
  const by = new Map<string, { status: Mark }[]>();
  for (const r of rows) by.set(r.userid, [...(by.get(r.userid) ?? []), r]);
  return Object.fromEntries([...by].map(([u, m]) => [u, attendanceSummary(m)]));
}

/* ── Certificates ─────────────────────────────────────────────────────── */

// No look-alike characters, so a code read off paper works first time.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const newCode = () => {
  const part = () => Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
  return `${part()}-${part()}-${part()}`;
};
export const CODE_RE = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;

export interface CertificateInput {
  userid: string;
  course: string;
  issuedOn: string;
  remark: string;
}

export function readCertificate(raw: any, now = today()): CertificateInput | { error: string } {
  if (!USERID_RE.test(raw?.userid ?? '')) return { error: 'Pick a student from the list.' };
  const course = text(raw.course, 120);
  if (!course) return { error: 'Name the course the certificate is for.' };
  if (!isDay(raw.issuedOn)) return { error: 'Choose the date of issue.' };
  if (raw.issuedOn > now) return { error: 'The date of issue is in the future.' };
  return { userid: raw.userid, course, issuedOn: raw.issuedOn, remark: text(raw.remark, 160) };
}

export async function issueCertificate(c: CertificateInput & { student: string; cohort: string }, by: string): Promise<{ id: number; code: string }> {
  for (let attempt = 0; ; attempt++) {
    try {
      const code = newCode();
      const r = await query(
        'INSERT INTO certificates (code, userid, student, course, cohort, issued_on, remark, issued_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
        [code, c.userid, c.student, c.course, c.cohort, c.issuedOn, c.remark, by],
      );
      return { id: r.rows[0].id, code };
    } catch (e) {
      // 32^12 codes make a clash all but impossible; retry a few times rather than fail on one.
      if ((e as { code?: string }).code !== '23505' || attempt >= 4) throw e;
    }
  }
}

export const listCertificates = async () =>
  (
    await query(
      `SELECT id, code, userid, student, course, cohort, issued_on::text AS issued_on, remark, issued_by, created_at, revoked_at, revoke_reason
       FROM certificates ORDER BY id DESC LIMIT 2000`,
    )
  ).rows;

export const revokeCertificate = async (id: number, reason: string, by: string) =>
  (
    await query('UPDATE certificates SET revoked_at = NOW(), revoked_by = $2, revoke_reason = $3 WHERE id = $1 AND revoked_at IS NULL RETURNING code', [id, by, reason])
  ).rows[0]?.code as string | undefined;

/** What anyone holding the code may see: no account name, no admin. */
export const publicCertificate = async (code: string) =>
  (
    await query(
      `SELECT code, student, course, cohort, issued_on::text AS issued_on, remark, revoked_at IS NOT NULL AS revoked FROM certificates WHERE code = $1`,
      [code],
    )
  ).rows[0] ?? null;

/* ── A student's own page ─────────────────────────────────────────────── */

/** Timetable, attendance, fees and certificates for one student. Only ever their own rows. */
export async function myCourse(userid: string, cohorts: string[], now = today()) {
  const [upcoming, history, enrolments, payments, certificates] = await Promise.all([
    query(
      `SELECT id, cohort, topic, starts_at, minutes, mode, link, cancelled FROM class_sessions
       WHERE cohort = ANY($1) AND starts_at + minutes * interval '1 minute' > NOW() AND starts_at < NOW() + interval '60 days'
       ORDER BY starts_at LIMIT 30`,
      [cohorts],
    ),
    query(
      `SELECT s.id, s.cohort, s.topic, s.starts_at, s.mode, a.status FROM class_sessions s
       LEFT JOIN attendance a ON a.session_id = s.id AND a.userid = $1
       WHERE (s.cohort = ANY($2) OR a.userid IS NOT NULL) AND NOT s.cancelled AND s.starts_at < NOW()
       ORDER BY s.starts_at DESC LIMIT 200`,
      [userid, cohorts],
    ),
    query(
      `SELECT e.id, c.name AS course, e.batch, e.fee, e.plan, e.status, e.created_at FROM enrolments e JOIN courses c ON c.id = e.course_id
       WHERE e.userid = $1 ORDER BY e.id DESC`,
      [userid],
    ),
    query(
      `SELECT p.id, p.enrolment_id, p.amount, p.method, p.paid_on::text AS paid_on FROM payments p JOIN enrolments e ON e.id = p.enrolment_id
       WHERE e.userid = $1 AND p.voided_at IS NULL ORDER BY p.paid_on DESC, p.id DESC`,
      [userid],
    ),
    query(`SELECT code, course, cohort, issued_on::text AS issued_on, remark FROM certificates WHERE userid = $1 AND revoked_at IS NULL ORDER BY issued_on DESC`, [userid]),
  ]);
  const marked = history.rows.filter((r) => r.status) as { status: Mark }[];
  return {
    today: now,
    upcoming: upcoming.rows,
    history: history.rows,
    attendance: attendanceSummary(marked),
    fees: enrolments.rows.map((e) => {
      const mine = payments.rows.filter((p) => p.enrolment_id === e.id);
      const paid = mine.reduce((a, p) => a + p.amount, 0);
      return { id: e.id, course: e.course, batch: e.batch, fee: e.fee, status: e.status, plan: e.plan as Instalment[], ...standing(e, paid, now), payments: mine };
    }),
    certificates: certificates.rows,
  };
}
