import { query } from '../database/index.js';
import { logger } from '../utils/logger.js';
import { standing, today, type EnrolmentStatus, type Instalment } from './fees.js';
import { visibleNotes } from './notes.js';
import { notify, type NotifyDeps } from './notify.js';
import { USERID_RE } from './students.js';

/**
 * Phase 3 Student Success engine:
 *   1. Structured learning path (`course_lessons` & `student_lesson_progress`, including exam auto-completion)
 *   2. Exam readiness engine (`computeReadiness` rolling objective mastery, trend & weak areas with note links)
 *   3. Daily practice streak (`computeStreakDays` across lab usage >= 5m, lesson completions & exam attempts)
 *   4. Student "Today" home aggregation (`getStudentToday`)
 *   5. 7-day & 1-day automatic access/lab expiry warnings (`runAccessExpiryWarningsTick`)
 */

export const OBJECTIVE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const ROLLING_ATTEMPTS_WINDOW = 5;
const WEAK_OBJECTIVE_THRESHOLD_PCT = 70;
const STREAK_MIN_LAB_SECONDS = 300; // 5 minutes of active VM practice counts towards the daily streak

const trimText = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isPosInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 2_147_483_647;

const istDateOf = (ms: number): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(ms));

const addDaysIso = (yyyyMmDd: string, days: number): string => {
  const d = new Date(`${yyyyMmDd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return yyyyMmDd;
  return new Date(d.getTime() + days * DAY_MS).toISOString().slice(0, 10);
};

/* ── 1. Structured Learning Path (Modules -> Lessons & Student Progress) ── */

export type LessonCompletionSource = 'self' | 'exam' | 'trainer';

export interface LessonInput {
  moduleTitle: string;
  title: string;
  sortOrder: number;
  noteId: number | null;
  homework: string;
  dueDaysOffset: number | null;
  objectiveTag: string;
}

export interface CourseLesson {
  id: number;
  course_id: number;
  module_title: string;
  title: string;
  sort_order: number;
  note_id: number | null;
  note_title: string | null;
  note_kind: string | null;
  homework: string;
  due_days_offset: number | null;
  objective_tag: string;
  created_at: string;
}

export interface StudentLessonView extends CourseLesson {
  course_name: string;
  completed: boolean;
  completed_at: string | null;
  source: LessonCompletionSource | null;
  due_date: string | null;
}

export function readLessonInput(raw: unknown): LessonInput | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'Send the lesson details as an object.' };
  }
  const r = raw as Record<string, unknown>;
  const title = trimText(r.title, 200);
  if (!title) return { error: 'Give the lesson a title (up to 200 characters).' };

  const moduleTitle = trimText(r.moduleTitle ?? r.module_title, 120);
  const homework = trimText(r.homework, 2000);

  const rawSort = r.sortOrder ?? r.sort_order ?? 0;
  if (!Number.isInteger(rawSort) || Number(rawSort) < -10_000 || Number(rawSort) > 10_000) {
    return { error: 'Lesson sort order must be a whole number between -10,000 and 10,000.' };
  }
  const sortOrder = Number(rawSort);

  const rawNote = r.noteId ?? r.note_id ?? null;
  let noteId: number | null = null;
  if (rawNote !== null && rawNote !== '') {
    if (!isPosInt(rawNote)) return { error: 'Pick a valid note or question paper, or leave it empty.' };
    noteId = rawNote;
  }

  const rawDue = r.dueDaysOffset ?? r.due_days_offset ?? null;
  let dueDaysOffset: number | null = null;
  if (rawDue !== null && rawDue !== '') {
    if (!Number.isInteger(rawDue) || Number(rawDue) < 0 || Number(rawDue) > 365) {
      return { error: 'Due days offset must be between 0 and 365 days from batch start, or empty.' };
    }
    dueDaysOffset = Number(rawDue);
  }

  const objectiveTag = trimText(r.objectiveTag ?? r.objective_tag, 40).toLowerCase();
  if (objectiveTag && !OBJECTIVE_SLUG_RE.test(objectiveTag)) {
    return { error: 'Objective tag must use lowercase letters, digits, - or _ (up to 40 characters).' };
  }

  return {
    moduleTitle,
    title,
    sortOrder,
    noteId,
    homework,
    dueDaysOffset,
    objectiveTag,
  };
}

function rowToLesson(r: Record<string, unknown>): CourseLesson {
  return {
    id: Number(r.id),
    course_id: Number(r.course_id),
    module_title: String(r.module_title ?? ''),
    title: String(r.title ?? ''),
    sort_order: Number(r.sort_order ?? 0),
    note_id: r.note_id !== null && r.note_id !== undefined ? Number(r.note_id) : null,
    note_title: r.note_title ? String(r.note_title) : null,
    note_kind: r.note_kind ? String(r.note_kind) : null,
    homework: String(r.homework ?? ''),
    due_days_offset:
      r.due_days_offset !== null && r.due_days_offset !== undefined ? Number(r.due_days_offset) : null,
    objective_tag: String(r.objective_tag ?? ''),
    created_at: new Date(String(r.created_at)).toISOString(),
  };
}

const LESSON_JOIN_SQL = `
  SELECT cl.id, cl.course_id, cl.module_title, cl.title, cl.sort_order,
         cl.note_id, n.title AS note_title, n.kind AS note_kind,
         cl.homework, cl.due_days_offset, cl.objective_tag, cl.created_at
  FROM course_lessons cl
  LEFT JOIN notes n ON n.id = cl.note_id
`;

export async function listCourseLessons(courseId: number): Promise<CourseLesson[] | null> {
  const exists = await query('SELECT 1 FROM courses WHERE id = $1', [courseId]);
  if (!exists.rowCount) return null;
  const rows = (
    await query(`${LESSON_JOIN_SQL} WHERE cl.course_id = $1 ORDER BY cl.sort_order ASC, cl.id ASC`, [courseId])
  ).rows;
  return rows.map((r) => rowToLesson(r as Record<string, unknown>));
}

export async function createCourseLesson(
  courseId: number,
  input: LessonInput,
): Promise<CourseLesson | { error: string; status?: number }> {
  const exists = await query('SELECT 1 FROM courses WHERE id = $1', [courseId]);
  if (!exists.rowCount) return { error: 'That course wasn’t found.', status: 404 };
  try {
    const ins = await query(
      `INSERT INTO course_lessons (
         course_id, module_title, title, sort_order, note_id, homework, due_days_offset, objective_tag
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        courseId,
        input.moduleTitle,
        input.title,
        input.sortOrder,
        input.noteId,
        input.homework,
        input.dueDaysOffset,
        input.objectiveTag,
      ],
    );
    const id = Number(ins.rows[0].id);
    const loaded = (await query(`${LESSON_JOIN_SQL} WHERE cl.id = $1`, [id])).rows[0];
    return rowToLesson(loaded as Record<string, unknown>);
  } catch (e) {
    if ((e as { code?: string }).code === '23503') {
      return { error: 'The linked note or paper does not exist.', status: 400 };
    }
    throw e;
  }
}

