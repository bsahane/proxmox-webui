// Needs PostgreSQL: POSTGRES_HOST=localhost POSTGRES_PORT=5433 POSTGRES_PASSWORD=change-me npm test
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import express, { type Request } from 'express';
import { closePool, initDatabase, query } from '../database/index.js';
import { errorHandler } from '../middleware/errorHandler.js';
import { academyRouter, meRouter } from '../routes/academy.js';
import { authRouter } from '../routes/auth.js';
import { feesRouter } from '../routes/fees.js';
import { publicRouter } from '../routes/public.js';
import { createAppSession, createStaffUser } from './auth.js';
import {
  approvePaymentOrder,
  buildOwnerDigest,
  buildPaymentsCsv,
  buildTallyXml,
  buildUpiUri,
  checkCertificateEligibility,
  computeCouponDiscount,
  computeGstBreakup,
  createRazorpayPaymentLink,
  enrolWithCoupon,
  escapeCsvCell,
  formatInvoiceNo,
  getBillingSettingsView,
  getFinancialReports,
  handleRazorpayWebhook,
  indianFy,
  readBillingSettings,
  recordRefund,
  runOwnerDigestTick,
  saveCoupon,
  submitUpiClaim,
  verifyRazorpayWebhookSignature,
} from './billing.js';
import { enrol, feeBook, pay, saveCourse, today } from './fees.js';
import { createWalkInStudent } from './people.js';
import {
  DEFAULT_BILLING,
  DEFAULT_CERTIFICATE_GATES,
  EMPTY_INSTITUTE,
  loadSettings,
  saveSettings,
  settings,
} from './settings.js';
import { saveContacts } from './whatsapp.js';

/* ── 1. Pure Unit Tests (no DB required) ──────────────────────────────── */

test('indianFy & formatInvoiceNo: Indian Apr-Mar FY boundaries and receipt vs credit-note formatting', () => {
  assert.equal(indianFy('2026-12-26'), '26-27');
  assert.equal(indianFy('2027-03-31'), '26-27');
  assert.equal(indianFy('2027-04-01'), '27-28');
  assert.equal(indianFy('2026-01-01'), '25-26');
  assert.equal(indianFy('2099-04-15'), '99-00');
  assert.throws(() => indianFy('not-a-date'));

  assert.equal(formatInvoiceNo('SKY', '26-27', 1), 'SKY/26-27/0001');
  assert.equal(formatInvoiceNo('sky', '26-27', 42, 'receipt'), 'SKY/26-27/0042');
  assert.equal(formatInvoiceNo('SKY', '26-27', 1, 'credit_note'), 'SKY/CN/26-27/0001');
  assert.equal(formatInvoiceNo('SKY', '26-27', 12345, 'receipt'), 'SKY/26-27/12345');
});

test('computeGstBreakup: exact paise conservation across inclusive/exclusive and intra (CGST+SGST) vs inter (IGST)', () => {
  // Non-GST mode
  const plain = computeGstBreakup(15000, {
    gstEnabled: false,
    gstRate: 18,
    gstInclusive: true,
    taxMode: 'none',
  });
  assert.deepEqual(plain, {
    taxablePaise: 1_500_000,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise: 0,
    totalPaise: 1_500_000,
  });

  // ₹15,000 GST-inclusive 18% intra-state (CGST 9% + SGST 9%)
  const intra15k = computeGstBreakup(15000, {
    gstEnabled: true,
    gstRate: 18,
    gstInclusive: true,
    taxMode: 'intra',
  });
  assert.equal(intra15k.totalPaise, 1_500_000);
  assert.equal(intra15k.cgstPaise, intra15k.sgstPaise);
  assert.equal(intra15k.igstPaise, 0);
  assert.equal(
    intra15k.taxablePaise + intra15k.cgstPaise + intra15k.sgstPaise + intra15k.igstPaise,
    1_500_000,
  );
  assert.deepEqual(intra15k, {
    taxablePaise: 1_271_186,
    cgstPaise: 114_407,
    sgstPaise: 114_407,
    igstPaise: 0,
    totalPaise: 1_500_000,
  });

  // Conservation sweep across tricky prime/odd rupee amounts in inclusive intra & inter modes
  for (const rupees of [1, 7, 99, 100, 101, 4999, 7500, 14999, 15000, 35555]) {
    for (const taxMode of ['intra', 'inter'] as const) {
      const b = computeGstBreakup(rupees, {
        gstEnabled: true,
        gstRate: 18,
        gstInclusive: true,
        taxMode,
      });
      assert.equal(b.totalPaise, rupees * 100, `inclusive totalPaise for ₹${rupees} (${taxMode})`);
      assert.equal(
        b.taxablePaise + b.cgstPaise + b.sgstPaise + b.igstPaise,
        b.totalPaise,
        `paise conservation for ₹${rupees} (${taxMode})`,
      );
      if (taxMode === 'intra') {
        assert.equal(b.cgstPaise, b.sgstPaise);
        assert.equal(b.igstPaise, 0);
      } else {
        assert.equal(b.cgstPaise, 0);
        assert.equal(b.sgstPaise, 0);
        assert.ok(b.igstPaise > 0 || rupees === 0);
      }
    }
  }

  // Exclusive 18% inter-state (IGST) on ₹10,000 -> ₹10,000 taxable + ₹1,800 IGST = ₹11,800
  const exclInter = computeGstBreakup(10000, {
    gstEnabled: true,
    gstRate: 18,
    gstInclusive: false,
    taxMode: 'inter',
  });
  assert.deepEqual(exclInter, {
    taxablePaise: 1_000_000,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise: 180_000,
    totalPaise: 1_180_000,
  });

  // Exclusive 18% intra-state (CGST+SGST) on ₹10,000 -> ₹10,000 + ₹900 + ₹900 = ₹11,800
  const exclIntra = computeGstBreakup(10000, {
    gstEnabled: true,
    gstRate: 18,
    gstInclusive: false,
    taxMode: 'intra',
  });
  assert.deepEqual(exclIntra, {
    taxablePaise: 1_000_000,
    cgstPaise: 90_000,
    sgstPaise: 90_000,
    igstPaise: 0,
    totalPaise: 1_180_000,
  });
});

