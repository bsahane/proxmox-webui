import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closePool, initDatabase, query } from '../database/index.js';
import { addSessions, changeEnquiry, listEnquiries, readEnquiryChange } from './academy.js';
import { draftWaiting, storeMessage } from './desk.js';
import { readCourse, saveCourse, slugifyCourse } from './fees.js';
import { publicCorporateReport, readCorporateClient, saveCorporateClient } from './institute.js';
import {
  admitLead,
  archiveEnquiry,
  bookDemoSlot,
  buildDefaultPlan,
  buildRobotsTxt,
  buildSitemapXml,
  computePublicStats,
  generateSitemapXml,
  getLeadTimeline,
  getPublicCourseBySlug,
  getPublicHome,
  inferLeadSource,
  readBatchMeta,
  readCorporateEnquiry,
  readDemoBookingInput,
  readDemoSlot,
  readLeadSubmission,
  readPublicTestimonial,
  readPublicTrainer,
  resolvePublicOrigin,
  runLeadsTick,
  saveBatchMeta,
  saveDemoSlot,
  savePublicTestimonial,
  savePublicTrainer,
  submitLead,
  syncDeskLead,
  updateDemoBookingStatus,
} from './leads.js';
import { loadSettings, saveSettings, settings } from './settings.js';

const COHORT = 'zz-leads-batch';
const CORP_COHORT = 'zz-leads-corp';
const PHONE_1 = '919999810001';
const PHONE_2 = '919999810002';
const PHONE_3 = '919999810003';
const PHONE_DESK = '919999810004';
const PHONE_STU = '919999810005';
const ADMIT_USER = 'zzleadrahul';
const ADMIT_USERID = `${ADMIT_USER}@pve`;
const CORP_USERID = 'zzleadcorp@pve';

let courseA = 0;
let courseB = 0;

test('slugifyCourse & readCourse: deterministic URL slugs, FAQ validation and brochure URLs', () => {
  assert.equal(slugifyCourse('  RHCSA (EX200) — Linux Admin! '), 'rhcsa-ex200-linux-admin');
  assert.equal(slugifyCourse('OpenShift & Kubernetes 4.16'), 'openshift-kubernetes-4-16');

  const parsed = readCourse({
    name: 'Red Hat Certified Engineer (EX294)',
    duration: '8 weeks',
    fee: 22000,
    instalments: 2,
    listed: true,
    showFee: false,
    trainerName: 'Kishor Ahire (RHCA)',
    brochureUrl: 'https://example.com/rhce.pdf',
    faq: [
      { q: 'Do I get 24x7 lab access?', a: 'Yes, 300 VM-hours on real RHEL 9 nodes.' },
      { q: '  ', a: '  ' }, // blank rows skipped
    ],
  });
  assert.ok(!('error' in parsed));
  assert.equal(parsed.slug, 'red-hat-certified-engineer-ex294');
  assert.equal(parsed.faq?.length, 1);
  assert.equal(parsed.trainerName, 'Kishor Ahire (RHCA)');

  assert.ok('error' in readCourse({ name: 'X', fee: 1000, instalments: 1, slug: 'Bad Slug!' }));
  assert.ok('error' in readCourse({ name: 'X', fee: 1000, instalments: 1, faq: [{ q: 'Only question', a: '' }] }));
  assert.ok('error' in readCourse({ name: 'X', fee: 1000, instalments: 1, brochureUrl: 'javascript:alert(1)' }));
});