export async function updateCourseLesson(
  lessonId: number,
  input: LessonInput,
): Promise<CourseLesson | { error: string; status?: number }> {
  try {
    const upd = await query(
      `UPDATE course_lessons
       SET module_title = $2,
           title = $3,
           sort_order = $4,
           note_id = $5,
           homework = $6,
           due_days_offset = $7,
           objective_tag = $8
       WHERE id = $1
       RETURNING id`,
      [
        lessonId,
        input.moduleTitle,
        input.title,
        input.sortOrder,
        input.noteId,
        input.homework,
        input.dueDaysOffset,
        input.objectiveTag,
      ],
    );
    if (!upd.rowCount) return { error: 'That lesson wasn’t found.', status: 404 };
    const loaded = (await query(`${LESSON_JOIN_SQL} WHERE cl.id = $1`, [lessonId])).rows[0];
    return rowToLesson(loaded as Record<string, unknown>);
  } catch (e) {
    if ((e as { code?: string }).code === '23503') {
      return { error: 'The linked note or paper does not exist.', status: 400 };
    }
    throw e;
  }
}

export async function deleteCourseLesson(
  lessonId: number,
): Promise<{ title: string; course_id: number } | null> {
  const r = (
    await query('DELETE FROM course_lessons WHERE id = $1 RETURNING title, course_id', [lessonId])
  ).rows[0];
  return r ? { title: String(r.title), course_id: Number(r.course_id) } : null;
}

/**
 * Resolve all courses linked to a student (via batch_courses, batches.course_id, enrolments, or assigned labs),
 * returning their ordered lessons merged with `student_lesson_progress` and batch-relative due dates.
 */
