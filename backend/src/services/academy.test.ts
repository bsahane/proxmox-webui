import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closePool, initDatabase, query } from '../database/index.js';
import {
  CODE_RE, addEnquiry, addSessions, attendanceSummary, catalogue, changeEnquiry, cohortAttendance, issueCertificate, myCourse, newCode, publicCertificate,
  readCertificate, readEnquiry, readEnquiryChange, readMarks, readRepeat, readSession, revokeCertificate, saveMarks, sessionDates, visitorPhone,
} from './academy.js';
import { saveCourse } from './fees.js';

test('visitorPhone: a plain Indian mobile gets +91; other numbers need their country code', () => {
  assert.equal(visitorPhone('98816 99810'), '919881699810');
  assert.equal(visitorPhone('+91 93706-03690'), '919370603690');
  assert.equal(visitorPhone('+44 7700 900123'), '447700900123');
  assert.equal(visitorPhone('12345'), null);
  assert.equal(visitorPhone(''), null);
  assert.equal(visitorPhone('call me'), null);
});

test('readEnquiry: name and phone are needed, the rest is optional and trimmed', () => {
  assert.ok('error' in readEnquiry({ name: 'A', phone: '9881699810' }));
  assert.ok('error' in readEnquiry({ name: 'Asha', phone: '123' }));
  assert.ok('error' in readEnquiry({ name: 'Asha', phone: '9881699810', email: 'not-an-email' }));
  assert.ok('error' in readEnquiry({ name: 'Asha', phone: '9881699810', courseId: 'x' }));
  assert.deepEqual(readEnquiry({ name: ' Asha ', phone: '9881699810', mode: 'online', message: 'Weekend batch?' }), {
    name: 'Asha', phone: '919881699810', email: '', courseId: null, mode: 'online', message: 'Weekend batch?',
  });
  assert.equal((readEnquiry({ name: 'Asha', phone: '9881699810', mode: 'hybrid' }) as { mode: string }).mode, '');
  assert.ok('error' in readEnquiryChange({ status: 'won' }));
  assert.ok('error' in readEnquiryChange({ status: 'demo', followUp: '2026-02-30' }));
  assert.deepEqual(readEnquiryChange({ status: 'demo', followUp: '' }), { status: 'demo', note: '', followUp: null });
});

test('readSession: a batch, a topic, a real start and a sensible length', () => {
  const ok = { cohort: 'rhcsa-jan', topic: 'LVM', startsAt: '2027-01-04T04:30:00.000Z', minutes: 120 };
  assert.ok(!('error' in readSession(ok)));
  assert.ok('error' in readSession({ ...ok, cohort: 'Bad Batch' }));
  assert.ok('error' in readSession({ ...ok, topic: ' ' }));
  assert.ok('error' in readSession({ ...ok, startsAt: 'tomorrow' }));
  assert.ok('error' in readSession({ ...ok, minutes: 5 }));
  assert.ok('error' in readSession({ ...ok, mode: 'online', link: 'meet.google.com/abc' }));
  assert.equal((readSession({ ...ok, mode: 'online', link: 'https://meet.google.com/abc' }) as { link: string }).link, 'https://meet.google.com/abc');
  assert.ok('error' in readRepeat({ repeat: 'weekly', count: 0 }));
  assert.ok('error' in readRepeat({ repeat: 'monthly', count: 2 }));
  assert.deepEqual(readRepeat({}), { repeat: 'none', count: 1 });
});

test('sessionDates: weekly keeps the weekday; weekdays skips the weekend in India', () => {
  // Friday 2027-01-01 22:00 IST is still Friday in India, though 16:30 UTC.
  const fri = new Date('2027-01-01T16:30:00.000Z');
  assert.deepEqual(sessionDates(fri, 'none', 9), [fri]);
  assert.deepEqual(
    sessionDates(fri, 'weekly', 3).map((d) => d.toISOString()),
    ['2027-01-01T16:30:00.000Z', '2027-01-08T16:30:00.000Z', '2027-01-15T16:30:00.000Z'],
  );
  assert.deepEqual(
    sessionDates(fri, 'weekdays', 3).map((d) => d.toISOString()),
    ['2027-01-01T16:30:00.000Z', '2027-01-04T16:30:00.000Z', '2027-01-05T16:30:00.000Z'],
  );
  // 01:00 IST on a Saturday is Friday evening in UTC: it must still be skipped.
  assert.equal(sessionDates(new Date('2027-01-01T19:30:00.000Z'), 'weekdays', 1)[0].toISOString(), '2027-01-03T19:30:00.000Z');
});

test('attendance: late counts as attended; unmarked classes are not counted', () => {
  assert.deepEqual(attendanceSummary([]), { held: 0, attended: 0, late: 0, absent: 0, percent: null });
  assert.deepEqual(attendanceSummary([{ status: 'present' }, { status: 'late' }, { status: 'absent' }]), { held: 3, attended: 2, late: 1, absent: 1, percent: 67 });
  assert.ok('error' in readMarks([]));
  assert.ok('error' in readMarks([{ userid: 'root@pam', status: 'present' }]));
  assert.ok('error' in readMarks([{ userid: 'asha@pve', status: 'here' }]));
  assert.deepEqual(readMarks([{ userid: 'asha@pve', status: 'none' }]), [{ userid: 'asha@pve', status: 'none' }]);
});

