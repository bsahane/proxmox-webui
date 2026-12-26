import { Router, type Response } from 'express';
import { hasRole, isOwnerClaimed, requireRole, requireStaff, wrap, type Caller } from '../middleware/admin.js';
import { query } from '../database/index.js';
import { audit } from '../services/audit.js';
import {
  applyCoupon,
  approvePaymentOrder,
  createRazorpayPaymentLink,
  deleteCoupon,
  enrolWithCoupon,
  exportPaymentsCsv,
  exportTallyXml,
  getBillingSettingsView,
  getFinancialReports,
  getUpiPayView,
  listCoupons,
  listPaymentOrders,
  readBillingSettings,
  readCouponInput,
  readRefundInput,
  readReportRange,
  readWriteOffInput,
  recordRefund,
  recordWriteOff,
  rejectPaymentOrder,
  runOwnerDigestTick,
  saveCoupon,
} from '../services/billing.js';
import {
  STATUSES,
  changeEnrolment,
  deleteCourse,
  enrol,
  feeBook,
  listCourses,
  pay,
  readCourse,
  readPayment,
  readReminder,
  readTerms,
  remind,
  saveCourse,
  voidPayment,
} from '../services/fees.js';
import { listRosterStudents, rosterPve } from '../services/people.js';
import { saveSettings, settings } from '../services/settings.js';
import { readySender } from '../services/whatsapp.js';

/** Courses, fees, GST/FY invoices, coupons, adjustments, online payments, reports and daily owner digest. */
export const feesRouter = Router();
feesRouter.use(requireStaff);

const isCallerOwner = (res: Response) => hasRole(res.locals.caller as Caller, 'owner');
const bad = (res: Response, message: string, status = 400) => void res.status(status).json({ message });
const idOf = (raw: string) => (/^[1-9]\d{0,8}$/.test(raw) ? Number(raw) : 0); // 0 matches no row
const code = (e: unknown) => (e as { code?: string }).code;
const OWNER_RE = /^[A-Za-z0-9._-]{1,60}@[A-Za-z0-9.-]{1,32}$/;

feesRouter.get('/owner', wrap(async (_req, res) => {
  const owner = isCallerOwner(res);
  res.json({
    me: res.locals.admin,
    owner,
    claimed: await isOwnerClaimed(),
    owners: owner ? settings().owners : [],
  });
}));

/** The first admin to claim it is the owner. After that only an owner changes the list, and can't drop themselves. */
feesRouter.put('/owner', requireRole('owner'), wrap(async (req, res) => {
  const claimed = await isOwnerClaimed();
  if (claimed && !isCallerOwner(res)) return bad(res, 'Only the owner can change who sees courses and fees.', 403);
  const owners: unknown = claimed ? req.body?.owners : [res.locals.admin];
  if (!Array.isArray(owners) || owners.length > 10 || !owners.every((o) => typeof o === 'string' && OWNER_RE.test(o)))
    return bad(res, 'List up to 10 admin accounts with their realm, for example root@pam.');
  if (settings().owners.includes(res.locals.admin) && !owners.includes(res.locals.admin))
    return bad(res, 'You can’t remove yourself. Ask another owner to do it.');
  if (!claimed && !owners.includes(res.locals.admin))
    return bad(res, 'Include your own account when claiming ownership.');
  await saveSettings({ owners: [...new Set(owners as string[])] });
  await audit(res.locals.admin, 'owner.change', null, { owners: settings().owners });
  res.status(204).end();
}));

const canMoney = requireRole('owner', 'accountant');
const canPaymentLink = requireRole('owner', 'accountant', 'counsellor');

feesRouter.get('/', canMoney, wrap(async (_req, res) => {
  const [courses, book, backup, coupons] = await Promise.all([
    listCourses(),
    feeBook(),
    query('SELECT at FROM last_backup'),
    listCoupons(),
  ]);
  res.json({
    courses,
    coupons,
    billing: getBillingSettingsView(),
    upiPay: getUpiPayView(),
    lastBackup: backup.rows[0]?.at ?? null,
    reminder: settings().feeReminder,
    ...book,
  });
}));

/* Billing, GST, Gateway & Digest Settings */

feesRouter.get('/billing', canMoney, (_req, res) => {
  res.json(getBillingSettingsView());
});

