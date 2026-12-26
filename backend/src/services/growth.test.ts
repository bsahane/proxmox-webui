// Needs PostgreSQL: POSTGRES_HOST=localhost POSTGRES_PORT=5433 POSTGRES_PASSWORD=change-me npm test
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { closePool, getClient, initDatabase, query } from '../database/index.js';
import { issueCertificate } from './academy.js';
import { createAppSession, hashPassword } from './auth.js';
import {
  AI_SENDER,
  autoSendSafetyProblem,
  draftWaiting,
  listAutoSentDeskMessages,
  listChats,
  storeMessage,
  takeDraftDb,
  type DraftReply,
} from './desk.js';
import { enrol, pay, saveCourse } from './fees.js';
import {
  ANONYMISED_STUDENT_NAME,
  INTERVIEW_TRACKS,
  REFERRAL_CODE_RE,
  SEGMENT_IDS,
  anonymizeStudentData,
  bookInterviewSlot,
  cancelOwnInterviewBooking,
  computeBadges,
  deleteCorporateProposal,
  deleteInterviewSlot,
  ensureReferralCode,
  exportStudentData,
  formatQuoteNo,
  getStudentAchievements,
  listAdminInterviews,
  listAdminReferrals,
  listCorporateProposals,
  listStudentInterviews,
  listStudentReferrals,
  previewCampaignSegment,
  queueGoogleReviewRequest,
  readCorporateProposal,
  readGrowthSettings,
  readInterviewBookingPatch,
  readInterviewSlot,
  readReferralRewardInput,
  resolveCampaignSegment,
  rewardReferral,
  saveCorporateProposal,
  saveInterviewSlot,
  sendManualReviewRequests,
  sendSegmentedCampaign,
  setStudentLeaderboardOptIn,
  updateInterviewBooking,
} from './growth.js';
import {
  bookExamSlot,
  createDoubt,
  deleteCorporateClient,
  listCorporateClients,
  readCorporateClient,
  saveCorporateClient,
  saveExamSlot,
  saveStudentProfile,
  updateExamBooking,
} from './institute.js';
import { getLoopHeartbeats, recordLoopHeartbeat, withLeaderLock } from './leader.js';
import { admitLead, readLeadSubmission, submitLead } from './leads.js';
import { computeReadiness } from './learning.js';
import { cachedClusterResources, invalidateNodeResourcesCache } from './nodeCache.js';
import { createWalkInStudent } from './people.js';
import { DEFAULT_GROWTH, saveSettings, settings } from './settings.js';
import { broadcastMessages, saveContacts, saveOwnContact } from './whatsapp.js';

const COHORT = 'zzgrowth-batch';
const REFERRER = 'zzgrowthref@pve';
const REFERRED_USER = 'zzgrowthnew';
const REFERRED = `${REFERRED_USER}@pve`;
const ALUM = 'zzgrowthalum@pve';
const OPTED_OUT = 'zzgrowthoptout@pve';
const DPDP_USER = 'zzgrowthdpdp@pve';
const DESK_SESSION = 'zzgrowth-desk';

let courseRhcsaId = 0;
let courseRhceId = 0;
let savedBeforeSettings: ReturnType<typeof settings>;

async function cleanUp() {
  await query(`DELETE FROM wa_broadcasts WHERE created_by LIKE 'zzgrowth%' OR session_id LIKE 'zzgrowth%'`);
  await query(`DELETE FROM desk_quota_usage WHERE chat_id < -9000 OR day = '2099-12-31'`);
  await query(`DELETE FROM desk_chats WHERE session_id = $1`, [DESK_SESSION]);
  await query(`DELETE FROM interview_slots WHERE created_by LIKE 'zzgrowth%'`);
  await query(`DELETE FROM corporate_proposals WHERE company LIKE 'ZZGrowth%'`);
  await query(`DELETE FROM corporate_clients WHERE company LIKE 'ZZGrowth%'`);
  await query(`DELETE FROM referrals WHERE referrer_userid LIKE 'zzgrowth%' OR referred_userid LIKE 'zzgrowth%'`);
  await query(`DELETE FROM exam_bookings WHERE userid LIKE 'zzgrowth%'`);
  await query(`DELETE FROM exam_slots WHERE created_by LIKE 'zzgrowth%'`);
  await query(`DELETE FROM certificates WHERE userid LIKE 'zzgrowth%'`);
  await query(`DELETE FROM doubts WHERE userid LIKE 'zzgrowth%'`);
  await query(`DELETE FROM student_profiles WHERE userid LIKE 'zzgrowth%'`);
  await query(`DELETE FROM notifications WHERE userid LIKE 'zzgrowth%' OR dedupe_key LIKE '%zzgrowth%'`);
  await query(`DELETE FROM app_sessions WHERE actor LIKE 'zzgrowth%'`);
  await query(`DELETE FROM exam_attempts WHERE userid LIKE 'zzgrowth%'`);
  await query(`DELETE FROM point_daily_usage WHERE userid LIKE 'zzgrowth%'`);
  await query(`DELETE FROM fee_adjustments WHERE enrolment_id IN (SELECT id FROM enrolments WHERE userid LIKE 'zzgrowth%')`);
  await query(`DELETE FROM payments WHERE enrolment_id IN (SELECT id FROM enrolments WHERE userid LIKE 'zzgrowth%')`);
  await query(`DELETE FROM enrolments WHERE userid LIKE 'zzgrowth%'`);
  await query(`DELETE FROM enquiries WHERE phone LIKE '9197777%' OR name LIKE 'ZZGrowth%'`);
  await query(`DELETE FROM student_contacts WHERE userid LIKE 'zzgrowth%'`);
  await query(`DELETE FROM people WHERE userid LIKE 'zzgrowth%'`);
  await query(`DELETE FROM batches WHERE id = $1`, [COHORT]);
  await query(`DELETE FROM courses WHERE name LIKE 'ZZGrowth%'`);
}