export async function listStudentLessons(userid: string, cohorts: string[]): Promise<StudentLessonView[]> {
  if (!userid) return [];
  const rows = (
    await query(
      `WITH student_courses AS (
         SELECT c.id AS course_id,
                c.name AS course_name,
                MIN(COALESCE(bt.starts_on, (e.created_at AT TIME ZONE 'Asia/Kolkata')::date))::text AS anchor_day
         FROM courses c
         LEFT JOIN batch_courses bc ON bc.course_id = c.id AND bc.cohort = ANY($2::text[])
         LEFT JOIN batches bt ON bt.id = ANY($2::text[]) AND (bt.course_id = c.id OR bt.id = bc.cohort)
         LEFT JOIN enrolments e ON e.course_id = c.id AND e.userid = $1 AND e.status IN ('active', 'completed')
         LEFT JOIN labs l ON l.blueprint_id = c.blueprint_id AND l.username = $1
         WHERE bc.cohort IS NOT NULL
            OR bt.course_id = c.id
            OR e.id IS NOT NULL
            OR l.id IS NOT NULL
         GROUP BY c.id, c.name
       )
       SELECT cl.id, cl.course_id, sc.course_name, sc.anchor_day,
              cl.module_title, cl.title, cl.sort_order,
              cl.note_id, n.title AS note_title, n.kind AS note_kind,
              cl.homework, cl.due_days_offset, cl.objective_tag, cl.created_at,
              p.completed_at, p.source
       FROM student_courses sc
       JOIN course_lessons cl ON cl.course_id = sc.course_id
       LEFT JOIN notes n ON n.id = cl.note_id
       LEFT JOIN student_lesson_progress p ON p.lesson_id = cl.id AND p.userid = $1
       ORDER BY sc.course_name ASC, cl.sort_order ASC, cl.id ASC`,
      [userid, cohorts],
    )
  ).rows as Record<string, unknown>[];

  return rows.map((r) => {
    const base = rowToLesson(r);
    const anchor = typeof r.anchor_day === 'string' && r.anchor_day ? r.anchor_day : null;
    const dueDate =
      anchor && base.due_days_offset !== null ? addDaysIso(anchor, base.due_days_offset) : null;
    return {
      ...base,
      course_name: String(r.course_name ?? ''),
      completed: Boolean(r.completed_at),
      completed_at: r.completed_at ? new Date(String(r.completed_at)).toISOString() : null,
      source: r.source ? (String(r.source) as LessonCompletionSource) : null,
      due_date: dueDate,
    };
  });
}

export async function setStudentLessonComplete(
  userid: string,
  cohorts: string[],
  lessonId: number,
  completed: boolean,
  source: LessonCompletionSource = 'self',
): Promise<{ lessonId: number; completed: boolean } | { error: string; status: number }> {
  const allowed = await query(
    `SELECT cl.id
     FROM course_lessons cl
     JOIN courses c ON c.id = cl.course_id
     WHERE cl.id = $1
       AND (
         EXISTS (SELECT 1 FROM batch_courses bc WHERE bc.course_id = c.id AND bc.cohort = ANY($3::text[]))
         OR EXISTS (SELECT 1 FROM batches bt WHERE bt.course_id = c.id AND bt.id = ANY($3::text[]))
         OR EXISTS (SELECT 1 FROM enrolments e WHERE e.course_id = c.id AND e.userid = $2)
         OR EXISTS (SELECT 1 FROM labs l WHERE l.blueprint_id = c.blueprint_id AND l.username = $2)
         OR EXISTS (
           SELECT 1 FROM people p
           LEFT JOIN batch_courses bc2 ON bc2.cohort = p.cohort
           LEFT JOIN batches bt2 ON bt2.id = p.cohort
           WHERE p.userid = $2 AND p.cohort <> '' AND (bc2.course_id = c.id OR bt2.course_id = c.id)
         )
       )
     LIMIT 1`,
    [lessonId, userid, cohorts],
  );
  if (!allowed.rowCount) {
    return { error: 'That lesson wasn’t found on your course.', status: 404 };
  }

  if (completed) {
    await query(
      `INSERT INTO student_lesson_progress (lesson_id, userid, completed_at, source)
       VALUES ($1, $2, NOW(), $3)
       ON CONFLICT (lesson_id, userid) DO NOTHING`,
      [lessonId, userid, source],
    );
  } else {
    await query('DELETE FROM student_lesson_progress WHERE lesson_id = $1 AND userid = $2', [
      lessonId,
      userid,
    ]);
  }
  return { lessonId, completed };
}

/**
 * Auto-complete any `course_lessons` tagged with `passedObjectives` on courses belonging to `userid`
 * (`source = 'exam'`). Preserves existing completion rows via `ON CONFLICT DO NOTHING`.
 */
