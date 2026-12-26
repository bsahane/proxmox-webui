import { getClient, query } from '../database/index.js';
import { allocateInvoiceNo, computeGstBreakup } from './billing.js';
import { recordInAppNotification, resolveChannels } from './notify.js';
import { settings } from './settings.js';
import { listContacts } from './whatsapp.js';

/**
 * Courses, enrolments and the fees paid for them. Only owners see any of it (routes/fees.ts).
 * Amounts are whole rupees; dates are plain YYYY-MM-DD strings, never JS Dates, so no time zone can move them.
 */

export const METHODS = ['cash', 'upi', 'bank', 'card', 'cheque'] as const;
export const STATUSES = ['active', 'completed', 'left'] as const;
export type Method = (typeof METHODS)[number];
export type EnrolmentStatus = (typeof STATUSES)[number];

export interface Instalment {
  due: string;
  amount: number;
}
export interface CourseFaqItem {
  q: string;
  a: string;
}
export interface CourseInput {
  name: string;
  duration: string;
  fee: number;
  instalments: number;
  blueprintId: number | null;
  active: boolean;
  // The public course page (services/academy.ts). Optional so older callers keep working.
  summary?: string;
  syllabus?: string;
  modes?: 'both' | 'online' | 'offline';
  listed?: boolean;
  showFee?: boolean;
  slug?: string;
  faq?: CourseFaqItem[];
  trainerName?: string;
  brochureUrl?: string;
}

export const COURSE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const BROCHURE_URL_RE = /^(?:https?:\/\/[^\s]{3,395}|\/[^\s]{1,395})$/;

/** Deterministic URL slug from a course title or custom slug string. */
export const slugifyCourse = (raw: string): string =>
  String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
export interface EnrolmentTerms {
  fee: number;
  plan: Instalment[];
  note: string;
}
export interface PaymentInput {
  key: string;
  amount: number;
  method: Method;
  reference: string;
  paidOn: string;
  gateway?: string;
  gatewayPaymentId?: string | null;
}