before(async () => {
  await initDatabase();
  savedBeforeSettings = structuredClone(settings());
  await cleanUp();

  courseRhcsaId = (await saveCourse(null, {
    name: 'ZZGrowth RHCSA',
    duration: '8 weeks',
    fee: 15000,
    instalments: 2,
    blueprintId: null,
    active: true,
    listed: true,
    showFee: true,
    slug: 'zzgrowth-rhcsa',
  }))!;

  courseRhceId = (await saveCourse(null, {
    name: 'ZZGrowth RHCE',
    duration: '8 weeks',
    fee: 18000,
    instalments: 2,
    blueprintId: null,
    active: true,
    listed: true,
    showFee: true,
    slug: 'zzgrowth-rhce',
  }))!;
});

after(async () => {
  if (savedBeforeSettings) {
    await saveSettings({
      growth: savedBeforeSettings.growth ?? { ...DEFAULT_GROWTH },
      waNumbers: savedBeforeSettings.waNumbers,
      deskFacts: savedBeforeSettings.deskFacts,
      study: savedBeforeSettings.study,
    });
  }
  await cleanUp();
  await closePool();
});

test('referral code generation, enquiry -> admit auto-linking, scholarship credit & referrer notification', async () => {
  await saveSettings({
    growth: {
      googleReviewUrl: 'https://g.page/r/skynet-linux/review',
      googleReviewAutoSend: false,
      defaultReferralRewardInr: 1500,
    },
  });

  const walkIn = await createWalkInStudent(
    {
      username: 'zzgrowthref',
      firstname: 'Asha',
      lastname: 'Patil',
      email: 'asha@example.com',
      phone: '+91 97777 00001',
      cohort: COHORT,
    },
    'zzgrowth@staff',
  );
  assert.ok(!('error' in walkIn));

  const code1 = await ensureReferralCode(REFERRER);
  const code2 = await ensureReferralCode(REFERRER);
  assert.ok(code1 && REFERRAL_CODE_RE.test(code1), `expected SKY-XXXX code, got ${code1}`);
  assert.equal(code1, code2, 'ensureReferralCode is idempotent');

  // Enrol the referrer with an unpaid balance so scholarship reward credit can reduce their fee
  const referrerEnrolId = (await enrol(
    { userid: REFERRER, student: 'Asha Patil', batch: COHORT },
    courseRhcsaId,
    {
      fee: 15000,
      plan: [
        { due: '2026-12-01', amount: 8000 },
        { due: '2027-01-01', amount: 7000 },
      ],
      note: '',
    },
    'zzgrowth@staff',
  ))!;
  assert.ok(referrerEnrolId > 0);

  // Prospect submits enquiry carrying Asha's referral code
  const lead = readLeadSubmission(
    {
      name: 'ZZGrowth Vikram',
      phone: '9777700002',
      email: 'vikram@example.com',
      courseId: courseRhcsaId,
      referrerCode: code1!.toLowerCase(),
      consent: true,
    },
    { requireConsent: true },
  );
  assert.ok(!('error' in lead));
  assert.equal(lead.source, 'referral');

  const submitted = await submitLead({ ...lead, actor: 'zzgrowth@staff' });
  let studentView = await listStudentReferrals(REFERRER);
  assert.equal(studentView.code, code1);
  assert.equal(studentView.defaultRewardInr, 1500);
  assert.equal(studentView.items.length, 1);
  assert.equal(studentView.items[0].status, 'lead');
  assert.equal(studentView.items[0].reward_amount, 1500);

  // Admit the referred lead -> upgrades referral to 'admitted' with referred_userid
  const admitted = await admitLead(
    submitted.id,
    { username: REFERRED_USER, cohort: COHORT, courseId: courseRhcsaId },
    { actor: 'zzgrowth@staff', canCustomTerms: true },
    '2026-12-26',
  );
  assert.ok(!('error' in admitted));
  assert.equal(admitted.userid, REFERRED);

  const adminRefs = (await listAdminReferrals()).filter((r) => r.referrer_userid === REFERRER);
  assert.equal(adminRefs.length, 1);
  assert.equal(adminRefs[0].status, 'admitted');
  assert.equal(adminRefs[0].referred_userid, REFERRED);
  assert.ok(adminRefs[0].referrerActiveEnrolments.some((e: { id: number }) => e.id === referrerEnrolId));

  // Reward referral with scholarship credit applied to referrer's active enrolment
  const rewardInput = readReferralRewardInput({
    rewardAmount: 1500,
    rewardNote: 'Credited towards Instalment 2',
    applyToEnrolmentId: referrerEnrolId,
  });
  assert.ok(!('error' in rewardInput));

  const rewarded = await rewardReferral(adminRefs[0].id, rewardInput, 'zzgrowth@staff', '2026-12-26');
  assert.ok(!('error' in rewarded));
  assert.equal(rewarded.status, 'rewarded');
  assert.ok(rewarded.adjustmentId !== null);

  // Double-rewarding is refused with 409
  const dupReward = await rewardReferral(adminRefs[0].id, rewardInput, 'zzgrowth@staff', '2026-12-26');
  assert.ok('error' in dupReward && dupReward.status === 409);

  // Verify scholarship row in fee_adjustments and in-app notification to referrer
  const adj = (
    await query('SELECT kind, amount, reason FROM fee_adjustments WHERE id = $1', [rewarded.adjustmentId])
  ).rows[0];
  assert.equal(adj.kind, 'scholarship');
  assert.equal(adj.amount, 1500);

  const notif = (
    await query(
      `SELECT title, body FROM notifications WHERE userid = $1 AND event = 'referral.reward'`,
      [REFERRER],
    )
  ).rows[0];
  assert.ok(notif);
  assert.match(notif.title, /1,500/);

  studentView = await listStudentReferrals(REFERRER);
  assert.equal(studentView.items[0].status, 'rewarded');
});