test('certificates: codes are unambiguous and checked; issue dates are real and not ahead', () => {
  for (let i = 0; i < 50; i++) assert.match(newCode(), CODE_RE);
  assert.ok(!CODE_RE.test('ABCD-EFGH-IJK1')); // I and 1 are never used
  assert.ok('error' in readCertificate({ userid: 'asha@pve', course: 'RHCSA', issuedOn: '2027-01-02' }, '2027-01-01'));
  assert.ok('error' in readCertificate({ userid: 'asha', course: 'RHCSA', issuedOn: '2027-01-01' }, '2027-01-01'));
  assert.ok('error' in readCertificate({ userid: 'asha@pve', course: '', issuedOn: '2027-01-01' }, '2027-01-01'));
});

/* ── Against the database ─────────────────────────────────────────────── */

const COHORT = 'zz-academy-test';
const ME = 'zzacademy@pve';
let courseId = 0;

before(async () => {
  await initDatabase();
  await cleanUp();
  courseId = (await saveCourse(null, {
    name: 'ZZ Academy RHCSA', duration: '2 months', fee: 15000, instalments: 1, blueprintId: null, active: true,
    summary: 'Hands-on RHEL', syllabus: '- Storage', modes: 'both', listed: true, showFee: false,
  }))!;
});

async function cleanUp() {
  await query('DELETE FROM class_sessions WHERE cohort = $1', [COHORT]);
  await query('DELETE FROM certificates WHERE userid = $1', [ME]);
  await query(`DELETE FROM enquiries WHERE phone = '919999900001'`);
  await query(`DELETE FROM courses WHERE name = 'ZZ Academy RHCSA'`);
}

after(async () => {
  await cleanUp();
  await closePool();
});

test('catalogue: listed courses only, without the fee unless shown', async () => {
  const c = (await catalogue()).find((x) => x.id === courseId);
  assert.equal(c?.summary, 'Hands-on RHEL');
  assert.equal(c?.fee, null);
});

test('enquiries: a quick second send updates the first instead of adding another', async () => {
  const e = readEnquiry({ name: 'ZZ Visitor', phone: '+91 99999 00001', courseId }) as Exclude<ReturnType<typeof readEnquiry>, { error: string }>;
  const a = await addEnquiry(e);
  const b = await addEnquiry({ ...e, message: 'Also weekends?' });
  assert.equal(a, b);
  const row = (await query('SELECT course, message, status FROM enquiries WHERE id = $1', [a])).rows[0];
  assert.deepEqual(row, { course: 'ZZ Academy RHCSA', message: 'Also weekends?', status: 'new' });
  assert.equal(await changeEnquiry(a, { status: 'demo', note: 'Saturday 11am', followUp: '2027-01-09' }, 'root@pam'), 'ZZ Visitor');
});

test('attendance and a student’s own page', async () => {
  const past = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  const soon = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await addSessions({ cohort: COHORT, topic: 'Past class', startsAt: past, minutes: 60, mode: 'offline', link: '' }, [past, new Date(past.getTime() + 24 * 60 * 60 * 1000)], 'root@pam');
  await addSessions({ cohort: COHORT, topic: 'Next class', startsAt: soon, minutes: 90, mode: 'online', link: 'https://meet.example/x' }, [soon], 'root@pam');
  const ids = (await query('SELECT id FROM class_sessions WHERE cohort = $1 ORDER BY starts_at', [COHORT])).rows.map((r) => r.id);
  assert.equal(await saveMarks(ids[0], [{ userid: ME, status: 'present' }], 'root@pam'), true);
  assert.equal(await saveMarks(ids[1], [{ userid: ME, status: 'absent' }], 'root@pam'), true);
  await saveMarks(ids[1], [{ userid: ME, status: 'late' }], 'root@pam'); // a correction replaces the mark
  assert.deepEqual((await cohortAttendance(COHORT))[ME], { held: 2, attended: 2, late: 1, absent: 0, percent: 100 });
  await query('UPDATE class_sessions SET cancelled = TRUE WHERE id = $1', [ids[2]]);
  assert.equal(await saveMarks(ids[2], [{ userid: ME, status: 'present' }], 'root@pam'), false);

  const cert = await issueCertificate({ userid: ME, student: 'ZZ Student', cohort: COHORT, course: 'RHCSA', issuedOn: '2026-12-01', remark: '' }, 'root@pam');
  assert.equal((await publicCertificate(cert.code))?.revoked, false);

  const page = await myCourse(ME, [COHORT]);
  assert.equal(page.upcoming.length, 1);
  assert.equal(page.upcoming[0].cancelled, true);
  assert.equal(page.attendance.percent, 100);
  assert.equal(page.certificates.length, 1);

  const id = (await query('SELECT id FROM certificates WHERE code = $1', [cert.code])).rows[0].id;
  assert.equal(await revokeCertificate(id, 'Issued to the wrong student', 'root@pam'), cert.code);
  assert.equal(await revokeCertificate(id, 'again', 'root@pam'), undefined);
  assert.equal((await publicCertificate(cert.code))?.revoked, true);
  assert.equal((await myCourse(ME, [COHORT])).certificates.length, 0);
  // Another student sees none of it.
  assert.equal((await myCourse('someoneelse@pve', [])).history.length, 0);
});
