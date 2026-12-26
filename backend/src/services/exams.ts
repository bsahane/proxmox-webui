import { query } from '../database/index.js';
import { isLabBeingGraded, recordStartAgentPing, triggerGraderNow } from './grading.js';

/**
 * A record of timed practice exams. The countdown itself runs in the student's browser and never locks or stops
 * anything; when the chosen question paper has auto-grading checks (`notes.checks`), ending the exam queues a
 * server-side reboot + QEMU guest-agent check run (services/grading.ts).
 */

export interface ExamStart {
  pool: string; // '' = machines outside any lab
  minutes: number;
  paper: string | null;
  tasksTotal: number;
  noteId?: number | null;
  rebuilt?: boolean;
}

export interface ExamProgress {
  tasksTotal: number;
  tasksDone: number;
  tasksReview: number;
  end: boolean;
}

const POOL_RE = /^[A-Za-z0-9._-]{0,64}$/;
const MAX_TASKS = 200;
const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_TASKS;

export function readExamStart(raw: any): ExamStart | { error: string } {
  const pool = raw?.pool ?? '';
  const paper = typeof raw?.paper === 'string' ? raw.paper.trim().slice(0, 120) || null : null;
  if (typeof pool !== 'string' || !POOL_RE.test(pool)) return { error: 'That lab name isn’t valid.' };
  if (!Number.isInteger(raw?.minutes) || raw.minutes < 10 || raw.minutes > 600) return { error: 'The time limit must be 10 to 600 minutes.' };
  if (!count(raw?.tasksTotal ?? 0)) return { error: `A paper can have up to ${MAX_TASKS} tasks.` };

  const out: ExamStart = { pool, minutes: raw.minutes, paper, tasksTotal: raw.tasksTotal ?? 0 };
  if (raw?.noteId !== undefined) {
    if (raw.noteId !== null && (!Number.isInteger(raw.noteId) || raw.noteId < 1)) return { error: 'Pick a valid question paper.' };
    out.noteId = raw.noteId;
  }
  if (raw?.rebuilt !== undefined) out.rebuilt = raw.rebuilt === true;
  return out;
}

export function readExamProgress(raw: any): ExamProgress | { error: string } {
  const { tasksTotal, tasksDone, tasksReview, end } = raw ?? {};
  if (!count(tasksTotal) || !count(tasksDone) || !count(tasksReview) || tasksDone + tasksReview > tasksTotal)
    return { error: 'Task counts must add up to at most the number of tasks.' };
  return { tasksTotal, tasksDone, tasksReview, end: end === true };
}

// An attempt nobody ended (closed laptop) counts as finished when its time ran out, so nothing has to clean up.
const DEADLINE = `started_at + minutes * interval '1 minute'`;
const COLUMNS = `
  id, userid, pool, course, paper, note_id, rebuilt, grade_state, grade,
  minutes, started_at, tasks_total, tasks_done, tasks_review, ${DEADLINE} AS ends_at,
  COALESCE(ended_at, CASE WHEN ${DEADLINE} <= NOW() THEN ${DEADLINE} END) AS ended_at`;

/**
 * One exam at a time: starting closes whatever the student left open.
 * Refuses to start on a lab currently being graded, and verifies `noteId` is shared with the student's lab.
 */
export async function startExam(userid: string, s: ExamStart, isAdmin = false): Promise<number | { error: string; status: number }> {
  if (s.pool && (await isLabBeingGraded(s.pool))) {
    return { error: 'Your last exam on this lab is still being checked. Wait a moment for grading to finish.', status: 409 };
  }

  let verifiedNoteId: number | null = null;
  let paperTitle = s.paper;
  let gradable = false;

  if (s.noteId) {
    const noteRow = (
      await query(
        `SELECT n.id, n.title, (n.checks IS NOT NULL AND length(trim(n.checks)) > 0) AS gradable
         FROM notes n
         JOIN labs l ON l.blueprint_id = n.blueprint_id
         LEFT JOIN note_labs nl ON nl.note_id = n.id AND nl.lab_id = l.id
         WHERE n.id = $1 AND n.kind = 'paper'
           AND (n.everyone OR nl.lab_id IS NOT NULL)
           AND ($2::boolean OR l.username = $3)
           AND ($4::text = '' OR l.pool = $4)
         LIMIT 1`,
        [s.noteId, isAdmin, userid, s.pool],
      )
    ).rows[0];
    if (!noteRow) return { error: 'That question paper isn’t shared with your lab.', status: 403 };
    verifiedNoteId = noteRow.id;
    paperTitle = noteRow.title;
    gradable = Boolean(noteRow.gradable);
  }

  const id: number = (
    await query(
      `WITH closed AS (
         UPDATE exam_attempts SET ended_at = LEAST(NOW(), ${DEADLINE}) WHERE userid = $1 AND ended_at IS NULL
       )
       INSERT INTO exam_attempts (userid, pool, course, paper, note_id, rebuilt, minutes, tasks_total)
       VALUES (
         $1, $2,
         (SELECT b.name FROM labs l JOIN blueprints b ON b.id = l.blueprint_id WHERE l.pool = $2 AND ($8::boolean OR l.username = $1) LIMIT 1),
         $3, $4, $5, $6, $7
       )
       RETURNING id`,
      [userid, s.pool, paperTitle, verifiedNoteId, s.rebuilt === true, s.minutes, s.tasksTotal, isAdmin],
    )
  ).rows[0].id;

  if (gradable && s.pool) {
    void recordStartAgentPing(id, userid, s.pool);
  }
  return id;
}

/** Save marks (and optionally finish; ending a gradable paper queues automatic grading). */
export async function updateExam(id: number, userid: string, p: ExamProgress): Promise<boolean> {
  const r = await query(
    `UPDATE exam_attempts a
     SET tasks_total = $3,
         tasks_done = $4,
         tasks_review = $5,
         ended_at = CASE WHEN $6::boolean THEN LEAST(NOW(), ${DEADLINE}) END,
         grade_state = CASE
           WHEN $6::boolean AND a.pool <> '' AND a.note_id IS NOT NULL
             AND EXISTS (SELECT 1 FROM notes n WHERE n.id = a.note_id AND n.checks IS NOT NULL AND length(trim(n.checks)) > 0)
           THEN 'queued'
           ELSE a.grade_state
         END
     WHERE a.id = $1 AND a.userid = $2 AND a.ended_at IS NULL
     RETURNING a.grade_state`,
    [id, userid, p.tasksTotal, p.tasksDone, p.tasksReview, p.end],
  );
  if (r.rows[0]?.grade_state === 'queued') triggerGraderNow();
  return r.rowCount === 1;
}

/** Newest first; userid null lists everyone's (admins). */
export async function listExams(userid: string | null, limit: number) {
  return (
    await query(
      `SELECT ${COLUMNS} FROM exam_attempts WHERE $1::text IS NULL OR userid = $1
       ORDER BY exam_attempts.started_at DESC, id DESC LIMIT $2`,
      [userid, limit],
    )
  ).rows;
}

export const deleteExams = (userid: string) => query('DELETE FROM exam_attempts WHERE userid = $1', [userid]);