feesRouter.put('/billing', requireRole('owner'), wrap(async (req, res) => {
  const parsed = readBillingSettings(req.body);
  if ('error' in parsed) return bad(res, parsed.error);
  await saveSettings({ billing: parsed });
  await audit(res.locals.admin, 'fee.settings', parsed.invoicePrefix, {
    gstEnabled: parsed.gstEnabled,
    gstin: parsed.gstin,
    gstRate: parsed.gstRate,
    taxMode: parsed.taxMode,
    gstInclusive: parsed.gstInclusive,
    upiEnabled: Boolean(parsed.upiVpa),
    razorpayEnabled: Boolean(parsed.razorpayKeyId && parsed.razorpayKeySecretEnc),
    ownerDigestEnabled: parsed.ownerDigestEnabled,
    ownerDigestHourIst: parsed.ownerDigestHourIst,
  });
  res.json(getBillingSettingsView());
}));

/* Courses */

const putCourse = wrap(async (req, res) => {
  const c = readCourse(req.body);
  if ('error' in c) return bad(res, c.error);
  try {
    const id = await saveCourse(req.params.id === undefined ? null : idOf(req.params.id), c);
    if (id === null) return bad(res, 'That course doesn’t exist any more.', 404);
    await audit(res.locals.admin, 'fee.course', c.name, { fee: c.fee });
    res.json({ id });
  } catch (e) {
    if (code(e) === '23505') return bad(res, 'Another course already has that name.', 409);
    if (code(e) === '23503') return bad(res, 'That lab blueprint doesn’t exist any more. Pick another one.');
    throw e;
  }
});
feesRouter.post('/courses', requireRole('owner'), putCourse);
feesRouter.put('/courses/:id', requireRole('owner'), putCourse);

feesRouter.delete('/courses/:id', requireRole('owner'), wrap(async (req, res) => {
  try {
    const name = await deleteCourse(idOf(req.params.id));
    if (name === null) return bad(res, 'That course doesn’t exist any more.', 404);
    await audit(res.locals.admin, 'fee.course.delete', name);
    res.status(204).end();
  } catch (e) {
    if (code(e) !== '23503') throw e;
    bad(res, 'Students have been enrolled on this course. Close it to new students instead.', 409);
  }
}));

/* Coupons (Owner CRUD, Money read) */

feesRouter.get('/coupons', canMoney, wrap(async (_req, res) => {
  res.json(await listCoupons());
}));

const putCoupon = wrap(async (req, res) => {
  const c = readCouponInput(req.body);
  if ('error' in c) return bad(res, c.error);
  const isCreate = req.params.id === undefined;
  try {
    const id = await saveCoupon(isCreate ? null : idOf(req.params.id), c, res.locals.admin);
    if (id === null) return bad(res, 'That coupon wasn’t found.', 404);
    await audit(res.locals.admin, 'fee.coupon', c.code, {
      id,
      kind: c.kind,
      value: c.value,
      maxUses: c.maxUses,
      expiresOn: c.expiresOn,
      active: c.active,
    });
    res.status(isCreate ? 201 : 200).json({ id, code: c.code });
  } catch (e) {
    if (code(e) === '23505') return bad(res, `Another coupon already uses code “${c.code}”.`, 409);
    throw e;
  }
});
feesRouter.post('/coupons', requireRole('owner'), putCoupon);
feesRouter.put('/coupons/:id', requireRole('owner'), putCoupon);

feesRouter.delete('/coupons/:id', requireRole('owner'), wrap(async (req, res) => {
  const deletedCode = await deleteCoupon(idOf(req.params.id));
  if (!deletedCode) return bad(res, 'That coupon was already deleted.', 404);
  await audit(res.locals.admin, 'fee.coupon.delete', deletedCode, { id: idOf(req.params.id) });
  res.status(204).end();
}));

/* Enrolments, Payments, Refunds, Write-offs & Coupons */

feesRouter.post('/enrolments', canMoney, wrap(async (req, res) => {
  const rawBody = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const hasCoupon = typeof rawBody.couponCode === 'string' && rawBody.couponCode.trim().length > 0;
  const discountReason =
    typeof rawBody.discountReason === 'string' ? rawBody.discountReason.trim().slice(0, 240) : '';

  const s = (await listRosterStudents(rosterPve(res.locals))).find((x) => x.userid === rawBody.userid);
  if (!s) return bad(res, 'Pick a student from the list.');
  const student = `${s.firstname} ${s.lastname}`.trim() || s.username;
  const courseId = idOf(String(rawBody.courseId ?? ''));

  try {
    if (hasCoupon) {
      const out = await enrolWithCoupon({ userid: s.userid, student, batch: s.cohort }, courseId, rawBody, res.locals.admin);
      if ('error' in out) return bad(res, out.error, out.status ?? 400);
      await audit(res.locals.admin, 'fee.enrol', s.userid, {
        enrolment: out.id,
        fee: out.fee,
        listFee: out.listFee,
        couponCode: out.couponCode,
        discountReason: out.discountReason,
      });
      res.status(201).json({ id: out.id, fee: out.fee, couponCode: out.couponCode });
      return;
    }

    const t = readTerms(rawBody);
    if ('error' in t) return bad(res, t.error);
    const id = await enrol(
      { userid: s.userid, student, batch: s.cohort },
      courseId,
      t,
      res.locals.admin,
      { discountReason },
    );
    if (id === null) return bad(res, 'That course is closed to new students.');
    await audit(res.locals.admin, 'fee.enrol', s.userid, {
      enrolment: id,
      fee: t.fee,
      ...(discountReason ? { discountReason } : {}),
    });
    res.status(201).json({ id });
  } catch (e) {
    if (code(e) !== '23505') throw e;
    bad(res, `${student} is already on this course.`, 409);
  }
}));