test('buildUpiUri & verifyRazorpayWebhookSignature & billing settings secret redaction', () => {
  const uri = buildUpiUri({
    vpa: 'skynet@upi',
    payeeName: 'Skynet Linux Institute',
    amount: 7500,
    note: 'RHCSA #42',
  });
  assert.equal(
    uri,
    'upi://pay?pa=skynet@upi&pn=Skynet%20Linux%20Institute&am=7500&cu=INR&tn=RHCSA%20%2342',
  );

  const raw = Buffer.from('{"event":"payment_link.paid","payload":{}}', 'utf8');
  const secret = 'whsec_test_skynet_secret_99';
  const goodSig = createHmac('sha256', secret).update(raw).digest('hex');
  assert.equal(verifyRazorpayWebhookSignature(raw, goodSig, secret), true);
  assert.equal(verifyRazorpayWebhookSignature(raw, goodSig + '00', secret), false);
  assert.equal(verifyRazorpayWebhookSignature(raw, 'deadbeef', secret), false);
  assert.equal(
    verifyRazorpayWebhookSignature(Buffer.from('{"tampered":true}', 'utf8'), goodSig, secret),
    false,
  );

  // Indian GSTIN regex & secret redaction in BillingSettingsView
  assert.ok('error' in readBillingSettings({ gstEnabled: true, gstin: 'INVALID123' }));
  assert.ok('error' in readBillingSettings({ gstEnabled: true, gstin: '' }));
  const parsed = readBillingSettings({
    invoicePrefix: 'sky',
    gstEnabled: true,
    gstin: '27AABCU9603R1ZM',
    sacCode: '999293',
    gstRate: 18,
    taxMode: 'intra',
    gstInclusive: true,
    upiVpa: 'skynet@upi',
    upiPayeeName: 'Skynet Classes',
    razorpayKeyId: 'rzp_test_AbCdEf123456',
    razorpayKeySecret: 'super_secret_rzp_key',
    razorpayWebhookSecret: 'super_secret_wh_key',
  });
  assert.ok(!('error' in parsed));
  const view = getBillingSettingsView({ ...settings(), billing: parsed });
  assert.equal(view.hasRazorpaySecret, true);
  assert.equal(view.hasWebhookSecret, true);
  assert.equal(view.razorpayEnabled, true);
  assert.ok(!JSON.stringify(view).includes('super_secret'));
});

test('buildPaymentsCsv (UTF-8 BOM + formula-injection escaping) & buildTallyXml structure', () => {
  for (const dangerous of ['=CMD()|" /C calc"!A0', '+919800000000', '-1+1', '@SUM(A1:A2)']) {
    const escaped = escapeCsvCell(dangerous);
    assert.ok(
      escaped.startsWith('"\'') || escaped.startsWith('\''),
      `Formula cell "${dangerous}" must be escaped with leading apostrophe, got ${escaped}`,
    );
  }
  // Numeric negatives stay numeric (for Credit Note amounts)
  assert.equal(escapeCsvCell(-2500), '-2500');

  const csv = buildPaymentsCsv([
    {
      date: '2026-12-26',
      voucherType: 'Receipt',
      invoiceNo: 'SKY/26-27/0001',
      enrolmentId: 10,
      userid: 'rahul@pve',
      student: '=HYPERLINK("http://evil","Rahul")',
      course: 'RHCSA, Linux',
      batch: 'jan-27',
      method: 'upi',
      reference: '+UTR12345678',
      grossInr: 15000,
      taxableInr: '12711.86',
      cgstInr: '1144.07',
      sgstInr: '1144.07',
      igstInr: '0.00',
      gstRate: 18,
      gstin: '27AABCU9603R1ZM',
      sacCode: '999293',
      status: 'valid',
      createdBy: 'owner@staff',
    },
  ]);
  assert.ok(csv.startsWith('\uFEFFDate,VoucherType,InvoiceOrNoteNo,'));
  assert.ok(csv.includes('"\'=HYPERLINK(""http://evil"",""Rahul"")"'));
  assert.ok(csv.includes('"\'+UTR12345678"'));
  assert.ok(csv.includes('"RHCSA, Linux"'));

  const xml = buildTallyXml([
    {
      date: '2026-12-26',
      voucherType: 'Receipt',
      voucherNumber: 'SKY/26-27/0001',
      partyName: 'Rahul & Co <Student>',
      course: 'RHCSA',
      method: 'upi',
      reference: 'UTR123456789',
      totalPaise: 1_500_000,
      taxablePaise: 1_271_186,
      cgstPaise: 114_407,
      sgstPaise: 114_407,
      igstPaise: 0,
    },
    {
      date: '2026-12-27',
      voucherType: 'Credit Note',
      voucherNumber: 'SKY/CN/26-27/0001',
      partyName: 'Rahul & Co <Student>',
      course: 'RHCSA',
      method: 'upi',
      totalPaise: 200_000,
      taxablePaise: 200_000,
    },
  ]);
  assert.match(xml, /<ENVELOPE>/);
  assert.match(xml, /<TALLYREQUEST>Import Data<\/TALLYREQUEST>/);
  assert.match(xml, /<VOUCHER VCHTYPE="Receipt" ACTION="Create">/);
  assert.match(xml, /<DATE>20261226<\/DATE>/);
  assert.match(xml, /<PARTYLEDGERNAME>Rahul &amp; Co &lt;Student&gt;<\/PARTYLEDGERNAME>/);
  assert.match(xml, /<AMOUNT>-15000\.00<\/AMOUNT>/);
  assert.match(xml, /<AMOUNT>12711\.86<\/AMOUNT>/);
  assert.match(xml, /<LEDGERNAME>Output CGST<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>1144\.07<\/AMOUNT>/);
  assert.match(xml, /<VOUCHER VCHTYPE="Credit Note" ACTION="Create">/);

  assert.deepEqual(computeCouponDiscount(15000, { kind: 'percent', value: 20 }), {
    discount: 3000,
    finalFee: 12000,
  });
  assert.deepEqual(computeCouponDiscount(15000, { kind: 'flat', value: 2500 }), {
    discount: 2500,
    finalFee: 12500,
  });
});

