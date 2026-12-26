// Needs PostgreSQL (`POSTGRES_HOST=localhost POSTGRES_PORT=5433 POSTGRES_PASSWORD=change-me npm test`).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { closePool, initDatabase, query } from '../database/index.js';
import { errorHandler } from '../middleware/errorHandler.js';
import { academyRouter, meRouter } from '../routes/academy.js';
import { authRouter } from '../routes/auth.js';
import { labsRouter } from '../routes/labs.js';
import { addSessions, changeSession, listSessions, myCourse, readSession } from './academy.js';
import {
  completePasswordReset,
  createStaffUser,
  requestPasswordReset,
} from './auth.js';
import { listExams, startExam } from './exams.js';
import { saveCourse } from './fees.js';
import {
  applyTemplateParams,
  buildMachineScript,
  chooseAttemptParams,
  parseChecks,
  parseMachineOutput,
} from './grading.js';
import { createDoubt, getDoubtThread, readDoubtInput, replyToDoubt, setBatchCourse } from './institute.js';
import {
  autoCompleteLessonsForObjectives,
  computeReadiness,
  computeStreakDays,
  createCourseLesson,
  deleteCourseLesson,
  expiryWarningBucket,
  getStudentToday,
  listCourseLessons,
  listStudentLessons,
  readLessonInput,
  runAccessExpiryWarningsTick,
  setStudentLessonComplete,
  updateCourseLesson,
} from './learning.js';
import { readNote, saveNote, visibleNoteBody, visibleNotes } from './notes.js';
import { createWalkInStudent } from './people.js';
import {
  adjustStudentPoints,
  deleteStudentPoints,
  ensureStudentPoints,
  listDailyPointUsage,
  listPointLedger,
  recordDailyPointUsage,
  renewStudentPoints,
} from './points.js';
import { loadSettings } from './settings.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PAPER_1_CHECKS = resolve(__dirname, '../../../docs/papers/rhcsa-practice-1.checks');
const DRILL_MD = resolve(__dirname, '../../../docs/papers/rhcsa-selinux-drill.md');
const DRILL_CHECKS = resolve(__dirname, '../../../docs/papers/rhcsa-selinux-drill.checks');

const PREFIX = 'zzlearn';
const COHORT = `${PREFIX}-batch`;
const STU_ACTIVE = `${PREFIX}-asha@pve`;
const STU_ALUMNI = `${PREFIX}-rahul@pve`;
const STU_EXP_7D = `${PREFIX}-exp7@pve`;
const STU_EXP_1D = `${PREFIX}-exp1@pve`;
const TRAINER_USER = `${PREFIX}_trainer`;

let server: Server;
let baseUrl = '';
let blueprintId = 0;
let courseId = 0;

async function cleanUp() {
  const users = [STU_ACTIVE, STU_ALUMNI, STU_EXP_7D, STU_EXP_1D];
  await query(`DELETE FROM notifications WHERE userid = ANY($1::text[]) OR dedupe_key LIKE 'access.expiring:${PREFIX}%'`, [users]);
  await query(`DELETE FROM wa_messages WHERE userid = ANY($1::text[])`, [users]);
  await query(`DELETE FROM wa_broadcasts WHERE session_id = 'zz-learn-wa'`);
  await query(`DELETE FROM student_password_resets WHERE userid = ANY($1::text[])`, [users]);
  await query(`DELETE FROM student_lesson_progress WHERE userid = ANY($1::text[])`, [users]);
  await query(`DELETE FROM doubts WHERE userid = ANY($1::text[])`, [users]);
  await query(`DELETE FROM exam_attempts WHERE userid = ANY($1::text[])`, [users]);
  await query(`DELETE FROM class_sessions WHERE cohort = $1`, [COHORT]);
  await query(`DELETE FROM batch_courses WHERE cohort = $1`, [COHORT]);
  for (const u of users) {
    await deleteStudentPoints(u);
    await query('DELETE FROM student_contacts WHERE userid = $1', [u]);
  }
  await query(`DELETE FROM notes WHERE updated_by = $1`, [PREFIX]);
  await query(`DELETE FROM labs WHERE username LIKE '${PREFIX}-%'`);
  await query(`DELETE FROM courses WHERE name LIKE 'ZZ Learn %'`);
  await query(`DELETE FROM blueprints WHERE slug LIKE '${PREFIX}-%'`);
  await query(`DELETE FROM people WHERE userid = ANY($1::text[])`, [users]);
  await query(`DELETE FROM batches WHERE id = $1`, [COHORT]);
  await query(`DELETE FROM app_sessions WHERE actor LIKE '${PREFIX}%'`);
  await query(`DELETE FROM staff_users WHERE username = $1`, [TRAINER_USER]);
}