test('Google review automation: deduped once per student across certificate issue, Red Hat pass & manual trigger', async () => {
  assert.ok('error' in readGrowthSettings({ googleReviewUrl: '', googleReviewAutoSend: true }));
  const validCfg = readGrowthSettings({
    googleReviewUrl: 'https://g.page/r/skynet-linux/review',
    googleReviewAutoSend: true,
    defaultReferralRewardInr: 1000,
  });
  assert.ok(!('error' in validCfg));
  await saveSettings({ growth: validCfg });

  // 1. Issuing a certificate queues the review request once
  await issueCertificate(
    { userid: REFERRER, student: 'Asha Patil', cohort: COHORT, course: 'ZZGrowth RHCSA', issuedOn: '2026-12-26', remark: 'Distinction' },
    'zzgrowth@staff',
  );
  const afterCert = await query(
    `SELECT id, body FROM notifications WHERE userid = $1 AND event = 'review.request'`,
    [REFERRER],
  );
  assert.equal(afterCert.rowCount, 1);
  assert.match(String(afterCert.rows[0].body), /g\.page\/r\/skynet-linux\/review/);

  // 2. Subsequent Red Hat exam pass for the SAME student is deduped (still 1 notification)
  const slotId = (await saveExamSlot(
    null,
    {
      examCode: 'EX200',
      title: 'RHCSA Official Exam',
      startsAt: new Date(Date.now() + 86_400_000),
      minutes: 180,
      seats: 5,
      room: 'Lab 1',
      note: '',
      active: true,
    },
    'zzgrowth@staff',
  ))!;
  const b1 = await bookExamSlot(slotId, { userid: REFERRER, student: 'Asha Patil', cohort: COHORT }, 'rhn-asha-1');
  assert.ok('id' in b1);
  await updateExamBooking(b1.id, { status: 'completed', result: 'pass', score: 285 });

  const afterPassSameUser = await query(
    `SELECT id FROM notifications WHERE userid = $1 AND event = 'review.request'`,
    [REFERRER],
  );
  assert.equal(afterPassSameUser.rowCount, 1, 'review.request:<userid> dedupes second milestone');

  // 3. Red Hat exam pass for a DIFFERENT student triggers their first review request
  const b2 = await bookExamSlot(slotId, { userid: REFERRED, student: 'ZZGrowth Vikram', cohort: COHORT }, 'rhn-vikram-1');
  assert.ok('id' in b2);
  await updateExamBooking(b2.id, { status: 'completed', result: 'pass', score: 250 });
  const vikramNotifs = await query(
    `SELECT id FROM notifications WHERE userid = $1 AND event = 'review.request'`,
    [REFERRED],
  );
  assert.equal(vikramNotifs.rowCount, 1);

  // 4. Manual 1-click trigger works even when autoSend is off, reporting deduped vs newly sent counts
  await saveSettings({
    growth: { ...settings().growth, googleReviewAutoSend: false },
  });
  await createWalkInStudent(
    { username: 'zzgrowthalum', firstname: 'Kiran', lastname: 'Joshi', email: '', phone: '+91 97777 00003', cohort: COHORT },
    'zzgrowth@staff',
  );
  const manual = await sendManualReviewRequests([REFERRER, ALUM], 'zzgrowth@staff');
  assert.ok(!('error' in manual));
  assert.equal(manual.sent, 1);
  assert.equal(manual.deduped, 1);
  assert.equal(manual.total, 2);

  // Direct call while autoSend is false and force is omitted skips cleanly
  const skipped = await queueGoogleReviewRequest(OPTED_OUT, 'Opted Out', 'RHCSA');
  assert.equal(skipped.skipped, 'disabled');
});

