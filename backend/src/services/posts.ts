import { query } from '../database/index.js';
import { COHORT_RE, USERID_RE, type Student } from './students.js';
import { MAX_NOTE_BYTES } from './notes.js';

/** Announcements and articles for students, and the audience rule that WhatsApp messages share. */

export type PostKind = 'announcement' | 'article';

/** Everyone, or anyone who is in one of the cohorts or picked by name. */
export interface Audience {
  everyone: boolean;
  cohorts: string[];
  userids: string[];
}

export interface PostInput extends Audience {
  kind: PostKind;
  title: string;
  body: string;
  pinned: boolean;
  published: boolean;
}

const MAX_TITLE = 120;
const MAX_PICKED = 5000;
const listOf = (v: unknown, re: RegExp): v is string[] => Array.isArray(v) && v.length <= MAX_PICKED && v.every((x) => typeof x === 'string' && re.test(x));

/** Access must be stated, never assumed: a missing flag is an error, not "everyone". */
export function readAudience(raw: any): Audience | { error: string } {
  if (typeof raw?.everyone !== 'boolean') return { error: 'Choose who it is for.' };
  const { cohorts = [], userids = [] } = raw;
  if (!listOf(cohorts, COHORT_RE) || !listOf(userids, USERID_RE)) return { error: 'The list of cohorts or students isn’t valid.' };
  return raw.everyone ? { everyone: true, cohorts: [], userids: [] } : { everyone: false, cohorts: [...new Set(cohorts)], userids: [...new Set(userids)] };
}

export const inAudience = (a: Audience, s: Pick<Student, 'userid' | 'cohort'>) => a.everyone || a.cohorts.includes(s.cohort) || a.userids.includes(s.userid);

/** A clean post from a request body, or a sentence saying what to fix. */
export function readPost(raw: any): PostInput | { error: string } {
  const title = String(raw?.title ?? '').trim();
  const body = typeof raw?.body === 'string' ? raw.body : '';
  if (raw?.kind !== 'announcement' && raw?.kind !== 'article') return { error: 'Choose either Announcement or Article.' };
  if (!title || title.length > MAX_TITLE) return { error: `Give it a title (up to ${MAX_TITLE} characters).` };
  if (!body.trim()) return { error: 'There’s no text yet.' };
  if ((title + body).includes('\0')) return { error: 'That isn’t text. Upload Markdown (.md).' };
  if (Buffer.byteLength(body) > MAX_NOTE_BYTES) return { error: `Keep each post under ${MAX_NOTE_BYTES / 1024} KB.` };
  if (typeof raw.published !== 'boolean') return { error: 'Choose whether to publish it or keep it as a draft.' };
  const audience = readAudience(raw);
  if ('error' in audience) return audience;
  if (raw.published && !audience.everyone && !audience.cohorts.length && !audience.userids.length) return { error: 'Pick at least one cohort or student, or keep it as a draft.' };
  return { kind: raw.kind, title, body, pinned: raw.pinned === true, published: raw.published, ...audience };
}