export async function autoCompleteLessonsForObjectives(
  userid: string,
  passedObjectives: string[],
): Promise<number> {
  const tags = [...new Set(passedObjectives.map((o) => o.trim().toLowerCase()).filter((o) => OBJECTIVE_SLUG_RE.test(o)))];
  if (!userid || !tags.length) return 0;

  const r = await query(
    `INSERT INTO student_lesson_progress (lesson_id, userid, completed_at, source)
     SELECT DISTINCT cl.id, $1, NOW(), 'exam'
     FROM course_lessons cl
     JOIN courses c ON c.id = cl.course_id
     WHERE cl.objective_tag = ANY($2::text[])
       AND (
         EXISTS (SELECT 1 FROM enrolments e WHERE e.course_id = c.id AND e.userid = $1)
         OR EXISTS (SELECT 1 FROM labs l WHERE l.blueprint_id = c.blueprint_id AND l.username = $1)
         OR EXISTS (
           SELECT 1 FROM people p
           LEFT JOIN batch_courses bc ON bc.cohort = p.cohort
           LEFT JOIN batches bt ON bt.id = p.cohort
           WHERE p.userid = $1 AND p.cohort <> '' AND (bc.course_id = c.id OR bt.course_id = c.id)
         )
       )
     ON CONFLICT (lesson_id, userid) DO NOTHING`,
    [userid, tags],
  );
  return r.rowCount ?? 0;
}

/* ── 2. Pure Exam Readiness & Daily Streak Engine ─────────────────────── */

export interface ReadinessCheckItem {
  objective?: string;
  passed: boolean;
  points?: number;
  earned?: number;
}

export interface ReadinessAttemptInput {
  id?: number;
  startedAt?: string | Date | null;
  started_at?: string | Date | null;
  endedAt?: string | Date | null;
  ended_at?: string | Date | null;
  gradeState?: string | null;
  grade_state?: string | null;
  grade?: {
    score?: number;
    maxScore?: number;
    gradedAt?: string | null;
    checks?: ReadinessCheckItem[];
    error?: string;
  } | null;
}

export interface ReadinessNoteLink {
  id: number;
  title: string;
  kind: string;
  is_drill?: boolean;
  objective_tag?: string;
}

export interface ObjectiveMastery {
  objective: string;
  passed: number;
  total: number;
  masteryPct: number;
  lastCheckedAt: string | null;
}

export interface WeakObjective extends ObjectiveMastery {
  notes: { id: number; title: string; kind: string; is_drill: boolean }[];
}

export interface ReadinessSummary {
  readinessPct: number | null;
  trendDelta: number | null;
  attemptsCount: number;
  objectives: ObjectiveMastery[];
  weakObjectives: WeakObjective[];
}

interface NormalizedAttempt {
  idx: number;
  id: number;
  atMs: number | null;
  atIso: string | null;
  pct: number;
  checks: ReadinessCheckItem[];
}

function parseTimestamp(v: string | Date | null | undefined): { ms: number; iso: string } | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  const ms = d.getTime();
  return Number.isFinite(ms) ? { ms, iso: d.toISOString() } : null;
}

/**
 * Pure exam readiness aggregator across graded attempts:
 *   - Rolling last 5 attempts per objective (`{ objective, passed, total, masteryPct, lastCheckedAt }`)
 *   - Overall `readinessPct` (0..100, or `null` when no graded attempts exist)
 *   - `trendDelta` (latest attempt % minus previous attempt %, or `null` with < 2 attempts)
 *   - `weakObjectives` (objectives with `masteryPct < 70`, sorted lowest first, linked to visible study notes/drills)
 */