test('segmented WhatsApp campaigns resolve all 5 segments, exclude opted_out contacts, and personalise {name}', async () => {
  assert.deepEqual(SEGMENT_IDS, [
    'graduates_next_course',
    'warm_leads',
    'alumni_all',
    'active_students',
    'overdue_fees',
  ]);

  // Mark ALUM as alumni with a certificate, and create an opted-out graduate who MUST never appear
  await query(`UPDATE people SET is_alumni = TRUE WHERE userid = $1`, [ALUM]);
  await issueCertificate(
    { userid: ALUM, student: 'Kiran Joshi', cohort: COHORT, course: 'ZZGrowth RHCSA', issuedOn: '2026-12-20', remark: '' },
    'zzgrowth@staff',
  );

  await createWalkInStudent(
    { username: 'zzgrowthoptout', firstname: 'Meera', lastname: 'Stop', email: '', phone: '+91 97777 00004', cohort: COHORT },
    'zzgrowth@staff',
  );
  await issueCertificate(
    { userid: OPTED_OUT, student: 'Meera Stop', cohort: COHORT, course: 'ZZGrowth RHCSA', issuedOn: '2026-12-20', remark: '' },
    'zzgrowth@staff',
  );
  // Student opts out of WhatsApp
  await saveOwnContact(OPTED_OUT, null);

  // Create a warm lead (stamp actor so parallel leads.test.ts escalation tick ignores it)
  const warmLead = readLeadSubmission({
    name: 'ZZGrowth Prospect',
    phone: '9777700009',
    email: '',
    courseId: courseRhceId,
    consent: true,
  });
  assert.ok(!('error' in warmLead));
  await submitLead({ ...warmLead, actor: 'zzgrowth@staff' });

  // Verify graduates_next_course includes REFERRER & ALUM, excludes OPTED_OUT;
  // once REFERRER enrols in RHCE (next course), REFERRER leaves graduates_next_course!
  let grads = await resolveCampaignSegment('graduates_next_course', '2026-12-26');
  assert.ok(grads.some((g) => g.userid === ALUM));
  assert.ok(grads.some((g) => g.userid === REFERRER));
  assert.ok(!grads.some((g) => g.userid === OPTED_OUT), 'opted_out student excluded from graduates_next_course');

  await enrol(
    { userid: REFERRER, student: 'Asha Patil', batch: COHORT },
    courseRhceId,
    { fee: 18000, plan: [{ due: '2027-02-01', amount: 18000 }], note: '' },
    'zzgrowth@staff',
  );
  grads = await resolveCampaignSegment('graduates_next_course', '2026-12-26');
  assert.ok(!grads.some((g) => g.userid === REFERRER), 'graduate already enrolled in next course is not nagged');
  assert.ok(grads.some((g) => g.userid === ALUM));

  const warm = await previewCampaignSegment('warm_leads', '2026-12-26');
  assert.ok(warm.count >= 1);
  assert.ok(warm.sample.some((s) => s.phone === '919777700009'));

  const alumni = await resolveCampaignSegment('alumni_all', '2026-12-26');
  assert.ok(alumni.some((a) => a.userid === ALUM));
  assert.ok(!alumni.some((a) => a.userid === OPTED_OUT));

  const active = await resolveCampaignSegment('active_students', '2026-12-26');
  assert.ok(active.some((a) => a.userid === REFERRER));
  assert.ok(!active.some((a) => a.userid === ALUM), 'is_alumni excluded from active_students');
  assert.ok(!active.some((a) => a.userid === OPTED_OUT));

  const overdue = await resolveCampaignSegment('overdue_fees', '2026-12-26');
  assert.ok(overdue.some((o) => o.userid === REFERRER), 'REFERRER has Dec 1 instalment overdue on Dec 26');

  // Queue segmented campaign via mock readySender and check wa_messages personalisation
  const fakeSender = async () => ({
    id: 'zzgrowth-wa',
    name: 'Growth Desk',
    status: 'ready' as const,
    phone: '919881699810',
    lastError: null,
  });
  const sent = await sendSegmentedCampaign(
    {
      segment: 'graduates_next_course',
      numberId: 'zzgrowth-wa',
      template: 'Hi {name}, ready for our new RHCE Ansible batch starting next Monday?',
    },
    'zzgrowth@staff',
    { nowDay: '2026-12-26', resolveSender: fakeSender },
  );
  assert.ok(!('error' in sent));
  assert.ok(sent.queued >= 1);
  const msgs = await broadcastMessages(sent.id, true);
  const kiranMsg = msgs.find((m) => m.userid === ALUM);
  assert.ok(kiranMsg);
  assert.equal(kiranMsg.body, 'Hi Kiran, ready for our new RHCE Ansible batch starting next Monday?');
});