before(async () => {
  await initDatabase();
  await loadSettings();
  await cleanUp();

  blueprintId = (
    await query(
      `INSERT INTO blueprints (slug, name, spec)
       VALUES ($1, 'ZZ Learn RHCSA Lab', '{"machines":[{"name":"node1","template":9001},{"name":"node2","template":9002}]}')
       RETURNING id`,
      [`${PREFIX}-bp`],
    )
  ).rows[0].id;

  courseId = (await saveCourse(null, {
    name: 'ZZ Learn RHCSA',
    duration: '8 weeks',
    fee: 16000,
    instalments: 2,
    blueprintId,
    active: true,
    summary: 'Hands-on RHEL 9',
    syllabus: '## Core\n- SELinux\n- LVM',
    modes: 'both',
    listed: false,
    showFee: false,
  }))!;

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/auth', authRouter);
  app.use('/api/labs', labsRouter);
  app.use('/api/admin/academy', academyRouter);
  app.use('/api/me', meRouter);
  app.use(errorHandler);

  await new Promise<void>((resolveListen) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolveListen();
    });
  });
});

after(async () => {
  await cleanUp();
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  await closePool();
});

test('objective tags & # @param directives: parses papers, substitutes templates, and exports EL_PARAM_* safely', () => {
  const paper1 = parseChecks(readFileSync(PAPER_1_CHECKS, 'utf8'));
  assert.ok(!('error' in paper1));
  assert.equal(paper1.checks.length, 27);
  assert.equal(paper1.maxScore, 300);
  const distinctObjectives = [...new Set(paper1.checks.map((c) => c.objective))];
  assert.deepEqual(distinctObjectives, [
    'repos',
    'users',
    'permissions',
    'sudo',
    'selinux',
    'cron',
    'text-tools',
    'archives',
    'scripting',
    'time-sync',
    'lvm',
    'fstab',
    'swap',
    'tuning',
    'ssh',
  ]);

  // Backward-compatible untagged headers keep objective undefined
  const mixed = parseChecks('## 1 node1 10 Legacy check\ntrue\n## 2 node1 15 [selinux] Tagged check\ntrue');
  assert.ok(!('error' in mixed));
  assert.equal(mixed.checks[0].objective, undefined);
  assert.equal(mixed.checks[0].label, 'Legacy check');
  assert.equal(mixed.checks[1].objective, 'selinux');
  assert.equal(mixed.checks[1].label, 'Tagged check');

  // Invalid objective tag or malformed @param reports exact line number
  const badObj = parseChecks('## 1 node1 10 [BAD TAG!] Label\ntrue');
  assert.ok('error' in badObj && badObj.line === 1);
  const badParam = parseChecks('# @param lower 1|2\n## 1 node1 10 Label\ntrue');
  assert.ok('error' in badParam && badParam.line === 1);

  // Ready-to-import SELinux mini-drill with # @param PORT 82|8082|8090
  const drillMd = readFileSync(DRILL_MD, 'utf8');
  const drillParsed = parseChecks(readFileSync(DRILL_CHECKS, 'utf8'));
  assert.ok(!('error' in drillParsed));
  assert.deepEqual(drillParsed.paramsSpec, { PORT: ['82', '8082', '8090'] });
  assert.equal(drillParsed.maxScore, 100);
  assert.ok(drillParsed.checks.every((c) => c.objective === 'selinux'));

  const chosen = chooseAttemptParams(drillParsed.paramsSpec, () => 0.5);
  assert.deepEqual(chosen, { PORT: '8082' });
  const rendered = applyTemplateParams(drillMd, chosen);
  assert.ok(rendered.includes('port `8082`') && !rendered.includes('{{PORT}}'));
  assert.equal(applyTemplateParams('Keep {{UNKNOWN}} intact', chosen), 'Keep {{UNKNOWN}} intact');

  // Verify buildMachineScript exports EL_PARAM_PORT into the check environment
  const nonce = 'nonce_param_99';
  const script = buildMachineScript(
    [
      { index: 0, script: '[ "$EL_PARAM_PORT" = "8082" ]' },
      { index: 1, script: '[ "$EL_PARAM_PORT" = "82" ]' },
    ],
    { node1: '172.25.10.11' },
    nonce,
    chosen,
  );
  const portable = script.replaceAll('timeout 30s /bin/bash', '/bin/bash');
  const stdout = execFileSync('/bin/bash', ['-s'], { input: portable, encoding: 'utf8' });
  const outcomes = parseMachineOutput(stdout, [0, 1], nonce);
  assert.equal(outcomes?.get(0), true);
  assert.equal(outcomes?.get(1), false);
});

