import { getClient, query } from '../database/index.js';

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
}

export const MAX_NOTE_BYTES = 512 * 1024;
const MAX_TITLE = 120;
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
  return { blueprintId: raw.blueprintId, kind: raw.kind, title, body, everyone: raw.everyone, labIds: raw.everyone ? [] : [...new Set<number>(labIds)] };
}

/** Admin list, without the text. */
export async function listNotes() {
  return (
    await query(
      `SELECT n.id, n.blueprint_id, n.kind, n.title, n.everyone, n.updated_at, n.updated_by,
              COALESCE(array_agg(nl.lab_id) FILTER (WHERE nl.lab_id IS NOT NULL), '{}') AS lab_ids
       FROM notes n LEFT JOIN note_labs nl ON nl.note_id = n.id
       GROUP BY n.id ORDER BY n.kind DESC, n.title, n.id`,
    )
  ).rows;
}

export async function noteBody(id: number): Promise<string | null> {
  return (await query('SELECT body FROM notes WHERE id = $1', [id])).rows[0]?.body ?? null;
}

/** Create (id null) or replace a note with its access list, atomically. Null when the note is gone. */
export async function saveNote(id: number | null, n: NoteInput, actor: string): Promise<number | null> {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const values = [n.blueprintId, n.kind, n.title, n.body, n.everyone, actor];
    const saved = await client.query(
      id === null
        ? 'INSERT INTO notes (blueprint_id, kind, title, body, everyone, updated_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id'
        : `UPDATE notes SET blueprint_id = $1, kind = $2, title = $3, body = $4, everyone = $5, updated_by = $6, updated_at = NOW()
           WHERE id = $7 RETURNING id`,
      id === null ? values : [...values, id],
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

const VISIBLE = `
  FROM notes n
  JOIN blueprints b ON b.id = n.blueprint_id
  JOIN labs l ON l.blueprint_id = n.blueprint_id
  LEFT JOIN note_labs nl ON nl.note_id = n.id AND nl.lab_id = l.id
  WHERE (n.everyone OR nl.lab_id IS NOT NULL) AND ($1::text IS NULL OR l.username = $1)`;

/** What one student may read, with the lab pools each note is shown on. A null username (admins) covers every lab. */
export async function visibleNotes(username: string | null) {
  return (
    await query(
      `SELECT n.id, n.kind, n.title, n.updated_at, b.name AS course, array_agg(l.pool ORDER BY l.pool) AS pools
       ${VISIBLE} GROUP BY n.id, b.name ORDER BY b.name, n.kind DESC, n.title, n.id`,
      [username],
    )
  ).rows;
}

export async function visibleNoteBody(id: number, username: string | null): Promise<string | null> {
  return (await query(`SELECT n.body ${VISIBLE} AND n.id = $2 LIMIT 1`, [username, id])).rows[0]?.body ?? null;
}
