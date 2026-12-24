import { query } from '../database/index.js';

/**
 * A record of timed practice exams. The countdown itself runs in the student's browser and never locks or stops
 * anything; this only remembers what was attempted, so a student can compare runs and an instructor can see who is
 * sitting one now. Task marks are the student's own, not a grade.
 */

export interface ExamStart {
  pool: string; // '' = machines outside any lab
  minutes: number;
  paper: string | null;
  tasksTotal: number;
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
  return { pool, minutes: raw.minutes, paper, tasksTotal: raw.tasksTotal ?? 0 };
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
  id, userid, pool, course, paper, minutes, started_at, tasks_total, tasks_done, tasks_review, ${DEADLINE} AS ends_at,
  COALESCE(ended_at, CASE WHEN ${DEADLINE} <= NOW() THEN ${DEADLINE} END) AS ended_at`;

/** One exam at a time: starting closes whatever the student left open. The course name comes from their own lab only. */
export async function startExam(userid: string, s: ExamStart): Promise<number> {
  return (
    await query(
      `WITH closed AS (
         UPDATE exam_attempts SET ended_at = LEAST(NOW(), ${DEADLINE}) WHERE userid = $1 AND ended_at IS NULL
       )
       INSERT INTO exam_attempts (userid, pool, course, paper, minutes, tasks_total)
       VALUES ($1, $2, (SELECT b.name FROM labs l JOIN blueprints b ON b.id = l.blueprint_id WHERE l.pool = $2 AND l.username = $1), $3, $4, $5)
       RETURNING id`,
      [userid, s.pool, s.paper, s.minutes, s.tasksTotal],
    )
  ).rows[0].id;
}

/** Save marks (and optionally finish). False when it isn't this student's open attempt. */
export async function updateExam(id: number, userid: string, p: ExamProgress): Promise<boolean> {
  const r = await query(
    `UPDATE exam_attempts SET tasks_total = $3, tasks_done = $4, tasks_review = $5,
            ended_at = CASE WHEN $6::boolean THEN LEAST(NOW(), ${DEADLINE}) END
     WHERE id = $1 AND userid = $2 AND ended_at IS NULL`,
    [id, userid, p.tasksTotal, p.tasksDone, p.tasksReview, p.end],
  );
  return r.rowCount === 1;
}

/** Newest first; userid null lists everyone's (admins). */
// ponytail: newest `limit` rows only; add `before=<id>` paging when someone needs older history.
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