test('computeReadiness & computeStreakDays: rolling mastery, trend, weak areas with note links, and IST streaks', () => {
  assert.deepEqual(computeReadiness([]), {
    readinessPct: null,
    trendDelta: null,
    attemptsCount: 0,
    objectives: [],
    weakObjectives: [],
  });

  const studyNotes = [
    { id: 101, title: 'SELinux Port & Context Drill', kind: 'paper', is_drill: true, objective_tag: 'selinux' },
    { id: 102, title: 'Managing LVM Volumes', kind: 'notes', is_drill: false, objective_tag: 'lvm' },
    { id: 103, title: 'User Administration', kind: 'notes', is_drill: false, objective_tag: 'users' },
  ];

  const attempts = [
    {
      id: 1,
      startedAt: '2026-12-20T10:00:00Z',
      gradeState: 'done',
      grade: {
        score: 150,
        maxScore: 300, // 50%
        gradedAt: '2026-12-20T12:00:00Z',
        checks: [
          { objective: 'users', passed: true, points: 20, earned: 20 },
          { objective: 'lvm', passed: false, points: 20, earned: 0 },
          { objective: 'selinux', passed: false, points: 20, earned: 0 },
        ],
      },
    },
    {
      id: 2,
      startedAt: '2026-12-24T10:00:00Z',
      gradeState: 'done',
      grade: {
        score: 210,
        maxScore: 300, // 70% -> trendDelta = +20
        gradedAt: '2026-12-24T12:00:00Z',
        checks: [
          { objective: 'users', passed: true, points: 20, earned: 20 },
          { objective: 'lvm', passed: true, points: 20, earned: 20 },
          { objective: 'selinux', passed: false, points: 20, earned: 0 },
        ],
      },
    },
  ];

  const r = computeReadiness(attempts, studyNotes);
  assert.equal(r.attemptsCount, 2);
  assert.equal(r.trendDelta, 20);
  // users = 100% (2/2), lvm = 50% (1/2), selinux = 0% (0/2) -> mean = round(150 / 3) = 50
  assert.equal(r.readinessPct, 50);
  assert.equal(r.weakObjectives.length, 2);
  assert.equal(r.weakObjectives[0].objective, 'selinux');
  assert.equal(r.weakObjectives[0].masteryPct, 0);
  assert.deepEqual(
    r.weakObjectives[0].notes.map((n) => n.id),
    [101],
  );
  assert.equal(r.weakObjectives[1].objective, 'lvm');
  assert.equal(r.weakObjectives[1].masteryPct, 50);
  assert.deepEqual(
    r.weakObjectives[1].notes.map((n) => n.id),
    [102],
  );

  // Rolling window caps at newest 5 attempts per objective (6th older failure drops off)
  const sixAttempts = Array.from({ length: 6 }, (_, idx) => ({
    id: idx + 1,
    startedAt: new Date(Date.UTC(2026, 11, 10 + idx)).toISOString(),
    gradeState: 'done',
    grade: {
      score: idx === 0 ? 0 : 100,
      maxScore: 100,
      checks: [{ objective: 'selinux', passed: idx !== 0 }],
    },
  }));
  const rolled = computeReadiness(sixAttempts);
  assert.equal(rolled.objectives[0].passed, 5);
  assert.equal(rolled.objectives[0].total, 5);
  assert.equal(rolled.objectives[0].masteryPct, 100);

  // Streak days: counts consecutive days ending today OR yesterday
  assert.equal(computeStreakDays(['2026-12-24', '2026-12-25', '2026-12-26'], '2026-12-26'), 3);
  assert.equal(computeStreakDays(['2026-12-24', '2026-12-25'], '2026-12-26'), 2);
  assert.equal(computeStreakDays(['2026-12-23', '2026-12-24'], '2026-12-26'), 0);
  assert.equal(computeStreakDays([], '2026-12-26'), 0);
});