/* ── 2. Database & HTTP Route Integration Tests ───────────────────────── */

const TAG = `zzp4${randomUUID().slice(0, 6)}`;
const COHORT = `${TAG}-batch`;
const PREFIX = `Z${TAG.slice(-4).toUpperCase()}`;
const WEBHOOK_SECRET = 'whsec_phase4_test_secret_12345';

let server: Server;
let baseUrl = '';
let savedBillingBackup = { ...DEFAULT_BILLING };
let savedGatesBackup = { ...DEFAULT_CERTIFICATE_GATES };
let savedInstituteBackup = { ...EMPTY_INSTITUTE };
const createdStudents: string[] = [];
const createdStaff: string[] = [];
const createdCourses: number[] = [];

before(async () => {
  await initDatabase();
  await loadSettings();
  savedBillingBackup = { ...settings().billing };
  savedGatesBackup = { ...settings().certificateGates };
  savedInstituteBackup = { ...settings().institute };

  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        if (req.url?.startsWith('/api/public/webhooks/')) {
          (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
        }
      },
    }),
  );
  app.use('/api/auth', authRouter);
  app.use('/api/admin/fees', feesRouter);
  app.use('/api/admin/academy', academyRouter);
  app.use('/api/public', publicRouter);
  app.use('/api/me', meRouter);
  app.use(errorHandler);

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  await saveSettings({
    billing: savedBillingBackup,
    certificateGates: savedGatesBackup,
    institute: savedInstituteBackup,
  });

  await query('DELETE FROM notifications WHERE dedupe_key LIKE $1 OR userid = ANY($2)', [
    `%${TAG}%`,
    createdStudents,
  ]).catch(() => {});
  await query('DELETE FROM notifications WHERE dedupe_key LIKE $1', ['digest.owner:%']).catch(() => {});
  await query('DELETE FROM certificates WHERE userid = ANY($1)', [createdStudents]).catch(() => {});
  await query('DELETE FROM exam_attempts WHERE userid = ANY($1)', [createdStudents]).catch(() => {});
  await query('DELETE FROM attendance WHERE userid = ANY($1)', [createdStudents]).catch(() => {});
  await query('DELETE FROM class_sessions WHERE cohort = $1', [COHORT]).catch(() => {});
  await query('DELETE FROM point_daily_usage WHERE userid = ANY($1)', [createdStudents]).catch(() => {});
  await query(
    'DELETE FROM payments WHERE enrolment_id IN (SELECT id FROM enrolments WHERE course_id = ANY($1))',
    [createdCourses],
  ).catch(() => {});
  await query('DELETE FROM enrolments WHERE course_id = ANY($1)', [createdCourses]).catch(() => {});
  await query('DELETE FROM courses WHERE id = ANY($1)', [createdCourses]).catch(() => {});
  await query('DELETE FROM fee_coupons WHERE code LIKE $1', [`${PREFIX}%`]).catch(() => {});
  await query('DELETE FROM invoice_counters WHERE fy IN ($1, $2) AND last_number >= 1 AND $3 <> \'\'', [
    '98-99',
    '99-00',
    PREFIX,
  ]).catch(() => {});
  await query('DELETE FROM wa_broadcasts WHERE session_id = $1', [`${TAG}-wa`]).catch(() => {});

  for (const u of createdStudents) {
    await query('DELETE FROM app_sessions WHERE actor = $1', [u]).catch(() => {});
    await query('DELETE FROM student_contacts WHERE userid = $1', [u]).catch(() => {});
    await query('DELETE FROM people WHERE userid = $1', [u]).catch(() => {});
  }
  await query('DELETE FROM batches WHERE id = $1', [COHORT]).catch(() => {});
  for (const u of createdStaff) {
    await query('DELETE FROM app_sessions WHERE actor = $1 OR actor = $2', [u, `staff:${u}`]).catch(() => {});
    await query('DELETE FROM staff_users WHERE username = $1', [u]).catch(() => {});
  }
  await query('DELETE FROM audit_log WHERE actor LIKE $1 OR target = ANY($2)', [
    `%${TAG}%`,
    createdStudents,
  ]).catch(() => {});

  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closePool();
});

