import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closePool, initDatabase, query } from '../database/index.js';
import {
  CODE_RE, addEnquiry, addSessions, attendanceSummary, catalogue, changeEnquiry, cohortAttendance, deleteEnquiry, enquiryMessages, fillEnquiry, issueCertificate,
  myCourse, newCode, publicCertificate, queueEnquiryAlerts, readCertificate, readEnquiry, readEnquiryChange, readInstitute, readMarks, readRepeat, readSession,
  revokeCertificate, saveMarks, sessionDates, visitorPhone,
} from './academy.js';
import { saveCourse } from './fees.js';
import { DEFAULT_ENQUIRY_REPLY, EMPTY_INSTITUTE, publicInstitute, type Institute } from './settings.js';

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

test('enquiry WhatsApp: templates fill in once; only a new enquiry with a chosen number sends anything', () => {
  const words = { name: 'Asha {course}', course: 'RHCSA', institute: 'Skynet', mobile: '+919881699810', preference: 'Online' };
  assert.equal(fillEnquiry('Hi {name}, {course} at {institute}. {unknown}', words), 'Hi Asha {course}, RHCSA at Skynet. {unknown}');

  const cfg: Institute = { ...EMPTY_INSTITUTE, name: 'Skynet Linux Training Institute', enquiryNumberId: 'desk-1', staffPhones: ['919370603690'] };
  const e = { id: 7, name: 'Asha Verma', phone: '919881699810', course: 'RHCSA', mode: 'offline' };
  assert.deepEqual(enquiryMessages(cfg, e, true), [
    {
      userid: 'enquiry:7', name: 'Asha Verma', phone: '919881699810',
      body: 'Hi Asha Verma, thanks for asking about RHCSA at Skynet Linux Training Institute. We’ll call you soon. Reply here for quick answers.',
    },
    { userid: 'staff:919370603690', name: 'Staff', phone: '919370603690', body: 'New enquiry: Asha Verma, +919881699810, RHCSA, Classroom' },
  ]);
  assert.deepEqual(enquiryMessages(cfg, e, false), [], 'the same number again within 10 minutes is an update, not a new enquiry');
  assert.deepEqual(enquiryMessages({ ...cfg, enquiryNumberId: '' }, e, true), [], 'off until a number is chosen');
  const staffOnly = enquiryMessages({ ...cfg, enquiryReply: ' ' }, { ...e, course: '', mode: '' }, true);
  assert.deepEqual(staffOnly.map((m) => m.body), ['New enquiry: Asha Verma, +919881699810, no course picked, Either']);
  assert.match(enquiryMessages({ ...cfg, staffPhones: [] }, { ...e, course: '' }, true)[0].body!, /about our courses at/);
});

test('readInstitute: enquiry settings are checked, staff numbers normalised, secrets kept off the public view', () => {
  const ok = readInstitute({ name: 'Skynet', enquiryNumberId: 'desk-1', enquiryReply: DEFAULT_ENQUIRY_REPLY, staffPhones: '98816 99810, +91 98816-99810\n+44 7700 900123' });
  assert.ok(!('error' in ok));
  assert.deepEqual(ok.staffPhones, ['919881699810', '447700900123']);
  assert.ok('error' in readInstitute({ name: 'Skynet', staffPhones: ['12345'] }));
  assert.ok('error' in readInstitute({ name: 'Skynet', enquiryReply: 'Hi {nmae}' }));
  assert.ok('error' in readInstitute({ name: 'Skynet', enquiryNumberId: 'bad id!' }));
  assert.ok('error' in readInstitute({ name: 'Skynet', staffPhones: ['9881699810', '9881699811', '9881699812', '9881699813', '9881699814', '9881699815'] }));
  assert.deepEqual(Object.keys(publicInstitute(ok)), ['name', 'tagline', 'phone', 'email', 'address', 'signatory', 'showLiveStats']);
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
  await query(`DELETE FROM wa_broadcasts WHERE session_id = 'zz-academy-wa'`);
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
  const first = await addEnquiry(e);
  const again = await addEnquiry({ ...e, message: 'Also weekends?' });
  assert.deepEqual([first.isNew, again.isNew, again.id, again.course], [true, false, first.id, 'ZZ Academy RHCSA']);
  const a = first.id;
  const row = (await query('SELECT course, message, status FROM enquiries WHERE id = $1', [a])).rows[0];
  assert.deepEqual(row, { course: 'ZZ Academy RHCSA', message: 'Also weekends?', status: 'new' });

  // WhatsApp: queued once for the new enquiry, nothing for the update or a second call.
  const cfg: Institute = { ...EMPTY_INSTITUTE, name: 'ZZ Institute', enquiryNumberId: 'zz-academy-wa', staffPhones: ['919999900002'] };
  const fakeSender = async () => ({ id: 'zz-academy-wa', name: 'ZZ Desk', status: 'ready' as const, phone: '919999900003', qr: null });
  const saved = { id: a, name: e.name, phone: e.phone, course: first.course, mode: e.mode };
  assert.equal(await queueEnquiryAlerts(saved, false, cfg, fakeSender), 0);
  assert.equal(await queueEnquiryAlerts(saved, true, cfg, fakeSender), 2);
  assert.equal(await queueEnquiryAlerts(saved, true, cfg, fakeSender), 0);
  const sent = (
    await query(`SELECT m.userid, m.phone, m.status, m.body FROM wa_messages m JOIN wa_broadcasts b ON b.id = m.broadcast_id WHERE b.session_id = 'zz-academy-wa' ORDER BY m.id`)
  ).rows;
  assert.deepEqual(sent.map((m) => [m.userid, m.phone, m.status]), [[`enquiry:${a}`, '919999900001', 'queued'], ['staff:919999900002', '919999900002', 'queued']]);
  assert.match(sent[0].body, /^Hi ZZ Visitor, thanks for asking about ZZ Academy RHCSA at ZZ Institute\./);

  assert.equal(await changeEnquiry(a, { status: 'demo', note: 'Saturday 11am', followUp: '2027-01-09' }, 'root@pam'), 'ZZ Visitor');
  assert.equal(await deleteEnquiry(a), 'ZZ Visitor');
  assert.equal((await query('SELECT 1 FROM wa_messages WHERE userid = $1', [`enquiry:${a}`])).rowCount, 0, 'deleting an enquiry forgets its WhatsApp reply');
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