test('lessons CRUD, exam @param start + objective auto-completion, recordings, doubt attachments, and /api/me/today', async () => {
  await setBatchCourse(COHORT, courseId, 'root@pam');
  const walkIn = await createWalkInStudent(
    { username: `${PREFIX}-asha`, firstname: 'Asha', lastname: 'Patil', cohort: COHORT, phone: '+91 98111 00001' },
    'root@pam',
  );
  assert.ok('student' in walkIn);

  await query(
    `INSERT INTO labs (username, blueprint_id, blueprint_version, pool, vnet, status)
     VALUES ($1, $2, 1, $3, $3, 'ready')`,
    [STU_ACTIVE, blueprintId, `${PREFIX}-pool-asha`],
  );

  // Save parameterized mini-drill note
  const parsedNote = readNote({
    blueprintId,
    kind: 'paper',
    title: 'SELinux Port Mini-Drill',
    body: readFileSync(DRILL_MD, 'utf8'),
    checks: readFileSync(DRILL_CHECKS, 'utf8'),
    everyone: true,
    labIds: [],
    isDrill: true,
    drillMinutes: 15,
    objectiveTag: 'selinux',
  });
  assert.ok(!('error' in parsedNote));
  const drillNoteId = (await saveNote(null, parsedNote, PREFIX))!;
  const vis = await visibleNotes(STU_ACTIVE);
  assert.equal(vis.length, 1);
  assert.equal(vis[0].is_drill, true);
  assert.equal(vis[0].drill_minutes, 15);
  assert.equal(vis[0].objective_tag, 'selinux');

  // Lesson input validation + HTTP CRUD via trainer role
  assert.ok('error' in readLessonInput({ title: '' }));
  assert.ok('error' in readLessonInput({ title: 'Bad tag', objectiveTag: 'INVALID TAG' }));

  const trainerStaff = await createStaffUser({
    username: TRAINER_USER,
    displayName: 'Trainer Kiran',
    password: 'TrainerPassword1!',
    roles: ['trainer'],
  });
  assert.ok('staff' in trainerStaff);

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: TRAINER_USER, password: 'TrainerPassword1!' }),
  });
  assert.equal(loginRes.status, 200);
  const trainerCookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0]!;
  const { csrfToken: trainerCsrf } = (await loginRes.json()) as { csrfToken: string };

  const createLessonRes = await fetch(`${baseUrl}/api/admin/academy/courses/${courseId}/lessons`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: trainerCookie,
      'x-csrf-token': trainerCsrf,
    },
    body: JSON.stringify({
      moduleTitle: 'Module 1: Security',
      title: 'SELinux Custom Ports',
      sortOrder: 1,
      noteId: drillNoteId,
      homework: 'Complete the 15-min SELinux port drill',
      dueDaysOffset: 3,
      objectiveTag: 'selinux',
    }),
  });
  assert.equal(createLessonRes.status, 201);
  const lesson1 = (await createLessonRes.json()) as { id: number; objective_tag: string };
  assert.equal(lesson1.objective_tag, 'selinux');

  // Create a second lesson directly and test update + delete
  const l2Parsed = readLessonInput({
    moduleTitle: 'Module 2: Storage',
    title: 'Extend LVM Volumes',
    sortOrder: 2,
    homework: 'Resize /data to 1 GiB',
    objectiveTag: 'lvm',
  });
  assert.ok(!('error' in l2Parsed));
  const lesson2 = await createCourseLesson(courseId, l2Parsed);
  assert.ok('id' in lesson2);

  const tempLesson = await createCourseLesson(courseId, {
    moduleTitle: 'Temp',
    title: 'To Delete',
    sortOrder: 3,
    noteId: null,
    homework: '',
    dueDaysOffset: null,
    objectiveTag: '',
  });
  assert.ok('id' in tempLesson);
  const updatedTemp = await updateCourseLesson(tempLesson.id, {
    moduleTitle: 'Temp',
    title: 'Updated Before Delete',
    sortOrder: 4,
    noteId: null,
    homework: '',
    dueDaysOffset: null,
    objectiveTag: '',
  });
  assert.ok('id' in updatedTemp && updatedTemp.title === 'Updated Before Delete');
  assert.equal((await deleteCourseLesson(tempLesson.id))?.title, 'Updated Before Delete');
  assert.equal((await listCourseLessons(courseId))?.length, 2);

  // Student self-completion toggle
  const toggled = await setStudentLessonComplete(STU_ACTIVE, [COHORT], lesson2.id, true);
  assert.deepEqual(toggled, { lessonId: lesson2.id, completed: true });
  let studentLessons = await listStudentLessons(STU_ACTIVE, [COHORT]);
  assert.equal(studentLessons.find((l) => l.id === lesson2.id)?.completed, true);
  assert.equal(studentLessons.find((l) => l.id === lesson2.id)?.source, 'self');

  await setStudentLessonComplete(STU_ACTIVE, [COHORT], lesson2.id, false);
  studentLessons = await listStudentLessons(STU_ACTIVE, [COHORT]);
  assert.equal(studentLessons.find((l) => l.id === lesson2.id)?.completed, false);

  // Starting an exam on the parameterized drill picks & persists `params`
  const started = await startExam(STU_ACTIVE, {
    pool: `${PREFIX}-pool-asha`,
    minutes: 15,
    paper: null,
    tasksTotal: 1,
    noteId: drillNoteId,
    rebuilt: true,
  });
  assert.ok('id' in started);
  assert.ok(started.params && ['82', '8082', '8090'].includes(started.params.PORT));
  const examRows = await listExams(STU_ACTIVE, 10);
  assert.deepEqual(examRows[0].params, started.params);

  // Auto-completion when a graded attempt passes checks tagged with `[selinux]`
  const autoCount = await autoCompleteLessonsForObjectives(STU_ACTIVE, ['selinux']);
  assert.equal(autoCount, 1);
  studentLessons = await listStudentLessons(STU_ACTIVE, [COHORT]);
  assert.equal(studentLessons.find((l) => l.id === lesson1.id)?.completed, true);
  assert.equal(studentLessons.find((l) => l.id === lesson1.id)?.source, 'exam');

  // Class session recording URLs
  const pastDate = new Date(Date.now() - 2 * 3600 * 1000);
  const futureDate = new Date(Date.now() + 4 * 3600 * 1000);
  assert.ok('error' in readSession({ cohort: COHORT, topic: 'Bad Rec', startsAt: pastDate.toISOString(), minutes: 60, recordingUrl: 'http://insecure.example/v' }));
  const validPast = readSession({
    cohort: COHORT,
    topic: 'SELinux Deep Dive',
    startsAt: pastDate.toISOString(),
    minutes: 90,
    mode: 'online',
    link: 'https://meet.example/selinux',
    recordingUrl: 'https://youtu.be/skynet-selinux-1',
  });
  assert.ok(!('error' in validPast));
  await addSessions(validPast, [pastDate], 'root@pam');
  await addSessions(
    { cohort: COHORT, topic: 'LVM Snapshots Live', startsAt: futureDate, minutes: 90, mode: 'online', link: 'https://meet.example/lvm' },
    [futureDate],
    'root@pam',
  );
  const sessions = await listSessions(COHORT);
  assert.equal(sessions[0].recording_url, 'https://youtu.be/skynet-selinux-1');
  await changeSession(sessions[0].id, { ...validPast, recordingUrl: 'https://youtu.be/skynet-selinux-v2' }, false);
  const coursePage = await myCourse(STU_ACTIVE, [COHORT]);
  assert.equal(coursePage.history[0].recording_url, 'https://youtu.be/skynet-selinux-v2');

  // Doubt screenshot attachments (valid PNG data URL vs oversized / wrong MIME)
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  assert.ok('error' in readDoubtInput({ subject: 'Bad MIME', body: 'Look at this file', attachment: 'data:text/html;base64,PHNjcmlwdD4=' }));
  assert.ok('error' in readDoubtInput({ subject: 'Too huge', body: 'Oversized image', attachment: `data:image/png;base64,${'A'.repeat(550_100)}` }));
  const parsedDoubt = readDoubtInput({
    subject: 'httpd fails on port 8082',
    body: 'Permission denied in journalctl',
    attachment: tinyPng,
  });
  assert.ok(!('error' in parsedDoubt));
  const doubtId = await createDoubt({ userid: STU_ACTIVE, student: 'Asha Patil', cohort: COHORT }, parsedDoubt);
  assert.equal(typeof doubtId, 'number');
  const replyRes = await replyToDoubt(
    doubtId as number,
    { userid: null, author: `${TRAINER_USER}@staff`, fromStaff: true },
    'Run semanage port -a -t http_port_t -p tcp 8082',
    tinyPng,
  );
  assert.ok('ok' in replyRes);
  const thread = await getDoubtThread(doubtId as number, STU_ACTIVE);
  assert.equal(thread?.messages.length, 2);
  assert.equal(thread?.messages[0].attachment, tinyPng);
  assert.equal(thread?.messages[1].attachment, tinyPng);

  // Student Today summary aggregates nextClass, recordings, pending lessons, streak, and answered doubts
  const todayView = await getStudentToday({
    userid: STU_ACTIVE,
    student: 'Asha Patil',
    cohorts: [COHORT],
    isStudent: true,
  });
  assert.equal(todayView.displayName, 'Asha Patil');
  assert.equal(todayView.nextClass?.topic, 'LVM Snapshots Live');
  assert.equal(todayView.recentRecordings.length, 1);
  assert.equal(todayView.recentRecordings[0].recording_url, 'https://youtu.be/skynet-selinux-v2');
  assert.deepEqual(todayView.lessonsProgress, { completed: 1, total: 2 });
  assert.equal(todayView.pendingLessons.length, 1);
  assert.equal(todayView.pendingLessons[0].id, lesson2.id);
  assert.ok(todayView.streakDays >= 1);
  assert.equal(todayView.answeredDoubtsCount, 1);
});

