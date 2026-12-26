import { randomBytes } from 'node:crypto';
import { z } from 'zod/v4';
import { getClient, query } from '../database/index.js';
import { logger } from '../utils/logger.js';
import { attendanceSummary } from './academy.js';
import { activeAi, askAi, explainAi } from './ai.js';
import { isDay, today } from './fees.js';
import { asNodeToken, getPrimaryNode, nodeDecryptedToken } from './nodes.js';
import { NUMBER_ID_RE, activeWhatsAppDriver, type WaNumber } from './openwa.js';
import { visibleNoteBody } from './notes.js';
import { notify, recordInAppNotification, resolveChannels } from './notify.js';
import { publicInstitute, settings, type ClassAlerts } from './settings.js';
import { COHORT_RE, USERID_RE, listStudents } from './students.js';
import { createBroadcast, listContacts, personalise, readySender, type Recipient } from './whatsapp.js';

/**
 * Phase B institute capabilities around the lab:
 *   1. Syllabus progress tracker per batch (parsed from the course's Markdown syllabus)
 *   2. Student doubts / tickets per lab or note, with AI-drafted instructor replies
 *   3. Module feedback surveys per batch
 *   4. Automatic WhatsApp class reminders and absence check-ins through the outbox
 *   5. Placement and internship board (profiles, openings, applications)
 *   6. Red Hat certification exam centre slots and seat bookings
 *   7. Corporate training clients linked to cohorts, with read-only HR reports
 */

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => list.includes(v as T);
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
const LINK_RE = /^https?:\/\/[^\s]{3,400}$/;
const POOL_RE = /^[A-Za-z0-9._-]{0,64}$/;
const EXAM_CODE_RE = /^[A-Z0-9][A-Z0-9-]{1,15}$/;
const REDHAT_ID_RE = /^[A-Za-z0-9._@-]{2,40}$/;

/* ── 1. Syllabus progress tracker ─────────────────────────────────────── */

export interface SyllabusItem {
  key: string;
  module: string;
  title: string;
}

const slugKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80) || 'item';

/**
 * Turn a course's Markdown syllabus into a flat checklist grouped by optional Markdown headings.
 * Keys come from module + title so fixing a typo in one line doesn't reset progress on the others.
 */