export function computeReadiness(
  attempts: readonly ReadinessAttemptInput[],
  notes: readonly ReadinessNoteLink[] = [],
): ReadinessSummary {
  const normalized: NormalizedAttempt[] = [];

  for (let i = 0; i < attempts.length; i++) {
    const a = attempts[i];
    const state = a.gradeState ?? a.grade_state;
    if (state !== undefined && state !== null && state !== 'done') continue;
    const g = a.grade;
    if (!g || typeof g !== 'object') continue;
    const checks = Array.isArray(g.checks) ? g.checks : [];
    const hasScore = typeof g.score === 'number' && typeof g.maxScore === 'number' && g.maxScore > 0;
    if (!hasScore && !checks.length) continue;

    let pct = 0;
    if (hasScore) {
      pct = Math.round((Math.max(0, g.score!) / g.maxScore!) * 100);
    } else {
      const totalPts = checks.reduce((sum, c) => sum + (typeof c.points === 'number' && c.points > 0 ? c.points : 1), 0);
      const earnedPts = checks.reduce(
        (sum, c) =>
          sum +
          (typeof c.earned === 'number'
            ? c.earned
            : c.passed
              ? typeof c.points === 'number' && c.points > 0
                ? c.points
                : 1
              : 0),
        0,
      );
      pct = totalPts > 0 ? Math.round((earnedPts / totalPts) * 100) : 0;
    }
    pct = Math.max(0, Math.min(100, pct));

    const ts =
      parseTimestamp(g.gradedAt) ??
      parseTimestamp(a.endedAt ?? a.ended_at) ??
      parseTimestamp(a.startedAt ?? a.started_at);

    normalized.push({
      idx: i,
      id: typeof a.id === 'number' ? a.id : 0,
      atMs: ts?.ms ?? null,
      atIso: ts?.iso ?? null,
      pct,
      checks,
    });
  }

  if (!normalized.length) {
    return {
      readinessPct: null,
      trendDelta: null,
      attemptsCount: 0,
      objectives: [],
      weakObjectives: [],
    };
  }

  // Sort newest first when timestamps or IDs are supplied; otherwise preserve caller order (newest first, matching listExams).
  const hasAnyTs = normalized.some((n) => n.atMs !== null);
  const hasAnyId = normalized.some((n) => n.id > 0);
  const newestFirst = [...normalized].sort((a, b) => {
    if (hasAnyTs && a.atMs !== b.atMs) {
      return (b.atMs ?? -Infinity) - (a.atMs ?? -Infinity);
    }
    if (hasAnyId && a.id !== b.id) {
      return b.id - a.id;
    }
    return a.idx - b.idx;
  });

  const trendDelta = newestFirst.length >= 2 ? newestFirst[0].pct - newestFirst[1].pct : null;

  // Group checks by objective across the rolling last 5 attempts that tested each objective.
  const perObjAttempts = new Map<string, { atIso: string | null; checks: ReadinessCheckItem[] }[]>();
  for (const att of newestFirst) {
    const byObjInAttempt = new Map<string, ReadinessCheckItem[]>();
    for (const c of att.checks) {
      const slug = typeof c.objective === 'string' ? c.objective.trim().toLowerCase() : '';
      if (!slug) continue;
      byObjInAttempt.set(slug, [...(byObjInAttempt.get(slug) ?? []), c]);
    }
    for (const [slug, objChecks] of byObjInAttempt) {
      const list = perObjAttempts.get(slug) ?? [];
      if (list.length < ROLLING_ATTEMPTS_WINDOW) {
        list.push({ atIso: att.atIso, checks: objChecks });
        perObjAttempts.set(slug, list);
      }
    }
  }

  const objectives: ObjectiveMastery[] = [...perObjAttempts.entries()]
    .map(([objective, entries]) => {
      let passed = 0;
      let total = 0;
      for (const e of entries) {
        for (const c of e.checks) {
          total++;
          if (c.passed) passed++;
        }
      }
      const masteryPct = total > 0 ? Math.round((passed / total) * 100) : 0;
      return {
        objective,
        passed,
        total,
        masteryPct,
        lastCheckedAt: entries[0]?.atIso ?? null,
      };
    })
    .sort((a, b) => a.objective.localeCompare(b.objective));

  let readinessPct: number;
  if (objectives.length > 0) {
    readinessPct = Math.round(objectives.reduce((sum, o) => sum + o.masteryPct, 0) / objectives.length);
  } else {
    const recent = newestFirst.slice(0, ROLLING_ATTEMPTS_WINDOW);
    readinessPct = Math.round(recent.reduce((sum, a) => sum + a.pct, 0) / recent.length);
  }
  readinessPct = Math.max(0, Math.min(100, readinessPct));

  const weakObjectives: WeakObjective[] = objectives
    .filter((o) => o.masteryPct < WEAK_OBJECTIVE_THRESHOLD_PCT)
    .sort((a, b) => a.masteryPct - b.masteryPct || a.objective.localeCompare(b.objective))
    .map((o) => {
      const needle = o.objective.replace(/[-_]+/g, ' ');
      const matched = notes
        .filter((n) => {
          const tag = (n.objective_tag ?? '').trim().toLowerCase();
          if (tag) return tag === o.objective;
          const lower = n.title.toLowerCase();
          return lower.includes(o.objective) || (needle.length >= 3 && lower.includes(needle));
        })
        .map((n) => ({
          id: Number(n.id),
          title: String(n.title),
          kind: String(n.kind),
          is_drill: Boolean(n.is_drill),
        }));
      return { ...o, notes: matched };
    });

  return {
    readinessPct,
    trendDelta,
    attemptsCount: newestFirst.length,
    objectives,
    weakObjectives,
  };
}