async function makeStudent(suffix: string, phone?: string): Promise<string> {
  const username = `${TAG}${suffix}`.toLowerCase();
  const res = await createWalkInStudent(
    { username, firstname: 'Test', lastname: suffix.toUpperCase(), phone: phone ?? '', cohort: COHORT },
    `${TAG}-actor`,
  );
  assert.ok('student' in res, `failed to create walk-in student ${username}`);
  createdStudents.push(res.student.userid);
  if (phone) await saveContacts([{ userid: res.student.userid, phone }], `${TAG}-actor`);
  return res.student.userid;
}

async function loginStaffHttp(username: string, roles: ('owner' | 'accountant' | 'placement' | 'counsellor')[]) {
  const created = await createStaffUser({
    username,
    displayName: username,
    password: 'Password123!',
    roles,
  });
  assert.ok('staff' in created);
  createdStaff.push(username);

  const r = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'Password123!' }),
  });
  assert.equal(r.status, 200);
  const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  const body = (await r.json()) as { csrfToken: string };
  return { cookie, csrf: body.csrfToken };
}

test('gap-free FY invoice & credit-note numbering + GST snapshot in Postgres', async () => {
  const billingCfg = readBillingSettings({
    invoicePrefix: PREFIX,
    gstEnabled: true,
    gstin: '27AABCU9603R1ZM',
    sacCode: '999293',
    gstRate: 18,
    taxMode: 'intra',
    gstInclusive: true,
  });
  assert.ok(!('error' in billingCfg));
  await saveSettings({ billing: billingCfg });

  const cid = (await saveCourse(null, {
    name: `${TAG} RHCSA`,
    duration: '2 months',
    fee: 15000,
    instalments: 2,
    blueprintId: null,
    active: true,
  }))!;
  createdCourses.push(cid);

  const stu = await makeStudent('fy1');
  const eid = (await enrol(
    { userid: stu, student: 'Test FY1', batch: COHORT },
    cid,
    {
      fee: 15000,
      plan: [
        { due: '2026-01-10', amount: 7500 },
        { due: '2026-02-10', amount: 7500 },
      ],
      note: '',
    },
    `${TAG}-actor`,
  ))!;

  // Use historical FY 2021-05-10 ('21-22') and 2022-03-31 ('21-22') vs 2022-04-01 ('22-23') to verify FY rollover & gap-free sequence
  const fyA = '2021-05-10'; // FY 21-22
  const fyAEnd = '2022-03-31'; // still FY 21-22
  const fyB = '2022-04-01'; // FY 22-23

  const p1 = await pay(
    eid,
    { key: randomUUID(), amount: 5000, method: 'upi', reference: 'REF1', paidOn: fyA },
    `${TAG}-actor`,
  );
  assert.ok(!('error' in p1));

  // Failed overpayment must NOT create a gap in invoice_counters!
  const overpay = await pay(
    eid,
    { key: randomUUID(), amount: 50000, method: 'upi', reference: 'BAD', paidOn: fyA },
    `${TAG}-actor`,
  );
  assert.ok('error' in overpay);

  const p2 = await pay(
    eid,
    { key: randomUUID(), amount: 5000, method: 'cash', reference: 'REF2', paidOn: fyAEnd },
    `${TAG}-actor`,
  );
  assert.ok(!('error' in p2));

  // Extract sequences in FY 21-22 -> must be consecutive (seq2 === seq1 + 1, no gap!)
  const seq1 = Number(p1.invoiceNo.split('/').pop());
  const seq2 = Number(p2.invoiceNo.split('/').pop());
  assert.ok(p1.invoiceNo.startsWith(`${PREFIX}/21-22/`));
  assert.equal(seq2, seq1 + 1, 'rejected overpayment must leave zero gap in FY receipt numbering');

  // Verify GST breakup snapshot on payments row
  const snap = (
    await query(
      `SELECT gst_enabled, gstin, sac_code, gst_rate::float AS gst_rate, tax_mode,
              taxable_paise::int AS taxable_paise, cgst_paise::int AS cgst_paise,
              sgst_paise::int AS sgst_paise, igst_paise::int AS igst_paise
       FROM payments WHERE id = $1`,
      [p1.receipt],
    )
  ).rows[0];
  assert.equal(snap.gst_enabled, true);
  assert.equal(snap.gstin, '27AABCU9603R1ZM');
  assert.equal(snap.tax_mode, 'intra');
  assert.equal(snap.cgst_paise, snap.sgst_paise);
  assert.equal(snap.taxable_paise + snap.cgst_paise + snap.sgst_paise, 5000 * 100);

  // Payment on 1 April rolls into FY 22-23
  const p3 = await pay(
    eid,
    { key: randomUUID(), amount: 5000, method: 'bank', reference: 'REF3', paidOn: fyB },
    `${TAG}-actor`,
  );
  assert.ok(!('error' in p3));
  assert.ok(p3.invoiceNo.startsWith(`${PREFIX}/22-23/`));

  // Refund credit note allocates separate `<PREFIX>/CN/<FY>/0001` series and enforces `amount <= netPaid`
  const tooMuchRefund = await recordRefund(
    eid,
    { amount: 16000, reason: 'Over netPaid', method: 'upi', reference: '', adjustedOn: fyB },
    `${TAG}-actor`,
  );
  assert.ok('error' in tooMuchRefund);

  const refund1 = await recordRefund(
    eid,
    { amount: 3000, reason: 'Partial fee refund', method: 'upi', reference: 'RFND1', adjustedOn: fyB },
    `${TAG}-actor`,
  );
  assert.ok(!('error' in refund1));
  assert.ok(refund1.creditNoteNo.startsWith(`${PREFIX}/CN/22-23/`));
  assert.equal(refund1.netPaidAfter, 12000);
});

