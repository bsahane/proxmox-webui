import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closePool, initDatabase, query } from '../database/index.js';
import { addSessions, saveMarks } from './academy.js';
import { saveCourse } from './fees.js';
import {
  applyToPlacement, bookExamSlot, cancelOwnExamBooking, createDoubt, createSurvey, forgetStudentInstituteData, getBatchSyllabus,
  getDoubtThread, listCohortSurveys, listStudentDoubts, listStudentExamCentre, listStudentPlacements, parseSyllabusItems,
  publicCorporateReport, readClassAlerts, readCorporateClient, readDoubtInput, readExamSlot, readPlacementJob, readStudentProfile,
  readSurveyInput, readSurveyResponse, replyToDoubt, rotateCorporateCode, saveCorporateClient, saveExamSlot, savePlacementJob,
  saveStudentProfile, sendAbsenceAlertsForSession, sendDueClassReminders, setBatchCourse, setDoubtStatus, submitSurveyResponse,
  toggleSyllabusItem, updateExamBooking, updatePlacementApplication,
} from './institute.js';
import { loadSettings, saveSettings } from './settings.js';
import { saveContacts } from './whatsapp.js';

const COHORT = 'zz-inst-test';
const STU1 = 'zzinstone@pve';
const STU2 = 'zzinsttwo@pve';
let courseId = 0;

test('parseSyllabusItems: groups topics under headings and keeps keys stable across duplicates', () => {
  const md = [
    '## Module 1: Essentials',
    '- Access the `command` line',
    '- Manage **users and groups**',
    '- Access the command line',
    '### Storage',
    '1. [x] Configure LVM volumes',
    'Plain paragraph ignored',
  ].join('\n');
  const items = parseSyllabusItems(md);
  assert.equal(items.length, 4);
  assert.equal(items[0].module, 'Module 1: Essentials');
  assert.equal(items[0].title, 'Access the command line');
  assert.equal(items[1].title, 'Manage users and groups');
  assert.notEqual(items[0].key, items[2].key);
  assert.equal(items[3].module, 'Storage');
  assert.equal(items[3].title, 'Configure LVM volumes');
});

test('validators: doubts, surveys, placements, exam slots, corporate and class alerts validate boundaries', () => {
  assert.ok('error' in readDoubtInput({ subject: 'ab', body: 'help' }));
  assert.ok(!('error' in readDoubtInput({ subject: 'LVM resize fails', body: 'lvextend gave no extents' })));

  assert.ok('error' in readSurveyInput({ cohort: 'Bad Cohort', title: 'Module 1' }));
  assert.ok('error' in readSurveyResponse({ rating: 6, pace: 'right' }));
  assert.ok(!('error' in readSurveyResponse({ rating: 5, pace: 'fast', liked: 'Labs' })));

  assert.ok('error' in readStudentProfile({ resumeUrl: 'ftp://bad' }));
  assert.ok(!('error' in readStudentProfile({ headline: 'RHCSA certified', resumeUrl: 'https://example.com/cv.pdf' })));
  assert.ok('error' in readPlacementJob({ title: 'A', company: 'B' }));
  assert.ok(!('error' in readPlacementJob({ title: 'Linux Admin', company: 'Acme Cloud', kind: 'job', mode: 'hybrid', cohorts: [COHORT] })));

  assert.ok('error' in readExamSlot({ examCode: 'bad code!', title: 'RHCSA', startsAt: '2027-02-01T04:00:00Z', minutes: 180, seats: 5 }));
  assert.ok(!('error' in readExamSlot({ examCode: 'ex200', title: 'RHCSA Exam', startsAt: '2027-02-01T04:00:00Z', minutes: 180, seats: 5 })));

  assert.ok('error' in readCorporateClient({ company: 'TechCorp', cohorts: [] }));
  assert.ok(!('error' in readCorporateClient({ company: 'TechCorp', cohorts: [COHORT] })));

  assert.ok('error' in readClassAlerts({ enabled: true, numberId: '', remindMinutesBefore: 60 }));
  assert.ok(!('error' in readClassAlerts({ enabled: false, numberId: '', remindMinutesBefore: 60 })));
});

async function cleanUp() {
  await query('DELETE FROM corporate_clients WHERE company = $1', ['ZZ Corp']);
  await query('DELETE FROM exam_bookings WHERE userid IN ($1, $2) OR userid LIKE $3', [STU1, STU2, 'zzinst%']);
  await query('DELETE FROM exam_slots WHERE title = $1', ['ZZ EX200 Kiosk']);
  await query('DELETE FROM placement_jobs WHERE company = $1', ['ZZ Cloud Ltd']);
  await query('DELETE FROM student_profiles WHERE userid IN ($1, $2)', [STU1, STU2]);
  await query('DELETE FROM feedback_surveys WHERE cohort = $1', [COHORT]);
  await query('DELETE FROM doubts WHERE userid IN ($1, $2)', [STU1, STU2]);
  await query('DELETE FROM batch_courses WHERE cohort = $1', [COHORT]);
  await query('DELETE FROM class_sessions WHERE cohort = $1', [COHORT]);
  await query('DELETE FROM courses WHERE name = $1', ['ZZ Institute Track']);
  await query('DELETE FROM wa_messages WHERE userid IN ($1, $2)', [STU1, STU2]);
  await query(`DELETE FROM wa_broadcasts WHERE session_id = 'zz-test-wa'`);
  await query('DELETE FROM student_contacts WHERE userid IN ($1, $2)', [STU1, STU2]);
}

