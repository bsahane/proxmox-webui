import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { closePool, initDatabase, query } from '../database/index.js';
import { listAudit } from './audit.js';
import { changeEnrolment, closeAccount, enrol, feeBook, isDay, pay, readCourse, readPayment, readReminder, readTerms, remind, reminderText, saveCourse, standing, today, voidPayment } from './fees.js';
import { broadcastMessages, cancelBroadcast, listBroadcasts, retryBroadcast, saveContacts, saveOwnContact, sendNext } from './whatsapp.js';

const plan = [
  { due: '2026-01-10', amount: 5000 },
  { due: '2026-02-10', amount: 5000 },
  { due: '2026-03-10', amount: 5000 },
];
const e = { fee: 15000, plan, status: 'active' as const };

test('standing: payments fill instalments in order; due today is not overdue yet', () => {
  assert.deepEqual(standing(e, 0, '2026-01-10'), { paid: 0, balance: 15000, overdue: 0, next: plan[0] });
  assert.deepEqual(standing(e, 0, '2026-01-11'), { paid: 0, balance: 15000, overdue: 5000, next: plan[0] });
  assert.deepEqual(standing(e, 7000, '2026-02-11'), { paid: 7000, balance: 8000, overdue: 3000, next: { due: '2026-02-10', amount: 3000 } });
  assert.deepEqual(standing(e, 15000, '2027-01-01'), { paid: 15000, balance: 0, overdue: 0, next: null });
  assert.equal(standing({ ...e, status: 'completed' }, 5000, '2027-01-01').overdue, 10000);
  assert.deepEqual(standing({ ...e, status: 'left' }, 5000, '2027-01-01'), { paid: 5000, balance: 0, overdue: 0, next: null });
});

test('input: money is whole rupees, dates are real, instalments add up', () => {
  assert.ok(isDay('2028-02-29') && !isDay('2026-02-29') && !isDay('2026-2-1') && !isDay(20260101));
  assert.equal(today(new Date('2026-12-31T19:00:00Z')), '2027-01-01'); // already tomorrow in India
  for (const fee of [-1, 1.5, '100', NaN, 10_000_001]) assert.ok('error' in readCourse({ name: 'X', fee, instalments: 1 }), String(fee));
  assert.ok('error' in readTerms({ fee: 14999, plan }));
  assert.ok('error' in readTerms({ fee: 0, plan: [{ due: '2026-01-01', amount: 0 }] }));
  assert.deepEqual(readTerms({ fee: 0, plan: [] }), { fee: 0, plan: [], note: '' });
  const p = { key: randomUUID(), amount: 100, method: 'upi', paidOn: '2026-01-05' };
  assert.ok(!('error' in readPayment(p, '2026-01-05')));
  for (const b of [{ paidOn: '2026-01-06' }, { amount: 0 }, { amount: 1.5 }, { method: 'gold' }, { key: 'x' }]) assert.ok('error' in readPayment({ ...p, ...b }, '2026-01-05'), JSON.stringify(b));
});

const tag = `test-${randomUUID().slice(0, 8)}`;
const who = { userid: `${tag}@pve`, student: 'Test Student', batch: 'test' };
before(() => initDatabase());
after(async () => {
  await query('DELETE FROM wa_broadcasts WHERE created_by = $1', [tag]);
  await query('DELETE FROM student_contacts WHERE userid = $1', [who.userid]);
  await query('DELETE FROM payments WHERE enrolment_id IN (SELECT id FROM enrolments WHERE created_by = $1)', [tag]);
  await query('DELETE FROM enrolments WHERE created_by = $1', [tag]);
  await query('DELETE FROM courses WHERE name = $1', [tag]);
  await query('DELETE FROM audit_log WHERE actor = $1', [tag]);
  await closePool();
});

test('payments: no double entry, no overpaying even at the same moment, cancelling restores the balance', async () => {
  const course = (await saveCourse(null, { name: tag, duration: '', fee: 16000, instalments: 3, blueprintId: null, active: true }))!;
  const terms = { fee: 15000, plan, note: '' };
  const id = (await enrol(who, course, terms, tag))!;
  await assert.rejects(enrol(who, course, terms, tag), { code: '23505' });

  const p = (amount: number, key = randomUUID() as string) => ({ key, amount, method: 'cash' as const, reference: '', paidOn: '2026-01-05' });
  const key = randomUUID();
  const twice = await Promise.all([pay(id, p(5000, key), tag), pay(id, p(5000, key), tag)]);
  assert.equal((twice[0] as any).receipt, (twice[1] as any).receipt);

  assert.ok('error' in (await pay(id, p(6000, key), tag)), 'a changed amount on a used key must not look saved');
  const race = await Promise.all([pay(id, p(8000), tag), pay(id, p(8000), tag)]);
  assert.equal(race.filter((r) => 'error' in r).length, 1);

  const mine = async () => (await feeBook('2026-01-20')).enrolments.find((x: any) => x.id === id)!;
  assert.deepEqual([(await mine()).paid, (await mine()).balance, (await mine()).list_fee], [13000, 2000, 16000]);
  assert.ok('error' in (await changeEnrolment(id, { fee: 12000, plan: [{ due: '2026-01-10', amount: 12000 }], note: '' }, 'active')));

  const receipt = (twice[0] as any).receipt;
  assert.equal(await voidPayment(receipt, 'typo', tag), true);
  assert.equal(await voidPayment(receipt, 'again', tag), false);
  assert.equal((await mine()).paid, 8000);
  assert.equal((await mine()).payments.length, 2); // the cancelled one stays on record
});

