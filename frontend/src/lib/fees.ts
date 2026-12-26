import type { Enrolment, Instalment, Payment, PaymentMethod } from '@/types/proxmox';

export const METHOD_LABEL: Record<PaymentMethod, string> = { cash: 'Cash', upi: 'UPI', bank: 'Bank transfer', card: 'Card', cheque: 'Cheque' };

export const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

/** Exact paise formatted as Indian rupees with two decimal places (`₹12,711.86`). */
export const paiseRupees = (paise: number) =>
  `₹${(Math.round(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** YYYY-MM-DD as a readable day. Local midnight, so no time zone shifts it. */
export const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

/** What's typed in a money box. The point stays, so 1500.50 is refused instead of turning into 150050. */
export const typedAmount = (s: string) => s.replace(/[^\d.]/g, '').slice(0, 11);

/** `first` moved on by whole months; the 31st becomes the last day of a shorter month. */
function monthsLater(first: string, n: number): string {
  const [y, m, d] = first.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

/** Equal monthly instalments in whole rupees; what doesn't divide goes on the first. */
export function splitFee(fee: number, count: number, first: string): Instalment[] {
  const n = Math.min(count, fee);
  if (!first || n < 1) return [];
  const each = Math.floor(fee / n);
  return Array.from({ length: n }, (_, i) => ({ due: monthsLater(first, i), amount: i === 0 ? fee - each * (n - 1) : each }));
}

/** What was paid by the end of payment `p` (same day, earlier receipts count; cancelled ones don't), and what was left. */
export function standingAt(e: Pick<Enrolment, 'fee' | 'plan' | 'payments'>, p: Pick<Payment, 'id' | 'paid_on'>) {
  const paid = e.payments
    .filter((x) => !x.voided_at && (x.paid_on < p.paid_on || (x.paid_on === p.paid_on && x.id <= p.id)))
    .reduce((a, x) => a + x.amount, 0);
  const balance = e.fee - paid;
  // The first instalment not yet covered, as backend/src/services/fees.ts standing() works it out.
  let covered = paid;
  let next: Instalment | null = null;
  for (const i of balance > 0 ? e.plan : []) {
    const open = i.amount - Math.min(covered, i.amount);
    covered -= i.amount - open;
    if (open) {
      next = { due: i.due, amount: open };
      break;
    }
  }
  return { paid, balance, next };
}

/** Format the GST summary lines for a GST-enabled payment receipt. */
function gstReceiptLines(p: Payment): string[] {
  if (!p.gst_enabled) return [];
  const taxablePaise = p.taxable_paise ?? p.amount * 100;
  const cgstPaise = p.cgst_paise ?? 0;
  const sgstPaise = p.sgst_paise ?? 0;
  const igstPaise = p.igst_paise ?? 0;
  const rate = p.gst_rate ?? 0;
  const meta = [p.gstin && `GSTIN: ${p.gstin}`, `SAC: ${p.sac_code || '999293'}`].filter(Boolean).join(' · ');
  const taxLine =
    p.tax_mode === 'inter' || igstPaise > 0
      ? `IGST (${rate}%): ${paiseRupees(igstPaise)}`
      : `CGST (${rate / 2}%): ${paiseRupees(cgstPaise)} · SGST (${rate / 2}%): ${paiseRupees(sgstPaise)}`;
  return [
    meta,
    `Taxable value: ${paiseRupees(taxablePaise)}`,
    taxLine,
  ];
}

/** A receipt to paste into WhatsApp or an email, with the balance as it stood after that payment. `org` heads it. */
export function receiptText(org: string, e: Pick<Enrolment, 'student' | 'course' | 'fee' | 'plan' | 'payments'>, p: Payment): string {
  const then = standingAt(e, p);
  const refNo = p.invoice_no || `#${p.id}`;
  const titleLine = p.gst_enabled ? `Tax invoice no. ${refNo}` : `Receipt no. ${refNo}`;
  const gstLines = gstReceiptLines(p);
  return [
    ...(org ? [org] : []),
    titleLine,
    '',
    `Received ${rupees(p.amount)} from ${e.student}`,
    `Course: ${e.course}`,
    `Date: ${day(p.paid_on)}`,
    `Paid by: ${METHOD_LABEL[p.method]}${p.reference ? ` (${p.reference})` : ''}`,
    ...(gstLines.length ? ['', ...gstLines] : []),
    '',
    `Course fee: ${rupees(e.fee)}`,
    `Paid so far: ${rupees(then.paid)}`,
    `Balance: ${rupees(then.balance)}`,
    ...(then.next ? [`Next instalment: ${rupees(then.next.amount)} by ${day(then.next.due)}`] : []),
  ].join('\n');
}

/**
 * Compact NPCI UPI deep link (`upi://pay?pa=...&pn=...&am=...&cu=INR&tn=...`) kept `<= 120` UTF-8 bytes
 * so our zero-dependency QR encoder (`encodeQrMatrix`, max 134 bytes) always renders a crisp QR symbol.
 */
export function buildClientUpiUri(opts: {
  vpa: string;
  payeeName?: string;
  amount: number;
  invoiceRef?: string;
}): string {
  const cleanAscii = (s: string, maxChars: number) =>
    s
      .normalize('NFKD')
      .replace(/[^\x20-\x7E]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxChars);

  const pa = encodeURIComponent(String(opts.vpa ?? '').trim()).replace(/%40/g, '@');
  const amtNum = Math.max(0, Number(opts.amount) || 0);
  const am = Number.isInteger(amtNum) ? String(amtNum) : amtNum.toFixed(2);

  let rawPn = cleanAscii(String(opts.payeeName ?? ''), 24) || 'Institute';
  let rawTn = cleanAscii(String(opts.invoiceRef ?? ''), 24);

  const assemble = (pnStr: string, tnStr: string) => {
    const pn = encodeURIComponent(pnStr || 'Institute');
    const tn = encodeURIComponent(tnStr);
    return tn
      ? `upi://pay?pa=${pa}&pn=${pn}&am=${am}&cu=INR&tn=${tn}`
      : `upi://pay?pa=${pa}&pn=${pn}&am=${am}&cu=INR`;
  };

  let uri = assemble(rawPn, rawTn);
  while (uri.length > 120 && rawTn.length > 0) {
    rawTn = rawTn.slice(0, -1).trimEnd();
    uri = assemble(rawPn, rawTn);
  }
  while (uri.length > 120 && rawPn.length > 3) {
    rawPn = rawPn.slice(0, -1).trimEnd();
    uri = assemble(rawPn, rawTn);
  }
  return uri;
}

/** crypto.randomUUID is missing on plain-HTTP classroom servers; getRandomValues isn't. */
export function requestKey(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}

/** The standard reminder, signed with the institute's name from Settings. */
export const reminderTemplate = (org: string) =>
  `Hello {name}, this is a reminder${org ? ` from ${org}` : ''}. {amount} of your {course} fee has been due since {date}. If you have already paid, please send us the payment details. Thank you.`;

/** What one student gets. Keep in step with reminderText in backend/src/services/fees.ts, which writes the real one. */
export function reminderText(template: string, e: Pick<Enrolment, 'student' | 'course' | 'overdue' | 'next'>): string {
  const words: Record<string, string> = { name: e.student.split(' ')[0], course: e.course, amount: rupees(e.overdue), date: e.next ? day(e.next.due) : '' };
  return template.replace(/\{(name|course|amount|date)\}/g, (_, w: string) => words[w]);
}