before(async () => {
  await initDatabase();
  await loadSettings();
  await cleanUp();
  courseId = (await saveCourse(null, {
    name: 'ZZ Institute Track',
    duration: '8 weeks',
    fee: 18000,
    instalments: 2,
    blueprintId: null,
    active: true,
    summary: 'Full RHCSA & Ansible',
    syllabus: '## Linux\n- Users and permissions\n- LVM and filesystems\n## Automation\n- Ansible playbooks',
    modes: 'both',
    listed: false,
    showFee: false,
  }))!;
});

after(async () => {
  await saveSettings({ classAlerts: { enabled: false, numberId: '', remindMinutesBefore: 60, absenceAlert: true } });
  await cleanUp();
  await closePool();
});

test('syllabus tracker: batch links to course and tracks covered items accurately', async () => {
  assert.equal(await getBatchSyllabus(COHORT), null);
  assert.equal(await setBatchCourse(COHORT, courseId, 'root@pam'), true);
  let syl = (await getBatchSyllabus(COHORT))!;
  assert.equal(syl.totalCount, 3);
  assert.equal(syl.coveredCount, 0);
  assert.equal(syl.percent, 0);

  const firstKey = syl.items[0].key;
  assert.deepEqual(await toggleSyllabusItem(COHORT, firstKey, true, 'root@pam'), { ok: true });
  syl = (await getBatchSyllabus(COHORT))!;
  assert.equal(syl.coveredCount, 1);
  assert.equal(syl.percent, 33);

  assert.deepEqual(await toggleSyllabusItem(COHORT, firstKey, false, 'root@pam'), { ok: true });
  assert.equal((await getBatchSyllabus(COHORT))!.coveredCount, 0);
});

test('doubts: student asks, instructor replies, student only sees own thread without draft', async () => {
  const id = await createDoubt(
    { userid: STU1, student: 'Asha Patil', cohort: COHORT },
    { subject: 'fstab broke boot', body: 'Entered emergency mode after adding /srv/logs', pool: '', noteId: null },
  );
  assert.equal(typeof id, 'number');
  const doubtId = id as number;

  await query('UPDATE doubts SET draft = $2 WHERE id = $1', [doubtId, 'Secret AI draft']);
  const stuView = await getDoubtThread(doubtId, STU1);
  assert.equal(stuView?.draft, null);
  assert.equal(await getDoubtThread(doubtId, STU2), null);

  const adminView = await getDoubtThread(doubtId, null);
  assert.equal(adminView?.draft, 'Secret AI draft');

  const rep = await replyToDoubt(doubtId, { userid: null, author: 'root@pam', fromStaff: true }, 'Boot with rd.break or check UUID with blkid.');
  assert.ok('ok' in rep);
  const afterReply = await getDoubtThread(doubtId, null);
  assert.equal(afterReply?.status, 'answered');
  assert.equal(afterReply?.draft, null);
  assert.equal(afterReply?.messages.length, 2);

  assert.equal(await setDoubtStatus(doubtId, STU1, 'resolved'), true);
  assert.equal((await listStudentDoubts(STU1))[0].status, 'resolved');
});

test('feedback surveys: students in batch submit ratings and pace; outside students cannot', async () => {
  const sid = await createSurvey({ cohort: COHORT, title: 'Module 1 check-in' }, 'root@pam');
  const denied = await submitSurveyResponse(sid, STU2, ['other-cohort'], { rating: 5, pace: 'right', liked: '', improve: '' });
  assert.ok('error' in denied);

  const ok = await submitSurveyResponse(sid, STU1, [COHORT], { rating: 5, pace: 'right', liked: 'Hands-on labs', improve: 'More SELinux drills' });
  assert.ok('ok' in ok);

  const surveys = await listCohortSurveys(COHORT);
  assert.equal(surveys[0].responseCount, 1);
  assert.equal(surveys[0].avgRating, 5);
  assert.equal(surveys[0].pace.right, 1);
});