/**
 * Pure consecutive IST day streak ending either on `todayIst` or yesterday (`todayIst - 1 day`).
 */
export function computeStreakDays(activeDays: Iterable<string>, todayIst = today()): number {
  const set = new Set<string>();
  for (const d of activeDays) {
    if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) set.add(d);
  }
  if (!set.size) return 0;

  const yesterdayIst = addDaysIso(todayIst, -1);
  let cursor: string | null = null;
  if (set.has(todayIst)) cursor = todayIst;
  else if (set.has(yesterdayIst)) cursor = yesterdayIst;
  if (!cursor) return 0;

  let streak = 0;
  while (set.has(cursor)) {
    streak++;
    cursor = addDaysIso(cursor, -1);
  }
  return streak;
}

export async function getStudentReadinessAndStreak(
  userid: string,
  todayIst = today(),
): Promise<{ readiness: ReadinessSummary; streakDays: number }> {
  if (!userid) {
    return { readiness: computeReadiness([]), streakDays: 0 };
  }
  const [attemptsRes, activeDaysRes, notes] = await Promise.all([
    query(
      `SELECT id, started_at, ended_at, grade_state, grade
       FROM exam_attempts
       WHERE userid = $1 AND grade_state = 'done'
       ORDER BY started_at DESC, id DESC
       LIMIT 50`,
      [userid],
    ),
    query(
      `SELECT day::text AS d FROM point_daily_usage WHERE userid = $1 AND used_seconds >= $2
       UNION
       SELECT (completed_at AT TIME ZONE 'Asia/Kolkata')::date::text AS d FROM student_lesson_progress WHERE userid = $1
       UNION
       SELECT (started_at AT TIME ZONE 'Asia/Kolkata')::date::text AS d FROM exam_attempts WHERE userid = $1`,
      [userid, STREAK_MIN_LAB_SECONDS],
    ),
    visibleNotes(userid),
  ]);

  const readiness = computeReadiness(
    attemptsRes.rows as ReadinessAttemptInput[],
    notes as ReadinessNoteLink[],
  );
  const streakDays = computeStreakDays(
    activeDaysRes.rows.map((r) => String(r.d)),
    todayIst,
  );
  return { readiness, streakDays };
}

/* ── 3. Student Today View (`/api/me/today`) ──────────────────────────── */

