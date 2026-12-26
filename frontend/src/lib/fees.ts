import type { Enrolment, Instalment, Payment, PaymentMethod } from '@/types/proxmox';

/** Printed at the top of receipts. */
const ORG_NAME = 'SkyNet Classes';

export const METHOD_LABEL: Record<PaymentMethod, string> = { cash: 'Cash', upi: 'UPI', bank: 'Bank transfer', card: 'Card', cheque: 'Cheque' };

export const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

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

/** A receipt to paste into WhatsApp or an email. The balance is as of now, not as of that payment. */
export function receiptText(e: Pick<Enrolment, 'student' | 'course' | 'fee' | 'paid' | 'balance' | 'next'>, p: Payment): string {
  return [
    ORG_NAME,
    `Receipt no. ${p.id}`,
    '',
    `Received ${rupees(p.amount)} from ${e.student}`,
    `Course: ${e.course}`,
    `Date: ${day(p.paid_on)}`,
    `Paid by: ${METHOD_LABEL[p.method]}${p.reference ? ` (${p.reference})` : ''}`,
    '',
    `Course fee: ${rupees(e.fee)}`,
    `Paid so far: ${rupees(e.paid)}`,
    `Balance: ${rupees(e.balance)}`,
    ...(e.next ? [`Next instalment: ${rupees(e.next.amount)} by ${day(e.next.due)}`] : []),
  ].join('\n');
}

/** crypto.randomUUID is missing on plain-HTTP classroom servers; getRandomValues isn't. */
export function requestKey(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}

export const REMINDER = `Hello {name}, this is a reminder from ${ORG_NAME}. {amount} of your {course} fee has been due since {date}. If you have already paid, please send us the payment details. Thank you.`;

/** What one student gets. Keep in step with reminderText in backend/src/services/fees.ts, which writes the real one. */
export function reminderText(template: string, e: Pick<Enrolment, 'student' | 'course' | 'overdue' | 'next'>): string {
  const words: Record<string, string> = { name: e.student.split(' ')[0], course: e.course, amount: rupees(e.overdue), date: e.next ? day(e.next.due) : '' };
  return template.replace(/\{(name|course|amount|date)\}/g, (_, w: string) => words[w]);
}