const MAX_AMOUNT = 10_000_000;
const MAX_INSTALMENTS = 24;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const money = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_AMOUNT;
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** A real calendar date: 2026-02-30 is refused, not rolled into March. */
export function isDay(v: unknown): v is string {
  if (typeof v !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Today where the classes are, whatever time zone the server runs in. */
// ponytail: fixed to India; make it a setting if a branch opens elsewhere.
export const today = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);

export function readCourse(raw: any): CourseInput | { error: string } {
  const name = text(raw?.name, 80);
  if (!name) return { error: 'Give the course a name.' };
  if (!money(raw.fee)) return { error: 'The fee must be a whole number of rupees, up to 1 crore.' };
  if (!Number.isInteger(raw.instalments) || raw.instalments < 1 || raw.instalments > MAX_INSTALMENTS)
    return { error: `Choose 1 to ${MAX_INSTALMENTS} instalments.` };
  const blueprintId = raw.blueprintId ?? null;
  if (blueprintId !== null && (!Number.isInteger(blueprintId) || blueprintId < 1)) return { error: 'Pick a lab from the list.' };
  const modes = raw.modes === 'online' || raw.modes === 'offline' ? raw.modes : 'both';

  const typedSlug = text(raw.slug, 64).toLowerCase();
  if (typedSlug && !COURSE_SLUG_RE.test(typedSlug)) {
    return { error: 'Course URL slug must use lowercase letters, digits and single hyphens (for example rhcsa-linux).' };
  }
  const slug = typedSlug || slugifyCourse(name) || 'course';

  const faq: CourseFaqItem[] = [];
  if (raw.faq !== undefined) {
    if (!Array.isArray(raw.faq) || raw.faq.length > 15) {
      return { error: 'Add up to 15 FAQ items per course.' };
    }
    for (const item of raw.faq) {
      const q = text(item?.q, 240);
      const a = text(item?.a, 2000);
      if (!q && !a) continue;
      if (!q || !a) return { error: 'Every FAQ item needs both a question and an answer.' };
      faq.push({ q, a });
    }
  }

  const trainerName = text(raw.trainerName ?? raw.trainer_name, 120);
  const brochureUrl = text(raw.brochureUrl ?? raw.brochure_url, 400);
  if (brochureUrl && !BROCHURE_URL_RE.test(brochureUrl)) {
    return { error: 'The brochure URL must start with https:// or /.' };
  }

  return {
    name,
    duration: text(raw.duration, 40),
    fee: raw.fee,
    instalments: raw.instalments,
    blueprintId,
    active: raw.active !== false,
    summary: text(raw.summary, 400),
    syllabus: text(raw.syllabus, 20_000),
    modes,
    listed: raw.listed === true,
    showFee: raw.showFee === true,
    slug,
    faq,
    trainerName,
    brochureUrl,
  };
}

export function readTerms(raw: any): EnrolmentTerms | { error: string } {
  if (!money(raw?.fee)) return { error: 'The agreed fee must be a whole number of rupees, up to 1 crore.' };
  const rows: unknown = raw.plan;
  if (!Array.isArray(rows) || rows.length > MAX_INSTALMENTS) return { error: `Use up to ${MAX_INSTALMENTS} instalments.` };
  const plan: Instalment[] = [];
  for (const r of rows) {
    if (!isDay(r?.due)) return { error: 'Every instalment needs a due date.' };
    if (!money(r.amount) || r.amount === 0) return { error: 'Every instalment needs an amount above 0.' };
    plan.push({ due: r.due, amount: r.amount });
  }
  const sum = plan.reduce((a, b) => a + b.amount, 0);
  if (sum !== raw.fee) return { error: `The instalments add up to ₹${sum.toLocaleString('en-IN')}, but the agreed fee is ₹${raw.fee.toLocaleString('en-IN')}.` };
  plan.sort((a, b) => a.due.localeCompare(b.due));
  return { fee: raw.fee, plan, note: text(raw.note, 500) };
}

export function readPayment(raw: any, now = today()): PaymentInput | { error: string } {
  if (typeof raw?.key !== 'string' || !UUID_RE.test(raw.key)) return { error: 'Reload the page and try again.' };
  if (!money(raw.amount) || raw.amount === 0) return { error: 'The amount must be a whole number of rupees above 0.' };
  if (!METHODS.includes(raw.method)) return { error: 'Choose how it was paid.' };
  if (!isDay(raw.paidOn)) return { error: 'Choose the date it was paid.' };
  if (raw.paidOn > now) return { error: 'The payment date is in the future.' };
  return { key: raw.key, amount: raw.amount, method: raw.method, reference: text(raw.reference, 80), paidOn: raw.paidOn };
}

/** Where an enrolment stands. Payments (and write-offs/scholarships) fill instalments from the first; what a student who left still owed isn't chased. */
export function standing(
  e: { fee: number; plan: Instalment[]; status: EnrolmentStatus },
  paid: number,
  now: string,
  writeOffs = 0,
) {
  const settled = paid + writeOffs;
  const balance = e.status === 'left' ? 0 : Math.max(0, e.fee - settled);
  let covered = settled;
  let overdue = 0;
  let next: Instalment | null = null;
  if (balance > 0) {
    for (const i of e.plan) {
      const open = i.amount - Math.min(covered, i.amount);
      covered -= i.amount - open;
      if (!open) continue;
      if (i.due < now) overdue += open;
      next ??= { due: i.due, amount: open };
    }
  }
  return { paid, balance, overdue, next };
}

/* ── Database ─────────────────────────────────────────────────────────── */

export const listCourses = async () =>
  (
    await query(
      `SELECT c.id, c.slug, c.name, c.duration, c.fee, c.instalments, c.blueprint_id, c.active, b.name AS blueprint_name,
              c.summary, c.syllabus, c.modes, c.listed, c.show_fee, c.faq, c.trainer_name, c.brochure_url,
              (SELECT count(*)::int FROM enrolments e WHERE e.course_id = c.id AND e.status = 'active') AS students,
              EXISTS (SELECT 1 FROM enrolments e WHERE e.course_id = c.id) AS used
       FROM courses c LEFT JOIN blueprints b ON b.id = c.blueprint_id ORDER BY c.active DESC, c.name`,
    )
  ).rows;

/** id null creates. Null when that course is gone. Enrolments keep the fee they agreed. */
export async function saveCourse(id: number | null, c: CourseInput): Promise<number | null> {
  const baseSlug = (c.slug ? slugifyCourse(c.slug) : slugifyCourse(c.name)) || 'course';
  const clash = await query(
    'SELECT 1 FROM courses WHERE slug = $1 AND ($2::int IS NULL OR id <> $2) LIMIT 1',
    [baseSlug, id],
  );
  const resolvedSlug = clash.rowCount ? (id !== null ? `${baseSlug}-${id}` : null) : baseSlug;

  const v = [
    c.name,
    c.duration,
    c.fee,
    c.instalments,
    c.blueprintId,
    c.active,
    c.summary ?? '',
    c.syllabus ?? '',
    c.modes ?? 'both',
    c.listed ?? false,
    c.showFee ?? false,
    resolvedSlug,
    c.faq !== undefined ? JSON.stringify(c.faq) : null,
    c.trainerName ?? null,
    c.brochureUrl ?? null,
  ];
  const r =
    id === null
      ? await query(
          `INSERT INTO courses (
             name, duration, fee, instalments, blueprint_id, active,
             summary, syllabus, modes, listed, show_fee,
             slug, faq, trainer_name, brochure_url
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,COALESCE($13::jsonb, '[]'::jsonb),COALESCE($14, ''),COALESCE($15, ''))
           RETURNING id`,
          v,
        )
      : await query(
          `UPDATE courses SET
             name=$1, duration=$2, fee=$3, instalments=$4, blueprint_id=$5, active=$6,
             summary=$7, syllabus=$8, modes=$9, listed=$10, show_fee=$11,
             slug=$12,
             faq=COALESCE($13::jsonb, faq),
             trainer_name=COALESCE($14, trainer_name),
             brochure_url=COALESCE($15, brochure_url)
           WHERE id=$16 RETURNING id`,
          [...v, id],
        );
  const savedId: number | null = r.rows[0]?.id ?? null;
  if (savedId !== null && resolvedSlug === null) {
    await query('UPDATE courses SET slug = $2 WHERE id = $1', [savedId, `${baseSlug}-${savedId}`]);
  }
  return savedId;
}

export const deleteCourse = async (id: number): Promise<string | null> => (await query('DELETE FROM courses WHERE id = $1 RETURNING name', [id])).rows[0]?.name ?? null;

/** Every enrolment with its payments and standing, newest first, plus what came in this month. */
// ponytail: sends everything at once and the page filters it; page by year when there are thousands.
export async function feeBook(now = today()) {
  const [enrolments, payments, adjustments, orders, reminders] = await Promise.all([
    query(
      `SELECT e.id, e.userid, e.student, e.batch, e.course_id, c.name AS course,
              e.list_fee, e.fee, e.plan, e.status, e.note, e.coupon_code, e.discount_reason, e.created_at
       FROM enrolments e JOIN courses c ON c.id = e.course_id ORDER BY e.id DESC`,
    ),
    query(
      `SELECT id, enrolment_id, invoice_no, amount, method, reference, paid_on::text AS paid_on,
              gst_enabled, gstin, sac_code, gst_rate, tax_mode,
              taxable_paise, cgst_paise, sgst_paise, igst_paise,
              gateway, gateway_payment_id,
              created_by, voided_at, void_reason
       FROM payments ORDER BY paid_on DESC, id DESC`,
    ),
    query(
      `SELECT id, enrolment_id, kind, amount, reason, credit_note_no, method, reference,
              adjusted_on::text AS adjusted_on, created_by, created_at
       FROM fee_adjustments ORDER BY adjusted_on DESC, id DESC`,
    ),
    query(
      `SELECT id, enrolment_id, provider, amount, status, razorpay_link_id, short_url,
              utr_reference, note, payment_id, created_by, created_at, updated_at
       FROM payment_orders ORDER BY created_at DESC, id DESC`,
    ),
    // One that failed or was stopped doesn't count: the student never got it.
    query(`SELECT enrolment_id, MAX(queued_at) AS at FROM wa_messages WHERE enrolment_id IS NOT NULL AND status IN ('queued', 'sent', 'unknown') GROUP BY 1`),
  ]);
  const byEnrolment = new Map<number, any[]>();
  const adjByEnrolment = new Map<number, any[]>();
  const ordersByEnrolment = new Map<number, any[]>();
  const reminded = new Map<number, Date>(reminders.rows.map((r) => [r.enrolment_id, r.at]));
  let collected = 0;
  for (const p of payments.rows) {
    byEnrolment.set(p.enrolment_id, [...(byEnrolment.get(p.enrolment_id) ?? []), p]);
    if (!p.voided_at && p.paid_on.slice(0, 7) === now.slice(0, 7)) collected += p.amount;
  }
  for (const a of adjustments.rows) {
    adjByEnrolment.set(a.enrolment_id, [...(adjByEnrolment.get(a.enrolment_id) ?? []), a]);
  }
  for (const o of orders.rows) {
    ordersByEnrolment.set(o.enrolment_id, [...(ordersByEnrolment.get(o.enrolment_id) ?? []), o]);
  }
  return {
    today: now,
    collected,
    enrolments: enrolments.rows.map((e) => {
      const mine = byEnrolment.get(e.id) ?? [];
      const myAdj = adjByEnrolment.get(e.id) ?? [];
      const myOrders = ordersByEnrolment.get(e.id) ?? [];
      const paid = mine.reduce((a, p) => a + (p.voided_at ? 0 : p.amount), 0);
      const refunded = myAdj.reduce((a, adj) => a + (adj.kind === 'refund' ? adj.amount : 0), 0);
      const writeOffs = myAdj.reduce(
        (a, adj) => a + (adj.kind === 'write_off' || adj.kind === 'scholarship' ? adj.amount : 0),
        0,
      );
      return {
        ...e,
        ...standing(e, paid, now, writeOffs),
        refunded,
        netPaid: Math.max(0, paid - refunded),
        writeOffs,
        reminded: reminded.get(e.id) ?? null,
        payments: mine,
        adjustments: myAdj,
        orders: myOrders,
      };
    }),
  };
}

export async function enrol(
  who: { userid: string; student: string; batch: string },
  courseId: number,
  t: EnrolmentTerms,
  by: string,
  meta?: { couponCode?: string; discountReason?: string },
): Promise<number | null> {
  return (
    (
      await query(
        `INSERT INTO enrolments (userid, student, batch, course_id, list_fee, fee, plan, note, coupon_code, discount_reason, created_by)
         SELECT $1, $2, $3, id, fee, $5, $6, $7, $8, $9, $10 FROM courses WHERE id = $4 AND active RETURNING id`,
        [
          who.userid,
          who.student,
          who.batch,
          courseId,
          t.fee,
          JSON.stringify(t.plan),
          t.note,
          meta?.couponCode ?? '',
          meta?.discountReason ?? '',
          by,
        ],
      )
    ).rows[0]?.id ?? null
  );
}

/** Run `fn` with the enrolment locked, so two payments (or a payment and a fee change) can't both pass the same check. */
async function locked<T>(
  id: number,
  fn: (
    e: { userid: string; fee: number; status: EnrolmentStatus; paid: number; writeOffs: number; refunded: number },
    q: (t: string, p: any[]) => Promise<any>,
  ) => Promise<T>,
) {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const e = (await client.query('SELECT userid, fee, status FROM enrolments WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!e) {
      await client.query('ROLLBACK');
      return { error: 'That enrolment doesn’t exist any more.' };
    }
    const paid = (
      await client.query(
        'SELECT COALESCE(SUM(amount), 0)::int AS paid FROM payments WHERE enrolment_id = $1 AND voided_at IS NULL',
        [id],
      )
    ).rows[0].paid;
    const adj = (
      await client.query(
        `SELECT
           COALESCE(SUM(amount) FILTER (WHERE kind IN ('write_off', 'scholarship')), 0)::int AS write_offs,
           COALESCE(SUM(amount) FILTER (WHERE kind = 'refund'), 0)::int AS refunded
         FROM fee_adjustments
         WHERE enrolment_id = $1`,
        [id],
      )
    ).rows[0];
    const out = await fn(
      { ...e, paid, writeOffs: Number(adj.write_offs ?? 0), refunded: Number(adj.refunded ?? 0) },
      (t, p) => client.query(t, p),
    );
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

/** What a reminder says is out of date once the money or the terms change, so one still waiting is dropped. */
const dropReminder = (q: (t: string, p: any[]) => Promise<any>, ids: number[], why = 'The fee record changed before this was sent.') =>
  q(`UPDATE wa_messages SET status = 'cancelled', error = $2, done_at = NOW() WHERE enrolment_id = ANY($1) AND status = 'queued'`, [ids, why]);

export const changeEnrolment = (id: number, t: EnrolmentTerms, status: EnrolmentStatus, actor = 'system') =>
  locked(id, async (e, q) => {
    if (t.fee < e.paid) return { error: `${rupees(e.paid)} is already paid, so the fee can’t be lower than that.` };
    let writtenOff = 0;
    if (e.status !== 'left' && status === 'left') {
      const unpaid = Math.max(0, t.fee - e.paid - e.writeOffs);
      if (unpaid > 0) {
        const reason = t.note || 'Student marked left';
        await q(
          `INSERT INTO fee_adjustments (enrolment_id, kind, amount, reason, adjusted_on, created_by)
           VALUES ($1, 'write_off', $2, $3, $4, $5)`,
          [id, unpaid, reason, today(), actor],
        );
        writtenOff = unpaid;
      }
    }
    await q('UPDATE enrolments SET fee = $2, plan = $3, note = $4, status = $5 WHERE id = $1', [
      id,
      t.fee,
      JSON.stringify(t.plan),
      t.note,
      status,
    ]);
    await dropReminder(q, [id]);
    return { userid: e.userid, writtenOff };
  });

/** Records a payment once (with gap-free FY invoice_no & GST paise snapshot): sending the same key or gateway_payment_id again returns the first receipt. */
export const pay = (id: number, p: PaymentInput, by: string) =>
  locked(id, async (e, q) => {
    if (p.gateway && p.gatewayPaymentId) {
      const gwBefore = (
        await q(
          'SELECT id, enrolment_id, amount, invoice_no FROM payments WHERE gateway = $1 AND gateway_payment_id = $2',
          [p.gateway, p.gatewayPaymentId],
        )
      ).rows[0];
      if (gwBefore) {
        if (gwBefore.enrolment_id !== id) return { error: 'Reload the page and try again.' };
        return {
          userid: e.userid,
          receipt: gwBefore.id as number,
          invoiceNo: String(gwBefore.invoice_no ?? ''),
          repeated: true,
        };
      }
    }
    const before = (
      await q('SELECT id, enrolment_id, amount, invoice_no FROM payments WHERE request_key = $1', [p.key])
    ).rows[0];
    if (before) {
      if (before.enrolment_id !== id) return { error: 'Reload the page and try again.' };
      // The first try did get through; a changed amount must not look saved.
      if (before.amount !== p.amount) return { error: `${rupees(before.amount)} was already saved as receipt ${before.id}. Reload the page to see it.` };
      return {
        userid: e.userid,
        receipt: before.id as number,
        invoiceNo: String(before.invoice_no ?? ''),
        repeated: true,
      };
    }
    const remaining = Math.max(0, e.fee - e.paid - e.writeOffs);
    if (p.amount > remaining) return { error: `Only ${rupees(remaining)} is left to pay.` };

    const b = settings().billing;
    const taxMode = b.gstEnabled ? b.taxMode : 'none';
    const gstRate = b.gstEnabled ? b.gstRate : 0;
    const breakup = computeGstBreakup(p.amount, {
      gstEnabled: b.gstEnabled,
      gstRate,
      gstInclusive: b.gstInclusive,
      taxMode,
    });
    const { invoiceNo } = await allocateInvoiceNo(q, p.paidOn, 'receipt', b.invoicePrefix);

    const r = await q(
      `INSERT INTO payments (
         enrolment_id, request_key, amount, method, reference, paid_on, created_by,
         invoice_no, gst_enabled, gstin, sac_code, gst_rate, tax_mode,
         taxable_paise, cgst_paise, sgst_paise, igst_paise, gateway, gateway_payment_id
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       RETURNING id, invoice_no`,
      [
        id,
        p.key,
        p.amount,
        p.method,
        p.reference,
        p.paidOn,
        by,
        invoiceNo,
        b.gstEnabled,
        b.gstEnabled ? b.gstin : '',
        b.sacCode || '999293',
        gstRate,
        taxMode,
        breakup.taxablePaise,
        breakup.cgstPaise,
        breakup.sgstPaise,
        breakup.igstPaise,
        p.gateway ?? '',
        p.gatewayPaymentId ?? null,
      ],
    );
    await dropReminder(q, [id]);
    return {
      userid: e.userid,
      receipt: r.rows[0].id as number,
      invoiceNo: String(r.rows[0].invoice_no),
      repeated: false,
    };
  });

export async function voidPayment(id: number, reason: string, by: string): Promise<boolean> {
  const enrolment = (await query('SELECT enrolment_id FROM payments WHERE id = $1', [id])).rows[0]?.enrolment_id;
  if (!enrolment) return false;
  const r = await locked(enrolment, async (_e, q) => {
    const done = (await q('UPDATE payments SET voided_at = NOW(), voided_by = $2, void_reason = $3 WHERE id = $1 AND voided_at IS NULL', [id, by, reason])).rowCount === 1;
    if (done) await dropReminder(q, [enrolment]);
    return done;
  });
  return r === true;
}

/**
 * A deleted student's username can be given to somebody new, who must not inherit the old fees or be reminded of them.
 * The records stay, under a name no account can have.
 */
export async function closeAccount(userid: string) {
  await query('DELETE FROM notifications WHERE userid = $1', [userid]);
  return query(`UPDATE enrolments SET userid = userid || to_char(NOW(), '" (deleted "YYYY-MM-DD HH24:MI:SS")"') WHERE userid = $1`, [userid]);
}

/* ── Reminders ────────────────────────────────────────────────────────── */

// Keep in step with reminderText in frontend/src/lib/fees.ts, which shows the owner what will be sent.
const REMINDER_WORDS = ['name', 'course', 'amount', 'date'];
const DATE = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export function readReminder(raw: unknown): { text: string } | { error: string } {
  const t = typeof raw === 'string' ? raw.trim() : '';
  if (!t || t.length > 1000) return { error: 'Write a reminder of up to 1,000 characters.' };
  const wrong = [...t.matchAll(/\{([^{}]*)\}/g)].find((m) => !REMINDER_WORDS.includes(m[1]));
  if (wrong) return { error: `${wrong[0]} can’t be filled in. Use {name}, {course}, {amount} or {date}.` };
  return { text: t };
}

/** Every word in one pass, so a course called “{name}” stays as it is. */
export function reminderText(template: string, e: { student: string; course: string; overdue: number; next: Instalment | null }): string {
  const words = { name: e.student.split(' ')[0], course: e.course, amount: rupees(e.overdue), date: e.next ? DATE.format(new Date(`${e.next.due}T00:00:00Z`)) : '' };
  return template.replace(/\{(name|course|amount|date)\}/g, (_, w: keyof typeof words) => words[w]);
}

/**
 * Queue a reminder for each of these enrolments that is still overdue, can be reached, and wasn't reminded today.
 * Amounts are read now, not taken from the browser. Returns the enrolments it queued.
 */
export async function remind(ids: number[], from: { id: string; name: string }, template: string, by: string): Promise<number[]> {
  const channels = resolveChannels('fee.reminder');
  const client = await getClient();
  let dueList: any[] = [];
  let nowDay = '';
  try {
    await client.query('BEGIN');
    // Holds off payments (see locked) and a second press of Send until these are queued.
    await client.query('SELECT 1 FROM enrolments WHERE id = ANY($1) ORDER BY id FOR UPDATE', [ids]);
    const now = today();
    nowDay = now;
    const [book, contacts] = await Promise.all([feeBook(now), listContacts()]);
    const due = book.enrolments.filter((e) => {
      const c = contacts[e.userid];
      return ids.includes(e.id) && e.overdue > 0 && c?.phone && !c.opted_out && !(e.reminded && today(e.reminded) === now);
    });
    dueList = due;
    if (due.length && channels.whatsapp) {
      // One from an earlier day can still be waiting if the number was offline. They get today's instead, not both.
      await dropReminder((t, p) => client.query(t, p), due.map((e) => e.id), 'A newer reminder replaced this one.');
      const broadcast = (
        await client.query('INSERT INTO wa_broadcasts (session_id, session_name, body, created_by, fees) VALUES ($1, $2, $3, $4, TRUE) RETURNING id', [from.id, from.name, template, by])
      ).rows[0].id;
      await client.query(
        `INSERT INTO wa_messages (broadcast_id, enrolment_id, userid, name, phone, body)
         SELECT $1, * FROM unnest($2::int[], $3::text[], $4::text[], $5::text[], $6::text[])`,
        [broadcast, due.map((e) => e.id), due.map((e) => e.userid), due.map((e) => e.student), due.map((e) => contacts[e.userid].phone), due.map((e) => reminderText(template, e))],
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  if (dueList.length && channels.inApp) {
    for (const e of dueList) {
      await recordInAppNotification({
        event: 'fee.reminder',
        userid: e.userid,
        title: `Fee reminder: ${e.course}`,
        body: reminderText(template, e),
        link: '/course',
        dedupeKey: `fee.reminder:${e.id}:${nowDay}`,
      }).catch(() => {});
    }
  }
  return dueList.map((e) => e.id);
}