test('other admins don’t see fee entries in the audit log', async () => {
  await query(`INSERT INTO audit_log (actor, action) VALUES ($1, 'fee.payment'), ($1, 'lab.assign')`, [tag]);
  assert.deepEqual((await listAudit({ limit: 10, actor: tag, fees: false })).map((r) => r.action), ['lab.assign']);
  assert.equal((await listAudit({ limit: 10, actor: tag, action: 'fee.', fees: false })).length, 0);
  assert.equal((await listAudit({ limit: 10, actor: tag, fees: true })).length, 2);
});

test('reminders: right words, once a day, owners only, and dropped when the student pays first', async () => {
  assert.ok('error' in readReminder('Pay {amout}') && 'error' in readReminder(' ') && 'text' in readReminder('Hi {name}, {amount}'));
  assert.equal(
    reminderText('{name}: {amount} for {course} since {date}', { student: 'Asha Verma', course: '{name}', overdue: 125000, next: { due: '2026-01-10', amount: 1 } }),
    'Asha: ₹1,25,000 for {name} since 10 Jan 2026',
  );

  const course = (await query('SELECT id FROM courses WHERE name = $1', [tag])).rows[0].id;
  await query(`UPDATE enrolments SET status = 'completed' WHERE userid = $1`, [who.userid]);
  const old = [{ due: '2025-01-10', amount: 15000 }];
  const id = (await enrol(who, course, { fee: 15000, plan: old, note: '' }, tag))!;
  const send = () => remind([id], { id: 'feetest-number', name: 'desk' }, 'Hi {name}, {amount}', tag);

  assert.deepEqual(await send(), []); // no number saved
  await saveContacts([{ userid: who.userid, phone: '919800000001' }], tag);
  const twice = await Promise.all([send(), send()]);
  assert.deepEqual(twice.flat(), [id]); // two presses, one message

  const b: number = (await query('SELECT id FROM wa_broadcasts WHERE created_by = $1', [tag])).rows[0].id;
  assert.equal((await broadcastMessages(b, true))[0].body, 'Hi Test, ₹15,000');
  assert.deepEqual(await broadcastMessages(b), []);
  assert.ok((await listBroadcasts(true)).some((x) => x.id === b) && !(await listBroadcasts(false)).some((x) => x.id === b));
  assert.equal(await cancelBroadcast(b), 0); // not an owner

  await pay(id, { key: randomUUID(), amount: 15000, method: 'cash', reference: '', paidOn: '2026-01-05' }, tag);
  assert.equal((await broadcastMessages(b, true))[0].status, 'cancelled');
  assert.deepEqual(await send(), []); // nothing owed

  await query(`UPDATE wa_messages SET status = 'failed' WHERE broadcast_id = $1`, [b]);
  assert.equal(await retryBroadcast(b), 0); // the old amount must never go out again
  await voidPayment((await query('SELECT id FROM payments WHERE enrolment_id = $1', [id])).rows[0].id, 'typo', tag);
  assert.deepEqual(await send(), [id]); // a failed one doesn't use up the day

  // Still waiting from yesterday: today's replaces it, and the text goes out exactly as written.
  await query(`UPDATE wa_messages SET queued_at = NOW() - INTERVAL '20 hours', body = 'yesterday' WHERE enrolment_id = $1 AND status = 'queued'`, [id]);
  await query(`UPDATE wa_messages SET queued_at = queued_at - INTERVAL '5 hours' WHERE enrolment_id = $1 AND status = 'queued'`, [id]);
  assert.deepEqual(await send(), [id]);
  await query(`UPDATE wa_messages SET body = '{name} stays' WHERE enrolment_id = $1 AND status = 'queued'`, [id]);
  const out: string[] = [];
  await sendNext(async (_from, to, text) => (to === '919800000001' && out.push(text), { kind: 'sent' }));
  assert.deepEqual(out, ['{name} stays']);

  // Cancelling a payment changes what is owed, so the waiting text is wrong.
  await query('DELETE FROM wa_messages WHERE enrolment_id = $1', [id]);
  const part = (await pay(id, { key: randomUUID(), amount: 1000, method: 'cash', reference: '', paidOn: '2026-01-05' }, tag)) as { receipt: number };
  assert.deepEqual(await send(), [id]);
  await voidPayment(part.receipt, 'typo', tag);
  assert.equal((await query(`SELECT 1 FROM wa_messages WHERE enrolment_id = $1 AND status = 'queued'`, [id])).rowCount, 0);

  await saveOwnContact(who.userid, null);
  assert.deepEqual(await send(), []); // stopped WhatsApp messages
});

test('a new student with a deleted student’s username starts with no fees', async () => {
  const course = (await query('SELECT id FROM courses WHERE name = $1', [tag])).rows[0].id;
  const before = (await feeBook()).enrolments.filter((x: any) => x.userid === who.userid);
  assert.ok(before.length > 0);
  await closeAccount(who.userid);
  const book = (await feeBook()).enrolments;
  assert.equal(book.filter((x: any) => x.userid === who.userid).length, 0);
  assert.deepEqual(book.filter((x: any) => x.userid.startsWith(`${who.userid} (deleted `)).map((x: any) => [x.id, x.balance]), before.map((x: any) => [x.id, x.balance]));
  assert.ok(await enrol(who, course, { fee: 15000, plan, note: '' }, tag)); // same course, still free to join
});