test('inferLeadSource, consent, corporate enquiry, lost reason & default instalment plans', () => {
  assert.equal(inferLeadSource({ utmSource: 'Google_Search' }), 'google');
  assert.equal(inferLeadSource({ utmSource: 'instagram_reels' }), 'instagram');
  assert.equal(inferLeadSource({ referrerCode: 'ALUMNI42', utmSource: 'google' }), 'referral');
  assert.equal(inferLeadSource({ leadType: 'corporate' }), 'corporate');
  assert.equal(inferLeadSource({ source: 'walk_in', utmSource: 'google' }), 'walk_in');
  assert.equal(inferLeadSource({}), 'web');

  assert.ok('error' in readLeadSubmission({ name: 'Asha', phone: '9881699810', consent: false }));
  assert.ok('error' in readCorporateEnquiry({ name: 'Meera', phone: '9881699810', company: 'Acme', consent: false }));
  assert.ok('error' in readCorporateEnquiry({ name: 'Meera', phone: '9881699810', company: 'A', consent: true }));
  const corp = readCorporateEnquiry({
    name: 'Meera Nair',
    phone: '9881699810',
    email: 'meera@acme.in',
    company: 'Acme FinTech',
    headcount: 18,
    message: 'Need RHEL + Ansible batch',
    consent: true,
  });
  assert.ok(!('error' in corp));
  assert.equal(corp.leadType, 'corporate');
  assert.equal(corp.source, 'corporate');
  assert.equal(corp.headcount, 18);

  // Lost reason is mandatory when marking a lead lost
  const missingLost = readEnquiryChange({ status: 'lost', lostReason: '  ' });
  assert.ok('error' in missingLost);
  assert.equal(missingLost.error, 'Choose or enter why they aren’t joining.');
  const validLost = readEnquiryChange({ status: 'lost', lostReason: 'Fee out of budget', assignedTo: 'priya' });
  assert.ok(!('error' in validLost));
  assert.equal(validLost.lostReason, 'Fee out of budget');
  assert.equal(validLost.assignedTo, 'priya');

  // Calendar-safe monthly plans (Jan 31 -> Feb 28)
  assert.deepEqual(buildDefaultPlan(16000, 3, '2027-01-31'), [
    { due: '2027-01-31', amount: 5334 },
    { due: '2027-02-28', amount: 5333 },
    { due: '2027-03-31', amount: 5333 },
  ]);
});