test('Audit bug O3: marking an enrolment left with unpaid balance records write-off adjustment & fee.write_off audit row', async () => {
  const ownerAuth = await loginStaffHttp(`${TAG}owner1`, ['owner']);
  const cid = createdCourses[0]!;
  const stu = await makeStudent('left1');
  const terms = {
    fee: 15000,
    plan: [{ due: '2026-01-15', amount: 15000 }],
    note: 'Relocated to another city',
  };
  const eid = (await enrol({ userid: stu, student: 'Test Left', batch: COHORT }, cid, terms, `${TAG}-actor`))!;
  await pay(
    eid,
    { key: randomUUID(), amount: 6000, method: 'upi', reference: 'PARTIAL', paidOn: '2026-01-10' },
    `${TAG}-actor`,
  );

  // Transition active -> left via PUT /api/admin/fees/enrolments/:id
  const putRes = await fetch(`${baseUrl}/api/admin/fees/enrolments/${eid}`, {
    method: 'PUT',
    headers: {
      cookie: ownerAuth.cookie,
      'x-csrf-token': ownerAuth.csrf,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ ...terms, status: 'left' }),
  });
  assert.equal(putRes.status, 204);

  // Verify explicit fee_adjustments row (kind = 'write_off', amount = 9000)
  const adjRows = (
    await query(
      `SELECT kind, amount, reason FROM fee_adjustments WHERE enrolment_id = $1`,
      [eid],
    )
  ).rows;
  assert.equal(adjRows.length, 1);
  assert.deepEqual(adjRows[0], {
    kind: 'write_off',
    amount: 9000,
    reason: 'Relocated to another city',
  });

  // Verify explicit fee.write_off row in audit_log
  const audits = (
    await query(
      `SELECT action, detail FROM audit_log WHERE target = $1 AND action = 'fee.write_off' ORDER BY id DESC`,
      [stu],
    )
  ).rows;
  assert.equal(audits.length, 1);
  assert.equal((audits[0].detail as { amount: number }).amount, 9000);
});

test('coupons: flat & percent coupon application, max_uses enforcement, and enrolment discount tracking', async () => {
  const code = `${PREFIX}-SAVE20`;
  const couponId = await saveCoupon(
    null,
    {
      code,
      kind: 'percent',
      value: 20,
      maxUses: 1,
      expiresOn: '2099-12-31',
      active: true,
      note: '20% launch scholarship',
    },
    `${TAG}-actor`,
  );
  assert.ok(couponId);

  const cid = createdCourses[0]!; // list fee 15000
  const stuA = await makeStudent('coup1');
  const stuB = await makeStudent('coup2');

  const enrolledA = await enrolWithCoupon(
    { userid: stuA, student: 'Coupon Student A', batch: COHORT },
    cid,
    { couponCode: code, discountReason: 'Early bird scholarship' },
    `${TAG}-actor`,
  );
  assert.ok(!('error' in enrolledA));
  assert.equal(enrolledA.listFee, 15000);
  assert.equal(enrolledA.fee, 12000);
  assert.equal(enrolledA.couponCode, code);

  // Second attempt exceeds maxUses = 1
  const enrolledB = await enrolWithCoupon(
    { userid: stuB, student: 'Coupon Student B', batch: COHORT },
    cid,
    { couponCode: code },
    `${TAG}-actor`,
  );
  assert.ok('error' in enrolledB);
  assert.match(enrolledB.error, /limit/i);
});