test('extended corporate contracts & concurrent-safe SKY-Q-YYYY-NNN proposal numbering', async () => {
  assert.equal(formatQuoteNo(2026, 1), 'SKY-Q-2026-001');
  assert.equal(formatQuoteNo(2026, 42), 'SKY-Q-2026-042');

  const parsedClient = readCorporateClient({
    company: 'ZZGrowth Tech Systems Pvt Ltd',
    contactName: 'Rohan Kulkarni',
    email: 'rohan@zzgrowth.example',
    phone: '+91 98220 11223',
    cohorts: [COHORT],
    portalEnabled: true,
    contractValue: 450000,
    poNumber: 'PO-2026-991',
    headcount: 25,
    startsOn: '2027-01-10',
    endsOn: '2027-03-15',
    invoicedAmount: 225000,
    paidAmount: 225000,
    billingGstin: '27AAACZ1234F1Z5',
    notes: 'Onsite weekend batch + EX200 vouchers',
  });
  assert.ok(!('error' in parsedClient), 'error' in parsedClient ? parsedClient.error : '');
  const savedClient = (await saveCorporateClient(null, parsedClient, 'zzgrowth@staff'))!;
  assert.ok(savedClient.id > 0);

  const clients = await listCorporateClients();
  const foundClient = clients.find((c) => c.id === savedClient.id);
  assert.ok(foundClient);
  assert.equal(foundClient.contract_value, 450000);
  assert.equal(foundClient.po_number, 'PO-2026-991');
  assert.equal(foundClient.headcount, 25);
  assert.equal(foundClient.starts_on, '2027-01-10');
  assert.equal(foundClient.ends_on, '2027-03-15');
  assert.equal(foundClient.billing_gstin, '27AAACZ1234F1Z5');

  // Create two proposals concurrently in year 2098 to test gap-free serialization under advisory lock
  const pInput1 = readCorporateProposal({
    clientId: savedClient.id,
    company: 'ZZGrowth Tech Systems Pvt Ltd',
    contactName: 'Rohan Kulkarni',
    contactEmail: 'rohan@zzgrowth.example',
    title: 'RHCSA Corporate Upskilling Cohort 1',
    headcount: 25,
    amount: 450000,
    gstRate: 18,
    deliverables: '40h live training + dedicated Proxmox lab pods',
    validUntil: '2027-01-05',
    status: 'sent',
  });
  const pInput2 = readCorporateProposal({
    clientId: savedClient.id,
    company: 'ZZGrowth Tech Systems Pvt Ltd',
    title: 'OpenShift Platform Engineering Cohort 2',
    headcount: 15,
    amount: 600000,
  });
  assert.ok(!('error' in pInput1) && !('error' in pInput2));

  const [p1, p2] = await Promise.all([
    saveCorporateProposal(null, pInput1, 'zzgrowth@staff', 2098),
    saveCorporateProposal(null, pInput2, 'zzgrowth@staff', 2098),
  ]);
  assert.ok(p1 && !('error' in p1) && p2 && !('error' in p2));
  const quotes = [p1.quoteNo, p2.quoteNo].sort();
  assert.deepEqual(quotes, ['SKY-Q-2098-001', 'SKY-Q-2098-002']);

  const listed = (await listCorporateProposals()).filter((x) => String(x.quote_no).startsWith('SKY-Q-2098-'));
  assert.equal(listed.length, 2);
  const firstQuote = listed.find((x) => x.id === p1.id)!;
  assert.equal(firstQuote.gst_amount, 81000);
  assert.equal(firstQuote.total_with_gst, 531000);

  assert.equal(await deleteCorporateProposal(p1.id), p1.quoteNo);
  assert.equal(await deleteCorporateProposal(p2.id), p2.quoteNo);
  await deleteCorporateClient(savedClient.id);
});