test('SEO: sitemap.xml and robots.txt format public routes cleanly', () => {
  assert.equal(resolvePublicOrigin(undefined, 'skynetlinux.in'), 'https://skynetlinux.in');
  assert.equal(
    resolvePublicOrigin({ protocol: 'https', get: (h) => (h === 'host' ? 'lab.skynetlinux.in' : undefined) }, ''),
    'https://lab.skynetlinux.in',
  );

  const xml = buildSitemapXml('https://skynetlinux.in/', ['rhcsa-linux', 'rhce-ansible']);
  assert.match(xml, /<loc>https:\/\/skynetlinux\.in\/<\/loc>/);
  assert.match(xml, /<loc>https:\/\/skynetlinux\.in\/courses\/rhcsa-linux<\/loc>/);
  assert.match(xml, /<loc>https:\/\/skynetlinux\.in\/corporate<\/loc>/);
  assert.match(xml, /<loc>https:\/\/skynetlinux\.in\/verify<\/loc>/);
  assert.match(xml, /<loc>https:\/\/skynetlinux\.in\/privacy<\/loc>/);

  const robots = buildRobotsTxt('https://skynetlinux.in');
  assert.match(robots, /Allow: \/courses/);
  assert.match(robots, /Allow: \/corporate/);
  assert.match(robots, /Disallow: \/admin/);
  assert.match(robots, /Disallow: \/corporate\//);
  assert.match(robots, /Disallow: \/api\//);
  assert.match(robots, /Sitemap: https:\/\/skynetlinux\.in\/sitemap\.xml/);
});

async function cleanUp() {
  await query('DELETE FROM demo_slots WHERE title LIKE $1', ['ZZ Leads Demo%']);
  await query('DELETE FROM enquiries WHERE phone = ANY($1)', [[PHONE_1, PHONE_2, PHONE_3, PHONE_DESK, PHONE_STU]]);
  await query(`DELETE FROM desk_chats WHERE session_id = 'zz-leads-desk'`);
  await query('DELETE FROM public_trainers WHERE name LIKE $1', ['ZZ Trainer%']);
  await query('DELETE FROM public_testimonials WHERE student_name LIKE $1', ['ZZ Alumni%']);
  await query('DELETE FROM corporate_clients WHERE company LIKE $1', ['ZZ Corporate%']);
  await query('DELETE FROM point_ledger WHERE userid IN ($1, $2)', [ADMIT_USERID, CORP_USERID]);
  await query('DELETE FROM exam_attempts WHERE userid IN ($1, $2)', [ADMIT_USERID, CORP_USERID]);
  await query('DELETE FROM class_sessions WHERE cohort IN ($1, $2)', [COHORT, CORP_COHORT]);
  await query('DELETE FROM enrolments WHERE userid IN ($1, $2)', [ADMIT_USERID, CORP_USERID]);
  await query('DELETE FROM student_contacts WHERE userid IN ($1, $2) OR phone = $3', [ADMIT_USERID, CORP_USERID, PHONE_STU]);
  await query('DELETE FROM people WHERE userid IN ($1, $2)', [ADMIT_USERID, CORP_USERID]);
  await query('DELETE FROM batches WHERE id IN ($1, $2)', [COHORT, CORP_COHORT]);
  await query('DELETE FROM courses WHERE name LIKE $1', ['ZZ Leads Course%']);
  await query(`DELETE FROM wa_broadcasts WHERE session_id = 'zz-leads-wa'`);
}

before(async () => {
  await initDatabase();
  await loadSettings();
  await cleanUp();

  courseA = (await saveCourse(null, {
    name: 'ZZ Leads Course Alpha',
    slug: 'zz-leads-alpha',
    duration: '8 weeks',
    fee: 18000,
    instalments: 3,
    blueprintId: null,
    active: true,
    summary: 'Hands-on Linux system administration',
    syllabus: '## Essentials\n- Shell & LVM',
    modes: 'both',
    listed: true,
    showFee: false,
    faq: [{ q: 'Is exam voucher included?', a: 'Optional add-on.' }],
    trainerName: 'ZZ Senior Trainer',
    brochureUrl: 'https://example.com/alpha.pdf',
  }))!;

  // Collision on the exact same slug gets deterministic `-<id>` suffix
  courseB = (await saveCourse(null, {
    name: 'ZZ Leads Course Alpha Copy',
    slug: 'zz-leads-alpha',
    duration: '6 weeks',
    fee: 12000,
    instalments: 2,
    blueprintId: null,
    active: true,
    listed: true,
    showFee: true,
  }))!;
});

after(async () => {
  await cleanUp();
  await closePool();
});

test('course slugs, batch seats, public trust signals & sitemap database integration', async () => {
  const rowB = (await query('SELECT slug FROM courses WHERE id = $1', [courseB])).rows[0];
  assert.equal(rowB.slug, `zz-leads-alpha-${courseB}`);

  // Save a listed batch with capacity 10
  const meta = readBatchMeta({
    courseId: courseA,
    startsOn: '2027-06-01',
    endsOn: '2027-08-01',
    timing: 'Mon–Fri 7:00 PM IST',
    mode: 'online',
    capacity: 10,
    trainer: 'ZZ Senior Trainer',
    listed: true,
  });
  assert.ok(!('error' in meta));
  const savedBatch = await saveBatchMeta(COHORT, meta, null);
  assert.ok('batch' in savedBatch);
  assert.equal(savedBatch.batch.seatsLeft, 10);

  // Curated trainer & testimonial
  const tr = readPublicTrainer({ name: 'ZZ Trainer One', title: 'Principal Architect', certifications: 'RHCA', experienceYears: 12 });
  assert.ok(!('error' in tr));
  await savePublicTrainer(null, tr);

  const tm = readPublicTestimonial({
    studentName: 'ZZ Alumni Asha',
    roleCompany: 'Linux Engineer @ CloudCorp',
    course: 'RHCSA',
    quote: 'Real Proxmox labs made the exam feel completely natural.',
    rating: 5,
  });
  assert.ok(!('error' in tm));
  await savePublicTestimonial(null, tm);

  // Course detail works by slug and by numeric id fallback; D3 hides fee on courseA (showFee=false) and shows on courseB
  const bySlug = await getPublicCourseBySlug('zz-leads-alpha');
  assert.equal(bySlug?.course.id, courseA);
  assert.equal(bySlug?.course.fee, null);
  assert.equal(bySlug?.upcomingBatches.length, 1);
  assert.equal(bySlug?.upcomingBatches[0].seatsLeft, 10);

  const byId = await getPublicCourseBySlug(String(courseB));
  assert.equal(byId?.course.fee, 12000);

  // Live stats gate on institute.showLiveStats
  const prevInst = settings().institute;
  try {
    await saveSettings({ institute: { ...prevInst, showLiveStats: false } });
    assert.equal(await computePublicStats(false), null);
    await saveSettings({ institute: { ...prevInst, showLiveStats: true } });
    const home = await getPublicHome();
    assert.ok(home.stats !== null);
    assert.equal(typeof home.stats?.verifiedCertificates, 'number');
    assert.ok(home.trainers.some((x) => x.name === 'ZZ Trainer One'));
    assert.ok(home.testimonials.some((x) => x.student_name === 'ZZ Alumni Asha'));
  } finally {
    await saveSettings({ institute: prevInst });
  }

  const sitemap = await generateSitemapXml('https://skynetlinux.in');
  assert.match(sitemap, /\/courses\/zz-leads-alpha<\/loc>/);
});

test('unified leads: UTM auto-inference, blind-overwrite preservation, escalation, lost reason & soft-archive', async () => {
  const sub1 = readLeadSubmission({
    name: 'ZZ Prospect One',
    phone: `+${PHONE_1}`,
    courseId: courseA,
    message: 'Weekday morning fee details?',
    utmSource: 'google',
    utmCampaign: 'rhcsa_pune',
    consent: true,
  });
  assert.ok(!('error' in sub1));
  const first = await submitLead(sub1);
  assert.equal(first.isNew, true);

  // Repeat within 10m updates lead while preserving previous message in lead_events
  const sub2 = readLeadSubmission({
    name: 'ZZ Prospect One',
    phone: `+${PHONE_1}`,
    courseId: courseA,
    message: 'Also do you offer weekend batches?',
  });
  assert.ok(!('error' in sub2));
  const second = await submitLead(sub2);
  assert.equal(second.isNew, false);
  assert.equal(second.id, first.id);

  const stored = (await query('SELECT source, utm_campaign, consent_version, message FROM enquiries WHERE id = $1', [first.id])).rows[0];
  assert.equal(stored.source, 'google');
  assert.equal(stored.utm_campaign, 'rhcsa_pune');
  assert.equal(stored.consent_version, '2026-12');
  assert.equal(stored.message, 'Also do you offer weekend batches?');

  const timelineBefore = await getLeadTimeline(first.id);
  const followupEvent = timelineBefore?.events.find((ev) => ev.kind === 'followup_message');
  assert.ok(followupEvent, 'followup_message event must be logged');
  assert.match(followupEvent.detail, /Weekday morning fee details\?/);

  // Backdate created_at by 20m and run escalation tick during working hours (11:00 IST = 05:30 UTC)
  await query(`UPDATE enquiries SET created_at = NOW() - interval '20 minutes' WHERE id = $1`, [first.id]);
  const prevInst = settings().institute;
  const fakeSender = async () => ({ id: 'zz-leads-wa', name: 'ZZ Desk', status: 'ready' as const, phone: '919999810099', qr: null });
  try {
    await saveSettings({ institute: { ...prevInst, name: 'ZZ Skynet', enquiryNumberId: 'zz-leads-wa', staffPhones: ['919999810088'] } });
    // Off-hours (23:00 IST = 17:30 UTC) does NOT escalate
    const night = new Date();
    night.setUTCHours(17, 30, 0, 0);
    // Ensure created_at <= night - 20m too
    await query('UPDATE enquiries SET created_at = $2::timestamptz WHERE id = $1', [
      first.id,
      new Date(night.getTime() - 20 * 60_000).toISOString(),
    ]);
    assert.equal((await runLeadsTick({ now: night, resolveSender: fakeSender })).escalated, 0);

    // Working hours (11:00 IST = 05:30 UTC next day) escalates once
    const morning = new Date(night.getTime() + 12 * 3600_000);
    assert.equal((await runLeadsTick({ now: morning, resolveSender: fakeSender })).escalated, 1);
    assert.equal((await runLeadsTick({ now: morning, resolveSender: fakeSender })).escalated, 0);
  } finally {
    await saveSettings({ institute: prevInst });
  }

  // Assigning & marking lost stamps first_responded_at and stores lost_reason
  const lostChange = readEnquiryChange({ status: 'lost', note: 'Spoke on phone', followUp: null, assignedTo: 'counsellor1', lostReason: 'Joined college elective' });
  assert.ok(!('error' in lostChange));
  await changeEnquiry(first.id, lostChange, 'counsellor1');
  const afterChange = (await query('SELECT status, assigned_to, lost_reason, first_responded_at FROM enquiries WHERE id = $1', [first.id])).rows[0];
  assert.equal(afterChange.status, 'lost');
  assert.equal(afterChange.assigned_to, 'counsellor1');
  assert.equal(afterChange.lost_reason, 'Joined college elective');
  assert.ok(afterChange.first_responded_at !== null);

  // Soft-archive hides from default listEnquiries() without deleting funnel history
  assert.equal(await archiveEnquiry(first.id, 'counsellor1'), 'ZZ Prospect One');
  assert.ok(!(await listEnquiries()).some((r) => r.id === first.id));
  assert.ok((await listEnquiries({ includeArchived: true })).some((r) => r.id === first.id));
});

test('Desk -> Lead sync: merges non-student WhatsApp Desk chats & AI lead extraction into enquiries', async () => {
  const beforeWa = settings().waNumbers;
  try {
    await saveSettings({ waNumbers: { ...beforeWa, 'zz-leads-desk': { deskSince: 1, ai: true } } });
    await storeMessage('zz-leads-desk', {
      chatId: `${PHONE_DESK}@c.us`,
      waId: 'wa-lead-1',
      fromMe: false,
      body: 'Hi, I am Sneha. When does RHCSA start?',
      name: 'Sneha WA',
      at: new Date(Date.now() - 30_000),
    });
    const chatRow = (await query(`SELECT id FROM desk_chats WHERE session_id = 'zz-leads-desk' AND wa_chat = $1`, [`${PHONE_DESK}@c.us`])).rows[0];
    await query('UPDATE desk_chats SET phone = $2 WHERE id = $1', [chatRow.id, PHONE_DESK]);

    // Sync on phone resolution
    const synced = await syncDeskLead({ chatId: chatRow.id, phone: PHONE_DESK, name: 'Sneha WA', message: 'Hi, I am Sneha.' });
    assert.ok(synced?.isNew);

    // AI draft extracts structured lead details and updates the same lead row
    await draftWaiting(
      async () => ({
        reply: 'Our next batch starts soon.',
        check_reason: '',
        study: false,
        lead: { name: 'Sneha Kulkarni', course: 'ZZ Leads Course Alpha', note: 'Prefers evening batch' },
      }),
      async () => ({ kind: 'sent' }),
      async () => {},
    );

    const lead = (await query('SELECT id, name, course_id, course, source, note, desk_chat_id FROM enquiries WHERE id = $1', [synced!.id])).rows[0];
    assert.equal(lead.name, 'Sneha Kulkarni');
    assert.equal(lead.course_id, courseA);
    assert.equal(lead.source, 'whatsapp');
    assert.equal(lead.desk_chat_id, chatRow.id);
    assert.match(lead.note, /Prefers evening batch/);

    const timeline = await getLeadTimeline(lead.id);
    assert.ok(timeline!.events.some((e) => e.kind === 'whatsapp_in'));
    assert.equal(timeline!.deskMessages.length, 1);

    // Registered student phone is never turned into a prospect lead
    await query(
      `INSERT INTO student_contacts (userid, phone, updated_by) VALUES ($1, $2, 'test')
       ON CONFLICT (userid) DO UPDATE SET phone = EXCLUDED.phone`,
      [CORP_USERID, PHONE_STU],
    );
    assert.equal(await syncDeskLead({ chatId: chatRow.id, phone: PHONE_STU, name: 'Existing Student' }), null);
  } finally {
    await saveSettings({ waNumbers: beforeWa });
  }
});

test('one-click Admit: creates walk-in student + enrolment, enforces custom fee role check, links converted_userid', async () => {
  const sub = readLeadSubmission({
    name: 'Rahul Deshmukh',
    phone: `+${PHONE_2}`,
    email: 'rahul@example.com',
    courseId: courseA,
    consent: true,
  });
  assert.ok(!('error' in sub));
  const saved = await submitLead(sub);

  // Counsellor cannot override course fee, but can admit with default course terms
  const denied = await admitLead(
    saved.id,
    { username: ADMIT_USER, cohort: COHORT, courseId: courseA, fee: 10000 },
    { actor: 'counsellor1', canCustomTerms: false },
  );
  assert.ok('error' in denied && denied.status === 403);

  const admitted = await admitLead(
    saved.id,
    { username: ADMIT_USER, cohort: COHORT, courseId: courseA },
    { actor: 'counsellor1', canCustomTerms: false },
    '2027-01-15',
  );
  assert.ok(!('error' in admitted));
  assert.equal(admitted.userid, ADMIT_USERID);
  assert.equal(admitted.student.firstname, 'Rahul');
  assert.equal(admitted.student.lastname, 'Deshmukh');
  assert.equal(admitted.student.has_pve_account, false);
  assert.ok(typeof admitted.enrolmentId === 'number');

  const enrolRow = (await query('SELECT fee, list_fee, batch FROM enrolments WHERE id = $1', [admitted.enrolmentId])).rows[0];
  assert.deepEqual(enrolRow, { fee: 18000, list_fee: 18000, batch: COHORT });

  const leadRow = (await query('SELECT status, converted_userid, first_responded_at FROM enquiries WHERE id = $1', [saved.id])).rows[0];
  assert.equal(leadRow.status, 'joined');
  assert.equal(leadRow.converted_userid, ADMIT_USERID);
  assert.ok(leadRow.first_responded_at !== null);

  // Batch seat count reflects the newly admitted person in `people`
  const updatedBatch = await saveBatchMeta(
    COHORT,
    readBatchMeta({ courseId: courseA, capacity: 10, listed: true }) as Exclude<ReturnType<typeof readBatchMeta>, { error: string }>,
    null,
  );
  assert.ok('batch' in updatedBatch);
  assert.equal(updatedBatch.batch.enrolledCount, 1);
  assert.equal(updatedBatch.batch.seatsLeft, 9);
});

test('demo slot booking: enforces FOR UPDATE seat capacity, transitions lead to demo, and sends 1-hr reminder', async () => {
  const startsIn40m = new Date(Date.now() + 40 * 60_000);
  const slotParsed = readDemoSlot({
    courseId: courseA,
    title: 'ZZ Leads Demo Session',
    startsAt: startsIn40m.toISOString(),
    durationMinutes: 60,
    mode: 'online',
    meetingLink: 'https://meet.example/rhcsa-demo',
    trainer: 'ZZ Senior Trainer',
    seats: 1,
  });
  assert.ok(!('error' in slotParsed));
  const slotId = (await saveDemoSlot(null, slotParsed, 'owner1'))!;

  const bInput1 = readDemoBookingInput({
    name: 'Kiran Joshi',
    phone: `+${PHONE_3}`,
    email: 'kiran@example.com',
    utmSource: 'instagram',
    consent: true,
  });
  assert.ok(!('error' in bInput1));
  const booked = await bookDemoSlot(slotId, bInput1);
  assert.ok(!('error' in booked));

  // Duplicate booking by same phone -> 409
  const dup = await bookDemoSlot(slotId, bInput1);
  assert.ok('error' in dup && dup.status === 409);

  // Seat capacity 1 reached -> second visitor rejected with 409
  const bInput2 = readDemoBookingInput({ name: 'Other Visitor', phone: `+${PHONE_1}`, consent: true });
  assert.ok(!('error' in bInput2));
  const full = await bookDemoSlot(slotId, bInput2);
  assert.ok('error' in full && full.status === 409);

  // Lead created/updated with status = 'demo' and source = 'instagram'
  const lead = (await query('SELECT status, source FROM enquiries WHERE id = $1', [booked.enquiryId])).rows[0];
  assert.deepEqual(lead, { status: 'demo', source: 'instagram' });

  // 1-hour reminder tick stamps reminded_at once
  const fakeSender = async () => ({ id: 'zz-leads-wa', name: 'ZZ Desk', status: 'ready' as const, phone: '919999810099', qr: null });
  const tick1 = await runLeadsTick({ now: new Date(), resolveSender: fakeSender });
  assert.equal(tick1.demoReminders, 1);
  const tick2 = await runLeadsTick({ now: new Date(), resolveSender: fakeSender });
  assert.equal(tick2.demoReminders, 0);

  // Staff marks demo attended
  const att = await updateDemoBookingStatus(booked.bookingId, 'attended', 'trainer1');
  assert.ok('status' in att && att.status === 'attended');
});

test('corporate report O6: link expiry, view tracking, username stripping, and cohort date-window scoping', async () => {
  await query('INSERT INTO batches (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [CORP_COHORT]);
  await query(
    `INSERT INTO people (userid, username, firstname, lastname, cohort, enabled, has_pve_account)
     VALUES ($1, 'zzleadcorp', 'Vikram', 'Rao', $2, TRUE, TRUE)
     ON CONFLICT (userid) DO NOTHING`,
    [CORP_USERID, CORP_COHORT],
  );

  // Class session on 2026-06-15 -> report window is [2026-06-08, 2026-07-15]
  const sessionDate = new Date('2026-06-15T05:00:00Z');
  await addSessions(
    { cohort: CORP_COHORT, topic: 'LVM Storage', startsAt: sessionDate, minutes: 120, mode: 'online', link: 'https://meet.example/corp' },
    [sessionDate],
    'owner1',
  );

  // 2 hours inside window (2026-06-16) + 10 hours outside window (2026-01-10)
  await query(
    `INSERT INTO point_ledger (at, userid, delta_seconds, balance_after, reason, actor)
     VALUES ('2026-06-16T10:00:00Z', $1, -7200, 100000, 'meter', 'system'),
            ('2026-01-10T10:00:00Z', $1, -36000, 107200, 'meter', 'system')`,
    [CORP_USERID],
  );

  // 1 graded exam inside window (score 250) + 1 graded exam outside window (score 295)
  await query(
    `INSERT INTO exam_attempts (userid, pool, minutes, started_at, grade_state, grade)
     VALUES ($1, 'pool-corp', 180, '2026-06-20T10:00:00Z', 'done', '{"score":250,"maxScore":300}'::jsonb),
            ($1, 'pool-corp', 180, '2026-01-15T10:00:00Z', 'done', '{"score":295,"maxScore":300}'::jsonb)`,
    [CORP_USERID],
  );

  const validInput = readCorporateClient({
    company: 'ZZ Corporate Active',
    contactName: 'HR Team',
    email: 'hr@zzcorp.in',
    cohorts: [CORP_COHORT],
    expiresAt: '2099-12-31',
  });
  assert.ok(!('error' in validInput));
  const activeCorp = (await saveCorporateClient(null, validInput, 'owner1'))!;

  const pub = await publicCorporateReport(activeCorp.portalCode);
  assert.ok(pub !== null);
  assert.equal(pub.learners.length, 1);
  // Public report strips Proxmox username completely
  assert.equal('username' in pub.learners[0], false);
  assert.equal(pub.learners[0].name, 'Vikram Rao');
  // Scoped strictly to [2026-06-08, 2026-07-15]: 2.0h (not 12.0h) and 1 run scoring 250 (not 295)
  assert.equal(pub.learners[0].labHours, 2);
  assert.equal(pub.learners[0].examRuns, 1);
  assert.equal(pub.learners[0].bestScore, 250);

  const metaRow = (await query('SELECT views_count, last_viewed_at FROM corporate_clients WHERE id = $1', [activeCorp.id])).rows[0];
  assert.equal(metaRow.views_count, 1);
  assert.ok(metaRow.last_viewed_at !== null);

  // Expired link returns null and does not increment views_count
  const expiredInput = readCorporateClient({
    company: 'ZZ Corporate Expired',
    cohorts: [CORP_COHORT],
    expiresAt: '2021-01-01T00:00:00Z',
  });
  assert.ok(!('error' in expiredInput));
  const expiredCorp = (await saveCorporateClient(null, expiredInput, 'owner1'))!;
  assert.equal(await publicCorporateReport(expiredCorp.portalCode), null);
  const expiredMeta = (await query('SELECT views_count FROM corporate_clients WHERE id = $1', [expiredCorp.id])).rows[0];
  assert.equal(expiredMeta.views_count, 0);
});
