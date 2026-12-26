import { getClient, query } from '../database/index.js';
import { parseChecks } from './grading.js';

/**
 * Course notes and question papers in Markdown. A document belongs to a course (blueprint); who sees it is decided
 * per lab, because a lab is exactly one student on one course: either everyone on the course or the ticked labs.
 */

export type NoteKind = 'paper' | 'notes';

export interface NoteInput {
  blueprintId: number;
  kind: NoteKind;
  title: string;
  body: string;
  everyone: boolean;
  labIds: number[];
  checks?: string | null;
  isDrill?: boolean;
  drillMinutes?: number;
  objectiveTag?: string;
}

export const MAX_NOTE_BYTES = 512 * 1024;
const MAX_TITLE = 120;
const OBJECTIVE_TAG_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= 2_147_483_647;

/** A clean note from a request body, or a sentence saying what to fix. */
export function readNote(raw: any): NoteInput | { error: string } {
  const title = String(raw?.title ?? '').trim();
  const body = typeof raw?.body === 'string' ? raw.body : '';
  const labIds = raw?.labIds ?? [];
  if (!isId(raw?.blueprintId)) return { error: 'Pick the course this belongs to.' };
  if (raw.kind !== 'paper' && raw.kind !== 'notes') return { error: 'Choose either Notes or Question paper.' };
  if (!title || title.length > MAX_TITLE) return { error: `Give it a title (up to ${MAX_TITLE} characters).` };
  if (!body.trim()) return { error: 'There’s no text yet. Upload a Markdown file or write something.' };
  if (body.includes('\0')) return { error: 'That isn’t a text file. Upload Markdown (.md).' };
  if (Buffer.byteLength(body) > MAX_NOTE_BYTES) return { error: `Keep each document under ${MAX_NOTE_BYTES / 1024} KB.` };
  // Access must be stated, never assumed: a missing flag must not publish a question paper.
  if (typeof raw.everyone !== 'boolean') return { error: 'Choose who can see it.' };
  if (!Array.isArray(labIds) || labIds.length > 5000 || !labIds.every(isId)) return { error: 'The list of students isn’t valid.' };
  const base: NoteInput = { blueprintId: raw.blueprintId, kind: raw.kind, title, body, everyone: raw.everyone, labIds: raw.everyone ? [] : [...new Set<number>(labIds)] };
  if (raw.checks !== undefined) {
    if (raw.checks !== null && typeof raw.checks !== 'string') return { error: 'Checks must be plain text.' };
    const rawChecks = raw.kind === 'paper' && typeof raw.checks === 'string' ? raw.checks.trim() : '';
    if (rawChecks.includes('\0')) return { error: 'Checks must be plain text.' };
    if (Buffer.byteLength(rawChecks) > MAX_NOTE_BYTES) return { error: `Keep check scripts under ${MAX_NOTE_BYTES / 1024} KB.` };
    if (rawChecks) {
      const parsed = parseChecks(rawChecks);
      if ('error' in parsed) return { error: `Checks line ${parsed.line}: ${parsed.error}` };
    }
    base.checks = rawChecks || null;
  }
  const rawIsDrill = raw.isDrill ?? raw.is_drill;
  if (rawIsDrill !== undefined) {
    if (typeof rawIsDrill !== 'boolean') return { error: 'Mini-drill flag must be true or false.' };
    base.isDrill = rawIsDrill;
  }
  const rawDrillMin = raw.drillMinutes ?? raw.drill_minutes;
  if (rawDrillMin !== undefined) {
    if (!Number.isInteger(rawDrillMin) || rawDrillMin < 5 || rawDrillMin > 120) {
      return { error: 'Mini-drill duration must be between 5 and 120 minutes.' };
    }
    base.drillMinutes = rawDrillMin;
  }
  const rawObjTag = raw.objectiveTag ?? raw.objective_tag;
  if (rawObjTag !== undefined) {
    if (typeof rawObjTag !== 'string') return { error: 'Objective tag must be text.' };
    const cleanTag = rawObjTag.trim().toLowerCase();
    if (cleanTag && !OBJECTIVE_TAG_RE.test(cleanTag)) {
      return { error: 'Objective tag must use lowercase letters, digits, - or _ (up to 40 characters).' };
    }
    base.objectiveTag = cleanTag;
  }
  return base;
}

/** Admin list, without the text. */
export async function listNotes() {
  return (
    await query(
      `SELECT n.id, n.blueprint_id, n.kind, n.title, n.everyone, n.updated_at, n.updated_by,
              n.is_drill, n.drill_minutes, n.objective_tag,
              (n.checks IS NOT NULL AND length(trim(n.checks)) > 0) AS gradable,
              COALESCE(array_agg(nl.lab_id) FILTER (WHERE nl.lab_id IS NOT NULL), '{}') AS lab_ids
       FROM notes n LEFT JOIN note_labs nl ON nl.note_id = n.id
       GROUP BY n.id ORDER BY n.kind DESC, n.title, n.id`,
    )
  ).rows;
}

export async function noteBody(id: number): Promise<string | null> {
  return (await query('SELECT body FROM notes WHERE id = $1', [id])).rows[0]?.body ?? null;
}