test('mock interview question bank, FOR UPDATE seat locking, badges & opt-in batch leaderboard', async () => {
  assert.equal(INTERVIEW_TRACKS.length, 4);
  for (const t of INTERVIEW_TRACKS) {
    assert.ok(t.questions.length >= 6 && t.questions.length <= 8, `track ${t.id} has 6-8 practical questions`);
  }

  const slotInput = readInterviewSlot({
    title: '1:1 Linux Troubleshooting Mock Interview',
    track: 'linux',
    interviewer: 'Kishor Ahire (RHCA)',
    startsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
    durationMinutes: 45,
    mode: 'online',
    meetingLink: 'https://meet.example.com/mock-linux',
    seats: 1,
    active: true,
  });
  assert.ok(!('error' in slotInput));
  const slotId = (await saveInterviewSlot(null, slotInput, 'zzgrowth@staff'))!;

  // Two students race concurrently for the single seat -> FOR UPDATE lock ensures exactly 1 succeeds and 1 gets 409
  const [r1, r2] = await Promise.all([
    bookInterviewSlot(slotId, { userid: REFERRER, student: 'Asha Patil' }),
    bookInterviewSlot(slotId, { userid: REFERRED, student: 'Vikram' }),
  ]);
  const winners = [r1, r2].filter((r): r is { id: number } => 'id' in r);
  const losers = [r1, r2].filter((r): r is { error: string; status?: number } => 'error' in r);
  assert.equal(winners.length, 1, 'FOR UPDATE lock allows only 1 booking on 1-seat slot');
  assert.equal(losers.length, 1);
  assert.equal(losers[0].status, 409);

  // Evaluate rating & feedback patch
  const patch = readInterviewBookingPatch({ status: 'completed', rating: 5, feedback: 'Strong LVM and SELinux recovery.' });
  assert.ok(!('error' in patch));
  const updated = await updateInterviewBooking(winners[0].id, patch);
  assert.ok(!('error' in updated));

  const adminView = await listAdminInterviews();
  assert.ok(adminView.slots.some((s) => s.id === slotId && s.seats_left === 0));
  assert.ok(adminView.bookings.some((b) => b.id === winners[0].id && b.rating === 5));

  // Cancel & rebook test on a second slot
  const slot2Id = (await saveInterviewSlot(null, { ...slotInput, title: 'DevOps Mock' }, 'zzgrowth@staff'))!;
  const bCancel = await bookInterviewSlot(slot2Id, { userid: REFERRER, student: 'Asha Patil' });
  assert.ok('id' in bCancel);
  assert.equal(await cancelOwnInterviewBooking(bCancel.id, REFERRER), true);
  const stuView = await listStudentInterviews(REFERRER);
  assert.equal(stuView.tracks.length, 4);
  await deleteInterviewSlot(slot2Id);
  await deleteInterviewSlot(slotId);

  // Pure badges evaluation
  const readiness = computeReadiness([
    {
      id: 1,
      gradeState: 'done',
      grade: {
        score: 270,
        maxScore: 300,
        checks: [
          { objective: 'selinux', passed: true, points: 20 },
          { objective: 'lvm', passed: true, points: 20 },
        ],
      },
    },
  ]);
  const badges = computeBadges({
    readiness,
    streakDays: 7,
    certificatesCount: 1,
    lessonsCompleted: 5,
    lessonsTotal: 5,
  });
  assert.equal(badges.every((b) => b.earned), true);

  // Opt-in leaderboard: REFERRED opts out (default false), REFERRER & ALUM opt in; only opt-in classmates appear with first name only
  await setStudentLeaderboardOptIn(REFERRER, true);
  await setStudentLeaderboardOptIn(ALUM, true);
  await query(
    `INSERT INTO exam_attempts (userid, pool, course, paper, minutes, grade_state, grade)
     VALUES ($1, 'asha-rhcsa', 'RHCSA', 'Paper 1', 180, 'done', $2::jsonb)`,
    [REFERRER, JSON.stringify({ score: 280, maxScore: 300, checks: [{ objective: 'selinux', passed: true, points: 30 }] })],
  );

  const ach = await getStudentAchievements({ userid: REFERRER, student: 'Asha Patil', cohorts: [COHORT] }, '2026-12-26');
  assert.equal(ach.optIn, true);
  assert.ok(ach.badges.some((b) => b.id === 'certified' && b.earned));
  assert.equal(ach.leaderboard.length, 2, 'only the 2 opted-in classmates appear');
  assert.equal(ach.leaderboard[0].firstName, 'Asha');
  assert.equal(ach.leaderboard[0].isMe, true);
  assert.ok(!ach.leaderboard.some((e) => e.firstName.includes('Patil')), 'shows first name only');
  assert.ok(!ach.leaderboard.some((e) => e.firstName.includes('Vikram')), 'non-opted-in classmate hidden');
});

