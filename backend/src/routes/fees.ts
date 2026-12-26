import { Router, type Response } from 'express';
import { hasRole, isOwnerClaimed, requireRole, requireStaff, wrap, type Caller } from '../middleware/admin.js';
import { query } from '../database/index.js';
import { audit } from '../services/audit.js';
import {
  STATUSES, changeEnrolment, deleteCourse, enrol, feeBook, listCourses, pay, readCourse, readPayment, readReminder, readTerms, remind, saveCourse, voidPayment,
} from '../services/fees.js';
import { listRosterStudents, rosterPve } from '../services/people.js';
import { saveSettings, settings } from '../services/settings.js';
import { readySender } from '../services/whatsapp.js';

/** Courses and fees. Owners manage courses and ownership; accountants and owners manage the fee book. */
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

feesRouter.get('/', canMoney, wrap(async (_req, res) => {
  const [courses, book, backup] = await Promise.all([listCourses(), feeBook(), query('SELECT at FROM last_backup')]);
  res.json({ courses, lastBackup: backup.rows[0]?.at ?? null, reminder: settings().feeReminder, ...book });
}));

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

feesRouter.post('/enrolments', canMoney, wrap(async (req, res) => {
  const t = readTerms(req.body);
  if ('error' in t) return bad(res, t.error);
  const s = (await listRosterStudents(rosterPve(res.locals))).find((x) => x.userid === req.body.userid);
  if (!s) return bad(res, 'Pick a student from the list.');
  const student = `${s.firstname} ${s.lastname}`.trim() || s.username;
  try {
    const id = await enrol({ userid: s.userid, student, batch: s.cohort }, idOf(String(req.body.courseId)), t, res.locals.admin);
    if (id === null) return bad(res, 'That course is closed to new students.');
    await audit(res.locals.admin, 'fee.enrol', s.userid, { enrolment: id, fee: t.fee });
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
  try {
    const r = await changeEnrolment(idOf(req.params.id), t, status);
    if (r.error !== undefined) return bad(res, r.error);
    await audit(res.locals.admin, 'fee.change', r.userid, { enrolment: idOf(req.params.id), fee: t.fee, status });
    res.status(204).end();
  } catch (e) {
    if (code(e) !== '23505') throw e;
    bad(res, 'This student has another active enrolment on the same course.', 409);
  }
}));

feesRouter.post('/enrolments/:id/payments', canMoney, wrap(async (req, res) => {
  const p = readPayment(req.body);
  if ('error' in p) return bad(res, p.error);
  const r = await pay(idOf(req.params.id), p, res.locals.admin);
  if (r.error !== undefined) return bad(res, r.error);
  if (!r.repeated) await audit(res.locals.admin, 'fee.payment', r.userid, { receipt: r.receipt, amount: p.amount, method: p.method });
  res.status(201).json({ receipt: r.receipt });
}));

feesRouter.post('/payments/:id/void', canMoney, wrap(async (req, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';
  if (!reason) return bad(res, 'Say why this payment is being cancelled.');
  if (!(await voidPayment(idOf(req.params.id), reason, res.locals.admin))) return bad(res, 'That payment is already cancelled.', 409);
  await audit(res.locals.admin, 'fee.void', `Receipt ${req.params.id}`, { reason });
  res.status(204).end();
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