export async function getStudentToday(
  me: { userid: string; student: string; cohorts: string[]; isStudent: boolean },
  now = new Date(),
) {
  const todayIst = today(now);
  if (!me.isStudent || !USERID_RE.test(me.userid)) {
    return {
      displayName: me.student,
      isAlumni: false,
      accessExpiresAt: null,
      cohorts: me.cohorts,
      nextClass: null,
      recentRecordings: [],
      pendingLessons: [],
      lessonsProgress: { completed: 0, total: 0 },
      readiness: computeReadiness([]),
      streakDays: 0,
      answeredDoubtsCount: 0,
      nextInstalment: null,
      certificatesCount: 0,
      openPlacementsCount: 0,
    };
  }

  const [
    personRes,
    labEndRes,
    nextClassRes,
    recordingsRes,
    lessons,
    readinessAndStreak,
    doubtsCountRes,
    enrolmentsRes,
    paymentsRes,
    certsCountRes,
    placementsCountRes,
  ] = await Promise.all([
    query(
      'SELECT expire, has_pve_account, is_alumni FROM people WHERE userid = $1',
      [me.userid],
    ),
    query(
      `SELECT MAX(ends_at) AS max_ends_at FROM labs WHERE username = $1 AND ends_at IS NOT NULL`,
      [me.userid],
    ),
    me.cohorts.length
      ? query(
          `SELECT id, cohort, topic, starts_at, minutes, mode, link
           FROM class_sessions
           WHERE cohort = ANY($1::text[])
             AND NOT cancelled
             AND starts_at + minutes * interval '1 minute' > $2
           ORDER BY starts_at ASC
           LIMIT 1`,
          [me.cohorts, now.toISOString()],
        )
      : Promise.resolve({ rows: [] }),
    me.cohorts.length
      ? query(
          `SELECT id, cohort, topic, starts_at, recording_url
           FROM class_sessions
           WHERE cohort = ANY($1::text[])
             AND NOT cancelled
             AND recording_url <> ''
           ORDER BY starts_at DESC
           LIMIT 5`,
          [me.cohorts],
        )
      : Promise.resolve({ rows: [] }),
    listStudentLessons(me.userid, me.cohorts),
    getStudentReadinessAndStreak(me.userid, todayIst),
    query(
      `SELECT COUNT(*)::int AS n FROM doubts WHERE userid = $1 AND status = 'answered'`,
      [me.userid],
    ),
    query(
      `SELECT e.id, c.name AS course, e.fee, e.plan, e.status
       FROM enrolments e JOIN courses c ON c.id = e.course_id
       WHERE e.userid = $1 AND e.status = 'active'
       ORDER BY e.id DESC`,
      [me.userid],
    ),
    query(
      `SELECT p.enrolment_id, COALESCE(SUM(p.amount), 0)::int AS paid
       FROM payments p JOIN enrolments e ON e.id = p.enrolment_id
       WHERE e.userid = $1 AND p.voided_at IS NULL
       GROUP BY p.enrolment_id`,
      [me.userid],
    ),
    query(
      `SELECT COUNT(*)::int AS n FROM certificates WHERE userid = $1 AND revoked_at IS NULL`,
      [me.userid],
    ),
    query(
      `SELECT COUNT(*)::int AS n
       FROM placement_jobs j
       WHERE j.active
         AND (j.apply_by IS NULL OR j.apply_by >= $3::date)
         AND (cardinality(j.cohorts) = 0 OR j.cohorts && $2::text[])
         AND NOT EXISTS (
           SELECT 1 FROM placement_applications a WHERE a.job_id = j.id AND a.userid = $1
         )`,
      [me.userid, me.cohorts, todayIst],
    ),
  ]);

  const person = personRes.rows[0] as
    | { expire: string | number; has_pve_account: boolean; is_alumni: boolean }
    | undefined;
  const expireSec = Number(person?.expire ?? 0);
  const isAlumni = person
    ? Boolean(person.is_alumni || !person.has_pve_account || (expireSec > 0 && expireSec * 1000 <= now.getTime()))
    : false;

  const maxLabEnds = labEndRes.rows[0]?.max_ends_at;
  const accessExpiresAt =
    expireSec > 0
      ? new Date(expireSec * 1000).toISOString()
      : maxLabEnds
        ? new Date(maxLabEnds).toISOString()
        : null;

  const completedCount = lessons.filter((l) => l.completed).length;
  const pendingLessons = lessons.filter((l) => !l.completed).slice(0, 5);

  const paidByEnrolment = new Map<number, number>(
    paymentsRes.rows.map((r) => [Number(r.enrolment_id), Number(r.paid)]),
  );
  let nextInstalment: {
    enrolmentId: number;
    course: string;
    due: string;
    amount: number;
    overdue: number;
  } | null = null;

  for (const e of enrolmentsRes.rows) {
    const st = standing(
      { fee: Number(e.fee), plan: e.plan as Instalment[], status: e.status as EnrolmentStatus },
      paidByEnrolment.get(Number(e.id)) ?? 0,
      todayIst,
    );
    if (st.next && (!nextInstalment || st.next.due < nextInstalment.due)) {
      nextInstalment = {
        enrolmentId: Number(e.id),
        course: String(e.course),
        due: st.next.due,
        amount: st.next.amount,
        overdue: st.overdue,
      };
    }
  }

  return {
    displayName: me.student,
    isAlumni,
    accessExpiresAt,
    cohorts: me.cohorts,
    nextClass: nextClassRes.rows[0] ?? null,
    recentRecordings: recordingsRes.rows,
    pendingLessons,
    lessonsProgress: { completed: completedCount, total: lessons.length },
    readiness: readinessAndStreak.readiness,
    streakDays: readinessAndStreak.streakDays,
    answeredDoubtsCount: Number(doubtsCountRes.rows[0]?.n ?? 0),
    nextInstalment,
    certificatesCount: Number(certsCountRes.rows[0]?.n ?? 0),
    openPlacementsCount: Number(placementsCountRes.rows[0]?.n ?? 0),
  };
}

/* ── 4. 7-day & 1-day Automatic Access / Lab Expiry Warnings ──────────── */

/**
 * Pure bucket detector:
 *   - `1`: expires within `(0, 1d]`
 *   - `7`: expires within `(6d, 7d]`
 *   - `null`: outside both reminder windows
 */
export function expiryWarningBucket(expiresAtMs: number, nowMs: number): 7 | 1 | null {
  if (!Number.isFinite(expiresAtMs) || !Number.isFinite(nowMs)) return null;
  const remaining = expiresAtMs - nowMs;
  if (remaining > 0 && remaining <= DAY_MS) return 1;
  if (remaining > 6 * DAY_MS && remaining <= 7 * DAY_MS) return 7;
  return null;
}