test('Direct UPI QR + student 12-char UTR claim -> 1-click staff approve -> receipt & student notification', async () => {
  const parsedBilling = readBillingSettings({
    ...settings().billing,
    invoicePrefix: PREFIX,
    upiVpa: 'skynet@upi',
    upiPayeeName: 'Skynet Linux Institute',
  });
  assert.ok(!('error' in parsedBilling));
  await saveSettings({ billing: parsedBilling });

  const cid = createdCourses[0]!;
  const stu = await makeStudent('upi1', '919888877701');
  const eid = (await enrol(
    { userid: stu, student: 'UPI Student', batch: COHORT },
    cid,
    { fee: 15000, plan: [{ due: today(), amount: 15000 }], note: '' },
    `${TAG}-actor`,
  ))!;

  // Student session to test /api/me/course and /api/me/enrolments/:id/upi-claim
  const stuSession = await createAppSession({
    actor: stu,
    displayName: 'UPI Student',
    kind: 'student',
    roles: [],
    isStudent: true,
    hasPveAdmin: false,
  });
  const stuCookie = `el_session=${stuSession.token}`;

  const courseViewRes = await fetch(`${baseUrl}/api/me/course`, { headers: { cookie: stuCookie } });
  assert.equal(courseViewRes.status, 200);
  const courseView = (await courseViewRes.json()) as {
    upiPay: { enabled: boolean; vpa: string };
    fees: { id: number; upiUri: string | null }[];
  };
  assert.equal(courseView.upiPay.enabled, true);
  assert.equal(courseView.upiPay.vpa, 'skynet@upi');
  const myEnrol = courseView.fees.find((f) => f.id === eid)!;
  assert.ok(myEnrol.upiUri?.startsWith('upi://pay?pa=skynet@upi'));

  // Reject malformed UTR (<12 chars)
  const badUtr = await submitUpiClaim(eid, stu, 'UPI Student', { amount: 7500, utr: '12345' });
  assert.ok('error' in badUtr);

  // Valid 12-char UTR claim via HTTP
  const utr = `4361${Math.floor(10000000 + Math.random() * 89999999)}`;
  const claimRes = await fetch(`${baseUrl}/api/me/enrolments/${eid}/upi-claim`, {
    method: 'POST',
    headers: {
      cookie: stuCookie,
      'x-csrf-token': stuSession.session.csrfToken,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ amount: 7500, utr }),
  });
  assert.equal(claimRes.status, 201);
  const claimBody = (await claimRes.json()) as { orderId: number; status: string; utr: string };
  assert.equal(claimBody.status, 'submitted');

  // Duplicate UTR is blocked
  const dupRes = await submitUpiClaim(eid, stu, 'UPI Student', { amount: 7500, utr });
  assert.ok('error' in dupRes);
  assert.equal(dupRes.status, 409);

  // 1-click approve by accountant/owner -> creates FY invoice receipt, audits, notifies student
  const sentWa: string[] = [];
  const fakeSender = async () => ({
    id: `${TAG}-wa`,
    name: 'Fees Desk',
    status: 'ready' as const,
    phone: '919999900011',
    lastError: null,
  });
  const approved = await approvePaymentOrder(claimBody.orderId, `${TAG}-accountant`, 'Verified in SBI', {
    resolveSender: fakeSender,
  });
  assert.ok(!('error' in approved));
  assert.ok(approved.invoiceNo.startsWith(`${PREFIX}/`));

  const book = await feeBook();
  const updatedEnrol = book.enrolments.find((x: { id: number }) => x.id === eid)!;
  assert.equal(updatedEnrol.paid, 7500);
  assert.equal(updatedEnrol.balance, 7500);

  const waRows = (
    await query('SELECT body FROM wa_messages WHERE userid = $1', [stu])
  ).rows;
  for (const r of waRows) sentWa.push(String(r.body));
  assert.ok(sentWa.some((t) => t.includes(approved.invoiceNo)), 'student receives WhatsApp receipt with FY invoice number');
});