feesRouter.put('/enrolments/:id', canMoney, wrap(async (req, res) => {
  const t = readTerms(req.body);
  if ('error' in t) return bad(res, t.error);
  const status = req.body.status;
  if (!STATUSES.includes(status)) return bad(res, 'Choose active, completed or left.');
  const enrolId = idOf(req.params.id);
  try {
    const r = await changeEnrolment(enrolId, t, status, res.locals.admin);
    if ('error' in r && r.error !== undefined) return bad(res, r.error);
    await audit(res.locals.admin, 'fee.change', r.userid, { enrolment: enrolId, fee: t.fee, status });
    if (r.writtenOff > 0) {
      await audit(res.locals.admin, 'fee.write_off', r.userid, {
        enrolment: enrolId,
        amount: r.writtenOff,
        reason: t.note || 'Student marked left',
        autoOnLeft: true,
      });
    }
    res.status(204).end();
  } catch (e) {
    if (code(e) !== '23505') throw e;
    bad(res, 'This student has another active enrolment on the same course.', 409);
  }
}));

feesRouter.post('/enrolments/:id/coupon', canMoney, wrap(async (req, res) => {
  const enrolId = idOf(req.params.id);
  const out = await applyCoupon(
    enrolId,
    String(req.body?.couponCode ?? req.body?.code ?? ''),
    res.locals.admin,
    typeof req.body?.discountReason === 'string' ? req.body.discountReason : undefined,
  );
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  await audit(res.locals.admin, 'fee.coupon.apply', out.userid, {
    enrolment: enrolId,
    couponCode: out.couponCode,
    discount: out.discount,
    fee: out.fee,
  });
  res.json(out);
}));

feesRouter.post('/enrolments/:id/payments', canMoney, wrap(async (req, res) => {
  const p = readPayment(req.body);
  if ('error' in p) return bad(res, p.error);
  const r = await pay(idOf(req.params.id), p, res.locals.admin);
  if ('error' in r && r.error !== undefined) return bad(res, r.error);
  if (!r.repeated) {
    await audit(res.locals.admin, 'fee.payment', r.userid, {
      receipt: r.receipt,
      invoiceNo: r.invoiceNo,
      amount: p.amount,
      method: p.method,
    });
  }
  res.status(201).json({ receipt: r.receipt, invoiceNo: r.invoiceNo });
}));

feesRouter.post('/payments/:id/void', canMoney, wrap(async (req, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';
  if (!reason) return bad(res, 'Say why this payment is being cancelled.');
  if (!(await voidPayment(idOf(req.params.id), reason, res.locals.admin))) return bad(res, 'That payment is already cancelled.', 409);
  await audit(res.locals.admin, 'fee.void', `Receipt ${req.params.id}`, { reason });
  res.status(204).end();
}));

feesRouter.post('/enrolments/:id/refunds', requireRole('owner'), wrap(async (req, res) => {
  const parsed = readRefundInput(req.body);
  if ('error' in parsed) return bad(res, parsed.error);
  const enrolId = idOf(req.params.id);
  const out = await recordRefund(enrolId, parsed, res.locals.admin);
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  await audit(res.locals.admin, 'fee.refund', out.userid, {
    enrolment: enrolId,
    adjustmentId: out.id,
    creditNoteNo: out.creditNoteNo,
    amount: out.amount,
    method: parsed.method,
    reason: parsed.reason,
  });
  res.status(201).json(out);
}));

feesRouter.post('/enrolments/:id/write-offs', requireRole('owner'), wrap(async (req, res) => {
  const parsed = readWriteOffInput(req.body);
  if ('error' in parsed) return bad(res, parsed.error);
  const enrolId = idOf(req.params.id);
  const out = await recordWriteOff(enrolId, parsed, res.locals.admin);
  if ('error' in out) return bad(res, out.error, out.status ?? 400);
  await audit(
    res.locals.admin,
    parsed.kind === 'scholarship' ? 'fee.scholarship' : 'fee.write_off',
    out.userid,
    {
      enrolment: enrolId,
      adjustmentId: out.id,
      amount: out.amount,
      reason: parsed.reason,
    },
  );
  res.status(201).json(out);
}));