/**
 * Scan enabled `people` with `expire > 0` and active/assigned `labs` with `ends_at`,
 * sending one 7-day warning and one 1-day warning per student & expiry date via `notify()`.
 */
export async function runAccessExpiryWarningsTick(
  nowMs = Date.now(),
  deps: NotifyDeps = {},
): Promise<number> {
  const minFutureSec = Math.floor(nowMs / 1000);
  const max7dSec = Math.ceil((nowMs + 7 * DAY_MS) / 1000);
  const nowIso = new Date(nowMs).toISOString();
  const max7dIso = new Date(nowMs + 7 * DAY_MS).toISOString();

  const [peopleRes, labsRes] = await Promise.all([
    query(
      `SELECT userid, username, firstname, lastname, phone, expire
       FROM people
       WHERE enabled = TRUE AND expire > $1 AND expire <= $2`,
      [minFutureSec, max7dSec],
    ),
    query(
      `SELECT l.id, l.username AS userid, l.pool, l.ends_at, b.name AS course_name,
              p.firstname, p.lastname, p.phone, p.enabled
       FROM labs l
       JOIN blueprints b ON b.id = l.blueprint_id
       LEFT JOIN people p ON p.userid = l.username
       WHERE l.ends_at IS NOT NULL
         AND l.status IN ('ready', 'assigned', 'waiting_for_node', 'provisioning')
         AND l.ends_at > $1::timestamptz
         AND l.ends_at <= $2::timestamptz`,
      [nowIso, max7dIso],
    ),
  ]);

  let sent = 0;

  for (const p of peopleRes.rows) {
    const expiresAtMs = Number(p.expire) * 1000;
    const bucket = expiryWarningBucket(expiresAtMs, nowMs);
    if (!bucket) continue;
    const userid = String(p.userid);
    const fullName = `${p.firstname ?? ''} ${p.lastname ?? ''}`.trim() || String(p.username ?? userid.replace(/@pve$/, ''));
    const expireDay = istDateOf(expiresAtMs);
    const label = bucket === 1 ? 'tomorrow' : 'in 7 days';
    try {
      const out = await notify(
        {
          event: 'access.expiring',
          userid,
          name: fullName,
          phone: p.phone ? String(p.phone) : undefined,
          title: bucket === 1 ? 'Lab access ends in 24 hours' : 'Lab access ends in 7 days',
          body: `Your lab account expires ${label} (${expireDay}). Finish any pending practice exams or contact the institute office if you need a renewal.`,
          link: '/course',
          dedupeKey: `access.expiring:${userid}:${bucket}d:${expireDay}`,
          actor: 'Exam Lab (expiry warnings)',
        },
        deps,
      );
      if (!out.deduped && (out.inApp || out.whatsapp)) sent++;
    } catch (e) {
      logger.warn(`Account expiry warning failed for ${userid}: ${(e as Error).message}`);
    }
  }

  for (const l of labsRes.rows) {
    if (l.enabled === false) continue;
    const expiresAtMs = new Date(l.ends_at).getTime();
    const bucket = expiryWarningBucket(expiresAtMs, nowMs);
    if (!bucket) continue;
    const userid = String(l.userid);
    if (!USERID_RE.test(userid)) continue;
    const fullName =
      `${l.firstname ?? ''} ${l.lastname ?? ''}`.trim() || userid.replace(/@pve$/, '');
    const expireDay = istDateOf(expiresAtMs);
    const courseName = String(l.course_name ?? l.pool ?? 'course');
    const label = bucket === 1 ? 'in 24 hours' : 'in 7 days';
    try {
      const out = await notify(
        {
          event: 'access.expiring',
          userid,
          name: fullName,
          phone: l.phone ? String(l.phone) : undefined,
          title: bucket === 1 ? `${courseName} lab ends in 24 hours` : `${courseName} lab ends in 7 days`,
          body: `Your ${courseName} lab (${l.pool}) ends ${label} (${expireDay}). Back up your notes or complete your mock exam before it closes.`,
          link: '/course',
          dedupeKey: `access.expiring:${userid}:${bucket}d:${expireDay}`,
          actor: 'Exam Lab (expiry warnings)',
        },
        deps,
      );
      if (!out.deduped && (out.inApp || out.whatsapp)) sent++;
    } catch (e) {
      logger.warn(`Lab expiry warning failed for ${userid} (${l.pool}): ${(e as Error).message}`);
    }
  }

  return sent;
}