test('7-day & 1-day access and lab expiry warnings trigger in-app + WhatsApp and deduplicate across ticks', async () => {
  const nowMs = Date.parse('2027-01-10T06:00:00Z');
  const DAY = 24 * 60 * 60 * 1000;

  assert.equal(expiryWarningBucket(nowMs + 7 * DAY, nowMs), 7);
  assert.equal(expiryWarningBucket(nowMs + 6.5 * DAY, nowMs), 7);
  assert.equal(expiryWarningBucket(nowMs + 5 * DAY, nowMs), null);
  assert.equal(expiryWarningBucket(nowMs + 12 * 3600 * 1000, nowMs), 1);
  assert.equal(expiryWarningBucket(nowMs - 1000, nowMs), null);

  const exp7Sec = Math.floor((nowMs + 6.5 * DAY) / 1000);
  const exp1Iso = new Date(nowMs + 18 * 3600 * 1000).toISOString();

  await createWalkInStudent(
    { username: `${PREFIX}-exp7`, firstname: 'Kunal', lastname: 'Joshi', cohort: COHORT, phone: '+91 98111 00007', expire: exp7Sec },
    'root@pam',
  );
  await createWalkInStudent(
    { username: `${PREFIX}-exp1`, firstname: 'Sneha', lastname: 'Kulkarni', cohort: COHORT, phone: '+91 98111 00008', expire: 0 },
    'root@pam',
  );
  await query(
    `INSERT INTO labs (username, blueprint_id, blueprint_version, pool, vnet, status, ends_at)
     VALUES ($1, $2, 1, $3, $3, 'ready', $4)`,
    [STU_EXP_1D, blueprintId, `${PREFIX}-pool-exp1`, exp1Iso],
  );

  const fakeSender = async () => ({
    id: 'zz-learn-wa',
    name: 'Skynet Alerts',
    status: 'ready' as const,
    phone: '919881699810',
    qr: null,
  });

  const firstRun = await runAccessExpiryWarningsTick(nowMs, { resolveSender: fakeSender });
  assert.equal(firstRun, 2);

  // Repeat tick 15 minutes later sends 0 duplicates
  const repeatRun = await runAccessExpiryWarningsTick(nowMs + 15 * 60_000, { resolveSender: fakeSender });
  assert.equal(repeatRun, 0);

  const notifs = (
    await query(
      `SELECT userid, title FROM notifications WHERE userid IN ($1, $2) AND event = 'access.expiring' ORDER BY userid`,
      [STU_EXP_1D, STU_EXP_7D],
    )
  ).rows;
  assert.equal(notifs.length, 2);
  assert.match(notifs[0].title, /24 hours/);
  assert.match(notifs[1].title, /7 days/);

  const waRows = (
    await query(`SELECT userid FROM wa_messages WHERE userid IN ($1, $2)`, [STU_EXP_1D, STU_EXP_7D])
  ).rows;
  assert.equal(waRows.length, 2);
});