test('Mocked Razorpay Payment Link + HMAC webhook auto-receipt & idempotency', async () => {
  const parsedBilling = readBillingSettings({
    ...settings().billing,
    invoicePrefix: PREFIX,
    razorpayKeyId: 'rzp_test_SkynetKey12345',
    razorpayKeySecret: 'rzp_secret_value_987654',
    razorpayWebhookSecret: WEBHOOK_SECRET,
  });
  assert.ok(!('error' in parsedBilling));
  await saveSettings({ billing: parsedBilling });

  const cid = createdCourses[0]!;
  const stu = await makeStudent('rzp1', '919888877702');
  const eid = (await enrol(
    { userid: stu, student: 'Razorpay Student', batch: COHORT },
    cid,
    { fee: 15000, plan: [{ due: today(), amount: 15000 }], note: '' },
    `${TAG}-actor`,
  ))!;

  let capturedAuth = '';
  let capturedPayload: Record<string, unknown> = {};
  const mockRazorpayFetch: typeof fetch = async (_input, init) => {
    const headers = init?.headers as Record<string, string>;
    capturedAuth = headers.Authorization;
    capturedPayload = JSON.parse(String(init?.body ?? '{}'));
    return new Response(
      JSON.stringify({
        id: `plink_${TAG}_01`,
        short_url: `https://rzp.io/i/${TAG}`,
        status: 'created',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const linkOut = await createRazorpayPaymentLink(eid, {
    amount: 15000,
    actor: `${TAG}-counsellor`,
    fetchFn: mockRazorpayFetch,
  });
  assert.ok(!('error' in linkOut));
  assert.equal(linkOut.shortUrl, `https://rzp.io/i/${TAG}`);
  assert.equal(capturedPayload.amount, 1_500_000);
  assert.ok(capturedAuth.startsWith('Basic '));

  // Fire signed webhook to /api/public/webhooks/razorpay twice to verify auto-receipt & idempotency
  const webhookJson = JSON.stringify({
    event: 'payment_link.paid',
    payload: {
      payment_link: {
        entity: {
          id: `plink_${TAG}_01`,
          amount: 1_500_000,
          amount_paid: 1_500_000,
          notes: { enrolment_id: String(eid) },
        },
      },
      payment: {
        entity: {
          id: `pay_${TAG}_99`,
          amount: 1_500_000,
          method: 'upi',
          acquirer_data: { rrn: '998877665544' },
          notes: { enrolment_id: String(eid) },
        },
      },
    },
  });
  const sig = createHmac('sha256', WEBHOOK_SECRET).update(webhookJson, 'utf8').digest('hex');

  // Bad signature -> 401
  const badWebhook = await fetch(`${baseUrl}/api/public/webhooks/razorpay`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-razorpay-signature': 'bad_sig' },
    body: webhookJson,
  });
  assert.equal(badWebhook.status, 401);

  // First valid delivery -> records receipt & marks order paid
  const wh1 = await fetch(`${baseUrl}/api/public/webhooks/razorpay`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-razorpay-signature': sig },
    body: webhookJson,
  });
  assert.equal(wh1.status, 200);
  const wh1Body = (await wh1.json()) as { ok: boolean; receipt: number; invoiceNo: string; repeated: boolean };
  assert.equal(wh1Body.ok, true);
  assert.equal(wh1Body.repeated, false);
  assert.ok(wh1Body.invoiceNo.startsWith(`${PREFIX}/`));

  // Duplicate webhook replay -> 200 idempotent, same receipt & invoiceNo, no second payment row!
  const wh2 = await handleRazorpayWebhook(
    Buffer.from(webhookJson, 'utf8'),
    sig,
    JSON.parse(webhookJson),
  );
  assert.equal(wh2.status, 200);
  assert.equal((wh2.body as { receipt: number }).receipt, wh1Body.receipt);
  assert.equal((wh2.body as { repeated: boolean }).repeated, true);

  const countRows = (
    await query('SELECT COUNT(*)::int AS n FROM payments WHERE enrolment_id = $1', [eid])
  ).rows[0].n;
  assert.equal(countRows, 1);

  const orderStatus = (
    await query('SELECT status, payment_id FROM payment_orders WHERE id = $1', [linkOut.orderId])
  ).rows[0];
  assert.equal(orderStatus.status, 'paid');
  assert.equal(orderStatus.payment_id, wh1Body.receipt);
});

test('Certificate issuance gates + audited owner override (409 for non-owner, certificate.gate_override for owner)', async () => {
  await saveSettings({
    certificateGates: {
      requireFeesCleared: true,
      minAttendancePct: 75,
      minExamScorePct: 70,
    },
  });

  const cid = createdCourses[0]!;
  const stu = await makeStudent('cert1');
  // Unpaid fee balance of ₹5,000
  const eid = (await enrol(
    { userid: stu, student: 'Gate Student', batch: COHORT },
    cid,
    { fee: 15000, plan: [{ due: today(), amount: 15000 }], note: '' },
    `${TAG}-actor`,
  ))!;
  await pay(
    eid,
    { key: randomUUID(), amount: 10000, method: 'upi', reference: 'PART', paidOn: today() },
    `${TAG}-actor`,
  );

  // Attendance: 1 present, 1 absent = 50% (< 75%)
  const sessRes = await query(
    `INSERT INTO class_sessions (cohort, topic, starts_at, minutes, mode, created_by)
     VALUES ($1, 'S1', NOW() - interval '2 days', 60, 'offline', $2),
            ($1, 'S2', NOW() - interval '1 day', 60, 'offline', $2)
     RETURNING id`,
    [COHORT, `${TAG}-actor`],
  );
  await query(
    `INSERT INTO attendance (session_id, userid, status, marked_by)
     VALUES ($1, $3, 'present', $4), ($2, $3, 'absent', $4)`,
    [sessRes.rows[0].id, sessRes.rows[1].id, stu, `${TAG}-actor`],
  );

  // Graded exam attempt: 180 / 300 = 60% (< 70%)
  await query(
    `INSERT INTO exam_attempts (userid, pool, course, paper, minutes, ended_at, grade_state, grade)
     VALUES ($1, 'pool-test', 'RHCSA', 'Paper 1', 180, NOW(), 'done', $2::jsonb)`,
    [stu, JSON.stringify({ score: 180, maxScore: 300, passScore: 210, passed: false })],
  );

  const placementAuth = await loginStaffHttp(`${TAG}place1`, ['placement']);
  const ownerAuth = await loginStaffHttp(`${TAG}owner2`, ['owner']);

  // Check eligibility endpoint
  const eligRes = await fetch(`${baseUrl}/api/admin/academy/certificates/eligibility/${encodeURIComponent(stu)}`, {
    headers: { cookie: placementAuth.cookie },
  });
  assert.equal(eligRes.status, 200);
  const elig = (await eligRes.json()) as Awaited<ReturnType<typeof checkCertificateEligibility>>;
  assert.equal(elig.eligible, false);
  assert.equal(elig.unpaidBalance, 5000);
  assert.equal(elig.attendancePct, 50);
  assert.equal(elig.bestExamPct, 60);
  assert.equal(elig.blockers.length, 3);

  // Non-owner gets 409 even if they try passing overrideGates: true
  const nonOwnerIssue = await fetch(`${baseUrl}/api/admin/academy/certificates`, {
    method: 'POST',
    headers: {
      cookie: placementAuth.cookie,
      'x-csrf-token': placementAuth.csrf,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      userid: stu,
      course: 'RHCSA',
      issuedOn: today(),
      remark: '',
      overrideGates: true,
      overrideReason: 'Placement trying override',
    }),
  });
  assert.equal(nonOwnerIssue.status, 409);

  // Owner without overrideGates gets 409; with overrideGates: true but empty overrideReason gets 400
  const ownerNoFlag = await fetch(`${baseUrl}/api/admin/academy/certificates`, {
    method: 'POST',
    headers: {
      cookie: ownerAuth.cookie,
      'x-csrf-token': ownerAuth.csrf,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ userid: stu, course: 'RHCSA', issuedOn: today(), remark: '' }),
  });
  assert.equal(ownerNoFlag.status, 409);

  const ownerNoReason = await fetch(`${baseUrl}/api/admin/academy/certificates`, {
    method: 'POST',
    headers: {
      cookie: ownerAuth.cookie,
      'x-csrf-token': ownerAuth.csrf,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      userid: stu,
      course: 'RHCSA',
      issuedOn: today(),
      remark: '',
      overrideGates: true,
      overrideReason: '   ',
    }),
  });
  assert.equal(ownerNoReason.status, 400);

  // Owner with overrideGates: true + overrideReason succeeds (201) and writes certificate.gate_override in audit_log
  const ownerOverride = await fetch(`${baseUrl}/api/admin/academy/certificates`, {
    method: 'POST',
    headers: {
      cookie: ownerAuth.cookie,
      'x-csrf-token': ownerAuth.csrf,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      userid: stu,
      course: 'RHCSA',
      issuedOn: today(),
      remark: 'Corporate sponsor guarantee',
      overrideGates: true,
      overrideReason: 'Employer PO covers remaining ₹5,000; cleared offline practical',
    }),
  });
  assert.equal(ownerOverride.status, 201);
  const certBody = (await ownerOverride.json()) as { code: string };
  assert.ok(certBody.code);

  const overrideAudits = (
    await query(
      `SELECT action, detail FROM audit_log WHERE target = $1 AND action = 'certificate.gate_override'`,
      [stu],
    )
  ).rows;
  assert.equal(overrideAudits.length, 1);
  assert.match(String((overrideAudits[0].detail as { reason: string }).reason), /Employer PO/);
});