/** The first words of a post as plain text, for lists. */
export function excerpt(md: string, max = 180): string {
  const text = md
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(#{1,6}\s+.*|\|.*|[-|: ]+)$/gm, ' ') // headings (the title says it already), rules and tables
    .replace(/^\s*(>|[-*+]|\d+\.)\s+(\[[ xX]\]\s+)?/gm, '')
    .replace(/[*`~]|(^|\s)_+|_+(?=\s|$)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, '')}…`;
}

const COLUMNS = 'p.id, p.kind, p.title, p.pinned, p.everyone, p.cohorts, p.userids, p.published_at, p.updated_at, p.updated_by';

/** Admin list, without the text. */
export async function listPosts() {
  return (
    await query(
      `SELECT ${COLUMNS}, (SELECT COUNT(*)::int FROM post_reads r WHERE r.post_id = p.id) AS reads
       FROM posts p ORDER BY p.published_at IS NOT NULL, COALESCE(p.published_at, p.updated_at) DESC, p.id DESC`,
    )
  ).rows;
}

export async function postBody(id: number): Promise<string | null> {
  return (await query('SELECT body FROM posts WHERE id = $1', [id])).rows[0]?.body ?? null;
}

/** Create (id null) or replace. Editing a published post keeps its date; unpublishing clears it. Null when the post is gone. */
export async function savePost(id: number | null, p: PostInput, actor: string): Promise<number | null> {
  const values = [p.kind, p.title, p.body, p.pinned, p.everyone, p.cohorts, p.userids, p.published, actor];
  const r = await query(
    id === null
      ? `INSERT INTO posts (kind, title, body, pinned, everyone, cohorts, userids, published_at, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $8::boolean THEN NOW() END, $9) RETURNING id`
      : `UPDATE posts SET kind = $1, title = $2, body = $3, pinned = $4, everyone = $5, cohorts = $6, userids = $7,
           published_at = CASE WHEN $8::boolean THEN COALESCE(published_at, NOW()) END, updated_by = $9, updated_at = NOW()
         WHERE id = $10 RETURNING id`,
    id === null ? values : [...values, id],
  );
  return r.rows[0]?.id ?? null;
}

export async function deletePost(id: number): Promise<string | null> {
  return (await query('DELETE FROM posts WHERE id = $1 RETURNING title', [id])).rows[0]?.title ?? null;
}

/* ── What one reader sees ────────────────────────────────────────────── */

/** Null cohorts = an admin, who sees everything published. */
export interface Reader {
  userid: string;
  cohorts: string[] | null;
}

const VISIBLE = `p.published_at IS NOT NULL AND ($2::text[] IS NULL OR p.everyone OR p.cohorts && $2::text[] OR $1 = ANY(p.userids))`;

// ponytail: newest 200 posts, no paging; add before=<id> when a school outgrows it.
export async function visiblePosts(r: Reader) {
  const rows = (
    await query(
      `SELECT p.id, p.kind, p.title, p.pinned, p.published_at, p.updated_at, LEFT(p.body, 1500) AS head, pr.read_at IS NOT NULL AS read
       FROM posts p LEFT JOIN post_reads pr ON pr.post_id = p.id AND pr.userid = $1
       WHERE ${VISIBLE} ORDER BY p.pinned DESC, p.published_at DESC, p.id DESC LIMIT 200`,
      [r.userid, r.cohorts],
    )
  ).rows;
  // Admins check what students see; nothing is "unread" for them.
  return rows.map(({ head, ...p }) => ({ ...p, read: r.cohorts === null || p.read, excerpt: excerpt(head) }));
}

/** The text, recording that a student opened it. Null when it isn't (or is no longer) for them. */
export async function openPost(id: number, r: Reader): Promise<string | null> {
  const body = (await query(`SELECT p.body FROM posts p WHERE ${VISIBLE} AND p.id = $3`, [r.userid, r.cohorts, id])).rows[0]?.body ?? null;
  if (body !== null && r.cohorts !== null) {
    await query('INSERT INTO post_reads (post_id, userid) SELECT id, $2 FROM posts WHERE id = $1 ON CONFLICT DO NOTHING', [id, r.userid]);
  }
  return body;
}

/** A deleted student's or cohort's name can be used again; the newcomer must not inherit old posts. */
export async function forgetInPosts(what: { userid: string } | { cohort: string }): Promise<void> {
  if ('userid' in what) {
    await query('UPDATE posts SET userids = array_remove(userids, $1) WHERE $1 = ANY(userids)', [what.userid]);
    await query('DELETE FROM post_reads WHERE userid = $1', [what.userid]);
  } else {
    await query('UPDATE posts SET cohorts = array_remove(cohorts, $1) WHERE $1 = ANY(cohorts)', [what.cohort]);
  }
}