export function parseSyllabusItems(markdown: string): SyllabusItem[] {
  const out: SyllabusItem[] = [];
  const seen = new Map<string, number>();
  let currentModule = '';

  for (const raw of String(markdown ?? '').split(/\r?\n/)) {
    const heading = raw.match(/^\s*#{1,4}\s+(.+?)\s*$/);
    if (heading) {
      currentModule = heading[1].replace(/[`*_~]/g, '').trim().slice(0, 100);
      continue;
    }
    const bullet = raw.match(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+?)\s*$/);
    if (!bullet) continue;
    const title = bullet[1].replace(/`([^`]+)`/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').trim().slice(0, 200);
    if (!title) continue;
    const base = `${currentModule ? `${slugKey(currentModule)}:` : ''}${slugKey(title)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    out.push({ key: n === 1 ? base : `${base}#${n}`, module: currentModule, title });
  }
  return out;
}

export async function setBatchCourse(cohort: string, courseId: number | null, by: string): Promise<boolean> {
  if (courseId === null) {
    await query('DELETE FROM batch_courses WHERE cohort = $1', [cohort]);
    return true;
  }
  const exists = (await query('SELECT 1 FROM courses WHERE id = $1', [courseId])).rowCount === 1;
  if (!exists) return false;
  await query(
    `INSERT INTO batch_courses (cohort, course_id, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (cohort) DO UPDATE SET course_id = EXCLUDED.course_id, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [cohort, courseId, by],
  );
  return true;
}

export async function getBatchSyllabus(cohort: string) {
  const row = (
    await query(
      `SELECT c.id AS course_id, c.name AS course_name, c.syllabus
       FROM batch_courses bc JOIN courses c ON c.id = bc.course_id WHERE bc.cohort = $1`,
      [cohort],
    )
  ).rows[0];
  if (!row) return null;

  const parsed = parseSyllabusItems(row.syllabus);
  const doneRows = (
    await query('SELECT item_key, covered_at, covered_by FROM syllabus_progress WHERE cohort = $1 AND course_id = $2', [cohort, row.course_id])
  ).rows;
  const doneMap = new Map<string, { covered_at: string; covered_by: string }>(doneRows.map((r) => [r.item_key, r]));

  const items = parsed.map((item) => {
    const hit = doneMap.get(item.key);
    return {
      ...item,
      covered: Boolean(hit),
      covered_at: hit?.covered_at ?? null,
      covered_by: hit?.covered_by ?? null,
    };
  });
  const coveredCount = items.filter((i) => i.covered).length;
  const totalCount = items.length;
  return {
    cohort,
    courseId: row.course_id as number,
    courseName: row.course_name as string,
    items,
    coveredCount,
    totalCount,
    percent: totalCount ? Math.round((coveredCount / totalCount) * 100) : null,
  };
}

export async function toggleSyllabusItem(cohort: string, itemKey: string, covered: boolean, by: string): Promise<{ ok: true } | { error: string }> {
  const syl = await getBatchSyllabus(cohort);
  if (!syl) return { error: 'Link a course to this batch first.' };
  if (!syl.items.some((i) => i.key === itemKey)) return { error: 'That syllabus topic wasn’t found on this course.' };
  if (covered) {
    await query(
      `INSERT INTO syllabus_progress (cohort, course_id, item_key, covered_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (cohort, course_id, item_key) DO UPDATE SET covered_at = NOW(), covered_by = EXCLUDED.covered_by`,
      [cohort, syl.courseId, itemKey, by],
    );
  } else {
    await query('DELETE FROM syllabus_progress WHERE cohort = $1 AND course_id = $2 AND item_key = $3', [cohort, syl.courseId, itemKey]);
  }
  return { ok: true };
}

/* ── 2. Doubts / tickets (with AI-drafted instructor replies) ─────────── */

export const DOUBT_STATUSES = ['open', 'answered', 'resolved'] as const;
export type DoubtStatus = (typeof DOUBT_STATUSES)[number];
export const MAX_DOUBT_ATTACHMENT_CHARS = 550_000; // ~400 KB binary PNG/JPEG/WebP encoded as base64 data URL
const DOUBT_ATTACHMENT_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export function readDoubtAttachment(raw: unknown): string | null | { error: string } {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') return { error: 'Screenshot attachment must be a base64 image data URL.' };
  const s = raw.trim();
  if (!s) return null;
  if (s.length > MAX_DOUBT_ATTACHMENT_CHARS) {
    return { error: 'Keep screenshot attachments under 400 KB.' };
  }
  if (!DOUBT_ATTACHMENT_RE.test(s)) {
    return { error: 'Screenshots must be PNG, JPEG or WebP data URLs.' };
  }
  return s;
}

export interface DoubtInput {
  subject: string;
  body: string;
  pool: string;
  noteId: number | null;
  attachment?: string | null;
}

export function readDoubtInput(raw: any): DoubtInput | { error: string } {
  const subject = text(raw?.subject, 140);
  if (subject.length < 3) return { error: 'Give your doubt a short title (at least 3 characters).' };
  const body = text(raw?.body, 8000);
  if (body.length < 3) return { error: 'Describe what you tried and what went wrong.' };
  const pool = text(raw?.pool, 64);
  if (!POOL_RE.test(pool)) return { error: 'That lab name isn’t valid.' };
  const noteId = raw?.noteId ?? null;
  if (noteId !== null && (!Number.isInteger(noteId) || noteId < 1)) return { error: 'Pick a valid document, or leave it blank.' };
  const attachment = readDoubtAttachment(raw?.attachment ?? raw?.attachment_data);
  if (attachment !== null && typeof attachment === 'object') return attachment;
  return { subject, body, pool, noteId, ...(attachment ? { attachment } : {}) };
}

export async function createDoubt(who: { userid: string; student: string; cohort: string }, d: DoubtInput): Promise<number | { error: string }> {
  const attachment = readDoubtAttachment(d.attachment);
  if (attachment !== null && typeof attachment === 'object') return attachment;
  if (d.pool) {
    const owns = (await query('SELECT 1 FROM labs WHERE pool = $1 AND username = $2', [d.pool, who.userid])).rowCount === 1;
    if (!owns) return { error: 'Pick one of your own labs, or leave the lab blank.' };
  }
  if (d.noteId !== null) {
    const body = await visibleNoteBody(d.noteId, who.userid);
    if (body === null) return { error: 'That document isn’t shared with your lab.' };
  }
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const id: number = (
      await client.query(
        'INSERT INTO doubts (userid, student, cohort, pool, note_id, subject) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
        [who.userid, who.student, who.cohort, d.pool, d.noteId, d.subject],
      )
    ).rows[0].id;
    await client.query(
      'INSERT INTO doubt_messages (doubt_id, author, from_staff, body, attachment_data) VALUES ($1, $2, FALSE, $3, $4)',
      [id, who.student, d.body, attachment],
    );
    await client.query('COMMIT');
    return id;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export const listStudentDoubts = async (userid: string) =>
  (
    await query(
      `SELECT d.id, d.subject, d.pool, d.note_id, n.title AS note_title, d.status, d.created_at, d.updated_at,
              (SELECT count(*)::int FROM doubt_messages m WHERE m.doubt_id = d.id) AS message_count,
              (SELECT m.body FROM doubt_messages m WHERE m.doubt_id = d.id ORDER BY m.id DESC LIMIT 1) AS last_body,
              (SELECT m.from_staff FROM doubt_messages m WHERE m.doubt_id = d.id ORDER BY m.id DESC LIMIT 1) AS last_from_staff
       FROM doubts d LEFT JOIN notes n ON n.id = d.note_id
       WHERE d.userid = $1 ORDER BY d.updated_at DESC, d.id DESC LIMIT 200`,
      [userid],
    )
  ).rows;

export const listAdminDoubts = async () =>
  (
    await query(
      `SELECT d.id, d.userid, d.student, d.cohort, d.pool, d.note_id, n.title AS note_title, d.subject, d.status,
              d.draft, d.draft_error, d.created_at, d.updated_at,
              (SELECT count(*)::int FROM doubt_messages m WHERE m.doubt_id = d.id) AS message_count,
              (SELECT m.body FROM doubt_messages m WHERE m.doubt_id = d.id ORDER BY m.id DESC LIMIT 1) AS last_body,
              (SELECT m.from_staff FROM doubt_messages m WHERE m.doubt_id = d.id ORDER BY m.id DESC LIMIT 1) AS last_from_staff
       FROM doubts d LEFT JOIN notes n ON n.id = d.note_id
       ORDER BY (d.status = 'open') DESC, d.updated_at DESC, d.id DESC LIMIT 500`,
    )
  ).rows;

/** Full thread. When `userid` is set, only that student's own doubt is returned, without any admin AI draft. */
export async function getDoubtThread(id: number, userid: string | null) {
  const row = (
    await query(
      `SELECT d.id, d.userid, d.student, d.cohort, d.pool, d.note_id, n.title AS note_title, d.subject, d.status,
              CASE WHEN $2::text IS NULL THEN d.draft END AS draft,
              CASE WHEN $2::text IS NULL THEN d.draft_error END AS draft_error,
              d.created_at, d.updated_at
       FROM doubts d LEFT JOIN notes n ON n.id = d.note_id
       WHERE d.id = $1 AND ($2::text IS NULL OR d.userid = $2)`,
      [id, userid],
    )
  ).rows[0];
  if (!row) return null;
  const messages = (
    await query(
      `SELECT id, author, from_staff, body, attachment_data AS attachment, attachment_data, created_at
       FROM doubt_messages WHERE doubt_id = $1 ORDER BY id`,
      [id],
    )
  ).rows;
  return { ...row, messages };
}

export async function replyToDoubt(
  id: number,
  who: { userid: string | null; author: string; fromStaff: boolean },
  rawBody: unknown,
  rawAttachment?: unknown,
): Promise<{ ok: true; student: string } | { error: string; status?: number }> {
  const body = text(rawBody, 8000);
  if (!body) return { error: 'Write a reply before sending.' };
  const attachment = readDoubtAttachment(rawAttachment);
  if (attachment !== null && typeof attachment === 'object') return attachment;
  const client = await getClient();
  let studentUserid = '';
  let studentName = '';
  let subject = '';
  let messageId = 0;
  try {
    await client.query('BEGIN');
    const d = (
      await client.query('SELECT userid, student, subject FROM doubts WHERE id = $1 AND ($2::text IS NULL OR userid = $2) FOR UPDATE', [id, who.userid])
    ).rows[0];
    if (!d) {
      await client.query('ROLLBACK');
      return { error: 'That doubt wasn’t found.', status: 404 };
    }
    studentUserid = String(d.userid);
    studentName = String(d.student);
    subject = String(d.subject);
    messageId = Number(
      (
        await client.query(
          'INSERT INTO doubt_messages (doubt_id, author, from_staff, body, attachment_data) VALUES ($1, $2, $3, $4, $5) RETURNING id',
          [id, who.author, who.fromStaff, body, attachment],
        )
      ).rows[0].id,
    );
    await client.query(
      `UPDATE doubts SET status = $2, draft = CASE WHEN $3 THEN NULL ELSE draft END, draft_error = CASE WHEN $3 THEN NULL ELSE draft_error END, updated_at = NOW()
       WHERE id = $1`,
      [id, who.fromStaff ? 'answered' : 'open', who.fromStaff],
    );
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  if (who.fromStaff && USERID_RE.test(studentUserid)) {
    const snippet = body.length > 220 ? `${body.slice(0, 217)}…` : body;
    const first = studentName.split(' ')[0] || studentName;
    await notify({
      event: 'doubt.reply',
      userid: studentUserid,
      name: studentName,
      title: `Reply on “${subject}”`,
      body: snippet,
      whatsappBody: `Hi ${first}, your instructor replied to your doubt “${subject}”:\n${snippet}`,
      link: '/course?tab=doubts',
      dedupeKey: `doubt.reply:${id}:${messageId}`,
      actor: who.author,
    }).catch((e) => logger.warn(`Doubt ${id} reply notification failed: ${(e as Error).message}`));
  }
  return { ok: true, student: studentName };
}

export async function setDoubtStatus(id: number, userid: string | null, status: unknown): Promise<boolean> {
  if (status !== 'open' && status !== 'resolved') return false;
  const r = await query(
    'UPDATE doubts SET status = $3, updated_at = NOW() WHERE id = $1 AND ($2::text IS NULL OR userid = $2)',
    [id, userid, status],
  );
  return r.rowCount === 1;
}

const DOUBT_DRAFT_SCHEMA = z.object({ reply: z.string() });

/** Draft a step-by-step instructor answer using the configured AI provider; an admin always reviews before sending. */
export async function draftDoubtReply(id: number): Promise<{ draft: string } | { error: string; status?: number }> {
  const ai = activeAi();
  if (!ai) return { error: 'Set up an AI provider on the Desk page first.' };

  const thread = await getDoubtThread(id, null);
  if (!thread) return { error: 'That doubt wasn’t found.', status: 404 };

  // Never include notes.checks — only the student-visible Markdown body of the linked note.
  const noteMarkdown =
    thread.note_id !== null ? ((await query('SELECT body FROM notes WHERE id = $1', [thread.note_id])).rows[0]?.body ?? '') : '';

  const rules = settings().study.rules.trim();
  const system = [
    'You draft practical, step-by-step answers from a Linux, Cloud and DevOps instructor to a student’s lab doubt.',
    'Keep the tone warm, direct and technical. Show exact commands or files to check where helpful, explain why a step works, and encourage the student to verify on their lab machine.',
    'If the linked document is a practice exam paper, guide their diagnostic thinking without handing over a full copy-paste exam solution.',
    rules && `Instructor guidance:\n${rules}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const convo = thread.messages
    .map((m: { author: string; from_staff: boolean; body: string }) => `${m.from_staff ? 'Instructor' : `Student (${m.author})`}: ${m.body}`)
    .join('\n\n');

  const prompt = [
    `Subject: ${thread.subject}`,
    thread.pool && `Lab pool: ${thread.pool}`,
    thread.note_title && `Document: ${thread.note_title}`,
    noteMarkdown && `Document text (excerpt):\n${String(noteMarkdown).slice(0, 6000)}`,
    `Conversation:\n${convo}`,
    'Draft the instructor’s next reply in Markdown.',
  ]
    .filter(Boolean)
    .join('\n\n');

  try {
    const out = await askAi(ai, DOUBT_DRAFT_SCHEMA, system, prompt);
    const draft = out.reply.trim().slice(0, 8000);
    await query('UPDATE doubts SET draft = $2, draft_error = NULL WHERE id = $1', [id, draft]);
    return { draft };
  } catch (e) {
    const msg = explainAi(e, ai);
    await query('UPDATE doubts SET draft_error = $2 WHERE id = $1', [id, msg]);
    return { error: msg };
  }
}

/* ── 3. Batch feedback surveys ────────────────────────────────────────── */

export const PACES = ['slow', 'right', 'fast'] as const;
export type Pace = (typeof PACES)[number];

export function readSurveyInput(raw: any): { cohort: string; title: string } | { error: string } {
  const cohort = text(raw?.cohort, 40);
  if (!COHORT_RE.test(cohort)) return { error: 'Pick a batch from the list.' };
  const title = text(raw?.title, 140);
  if (title.length < 3) return { error: 'Name the module or milestone, for example “Module 2: Storage & LVM check-in”.' };
  return { cohort, title };
}

export const createSurvey = async (s: { cohort: string; title: string }, by: string): Promise<number> =>
  (await query('INSERT INTO feedback_surveys (cohort, title, created_by) VALUES ($1, $2, $3) RETURNING id', [s.cohort, s.title, by])).rows[0].id;

export const toggleSurvey = async (id: number, active: boolean): Promise<boolean> =>
  (await query('UPDATE feedback_surveys SET active = $2 WHERE id = $1', [id, active])).rowCount === 1;

export const deleteSurvey = async (id: number): Promise<string | undefined> =>
  (await query('DELETE FROM feedback_surveys WHERE id = $1 RETURNING title', [id])).rows[0]?.title;

export async function listCohortSurveys(cohort: string) {
  const [surveys, responses] = await Promise.all([
    query('SELECT id, cohort, title, active, created_by, created_at FROM feedback_surveys WHERE cohort = $1 ORDER BY id DESC', [cohort]),
    query(
      `SELECT r.survey_id, r.userid, r.rating, r.pace, r.liked, r.improve, r.created_at
       FROM feedback_responses r JOIN feedback_surveys s ON s.id = r.survey_id
       WHERE s.cohort = $1 ORDER BY r.created_at DESC`,
      [cohort],
    ),
  ]);
  return surveys.rows.map((s) => {
    const mine = responses.rows.filter((r) => r.survey_id === s.id);
    const count = mine.length;
    const avgRating = count ? Math.round((mine.reduce((a, r) => a + r.rating, 0) / count) * 10) / 10 : null;
    const pace = {
      slow: mine.filter((r) => r.pace === 'slow').length,
      right: mine.filter((r) => r.pace === 'right').length,
      fast: mine.filter((r) => r.pace === 'fast').length,
    };
    return { ...s, responseCount: count, avgRating, pace, responses: mine };
  });
}

export interface SurveyResponseInput {
  rating: number;
  pace: Pace;
  liked: string;
  improve: string;
}

export function readSurveyResponse(raw: any): SurveyResponseInput | { error: string } {
  const rating = raw?.rating;
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { error: 'Pick a rating from 1 to 5.' };
  const pace = raw?.pace ?? 'right';
  if (!oneOf(PACES, pace)) return { error: 'Choose how the pace felt.' };
  return { rating, pace, liked: text(raw?.liked, 1000), improve: text(raw?.improve, 1000) };
}

export async function submitSurveyResponse(
  surveyId: number,
  userid: string,
  cohorts: string[],
  r: SurveyResponseInput,
): Promise<{ ok: true } | { error: string; status?: number }> {
  const s = (await query('SELECT cohort, active FROM feedback_surveys WHERE id = $1', [surveyId])).rows[0];
  if (!s || !cohorts.includes(s.cohort)) return { error: 'That feedback survey isn’t for your batch.', status: 404 };
  if (!s.active) return { error: 'This feedback survey is now closed.', status: 409 };
  await query(
    `INSERT INTO feedback_responses (survey_id, userid, rating, pace, liked, improve)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (survey_id, userid) DO UPDATE SET rating = EXCLUDED.rating, pace = EXCLUDED.pace, liked = EXCLUDED.liked, improve = EXCLUDED.improve, created_at = NOW()`,
    [surveyId, userid, r.rating, r.pace, r.liked, r.improve],
  );
  return { ok: true };
}

export const listStudentSurveys = async (userid: string, cohorts: string[]) =>
  cohorts.length === 0
    ? []
    : (
        await query(
          `SELECT s.id, s.cohort, s.title, s.created_at, r.rating, r.pace, r.liked, r.improve
           FROM feedback_surveys s
           LEFT JOIN feedback_responses r ON r.survey_id = s.id AND r.userid = $1
           WHERE s.cohort = ANY($2) AND (s.active OR r.userid IS NOT NULL)
           ORDER BY (r.userid IS NULL) DESC, s.id DESC LIMIT 20`,
          [userid, cohorts],
        )
      ).rows;

/* ── 4. Automatic WhatsApp class reminders and absence alerts ─────────── */

export function readClassAlerts(raw: any): ClassAlerts | { error: string } {
  const enabled = raw?.enabled === true;
  const numberId = text(raw?.numberId, 80);
  if (enabled && !NUMBER_ID_RE.test(numberId)) return { error: 'Pick the linked WhatsApp number to send class alerts from.' };
  const mins = Number(raw?.remindMinutesBefore ?? 60);
  if (!Number.isInteger(mins) || (mins !== 0 && (mins < 15 || mins > 1440)))
    return { error: 'Class reminder lead time must be 0 (off) or between 15 and 1,440 minutes.' };
  return { enabled, numberId, remindMinutesBefore: mins, absenceAlert: raw?.absenceAlert !== false };
}

export type RosterMember = { userid: string; name: string; cohort: string };

async function defaultRosterLoader(): Promise<RosterMember[]> {
  try {
    const primary = await getPrimaryNode();
    if (primary && nodeDecryptedToken(primary)) {
      const students = await listStudents(asNodeToken(primary));
      return students
        .filter((s) => s.enabled && (!s.expire || s.expire * 1000 > Date.now()))
        .map((s) => ({ userid: s.userid, name: `${s.firstname} ${s.lastname}`.trim() || s.username, cohort: s.cohort }));
    }
  } catch (e) {
    logger.debug(`Primary token could not list students for class alerts, using enrolment fallback: ${(e as Error).message}`);
  }
  const rows = (await query(`SELECT DISTINCT userid, student AS name, batch AS cohort FROM enrolments WHERE status = 'active'`)).rows;
  return rows.filter((r) => USERID_RE.test(r.userid));
}

const IST_TIME = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

/**
 * Queue WhatsApp reminders for classes starting within `remindMinutesBefore` minutes.
 * Stamps `reminded_at` first in a transaction so overlapping ticks or restarts never send duplicates.
 */
export async function sendDueClassReminders(
  deps: { loadRoster?: () => Promise<RosterMember[]>; resolveSender?: typeof readySender } = {},
): Promise<number> {
  const cfg = settings().classAlerts;
  if (!cfg.enabled || cfg.remindMinutesBefore <= 0) return 0;
  const channels = resolveChannels('class.reminder');
  if (!channels.inApp && !channels.whatsapp) return 0;

  let sender: WaNumber | null = null;
  if (channels.whatsapp) {
    if (!cfg.numberId && activeWhatsAppDriver().name === 'openwa') return 0;
    const resolved = await (deps.resolveSender ?? readySender)(cfg.numberId);
    if ('error' in resolved) return 0;
    sender = resolved;
  }

  const due = (
    await query(
      `UPDATE class_sessions SET reminded_at = NOW()
       WHERE id IN (
         SELECT id FROM class_sessions
         WHERE NOT cancelled AND reminded_at IS NULL
           AND starts_at > NOW() AND starts_at <= NOW() + ($1::int * interval '1 minute')
         FOR UPDATE SKIP LOCKED
       )
       RETURNING id, cohort, topic, starts_at, mode, link`,
      [cfg.remindMinutesBefore],
    )
  ).rows;
  if (!due.length) return 0;

  const [roster, contacts] = await Promise.all([(deps.loadRoster ?? defaultRosterLoader)(), listContacts()]);
  let queued = 0;

  for (const s of due) {
    const batchRoster = roster.filter((r) => r.cohort === s.cohort);
    const when = IST_TIME.format(new Date(s.starts_at));
    const where = s.mode === 'online' ? (s.link ? `Online: ${s.link}` : 'Online class') : 'Classroom session';

    if (channels.inApp) {
      for (const r of batchRoster) {
        await recordInAppNotification({
          event: 'class.reminder',
          userid: r.userid,
          title: `Class starting soon: ${s.topic}`,
          body: `Your ${s.cohort} class “${s.topic}” starts at ${when}. ${where}`,
          link: '/course',
          dedupeKey: `class.reminder:${s.id}:${r.userid}`,
        }).catch(() => {});
      }
    }

    if (channels.whatsapp && sender) {
      const recipients: Recipient[] = batchRoster
        .filter((r) => contacts[r.userid]?.phone && !contacts[r.userid]?.opted_out)
        .map((r) => ({ userid: r.userid, name: r.name.split(' ')[0] || r.name, phone: contacts[r.userid].phone! }));
      if (!recipients.length) continue;
      const body = `Hi {name}, reminder: your ${s.cohort} class “${s.topic}” starts at ${when}. ${where}`;
      await createBroadcast(sender, body, recipients, 'Exam Lab (class reminder)');
      queued += recipients.length;
    }
  }
  return queued;
}

/**
 * When an instructor saves the attendance register, queue one polite check-in for any student
 * marked absent on that session who hasn't already been alerted.
 */
export async function sendAbsenceAlertsForSession(
  sessionId: number,
  rosterNames: Map<string, string>,
  actor: string,
  resolveSender: typeof readySender = readySender,
): Promise<number> {
  const cfg = settings().classAlerts;
  if (!cfg.enabled || !cfg.absenceAlert) return 0;
  const channels = resolveChannels('class.absent');
  if (!channels.inApp && !channels.whatsapp) return 0;

  let sender: WaNumber | null = null;
  if (channels.whatsapp) {
    if (!cfg.numberId && activeWhatsAppDriver().name === 'openwa') return 0;
    const resolved = await resolveSender(cfg.numberId);
    if ('error' in resolved) return 0;
    sender = resolved;
  }

  const session = (await query('SELECT cohort, topic, cancelled FROM class_sessions WHERE id = $1', [sessionId])).rows[0];
  if (!session || session.cancelled) return 0;

  const contacts = await listContacts();
  const newlyAbsent = (
    await query(
      `UPDATE attendance SET alerted_at = NOW()
       WHERE session_id = $1 AND status = 'absent' AND alerted_at IS NULL
       RETURNING userid`,
      [sessionId],
    )
  ).rows as { userid: string }[];

  if (channels.inApp) {
    for (const r of newlyAbsent) {
      await recordInAppNotification({
        event: 'class.absent',
        userid: r.userid,
        title: `Missed class: ${session.topic}`,
        body: `We missed you in today’s ${session.cohort} class on “${session.topic}”. Check the course notes and your lab, and let your instructor know if you need help catching up.`,
        link: '/course',
        dedupeKey: `class.absent:${sessionId}:${r.userid}`,
      }).catch(() => {});
    }
  }

  if (!channels.whatsapp || !sender) return 0;

  const recipients: Recipient[] = newlyAbsent
    .filter((r) => contacts[r.userid]?.phone && !contacts[r.userid]?.opted_out)
    .map((r) => {
      const full = rosterNames.get(r.userid) ?? r.userid.replace(/@pve$/, '');
      return { userid: r.userid, name: full.split(' ')[0] || full, phone: contacts[r.userid].phone! };
    });
  if (!recipients.length) return 0;

  const body = personalise(
    `Hi {name}, we missed you in today’s ${session.cohort} class on “${session.topic}”. Check the course notes and your lab, and let your instructor know if you need help catching up.`,
    '{name}',
  );
  await createBroadcast(sender, body, recipients, actor);
  return recipients.length;
}

/* ── 5. Placement and internship board ────────────────────────────────── */

export const JOB_KINDS = ['job', 'internship'] as const;
export const JOB_MODES = ['onsite', 'hybrid', 'remote'] as const;
export const APP_STATUSES = ['applied', 'shortlisted', 'interview', 'offered', 'placed', 'rejected'] as const;
export type JobKind = (typeof JOB_KINDS)[number];
export type JobMode = (typeof JOB_MODES)[number];
export type ApplicationStatus = (typeof APP_STATUSES)[number];

export interface StudentProfileInput {
  headline: string;
  skills: string;
  experience: string;
  resumeUrl: string;
  githubUrl: string;
  linkedinUrl: string;
  openToWork: boolean;
}

export function readStudentProfile(raw: any): StudentProfileInput | { error: string } {
  const resumeUrl = text(raw?.resumeUrl, 400);
  const githubUrl = text(raw?.githubUrl, 400);
  const linkedinUrl = text(raw?.linkedinUrl, 400);
  for (const [label, url] of [
    ['Resume link', resumeUrl],
    ['GitHub link', githubUrl],
    ['LinkedIn link', linkedinUrl],
  ] as const) {
    if (url && !LINK_RE.test(url)) return { error: `${label} must start with https://` };
  }
  return {
    headline: text(raw?.headline, 140),
    skills: text(raw?.skills, 400),
    experience: text(raw?.experience, 1000),
    resumeUrl,
    githubUrl,
    linkedinUrl,
    openToWork: raw?.openToWork !== false,
  };
}

export const getStudentProfile = async (userid: string) =>
  (await query('SELECT * FROM student_profiles WHERE userid = $1', [userid])).rows[0] ?? {
    userid,
    headline: '',
    skills: '',
    experience: '',
    resume_url: '',
    github_url: '',
    linkedin_url: '',
    open_to_work: true,
    updated_at: null,
  };

export async function saveStudentProfile(userid: string, p: StudentProfileInput): Promise<void> {
  await query(
    `INSERT INTO student_profiles (userid, headline, skills, experience, resume_url, github_url, linkedin_url, open_to_work)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (userid) DO UPDATE SET
       headline = EXCLUDED.headline, skills = EXCLUDED.skills, experience = EXCLUDED.experience,
       resume_url = EXCLUDED.resume_url, github_url = EXCLUDED.github_url, linkedin_url = EXCLUDED.linkedin_url,
       open_to_work = EXCLUDED.open_to_work, updated_at = NOW()`,
    [userid, p.headline, p.skills, p.experience, p.resumeUrl, p.githubUrl, p.linkedinUrl, p.openToWork],
  );
}

export interface PlacementJobInput {
  title: string;
  company: string;
  location: string;
  kind: JobKind;
  mode: JobMode;
  ctc: string;
  skills: string;
  description: string;
  applyBy: string | null;
  cohorts: string[];
  active: boolean;
}

export function readPlacementJob(raw: any): PlacementJobInput | { error: string } {
  const title = text(raw?.title, 120);
  if (title.length < 2) return { error: 'Give the role a title, for example “Junior Linux Administrator”.' };
  const company = text(raw?.company, 120);
  if (company.length < 2) return { error: 'Enter the hiring company’s name.' };
  const kind = raw?.kind ?? 'job';
  if (!oneOf(JOB_KINDS, kind)) return { error: 'Choose Job or Internship.' };
  const mode = raw?.mode ?? 'onsite';
  if (!oneOf(JOB_MODES, mode)) return { error: 'Choose Onsite, Hybrid or Remote.' };
  const applyBy = raw?.applyBy || null;
  if (applyBy !== null && !isDay(applyBy)) return { error: 'Choose a real closing date, or leave it empty.' };
  const cohortsRaw = raw?.cohorts ?? [];
  if (!Array.isArray(cohortsRaw) || cohortsRaw.length > 50 || !cohortsRaw.every((c) => typeof c === 'string' && COHORT_RE.test(c)))
    return { error: 'The batch filter isn’t valid.' };
  return {
    title,
    company,
    location: text(raw?.location, 120),
    kind,
    mode,
    ctc: text(raw?.ctc, 80),
    skills: text(raw?.skills, 400),
    description: text(raw?.description, 4000),
    applyBy,
    cohorts: [...new Set(cohortsRaw as string[])],
    active: raw?.active !== false,
  };
}

export async function savePlacementJob(id: number | null, j: PlacementJobInput, by: string): Promise<number | null> {
  const vals = [j.title, j.company, j.location, j.kind, j.mode, j.ctc, j.skills, j.description, j.applyBy, j.cohorts, j.active];
  const r =
    id === null
      ? await query(
          `INSERT INTO placement_jobs (title, company, location, kind, mode, ctc, skills, description, apply_by, cohorts, active, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
          [...vals, by],
        )
      : await query(
          `UPDATE placement_jobs SET title=$1, company=$2, location=$3, kind=$4, mode=$5, ctc=$6, skills=$7, description=$8,
                                     apply_by=$9, cohorts=$10, active=$11 WHERE id=$12 RETURNING id`,
          [...vals, id],
        );
  return r.rows[0]?.id ?? null;
}

export const deletePlacementJob = async (id: number): Promise<string | undefined> =>
  (await query('DELETE FROM placement_jobs WHERE id = $1 RETURNING title', [id])).rows[0]?.title;

export async function listAdminPlacements() {
  const [jobs, applications, profiles] = await Promise.all([
    query(
      `SELECT id, title, company, location, kind, mode, ctc, skills, description, apply_by::text AS apply_by, cohorts, active, created_by, created_at
       FROM placement_jobs ORDER BY active DESC, id DESC`,
    ),
    query(
      `SELECT a.id, a.job_id, a.userid, a.student, a.cohort, a.note, a.status, a.admin_note, a.created_at, a.updated_at,
              p.headline, p.skills AS profile_skills, p.resume_url, p.github_url, p.linkedin_url
       FROM placement_applications a LEFT JOIN student_profiles p ON p.userid = a.userid
       ORDER BY a.id DESC`,
    ),
    query('SELECT * FROM student_profiles ORDER BY updated_at DESC'),
  ]);
  return { jobs: jobs.rows, applications: applications.rows, profiles: profiles.rows };
}

export async function listStudentPlacements(userid: string, cohorts: string[]) {
  const [profile, jobs, applications] = await Promise.all([
    getStudentProfile(userid),
    query(
      `SELECT id, title, company, location, kind, mode, ctc, skills, description, apply_by::text AS apply_by, created_at
       FROM placement_jobs
       WHERE active AND (cardinality(cohorts) = 0 OR cohorts && $1::text[])
       ORDER BY id DESC`,
      [cohorts],
    ),
    query(
      `SELECT a.id, a.job_id, j.title, j.company, j.kind, j.location, j.ctc, a.note, a.status, a.admin_note, a.created_at, a.updated_at
       FROM placement_applications a JOIN placement_jobs j ON j.id = a.job_id
       WHERE a.userid = $1 ORDER BY a.id DESC`,
      [userid],
    ),
  ]);
  return { profile, jobs: jobs.rows, applications: applications.rows };
}

export async function applyToPlacement(
  jobId: number,
  who: { userid: string; student: string; cohorts: string[] },
  rawNote: unknown,
  now = today(),
): Promise<{ id: number } | { error: string; status?: number }> {
  const job = (
    await query('SELECT id, active, apply_by::text AS apply_by, cohorts FROM placement_jobs WHERE id = $1', [jobId])
  ).rows[0];
  if (!job || !job.active || (job.cohorts.length > 0 && !job.cohorts.some((c: string) => who.cohorts.includes(c))))
    return { error: 'This opening is no longer accepting applications.', status: 404 };
  if (job.apply_by && job.apply_by < now) return { error: 'The closing date for this opening has passed.', status: 409 };
  try {
    const id: number = (
      await query(
        `INSERT INTO placement_applications (job_id, userid, student, cohort, note)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [jobId, who.userid, who.student, who.cohorts[0] ?? '', text(rawNote, 1000)],
      )
    ).rows[0].id;
    return { id };
  } catch (e) {
    if ((e as { code?: string }).code === '23505') return { error: 'You have already applied for this opening.', status: 409 };
    throw e;
  }
}

const STAGE_LABEL: Record<ApplicationStatus, string> = {
  applied: 'Applied',
  shortlisted: 'Shortlisted',
  interview: 'Interview scheduled',
  offered: 'Offer made',
  placed: 'Placed',
  rejected: 'Not selected',
};

export async function updatePlacementApplication(
  id: number,
  raw: any,
): Promise<{ student: string; status: ApplicationStatus } | { error: string; status?: number }> {
  const st = raw?.status;
  if (!oneOf(APP_STATUSES, st)) return { error: 'Choose a valid application stage.' };
  const adminNote = text(raw?.adminNote, 1000);
  const r = await query(
    `UPDATE placement_applications a
     SET status = $2, admin_note = $3, updated_at = NOW()
     FROM placement_jobs j
     WHERE a.id = $1 AND j.id = a.job_id
     RETURNING a.userid, a.student, j.title, j.company`,
    [id, st, adminNote],
  );
  const row = r.rows[0];
  if (!row) return { error: 'That application wasn’t found.', status: 404 };

  const studentUserid = String(row.userid);
  const studentName = String(row.student);
  if (USERID_RE.test(studentUserid)) {
    const stageText = STAGE_LABEL[st];
    const first = studentName.split(' ')[0] || studentName;
    const body = adminNote
      ? `${row.title} — ${adminNote}`
      : `Your application for ${row.title} at ${row.company} is now marked “${stageText}”.`;
    await notify({
      event: 'placement.stage',
      userid: studentUserid,
      name: studentName,
      title: `${row.company}: ${stageText}`,
      body,
      whatsappBody: `Hi ${first}, placement update for ${row.title} at ${row.company}: ${stageText}.${adminNote ? ` Note: ${adminNote}` : ''}`,
      link: '/course?tab=placements',
      actor: 'Exam Lab (placements)',
    }).catch((e) => logger.warn(`Placement application ${id} notification failed: ${(e as Error).message}`));
  }

  return { student: studentName, status: st };
}

/* ── 6. Red Hat certification exam centre bookings ────────────────────── */

export const BOOKING_STATUSES = ['requested', 'confirmed', 'cancelled', 'completed'] as const;
export const BOOKING_RESULTS = ['pending', 'pass', 'fail', 'noshow'] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];
export type BookingResult = (typeof BOOKING_RESULTS)[number];

export interface ExamSlotInput {
  examCode: string;
  title: string;
  startsAt: Date;
  minutes: number;
  seats: number;
  room: string;
  note: string;
  active: boolean;
}

export function readExamSlot(raw: any): ExamSlotInput | { error: string } {
  const examCode = text(raw?.examCode, 16).toUpperCase();
  if (!EXAM_CODE_RE.test(examCode)) return { error: 'Enter the exam code, for example EX200, EX294 or EX280.' };
  const title = text(raw?.title, 120);
  if (title.length < 2) return { error: 'Give the exam a title, for example “Red Hat Certified System Administrator”.' };
  const startsAt = new Date(typeof raw?.startsAt === 'string' ? raw.startsAt : NaN);
  if (Number.isNaN(startsAt.getTime()) || startsAt.getUTCFullYear() < 2020 || startsAt.getUTCFullYear() > 2100)
    return { error: 'Choose the date and time of the exam slot.' };
  if (!Number.isInteger(raw?.minutes) || raw.minutes < 30 || raw.minutes > 600)
    return { error: 'Exam duration must be between 30 and 600 minutes.' };
  if (!Number.isInteger(raw?.seats) || raw.seats < 1 || raw.seats > 100)
    return { error: 'Seats must be between 1 and 100.' };
  return {
    examCode,
    title,
    startsAt,
    minutes: raw.minutes,
    seats: raw.seats,
    room: text(raw.room, 120),
    note: text(raw.note, 500),
    active: raw.active !== false,
  };
}

export async function saveExamSlot(id: number | null, s: ExamSlotInput, by: string): Promise<number | null> {
  const vals = [s.examCode, s.title, s.startsAt.toISOString(), s.minutes, s.seats, s.room, s.note, s.active];
  const r =
    id === null
      ? await query(
          `INSERT INTO exam_slots (exam_code, title, starts_at, minutes, seats, room, note, active, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [...vals, by],
        )
      : await query(
          `UPDATE exam_slots SET exam_code=$1, title=$2, starts_at=$3, minutes=$4, seats=$5, room=$6, note=$7, active=$8
           WHERE id=$9 RETURNING id`,
          [...vals, id],
        );
  return r.rows[0]?.id ?? null;
}

export const deleteExamSlot = async (id: number): Promise<string | null> =>
  (await query('DELETE FROM exam_slots WHERE id = $1 RETURNING exam_code', [id])).rows[0]?.exam_code ?? null;

export async function listAdminExamCentre() {
  const [slots, bookings] = await Promise.all([
    query(
      `SELECT s.id, s.exam_code, s.title, s.starts_at, s.minutes, s.seats, s.room, s.note, s.active, s.created_at,
              count(b.*) FILTER (WHERE b.status IN ('requested', 'confirmed', 'completed'))::int AS booked
       FROM exam_slots s LEFT JOIN exam_bookings b ON b.slot_id = s.id
       GROUP BY s.id ORDER BY s.starts_at DESC, s.id DESC`,
    ),
    query(
      `SELECT b.id, b.slot_id, s.exam_code, s.title AS slot_title, s.starts_at, b.userid, b.student, b.cohort,
              b.redhat_id, b.status, b.result, b.score, b.admin_note, b.created_at, b.updated_at
       FROM exam_bookings b JOIN exam_slots s ON s.id = b.slot_id
       ORDER BY (b.status = 'requested') DESC, s.starts_at DESC, b.id DESC`,
    ),
  ]);
  return { slots: slots.rows, bookings: bookings.rows };
}

export async function listStudentExamCentre(userid: string) {
  const [slots, bookings] = await Promise.all([
    query(
      `SELECT s.id, s.exam_code, s.title, s.starts_at, s.minutes, s.seats, s.room, s.note,
              GREATEST(0, s.seats - count(b.*) FILTER (WHERE b.status IN ('requested', 'confirmed', 'completed'))::int)::int AS seats_left
       FROM exam_slots s LEFT JOIN exam_bookings b ON b.slot_id = s.id
       WHERE s.active AND s.starts_at > NOW()
       GROUP BY s.id ORDER BY s.starts_at`,
    ),
    query(
      `SELECT b.id, b.slot_id, s.exam_code, s.title, s.starts_at, s.minutes, s.room,
              b.redhat_id, b.status, b.result, b.score, b.admin_note, b.created_at
       FROM exam_bookings b JOIN exam_slots s ON s.id = b.slot_id
       WHERE b.userid = $1 ORDER BY s.starts_at DESC, b.id DESC`,
      [userid],
    ),
  ]);
  return { slots: slots.rows, bookings: bookings.rows };
}

export async function bookExamSlot(
  slotId: number,
  who: { userid: string; student: string; cohort: string },
  rawRedhatId: unknown,
): Promise<{ id: number } | { error: string; status?: number }> {
  const redhatId = text(rawRedhatId, 40);
  if (!REDHAT_ID_RE.test(redhatId))
    return { error: 'Enter your Red Hat login / certification ID (2–40 letters, digits, ., _, - or @).' };

  const client = await getClient();
  try {
    await client.query('BEGIN');
    const slot = (
      await client.query('SELECT id, seats, active, starts_at > NOW() AS upcoming FROM exam_slots WHERE id = $1 FOR UPDATE', [slotId])
    ).rows[0];
    if (!slot || !slot.active || !slot.upcoming) {
      await client.query('ROLLBACK');
      return { error: 'This exam slot is no longer open for booking.', status: 409 };
    }
    const existing = (
      await client.query('SELECT id, status FROM exam_bookings WHERE slot_id = $1 AND userid = $2 FOR UPDATE', [slotId, who.userid])
    ).rows[0];
    if (existing && existing.status !== 'cancelled') {
      await client.query('ROLLBACK');
      return { error: 'You already have a booking for this slot.', status: 409 };
    }
    const taken = (
      await client.query(
        `SELECT count(*)::int AS n FROM exam_bookings WHERE slot_id = $1 AND status IN ('requested', 'confirmed', 'completed')`,
        [slotId],
      )
    ).rows[0].n;
    if (taken >= slot.seats) {
      await client.query('ROLLBACK');
      return { error: 'All seats in this slot are taken. Pick another date or ask the exam coordinator.', status: 409 };
    }
    const id: number = existing
      ? (
          await client.query(
            `UPDATE exam_bookings SET status = 'requested', result = 'pending', score = NULL, redhat_id = $2, student = $3, cohort = $4, updated_at = NOW()
             WHERE id = $1 RETURNING id`,
            [existing.id, redhatId, who.student, who.cohort],
          )
        ).rows[0].id
      : (
          await client.query(
            `INSERT INTO exam_bookings (slot_id, userid, student, cohort, redhat_id)
             VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [slotId, who.userid, who.student, who.cohort, redhatId],
          )
        ).rows[0].id;
    await client.query('COMMIT');
    return { id };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function cancelOwnExamBooking(id: number, userid: string): Promise<boolean> {
  const r = await query(
    `UPDATE exam_bookings b SET status = 'cancelled', updated_at = NOW()
     FROM exam_slots s
     WHERE b.id = $1 AND b.userid = $2 AND b.slot_id = s.id AND b.status = 'requested' AND s.starts_at > NOW()`,
    [id, userid],
  );
  return r.rowCount === 1;
}

export async function updateExamBooking(
  id: number,
  raw: any,
): Promise<{ student: string; status: BookingStatus } | { error: string; status?: number }> {
  if (!oneOf(BOOKING_STATUSES, raw?.status)) return { error: 'Choose a valid booking status.' };
  const result = raw?.result ?? 'pending';
  if (!oneOf(BOOKING_RESULTS, result)) return { error: 'Choose a valid exam result.' };
  const score = raw?.score === null || raw?.score === undefined || raw?.score === '' ? null : Number(raw.score);
  if (score !== null && (!Number.isInteger(score) || score < 0 || score > 300))
    return { error: 'Score must be a whole number from 0 to 300, or empty.' };
  const adminNote = text(raw?.adminNote, 500);
  const r = await query(
    `UPDATE exam_bookings
     SET status = $2, result = $3, score = $4, admin_note = $5, updated_at = NOW()
     WHERE id = $1
     RETURNING userid, student, (SELECT exam_code FROM exam_slots s WHERE s.id = exam_bookings.slot_id) AS exam_code`,
    [id, raw.status, result, score, adminNote],
  );
  if (!r.rows[0]) return { error: 'That booking wasn’t found.', status: 404 };
  const row = r.rows[0];
  if (result === 'pass' && USERID_RE.test(String(row.userid ?? ''))) {
    const { queueGoogleReviewRequest } = await import('./growth.js');
    await queueGoogleReviewRequest(
      String(row.userid),
      String(row.student),
      `passing ${String(row.exam_code || 'your Red Hat certification exam')}`,
    ).catch((e) => logger.warn(`Auto Google review request on exam pass failed: ${(e as Error).message}`));
  }
  return { student: row.student as string, status: raw.status };
}

/* ── 7. Corporate batches and client reports ──────────────────────────── */

export const newPortalCode = () => randomBytes(12).toString('base64url');
export const PORTAL_CODE_RE = /^[A-Za-z0-9_-]{12,32}$/;
const CORP_GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export interface CorporateClientInput {
  company: string;
  contactName: string;
  email: string;
  phone: string;
  cohorts: string[];
  portalEnabled: boolean;
  note: string;
  expiresAt?: string | null;
  contractValue?: number;
  poNumber?: string;
  headcount?: number;
  startsOn?: string | null;
  endsOn?: string | null;
  invoicedAmount?: number;
  paidAmount?: number;
  billingGstin?: string;
  notes?: string;
}

export function readCorporateClient(raw: any): CorporateClientInput | { error: string } {
  const company = text(raw?.company, 120);
  if (company.length < 2) return { error: 'Enter the client company’s name.' };
  const email = text(raw?.email, 200);
  if (email && !EMAIL_RE.test(email)) return { error: 'That email address doesn’t look right.' };
  const cohortsRaw = raw?.cohorts ?? [];
  if (!Array.isArray(cohortsRaw) || cohortsRaw.length === 0 || cohortsRaw.length > 25 || !cohortsRaw.every((c) => typeof c === 'string' && COHORT_RE.test(c)))
    return { error: 'Pick at least one batch (cohort) belonging to this corporate client.' };

  let expiresAt: string | null = null;
  const rawExp = raw?.expiresAt ?? raw?.expires_at;
  if (rawExp !== undefined && rawExp !== null && rawExp !== '') {
    if (isDay(rawExp)) {
      expiresAt = new Date(`${rawExp}T23:59:59+05:30`).toISOString();
    } else if (typeof rawExp === 'string') {
      const d = new Date(rawExp);
      if (Number.isNaN(d.getTime()) || d.getUTCFullYear() < 2020 || d.getUTCFullYear() > 2100) {
        return { error: 'Choose a valid expiry date for the report link, or leave it empty.' };
      }
      expiresAt = d.toISOString();
    } else {
      return { error: 'Choose a valid expiry date for the report link, or leave it empty.' };
    }
  }

  const readMoneyOpt = (val: unknown, label: string): number | { error: string } => {
    if (val === undefined || val === null || val === '') return 0;
    const n = Number(val);
    if (!Number.isInteger(n) || n < 0 || n > 100_000_000) {
      return { error: `${label} must be a whole number of rupees (0 to 10 crore).` };
    }
    return n;
  };

  const contractValue = readMoneyOpt(raw?.contractValue ?? raw?.contract_value, 'Contract value');
  if (typeof contractValue !== 'number') return contractValue;

  const invoicedAmount = readMoneyOpt(raw?.invoicedAmount ?? raw?.invoiced_amount, 'Invoiced amount');
  if (typeof invoicedAmount !== 'number') return invoicedAmount;

  const paidAmount = readMoneyOpt(raw?.paidAmount ?? raw?.paid_amount, 'Paid amount');
  if (typeof paidAmount !== 'number') return paidAmount;

  const rawHeadcount = raw?.headcount;
  const headcount = rawHeadcount === undefined || rawHeadcount === null || rawHeadcount === '' ? 0 : Number(rawHeadcount);
  if (!Number.isInteger(headcount) || headcount < 0 || headcount > 100_000) {
    return { error: 'Headcount must be a whole number of learners (0 or more).' };
  }

  const rawStart = raw?.startsOn ?? raw?.starts_on ?? null;
  const startsOn = rawStart === null || rawStart === '' ? null : String(rawStart);
  if (startsOn !== null && !isDay(startsOn)) {
    return { error: 'Choose a valid contract start date (YYYY-MM-DD), or leave it empty.' };
  }

  const rawEnd = raw?.endsOn ?? raw?.ends_on ?? null;
  const endsOn = rawEnd === null || rawEnd === '' ? null : String(rawEnd);
  if (endsOn !== null && !isDay(endsOn)) {
    return { error: 'Choose a valid contract end date (YYYY-MM-DD), or leave it empty.' };
  }
  if (startsOn && endsOn && endsOn < startsOn) {
    return { error: 'The contract end date cannot be before its start date.' };
  }

  const billingGstin = text(raw?.billingGstin ?? raw?.billing_gstin, 15).toUpperCase();
  if (billingGstin && !CORP_GSTIN_RE.test(billingGstin)) {
    return { error: 'Enter a valid 15-character client GSTIN, or leave it empty.' };
  }

  return {
    company,
    contactName: text(raw?.contactName, 100),
    email,
    phone: text(raw?.phone, 40),
    cohorts: [...new Set(cohortsRaw as string[])],
    portalEnabled: raw?.portalEnabled !== false,
    note: text(raw?.note, 1000),
    expiresAt,
    contractValue,
    poNumber: text(raw?.poNumber ?? raw?.po_number, 80),
    headcount,
    startsOn,
    endsOn,
    invoicedAmount,
    paidAmount,
    billingGstin,
    notes: text(raw?.notes, 4000),
  };
}

export async function saveCorporateClient(id: number | null, c: CorporateClientInput, by: string): Promise<{ id: number; portalCode: string } | null> {
  const contractVals = [
    c.contractValue ?? 0,
    c.poNumber ?? '',
    c.headcount ?? 0,
    c.startsOn ?? null,
    c.endsOn ?? null,
    c.invoicedAmount ?? 0,
    c.paidAmount ?? 0,
    c.billingGstin ?? '',
    c.notes ?? '',
  ];
  if (id === null) {
    const code = newPortalCode();
    const r = await query(
      `INSERT INTO corporate_clients (
         company, contact_name, email, phone, cohorts, portal_code, portal_enabled, note, expires_at,
         contract_value, po_number, headcount, starts_on, ends_on, invoiced_amount, paid_amount, billing_gstin, notes,
         created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       RETURNING id, portal_code`,
      [c.company, c.contactName, c.email, c.phone, c.cohorts, code, c.portalEnabled, c.note, c.expiresAt ?? null, ...contractVals, by],
    );
    return { id: r.rows[0].id, portalCode: r.rows[0].portal_code };
  }
  const r = await query(
    `UPDATE corporate_clients
     SET company=$1, contact_name=$2, email=$3, phone=$4, cohorts=$5, portal_enabled=$6, note=$7, expires_at=$8,
         contract_value=$9, po_number=$10, headcount=$11, starts_on=$12, ends_on=$13,
         invoiced_amount=$14, paid_amount=$15, billing_gstin=$16, notes=$17
     WHERE id=$18 RETURNING id, portal_code`,
    [c.company, c.contactName, c.email, c.phone, c.cohorts, c.portalEnabled, c.note, c.expiresAt ?? null, ...contractVals, id],
  );
  return r.rows[0] ? { id: r.rows[0].id, portalCode: r.rows[0].portal_code } : null;
}

export async function rotateCorporateCode(id: number): Promise<string | null> {
  const code = newPortalCode();
  const r = await query('UPDATE corporate_clients SET portal_code = $2 WHERE id = $1 RETURNING portal_code', [id, code]);
  return r.rows[0]?.portal_code ?? null;
}

export const deleteCorporateClient = async (id: number): Promise<string | undefined> =>
  (await query('DELETE FROM corporate_clients WHERE id = $1 RETURNING company', [id])).rows[0]?.company;

export const listCorporateClients = async () =>
  (
    await query(
      `SELECT id, company, contact_name, email, phone, cohorts, portal_code, portal_enabled, note,
              expires_at, views_count, last_viewed_at,
              contract_value, po_number, headcount,
              starts_on::text AS starts_on, ends_on::text AS ends_on,
              invoiced_amount, paid_amount, billing_gstin, notes,
              created_by, created_at
       FROM corporate_clients ORDER BY company, id DESC`,
    )
  ).rows;

/**
 * Compile a batch training report for one corporate client across its cohorts.
 * Scopes learner lab hours (`point_ledger` negative usage rows) and practice exam attempts to the cohort's
 * class session date window (`MIN(starts_at) - 7 days` .. `MAX(starts_at) + 30 days`) when sessions exist.
 */
export async function buildCorporateReport(
  clientRow: { id: number; company: string; contact_name: string; cohorts: string[] },
  liveRoster?: RosterMember[],
) {
  const cohorts = clientRow.cohorts;
  const [sessions, marks, syllabi, certs, enrolNames, dbPeople] = await Promise.all([
    query('SELECT id, cohort, topic, starts_at, minutes, cancelled FROM class_sessions WHERE cohort = ANY($1) ORDER BY starts_at', [cohorts]),
    query(
      `SELECT s.cohort, a.userid, a.status FROM attendance a
       JOIN class_sessions s ON s.id = a.session_id
       WHERE s.cohort = ANY($1) AND NOT s.cancelled`,
      [cohorts],
    ),
    Promise.all(cohorts.map((c) => getBatchSyllabus(c))),
    query(
      `SELECT userid, student, code, course, cohort, issued_on::text AS issued_on
       FROM certificates WHERE cohort = ANY($1) AND revoked_at IS NULL ORDER BY issued_on DESC`,
      [cohorts],
    ),
    query('SELECT DISTINCT userid, student, batch AS cohort FROM enrolments WHERE batch = ANY($1)', [cohorts]),
    query('SELECT userid, username, firstname, lastname, cohort FROM people WHERE cohort = ANY($1)', [cohorts]),
  ]);

  const activeSessionTimes = sessions.rows
    .filter((s) => !s.cancelled)
    .map((s) => new Date(s.starts_at).getTime())
    .filter((ms) => !Number.isNaN(ms));

  const DAY = 24 * 60 * 60 * 1000;
  const windowStart = activeSessionTimes.length ? new Date(Math.min(...activeSessionTimes) - 7 * DAY).toISOString() : null;
  const windowEnd = activeSessionTimes.length ? new Date(Math.max(...activeSessionTimes) + 30 * DAY).toISOString() : null;

  const [points, attempts] =
    windowStart && windowEnd
      ? await Promise.all([
          query(
            `SELECT userid, COALESCE(SUM(-delta_seconds), 0)::bigint AS total_used_seconds
             FROM point_ledger
             WHERE delta_seconds < 0 AND at >= $1::timestamptz AND at <= $2::timestamptz
             GROUP BY userid`,
            [windowStart, windowEnd],
          ),
          query(
            `SELECT userid, count(*)::int AS runs,
                    MAX((grade->>'score')::int) FILTER (WHERE grade_state = 'done' AND grade ? 'score') AS best_score,
                    MAX((grade->>'maxScore')::int) FILTER (WHERE grade_state = 'done' AND grade ? 'maxScore') AS max_score
             FROM exam_attempts
             WHERE started_at >= $1::timestamptz AND started_at <= $2::timestamptz
             GROUP BY userid`,
            [windowStart, windowEnd],
          ),
        ])
      : await Promise.all([
          query(
            `SELECT COALESCE(l.userid, sp.userid) AS userid,
                    COALESCE(l.used_seconds, sp.total_used_seconds, 0)::bigint AS total_used_seconds
             FROM (
               SELECT userid, SUM(-delta_seconds)::bigint AS used_seconds
               FROM point_ledger WHERE delta_seconds < 0 GROUP BY userid
             ) l
             FULL OUTER JOIN student_points sp ON sp.userid = l.userid`,
          ),
          query(
            `SELECT userid, count(*)::int AS runs,
                    MAX((grade->>'score')::int) FILTER (WHERE grade_state = 'done' AND grade ? 'score') AS best_score,
                    MAX((grade->>'maxScore')::int) FILTER (WHERE grade_state = 'done' AND grade ? 'maxScore') AS max_score
             FROM exam_attempts GROUP BY userid`,
          ),
        ]);

  // Build participant list from live Proxmox roster when available, app-owned people, plus anyone with records in these cohorts.
  const participants = new Map<string, { userid: string; name: string; cohort: string }>();
  for (const r of liveRoster ?? []) {
    if (cohorts.includes(r.cohort)) participants.set(r.userid, r);
  }
  for (const p of dbPeople.rows) {
    if (USERID_RE.test(p.userid) && !participants.has(p.userid)) {
      const full = `${p.firstname ?? ''} ${p.lastname ?? ''}`.trim() || p.username;
      participants.set(p.userid, { userid: p.userid, name: full, cohort: p.cohort });
    }
  }
  for (const r of enrolNames.rows) {
    if (USERID_RE.test(r.userid) && !participants.has(r.userid)) participants.set(r.userid, { userid: r.userid, name: r.student, cohort: r.cohort });
  }
  for (const c of certs.rows) {
    if (USERID_RE.test(c.userid) && !participants.has(c.userid)) participants.set(c.userid, { userid: c.userid, name: c.student, cohort: c.cohort });
  }
  for (const m of marks.rows) {
    if (USERID_RE.test(m.userid) && !participants.has(m.userid))
      participants.set(m.userid, { userid: m.userid, name: m.userid.replace(/@pve$/, ''), cohort: m.cohort });
  }

  const usedMap = new Map<string, number>(points.rows.map((r) => [r.userid, Number(r.total_used_seconds ?? 0)]));
  const examMap = new Map<string, { runs: number; best_score: number | null; max_score: number | null }>(
    attempts.rows.map((r) => [r.userid, r]),
  );

  const learners = [...participants.values()]
    .sort((a, b) => a.cohort.localeCompare(b.cohort) || a.name.localeCompare(b.name))
    .map((p) => {
      const myMarks = marks.rows.filter((m) => m.userid === p.userid);
      const att = attendanceSummary(myMarks);
      const ex = examMap.get(p.userid);
      const myCerts = certs.rows
        .filter((c) => c.userid === p.userid)
        .map((c) => ({ code: c.code, course: c.course, issued_on: c.issued_on }));
      return {
        username: p.userid.replace(/@pve$/, ''),
        name: p.name,
        cohort: p.cohort,
        attendance: att,
        labHours: Math.round(((usedMap.get(p.userid) ?? 0) / 3600) * 10) / 10,
        examRuns: ex?.runs ?? 0,
        bestScore: ex?.best_score ?? null,
        maxScore: ex?.max_score ?? null,
        certificates: myCerts,
      };
    });

  const batches = cohorts.map((cohort, idx) => {
    const held = sessions.rows.filter((s) => s.cohort === cohort && !s.cancelled && Date.parse(s.starts_at) <= Date.now()).length;
    const total = sessions.rows.filter((s) => s.cohort === cohort && !s.cancelled).length;
    const syl = syllabi[idx];
    return {
      cohort,
      sessionsHeld: held,
      sessionsScheduled: total,
      courseName: syl?.courseName ?? null,
      syllabusCovered: syl?.coveredCount ?? 0,
      syllabusTotal: syl?.totalCount ?? 0,
      syllabusPercent: syl?.percent ?? null,
    };
  });

  return {
    company: clientRow.company,
    contactName: clientRow.contact_name,
    generatedAt: new Date().toISOString(),
    windowStart,
    windowEnd,
    batches,
    learners,
  };
}

export async function publicCorporateReport(code: string) {
  if (!PORTAL_CODE_RE.test(code)) return null;
  const row = (
    await query(
      `UPDATE corporate_clients
       SET views_count = views_count + 1, last_viewed_at = NOW()
       WHERE portal_code = $1
         AND portal_enabled = TRUE
         AND (expires_at IS NULL OR expires_at >= NOW())
       RETURNING id, company, contact_name, cohorts, expires_at`,
      [code],
    )
  ).rows[0];
  if (!row) return null;
  const roster = await defaultRosterLoader().catch(() => undefined);
  const report = await buildCorporateReport(row, roster);
  return {
    ...report,
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    learners: report.learners.map(({ username: _username, ...publicLearner }) => publicLearner),
    institute: publicInstitute(settings().institute),
  };
}

/* ── Student deletion cleanup ─────────────────────────────────────────── */

/** Erase personal drafts/profiles/pending bookings when a student account is deleted; keep completed records anonymized. */
export async function forgetStudentInstituteData(userid: string): Promise<void> {
  const archived = `${userid} (deleted ${new Date().toISOString().slice(0, 19).replace('T', ' ')})`;
  await query('DELETE FROM notifications WHERE userid = $1', [userid]);
  await query('DELETE FROM student_lesson_progress WHERE userid = $1', [userid]);
  await query('DELETE FROM student_password_resets WHERE userid = $1', [userid]);
  await query('DELETE FROM student_profiles WHERE userid = $1', [userid]);
  await query('DELETE FROM doubts WHERE userid = $1', [userid]);
  await query('DELETE FROM feedback_responses WHERE userid = $1', [userid]);
  await query('DELETE FROM placement_applications WHERE userid = $1', [userid]);
  await query(`DELETE FROM exam_bookings WHERE userid = $1 AND status IN ('requested', 'cancelled')`, [userid]);
  await query('UPDATE exam_bookings SET userid = $2 WHERE userid = $1', [userid, archived]);
  await query('UPDATE certificates SET userid = $2 WHERE userid = $1', [userid, archived]);
}