/** Admin detail: Markdown body plus optional auto-grading checks and drill metadata (checks never exposed on student routes). */
export async function noteDetail(id: number): Promise<{
  body: string;
  checks: string;
  is_drill: boolean;
  drill_minutes: number;
  objective_tag: string;
} | null> {
  const row = (
    await query('SELECT body, checks, is_drill, drill_minutes, objective_tag FROM notes WHERE id = $1', [id])
  ).rows[0];
  return row
    ? {
        body: row.body,
        checks: row.checks ?? '',
        is_drill: Boolean(row.is_drill),
        drill_minutes: Number(row.drill_minutes ?? 15),
        objective_tag: String(row.objective_tag ?? ''),
      }
    : null;
}

/** Create (id null) or replace a note with its access list, atomically. Null when the note is gone. */
export async function saveNote(id: number | null, n: NoteInput, actor: string): Promise<number | null> {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const checksVal = n.kind === 'paper' ? (n.checks ?? null) : null;
    const isDrillParam = n.isDrill !== undefined ? n.isDrill : null;
    const drillMinParam = n.drillMinutes !== undefined ? n.drillMinutes : null;
    const objTagParam = n.objectiveTag !== undefined ? n.objectiveTag : null;
    const saved =
      id === null
        ? await client.query(
            `INSERT INTO notes (blueprint_id, kind, title, body, everyone, updated_by, checks, is_drill, drill_minutes, objective_tag)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
            [
              n.blueprintId,
              n.kind,
              n.title,
              n.body,
              n.everyone,
              actor,
              checksVal,
              isDrillParam ?? false,
              drillMinParam ?? 15,
              objTagParam ?? '',
            ],
          )
        : n.checks !== undefined
          ? await client.query(
              `UPDATE notes
               SET blueprint_id = $1, kind = $2, title = $3, body = $4, everyone = $5, updated_by = $6, checks = $7,
                   is_drill = COALESCE($8, is_drill),
                   drill_minutes = COALESCE($9, drill_minutes),
                   objective_tag = COALESCE($10, objective_tag),
                   updated_at = NOW()
               WHERE id = $11 RETURNING id`,
              [n.blueprintId, n.kind, n.title, n.body, n.everyone, actor, checksVal, isDrillParam, drillMinParam, objTagParam, id],
            )
          : await client.query(
              `UPDATE notes
               SET blueprint_id = $1, kind = $2, title = $3, body = $4, everyone = $5, updated_by = $6,
                   is_drill = COALESCE($7, is_drill),
                   drill_minutes = COALESCE($8, drill_minutes),
                   objective_tag = COALESCE($9, objective_tag),
                   updated_at = NOW()
               WHERE id = $10 RETURNING id`,
              [n.blueprintId, n.kind, n.title, n.body, n.everyone, actor, isDrillParam, drillMinParam, objTagParam, id],
            );
    const noteId: number | undefined = saved.rows[0]?.id;
    if (noteId !== undefined) {
      await client.query('DELETE FROM note_labs WHERE note_id = $1', [noteId]);
      // Labs of other courses are ignored, so a note can't leak across courses.
      await client.query('INSERT INTO note_labs (note_id, lab_id) SELECT $1, id FROM labs WHERE id = ANY($2::int[]) AND blueprint_id = $3', [
        noteId,
        n.labIds,
        n.blueprintId,
      ]);
    }
    await client.query('COMMIT');
    return noteId ?? null;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function deleteNote(id: number): Promise<string | null> {
  return (await query('DELETE FROM notes WHERE id = $1 RETURNING title', [id])).rows[0]?.title ?? null;
}

// Matches notes shared with the student's own labs, OR course-wide (`everyone = TRUE`) notes on their cohort's
// course blueprint (`batch_courses` / `batches.course_id` -> `courses.blueprint_id`) so alumni still keep their notes.
const VISIBLE = `
  FROM notes n
  JOIN blueprints b ON b.id = n.blueprint_id
  LEFT JOIN labs l ON l.blueprint_id = n.blueprint_id AND ($1::text IS NULL OR l.username = $1)
  LEFT JOIN note_labs nl ON nl.note_id = n.id AND nl.lab_id = l.id
  WHERE (
    (l.id IS NOT NULL AND (n.everyone OR nl.lab_id IS NOT NULL))
    OR (
      $1::text IS NOT NULL
      AND n.everyone
      AND EXISTS (
        SELECT 1
        FROM people p
        LEFT JOIN batch_courses bc ON bc.cohort = p.cohort
        LEFT JOIN batches bt ON bt.id = p.cohort
        JOIN courses c ON c.id = bc.course_id OR c.id = bt.course_id
        WHERE p.userid = $1 AND p.cohort <> '' AND c.blueprint_id = n.blueprint_id
      )
    )
  )`;

/** What one student (or alumnus) may read, with the lab pools each note is shown on. Never includes `n.checks`. */
export async function visibleNotes(username: string | null) {
  return (
    await query(
      `SELECT n.id, n.kind, n.title, n.updated_at, b.name AS course,
              n.is_drill, n.drill_minutes, n.objective_tag,
              (n.checks IS NOT NULL AND length(trim(n.checks)) > 0) AS gradable,
              COALESCE(array_agg(DISTINCT l.pool ORDER BY l.pool) FILTER (WHERE l.pool IS NOT NULL), '{}') AS pools
       ${VISIBLE} GROUP BY n.id, b.name ORDER BY b.name, n.kind DESC, n.title, n.id`,
      [username],
    )
  ).rows;
}

export async function visibleNoteBody(id: number, username: string | null): Promise<string | null> {
  return (await query(`SELECT n.body ${VISIBLE} AND n.id = $2 LIMIT 1`, [username, id])).rows[0]?.body ?? null;
}