test('placements: student saves profile, applies once, admin progresses stage', async () => {
  await saveStudentProfile(STU1, {
    headline: 'RHCSA Trainee',
    skills: 'RHEL 9, LVM, SELinux, Bash',
    experience: 'Fresher',
    resumeUrl: 'https://example.com/asha-cv.pdf',
    githubUrl: '',
    linkedinUrl: '',
    openToWork: true,
  });
  const jobId = (await savePlacementJob(
    null,
    {
      title: 'Junior Linux Engineer',
      company: 'ZZ Cloud Ltd',
      location: 'Nashik / Pune',
      kind: 'job',
      mode: 'hybrid',
      ctc: '4.5 LPA',
      skills: 'RHEL, Ansible',
      description: '24x7 infra team',
      applyBy: null,
      cohorts: [COHORT],
      active: true,
    },
    'root@pam',
  ))!;

  assert.equal((await listStudentPlacements(STU2, ['another-batch'])).jobs.length, 0);
  const applied = await applyToPlacement(jobId, { userid: STU1, student: 'Asha Patil', cohorts: [COHORT] }, 'Ready to join immediately');
  assert.ok('id' in applied);

  const dup = await applyToPlacement(jobId, { userid: STU1, student: 'Asha Patil', cohorts: [COHORT] }, 'Again');
  assert.ok('error' in dup);

  const upd = await updatePlacementApplication(applied.id, { status: 'shortlisted', adminNote: 'Technical round Friday 3 PM' });
  assert.ok('status' in upd && upd.status === 'shortlisted');
  assert.equal((await listStudentPlacements(STU1, [COHORT])).applications[0].status, 'shortlisted');
});

test('exam centre: enforces seat capacity under lock, allows cancel + rebook, records score', async () => {
  const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const slotId = (await saveExamSlot(
    null,
    { examCode: 'EX200', title: 'ZZ EX200 Kiosk', startsAt: future, minutes: 180, seats: 1, room: 'Kiosk 1', note: 'Bring govt ID', active: true },
    'root@pam',
  ))!;

  const b1 = await bookExamSlot(slotId, { userid: STU1, student: 'Asha Patil', cohort: COHORT }, 'rhn-asha-99');
  assert.ok('id' in b1);

  const full = await bookExamSlot(slotId, { userid: STU2, student: 'Ravi Kale', cohort: COHORT }, 'rhn-ravi-01');
  assert.ok('error' in full);

  assert.equal(await cancelOwnExamBooking(b1.id, STU1), true);
  const b2 = await bookExamSlot(slotId, { userid: STU2, student: 'Ravi Kale', cohort: COHORT }, 'rhn-ravi-01');
  assert.ok('id' in b2);

  await updateExamBooking(b2.id, { status: 'completed', result: 'pass', score: 265, adminNote: 'Passed first attempt' });
  const view = await listStudentExamCentre(STU2);
  assert.equal(view.bookings[0].score, 265);
  assert.equal(view.bookings[0].result, 'pass');
});

test('corporate report & automatic WhatsApp class reminders + absence alerts', async () => {
  await saveContacts([{ userid: STU1, phone: '919888811111' }], 'root@pam');
  await saveSettings({ classAlerts: { enabled: true, numberId: 'zz_wa_num', remindMinutesBefore: 60, absenceAlert: true } });

  const fakeSender = async () => ({ id: 'zz-test-wa', name: 'Institute Desk', status: 'ready' as const, phone: '919881699810', qr: null });
  const soon = new Date(Date.now() + 30 * 60 * 1000);
  await addSessions({ cohort: COHORT, topic: 'SELinux Booleans', startsAt: soon, minutes: 90, mode: 'online', link: 'https://meet.example/selinux' }, [soon], 'root@pam');

  const reminded = await sendDueClassReminders({
    loadRoster: async () => [{ userid: STU1, name: 'Asha Patil', cohort: COHORT }],
    resolveSender: fakeSender,
  });
  assert.equal(reminded, 1);
  // Running a second time does not re-queue the same session.
  const remindedAgain = await sendDueClassReminders({
    loadRoster: async () => [{ userid: STU1, name: 'Asha Patil', cohort: COHORT }],
    resolveSender: fakeSender,
  });
  assert.equal(remindedAgain, 0);

  const sessionId = (await query('SELECT id FROM class_sessions WHERE cohort = $1 LIMIT 1', [COHORT])).rows[0].id;
  await saveMarks(sessionId, [{ userid: STU1, status: 'absent' }], 'root@pam');
  const alerted = await sendAbsenceAlertsForSession(sessionId, new Map([[STU1, 'Asha Patil']]), 'root@pam', fakeSender);
  assert.equal(alerted, 1);
  assert.equal(await sendAbsenceAlertsForSession(sessionId, new Map([[STU1, 'Asha Patil']]), 'root@pam', fakeSender), 0);

  const corp = (await saveCorporateClient(
    null,
    { company: 'ZZ Corp', contactName: 'Meera HR', email: 'hr@example.com', phone: '+91 98000 00000', cohorts: [COHORT], portalEnabled: true, note: '' },
    'root@pam',
  ))!;
  const pub = await publicCorporateReport(corp.portalCode);
  assert.equal(pub?.company, 'ZZ Corp');
  assert.equal(pub?.learners.length, 1);
  assert.equal(pub?.learners[0].attendance.absent, 1);

  const rotated = await rotateCorporateCode(corp.id);
  assert.ok(rotated && rotated !== corp.portalCode);
  assert.equal(await publicCorporateReport(corp.portalCode), null);
  assert.equal((await publicCorporateReport(rotated!))?.company, 'ZZ Corp');

  await forgetStudentInstituteData(STU2);
  const kept = (await query('SELECT userid, score FROM exam_bookings WHERE score = 265')).rows[0];
  assert.match(kept.userid, /^zzinsttwo@pve \(deleted /);
});