test('student WhatsApp OTP password reset + alumni login fallback + alumni read access on /api/labs/*', async () => {
  await setBatchCourse(COHORT, courseId, 'root@pam');
  const pastExpire = Math.floor((Date.now() - 5 * 24 * 3600 * 1000) / 1000);
  await createWalkInStudent(
    {
      username: `${PREFIX}-rahul`,
      firstname: 'Rahul',
      lastname: 'Deshmukh',
      cohort: COHORT,
      phone: '+91 98222 00099',
      expire: pastExpire,
    },
    'root@pam',
  );
  // Simulate a graduated student whose Proxmox account once existed (`has_pve_account = TRUE`) but expired, and whose lab was deleted
  await query('UPDATE people SET has_pve_account = TRUE WHERE userid = $1', [STU_ALUMNI]);

  // Share a course-wide study note on the blueprint (Rahul has NO active `labs` row, only cohort -> batch_courses -> course.blueprint_id)
  const noteParsed = readNote({
    blueprintId,
    kind: 'notes',
    title: 'Alumni Reference Handbook',
    body: '# Keep practising RHEL commands',
    everyone: true,
    labIds: [],
  });
  assert.ok(!('error' in noteParsed));
  const alumniNoteId = (await saveNote(null, noteParsed, PREFIX))!;

  // Request OTP reset via unified `requestPasswordReset` (works with bare username OR `@pve`)
  let otpCode = '';
  const req1 = await requestPasswordReset(`${PREFIX}-rahul`, async (_target, code) => {
    otpCode = code;
    return { ok: true };
  });
  assert.equal(req1.status, 200);
  assert.match(otpCode, /^\d{6}$/);

  // Rate limit: 3 codes per 15 minutes max
  await requestPasswordReset(STU_ALUMNI, async (_t, code) => {
    otpCode = code;
    return { ok: true };
  });
  await requestPasswordReset(STU_ALUMNI, async (_t, code) => {
    otpCode = code;
    return { ok: true };
  });
  const limited = await requestPasswordReset(STU_ALUMNI, async () => ({ ok: true }));
  assert.equal(limited.status, 429);

  // Wrong code increments attempts; right code saves scrypt hash and handles best-effort Proxmox sync failure gracefully
  const badAttempt = await completePasswordReset(
    STU_ALUMNI,
    otpCode === '000000' ? '999999' : '000000',
    'AlumniPass2027!',
    { syncPvePassword: async () => false },
  );
  assert.ok('error' in badAttempt);

  const resetDone = await completePasswordReset(STU_ALUMNI, otpCode, 'AlumniPass2027!', {
    syncPvePassword: async () => false,
  });
  assert.deepEqual(resetDone, { ok: true, pveSynced: false });

  // Alumni sign-in over HTTP `POST /api/auth/login` (Proxmox login fails, fallback verifies `people.password_hash`)
  const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: `${PREFIX}-rahul`, password: 'WrongPassword!' }),
  });
  assert.equal(badLogin.status, 401);

  const okLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: `${PREFIX}-rahul`, password: 'AlumniPass2027!' }),
  });
  assert.equal(okLogin.status, 200);
  const alumniCookie = (okLogin.headers.get('set-cookie') ?? '').split(';')[0]!;
  const sessionBody = (await okLogin.json()) as {
    authenticated: boolean;
    username: string;
    isStudent: boolean;
    isAlumni: boolean;
  };
  assert.equal(sessionBody.authenticated, true);
  assert.equal(sessionBody.username, STU_ALUMNI);
  assert.equal(sessionBody.isStudent, true);
  assert.equal(sessionBody.isAlumni, true);

  // Alumni access to `/api/labs/mine`, `/api/labs/notes`, `/api/labs/notes/:id`, `/api/labs/points`, `/api/labs/exams`, `/api/me/today`
  const mineRes = await fetch(`${baseUrl}/api/labs/mine`, { headers: { cookie: alumniCookie } });
  assert.equal(mineRes.status, 200);
  const mineJson = (await mineRes.json()) as { labs: unknown[]; machines: unknown[]; alumni: boolean };
  assert.equal(mineJson.alumni, true);
  assert.deepEqual(mineJson.labs, []);
  assert.deepEqual(mineJson.machines, []);

  const notesRes = await fetch(`${baseUrl}/api/labs/notes`, { headers: { cookie: alumniCookie } });
  assert.equal(notesRes.status, 200);
  const notesList = (await notesRes.json()) as { id: number; title: string }[];
  assert.ok(notesList.some((n) => n.id === alumniNoteId));

  const noteBodyRes = await fetch(`${baseUrl}/api/labs/notes/${alumniNoteId}`, {
    headers: { cookie: alumniCookie },
  });
  assert.equal(noteBodyRes.status, 200);
  assert.equal(await visibleNoteBody(alumniNoteId, STU_ALUMNI), '# Keep practising RHEL commands');

  const pointsRes = await fetch(`${baseUrl}/api/labs/points`, { headers: { cookie: alumniCookie } });
  assert.equal(pointsRes.status, 200);
  const pointsJson = (await pointsRes.json()) as { dailyUsage: unknown[]; ledger: unknown[] };
  assert.ok(Array.isArray(pointsJson.dailyUsage));
  assert.ok(Array.isArray(pointsJson.ledger));

  const examsRes = await fetch(`${baseUrl}/api/labs/exams`, { headers: { cookie: alumniCookie } });
  assert.equal(examsRes.status, 200);

  const todayRes = await fetch(`${baseUrl}/api/me/today`, { headers: { cookie: alumniCookie } });
  assert.equal(todayRes.status, 200);
  const todayJson = (await todayRes.json()) as { isAlumni: boolean };
  assert.equal(todayJson.isAlumni, true);
});