test('Financial reports (12-mo trend, forecast, ageing, unit economics) & 9 PM Owner Daily Digest', async () => {
  const stu = createdStudents[0]!;
  await query(
    `INSERT INTO point_daily_usage (userid, day, pool, used_seconds)
     VALUES ($1, $2::date, 'pool-econ', 36000)
     ON CONFLICT (userid, day, pool) DO UPDATE SET used_seconds = 36000`,
    [stu, today()],
  );

  const reports = await getFinancialReports({ from: '2021-01-01', to: today() });
  assert.equal(reports.monthlyTrend.length, 12);
  assert.ok(Array.isArray(reports.byCourse));
  assert.ok(Array.isArray(reports.byMethod));
  assert.ok('next30' in reports.forecast && 'next60' in reports.forecast && 'next90' in reports.forecast);
  assert.ok(
    'bucket_1_30' in reports.ageing &&
      'bucket_31_60' in reports.ageing &&
      'bucket_61_plus' in reports.ageing,
  );
  assert.ok(reports.unitEconomics.monthlyLabHours >= 10);

  // Owner daily digest builder & once-per-IST-day scheduler tick
  await saveSettings({
    institute: {
      ...settings().institute,
      name: 'Skynet Linux Institute',
      enquiryNumberId: `${TAG}-wa`,
      staffPhones: ['919999988877'],
    },
    billing: {
      ...settings().billing,
      ownerDigestEnabled: true,
      ownerDigestHourIst: 21,
    },
  });

  const digest = await buildOwnerDigest(new Date('2026-12-26T16:00:00Z')); // 21:30 IST
  assert.equal(digest.todayIst, '2026-12-26');
  assert.match(digest.text, /Skynet Linux Institute — Daily Summary \(2026-12-26\)/);
  assert.match(digest.text, /Collections today:/);
  assert.match(digest.text, /Pending UPI claims:/);
  assert.match(digest.text, /Enquiries:/);
  assert.match(digest.text, /Backup:/);

  const fakeSender = async () => ({
    id: `${TAG}-wa`,
    name: 'Owner Digest WA',
    status: 'ready' as const,
    phone: '919999900011',
    lastError: null,
  });

  // Before 21:00 IST (e.g. 14:00 IST = 08:30 UTC) -> skipped
  const early = await runOwnerDigestTick({
    now: new Date('2026-12-26T08:30:00Z'),
    resolveSender: fakeSender,
  });
  assert.equal(early.sent, 0);
  assert.equal(early.skipped, 'before_hour');

  // At 21:30 IST (16:00 UTC) -> sends once
  const sent1 = await runOwnerDigestTick({
    now: new Date('2026-12-26T16:00:00Z'),
    resolveSender: fakeSender,
  });
  assert.equal(sent1.sent, 1);

  // Second tick on the same IST evening -> deduped!
  const sent2 = await runOwnerDigestTick({
    now: new Date('2026-12-26T16:15:00Z'),
    resolveSender: fakeSender,
  });
  assert.equal(sent2.sent, 0);
  assert.equal(sent2.deduped, true);
});