/* Online Payment Links & UPI UTR Claim Verification */

feesRouter.post('/enrolments/:id/payment-link', canPaymentLink, wrap(async (req, res) => {
  const enrolId = idOf(req.params.id);
  const out = await createRazorpayPaymentLink(enrolId, {
    amount: req.body?.amount,
    actor: res.locals.admin,
  });
  if ('error' in out) return bad(res, out.error, out.status);
  await audit(res.locals.admin, 'fee.payment_link', `Enrolment ${enrolId}`, {
    orderId: out.orderId,
    amount: out.amount,
    razorpayLinkId: out.razorpayLinkId,
  });
  res.status(201).json({ orderId: out.orderId, shortUrl: out.shortUrl, amount: out.amount });
}));

feesRouter.get('/orders', canMoney, wrap(async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  res.json(await listPaymentOrders({ status }));
}));

feesRouter.post('/orders/:id/approve', canMoney, wrap(async (req, res) => {
  const out = await approvePaymentOrder(idOf(req.params.id), res.locals.admin, req.body?.note);
  if ('error' in out) return bad(res, out.error, out.status);
  await audit(res.locals.admin, 'fee.upi_approve', out.userid, {
    orderId: out.orderId,
    enrolment: out.enrolmentId,
    receipt: out.receipt,
    invoiceNo: out.invoiceNo,
    amount: out.amount,
    utr: out.utr,
  });
  res.json(out);
}));

feesRouter.post('/orders/:id/reject', canMoney, wrap(async (req, res) => {
  const out = await rejectPaymentOrder(idOf(req.params.id), req.body?.note ?? req.body?.reason);
  if ('error' in out) return bad(res, out.error, out.status);
  await audit(res.locals.admin, 'fee.upi_reject', out.userid, {
    orderId: out.orderId,
    enrolment: out.enrolmentId,
    amount: out.amount,
    utr: out.utr,
    note: out.note,
  });
  res.json({ orderId: out.orderId, status: 'cancelled' });
}));

/* Financial Reports, CSV / Tally Prime XML Exports & 9 PM Owner Digest */

feesRouter.get('/reports', canMoney, wrap(async (req, res) => {
  const range = readReportRange(req.query as Record<string, unknown>);
  if ('error' in range) return bad(res, range.error);
  res.json(await getFinancialReports(range));
}));

feesRouter.get('/export.csv', canMoney, wrap(async (req, res) => {
  const range = readReportRange(req.query as Record<string, unknown>);
  if ('error' in range) return bad(res, range.error);
  const csv = await exportPaymentsCsv(range);
  await audit(res.locals.admin, 'fee.export.csv', `${range.from}..${range.to}`);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="skynet-fees-${range.from}-to-${range.to}.csv"`);
  res.send(csv);
}));

feesRouter.get('/export-tally.xml', canMoney, wrap(async (req, res) => {
  const range = readReportRange(req.query as Record<string, unknown>);
  if ('error' in range) return bad(res, range.error);
  const xml = await exportTallyXml(range);
  await audit(res.locals.admin, 'fee.export.tally', `${range.from}..${range.to}`);
  res.set('Content-Type', 'application/xml; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="skynet-tally-${range.from}-to-${range.to}.xml"`);
  res.send(xml);
}));

feesRouter.post('/digest/send-now', requireRole('owner'), wrap(async (_req, res) => {
  const out = await runOwnerDigestTick({ force: true });
  await audit(res.locals.admin, 'fee.digest.send', out.digest?.todayIst ?? null, {
    sent: out.sent,
  });
  res.json({ sent: out.sent, digest: out.digest });
}));

/** The owner or accountant has seen the list and pressed Send. Nothing here ever sends a reminder by itself. */
feesRouter.post('/reminders', canMoney, wrap(async (req, res) => {
  const t = readReminder(req.body?.text);
  if ('error' in t) return bad(res, t.error);
  const ids: unknown = req.body.enrolments;
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every((i) => Number.isInteger(i) && i > 0 && i < 1e9)) return bad(res, 'Pick at least one student.');
  const from = await readySender(req.body.numberId);
  if ('error' in from) return bad(res, from.error, 409);
  const queued = await remind(ids, from, t.text, res.locals.admin);
  if (!queued.length) return bad(res, 'Nobody was reminded: they have paid, can’t be reached, or were already reminded today.', 409);
  await saveSettings({ feeReminder: t.text });
  await audit(res.locals.admin, 'fee.reminder', from.name, { enrolments: queued });
  res.status(202).json({ queued: queued.length });
}));