test('daily usage ledger & renewal points reset (`renewStudentPoints`) resets unused points and re-arms low-points alerts', async () => {
  await ensureStudentPoints([STU_ACTIVE], { initialSecondsOverride: 3600, actor: 'root@pam' });
  await recordDailyPointUsage(STU_ACTIVE, '2026-12-25', `${PREFIX}-pool-asha`, 900);
  await recordDailyPointUsage(STU_ACTIVE, '2026-12-25', `${PREFIX}-pool-asha`, 900);
  await recordDailyPointUsage(STU_ACTIVE, '2026-12-26', `${PREFIX}-pool-asha`, 450);

  const daily = await listDailyPointUsage(STU_ACTIVE, 30);
  assert.equal(daily.length, 2);
  assert.deepEqual(daily[0], {
    day: '2026-12-26',
    pool: `${PREFIX}-pool-asha`,
    used_seconds: 450,
    used_points: 0.5,
  });
  assert.deepEqual(daily[1], {
    day: '2026-12-25',
    pool: `${PREFIX}-pool-asha`,
    used_seconds: 1800,
    used_points: 2,
  });

  // Burn down below 25% so a `points.low` notification row is created
  await adjustStudentPoints({
    userids: [STU_ACTIVE],
    mode: 'deduct',
    seconds: 2800,
    reason: 'Heavy practice',
    actor: 'root@pam',
  });

  // Renew term: unused points reset to fresh course allocation (2 VMs * defaultHoursPerVm), total_used_seconds = 0
  const renewed = await renewStudentPoints([STU_ACTIVE], 'root@pam');
  assert.equal(renewed.length, 1);
  assert.equal(renewed[0].total_used_seconds, 0);
  assert.equal(renewed[0].balance_seconds, renewed[0].total_granted_seconds);
  assert.ok(renewed[0].balance_seconds > 3600);

  const ledger = await listPointLedger(STU_ACTIVE, 5);
  assert.equal(ledger[0].reason, 'Term renewed (unused points reset)');

  // Verify prior `points.low` dedupe keys were cleared so new-term 25% warning fires cleanly
  const remainingDedupe = await query(
    `SELECT 1 FROM notifications WHERE userid = $1 AND event = 'points.low' AND dedupe_key IS NOT NULL`,
    [STU_ACTIVE],
  );
  assert.equal(remainingDedupe.rowCount, 0);
});