test('AI Desk safety hardening blocks guarantees, refunds, abuse & destructive shell commands, and persists daily quotas', async () => {
  // Pure autoSendSafetyProblem checks
  assert.equal(autoSendSafetyProblem('Our next RHCSA batch starts Monday at 7 PM.', false), null);
  assert.ok(autoSendSafetyProblem('We offer 100% placement after the course!', false));
  assert.ok(autoSendSafetyProblem('You get a guaranteed job offer in 60 days.', false));
  assert.ok(autoSendSafetyProblem('There is a money-back policy if you fail.', false));
  assert.ok(autoSendSafetyProblem('We give a full refund anytime.', false));
  assert.ok(autoSendSafetyProblem('Stop asking stupid questions.', false));

  // Safe Linux study commands pass, destructive root/disk commands are held for instructor review
  assert.equal(autoSendSafetyProblem('Run lvextend -r -L +2G /dev/vg_data/lv_web and check df -h.', true), null);
  assert.ok(autoSendSafetyProblem('Clean up space with rm -rf / on the server.', true));
  assert.ok(autoSendSafetyProblem('Format the disk using mkfs.xfs /dev/vda.', true));
  assert.ok(autoSendSafetyProblem('Wipe it with dd if=/dev/zero of=/dev/sda bs=1M.', true));
  assert.ok(autoSendSafetyProblem('Test limits with :(){ :|:& };:', true));
  assert.ok(autoSendSafetyProblem('Fix permissions via chmod -R 777 /', true));
  assert.ok(autoSendSafetyProblem('Clear signatures: wipefs -a /dev/vdb', true));
  assert.ok(autoSendSafetyProblem('Repartition root: parted -s /dev/sda mklabel gpt', true));

  // Persistent desk_quota_usage enforces 20 drafts/chat/day across DB calls
  for (let i = 0; i < 20; i++) {
    assert.equal(await takeDraftDb(-9101, '2099-12-31'), true);
  }
  assert.equal(await takeDraftDb(-9101, '2099-12-31'), false, '21st draft for same chat on same day blocked');
  assert.equal(await takeDraftDb(-9102, '2099-12-31'), true, 'another chat still has quota');

  // Pre-seed responded enquiries for the two desk test numbers so parallel leads.test.ts escalation tick ignores them
  await query(
    `INSERT INTO enquiries (name, phone, status, first_responded_at)
     VALUES ('Safe Caller', '919777711111', 'contacted', NOW()),
            ('Guarantee Caller', '919777722222', 'contacted', NOW())`,
  );

  // End-to-end auto-send integration: safe draft auto-sends (and shows in listAutoSentDeskMessages),
  // while a placement-guarantee draft with no unsupported numbers is blocked by autoSendSafetyProblem!
  const beforeDesk = {
    deskFacts: settings().deskFacts,
    waNumbers: settings().waNumbers,
    study: settings().study,
  };
  try {
    await saveSettings({
      deskFacts: 'Skynet Linux Training Institute offers RHCSA training.',
      waNumbers: { [DESK_SESSION]: { deskSince: 1, ai: true, autoSince: Date.now() - 60_000 } },
      study: { mode: 'auto', rules: 'RHEL' },
    });

    await storeMessage(DESK_SESSION, {
      chatId: '919777711111@c.us',
      waId: 'g-safe-1',
      fromMe: false,
      body: 'Do you teach RHCSA?',
      name: 'Safe Caller',
      at: new Date(Date.now() - 30_000),
    });

    const sentTexts: string[] = [];
    let nextDraft: DraftReply = {
      reply: 'Yes, Skynet Linux Training Institute offers RHCSA training.',
      check_reason: '',
      study: false,
      lead: { name: 'Safe Caller', course: 'RHCSA', note: '' },
    };

    await draftWaiting(
      async () => nextDraft,
      async (_n, _to, body) => {
        sentTexts.push(body);
        return { kind: 'sent', messageId: `ai-out-${sentTexts.length}` };
      },
      async () => {},
    );
    assert.equal(sentTexts.length, 1);

    const autoSent = await listAutoSentDeskMessages(10);
    assert.ok(autoSent.some((m) => m.sent_by === AI_SENDER && m.body.includes('offers RHCSA training')));

    // Now test an unsafe guarantee reply with zero numbers (which old `unsupported()` would have let slip through!)
    await storeMessage(DESK_SESSION, {
      chatId: '919777722222@c.us',
      waId: 'g-unsafe-1',
      fromMe: false,
      body: 'Will I get a job?',
      name: 'Guarantee Caller',
      at: new Date(Date.now() - 30_000),
    });
    nextDraft = {
      reply: 'Yes, placement is guaranteed for every student!',
      check_reason: '',
      study: false,
      lead: { name: '', course: '', note: '' },
    };
    await draftWaiting(
      async () => nextDraft,
      async (_n, _to, body) => {
        sentTexts.push(body);
        return { kind: 'sent', messageId: `ai-out-${sentTexts.length}` };
      },
      async () => {},
    );
    assert.equal(sentTexts.length, 1, 'guarantee reply was NOT auto-sent');
    const unsafeChat = (await listChats()).find((c) => c.name === 'Guarantee Caller');
    assert.ok(unsafeChat);
    assert.match(String(unsafeChat.check_reason), /Promises or guarantees/i);
  } finally {
    await saveSettings(beforeDesk);
  }
});

test('cachedClusterResources coalesces 50 concurrent polls into 1 upstream call, invalidates cleanly, and leader lock prevents overlap', async () => {
  invalidateNodeResourcesCache();
  let upstreamCalls = 0;
  const fetcher = async () => {
    upstreamCalls++;
    await new Promise((r) => setTimeout(r, 25));
    return [{ vmid: 501, status: upstreamCalls === 1 ? 'stopped' : 'running' }];
  };

  // 50 concurrent polls on node 77 -> exactly 1 Proxmox fetch
  const results = await Promise.all(
    Array.from({ length: 50 }, () => cachedClusterResources(77, fetcher, 5_000)),
  );
  assert.equal(upstreamCalls, 1);
  assert.equal(results.length, 50);
  assert.equal(results.every((r) => r[0].status === 'stopped'), true);

  // Subsequent poll within 5s TTL still uses cached response
  const cached = await cachedClusterResources(77, fetcher, 5_000);
  assert.equal(upstreamCalls, 1);
  assert.equal(cached[0].status, 'stopped');

  // Student power action invalidates node 77 -> next poll fetches immediately
  invalidateNodeResourcesCache(77);
  const fresh = await cachedClusterResources(77, fetcher, 5_000);
  assert.equal(upstreamCalls, 2);
  assert.equal(fresh[0].status, 'running');

  // Loop heartbeat tracking
  recordLoopHeartbeat('scheduler');
  const beats = getLoopHeartbeats();
  assert.ok(beats.scheduler.lastTickAt !== null);
  assert.equal(beats.scheduler.healthy, true);

  // Postgres advisory leader lock: while another session holds the lock, withLeaderLock skips non-blockingly
  const TEST_LOCK = 7_406_777;
  const holder = await getClient();
  try {
    await holder.query('SELECT pg_advisory_lock($1)', [TEST_LOCK]);
    let ranWhileHeld = false;
    const blockedAttempt = await withLeaderLock(TEST_LOCK, async () => {
      ranWhileHeld = true;
      return 'should-not-run';
    });
    assert.equal(blockedAttempt.acquired, false);
    assert.equal(ranWhileHeld, false);
  } finally {
    await holder.query('SELECT pg_advisory_unlock($1)', [TEST_LOCK]);
    holder.release();
  }

  // Once unlocked, withLeaderLock acquires, executes, and releases in finally
  const firstRun = await withLeaderLock(TEST_LOCK, async () => 'ran-1');
  const secondRun = await withLeaderLock(TEST_LOCK, async () => 'ran-2');
  assert.deepEqual(firstRun, { acquired: true, result: 'ran-1' });
  assert.deepEqual(secondRun, { acquired: true, result: 'ran-2' });
});

test('DPDP personal data export & erasure/anonymisation preserves statutory tax invoices while scrubbing PII', async () => {
  await createWalkInStudent(
    {
      username: 'zzgrowthdpdp',
      firstname: 'Riya',
      lastname: 'Deshmukh',
      email: 'riya.dpdp@example.com',
      phone: '+91 97777 00055',
      cohort: COHORT,
    },
    'zzgrowth@staff',
  );
  const pwHash = await hashPassword('SecretPass123!');
  await query(`UPDATE people SET password_hash = $2 WHERE userid = $1`, [DPDP_USER, pwHash]);
  await ensureReferralCode(DPDP_USER);
  await saveContacts([{ userid: DPDP_USER, phone: '919777700055' }], 'zzgrowth@staff');
  await saveStudentProfile(DPDP_USER, {
    headline: 'Linux Administrator',
    skills: 'RHEL, LVM, SELinux',
    experience: '2 years',
    resumeUrl: 'https://example.com/riya-cv.pdf',
    githubUrl: '',
    linkedinUrl: '',
    openToWork: true,
  });

  // Create active session, doubt with screenshot attachment, and enrolment + tax payment
  await createAppSession({
    actor: DPDP_USER,
    displayName: 'Riya Deshmukh',
    kind: 'student',
    roles: [],
    isStudent: true,
    hasPveAdmin: false,
  });

  const doubtId = await createDoubt(
    { userid: DPDP_USER, student: 'Riya Deshmukh', cohort: COHORT },
    {
      subject: 'SELinux context issue',
      body: 'Screenshot attached',
      pool: '',
      noteId: null,
      attachment: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    },
  );
  assert.equal(typeof doubtId, 'number');

  const enrolId = (await enrol(
    { userid: DPDP_USER, student: 'Riya Deshmukh', batch: COHORT },
    courseRhcsaId,
    { fee: 15000, plan: [{ due: '2026-12-26', amount: 15000 }], note: 'Walk-in card' },
    'zzgrowth@staff',
  ))!;
  const paid = await pay(
    enrolId,
    { key: randomUUID(), amount: 15000, method: 'upi', reference: 'UTR123456789', paidOn: '2026-12-26' },
    'zzgrowth@staff',
  );
  assert.ok(!('error' in paid));

  // 1. DPDP Export includes full portable records but never leaks password_hash
  const exported = await exportStudentData(DPDP_USER);
  assert.ok(exported);
  assert.equal(exported.profile.email, 'riya.dpdp@example.com');
  assert.equal('password_hash' in exported.profile, false);
  assert.equal(exported.contact.phone, '919777700055');
  assert.equal(exported.careerProfile.headline, 'Linux Administrator');
  assert.equal(exported.enrolments.length, 1);
  assert.equal(exported.enrolments[0].receipts.length, 1);
  assert.equal(exported.enrolments[0].receipts[0].amount, 15000);
  assert.equal(exported.doubts.length, 1);
  assert.equal(exported.doubts[0].messages[0].has_attachment, true);

  // 2. DPDP Anonymisation wipes PII, sessions, contacts & doubt attachments, disables people, retains invoices
  const anon = await anonymizeStudentData(DPDP_USER, 'owner@staff');
  assert.ok(!('error' in anon));
  assert.equal(anon.enrolmentsAnonymised, 1);
  assert.equal(anon.sessionsRevoked, 1);

  const afterExport = await exportStudentData(DPDP_USER);
  assert.ok(afterExport);
  assert.equal(afterExport.profile.firstname, 'Anonymised');
  assert.equal(afterExport.profile.lastname, 'Student');
  assert.equal(afterExport.profile.email, '');
  assert.equal(afterExport.profile.phone, null);
  assert.equal(afterExport.profile.referral_code, null);
  assert.equal(afterExport.profile.enabled, false);
  assert.equal(afterExport.contact, null);
  assert.equal(afterExport.careerProfile, null);
  assert.equal(afterExport.notifications.length, 0);
  assert.equal(afterExport.doubts[0].student, ANONYMISED_STUDENT_NAME);
  assert.equal(afterExport.doubts[0].messages[0].has_attachment, false);

  // Financial invoice & amount preserved for 8-year statutory retention under 'Anonymised Student'
  assert.equal(afterExport.enrolments[0].student, ANONYMISED_STUDENT_NAME);
  assert.equal(afterExport.enrolments[0].receipts[0].amount, 15000);
  assert.ok(afterExport.enrolments[0].receipts[0].invoice_no);

  const pwCheck = (await query('SELECT password_hash FROM people WHERE userid = $1', [DPDP_USER])).rows[0];
  assert.equal(pwCheck.password_hash, null);
});
