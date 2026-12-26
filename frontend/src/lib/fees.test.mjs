import assert from 'node:assert/strict';
import { test } from 'node:test';
import { receiptText, reminderTemplate, reminderText, requestKey, splitFee, typedAmount } from './fees.ts';

test('instalments add up to the fee and stay inside short months', () => {
  assert.deepEqual(splitFee(10000, 3, '2026-12-31'), [
    { due: '2026-12-31', amount: 3334 },
    { due: '2027-01-31', amount: 3333 },
    { due: '2027-02-28', amount: 3333 },
  ]);
  assert.deepEqual(splitFee(0, 3, '2026-12-31'), []);
  assert.equal(splitFee(2, 5, '2026-12-31').length, 2); // never a ₹0 instalment
});

test('paise are never read as more rupees', () => {
  assert.equal(typedAmount('₹1,500.50'), '1500.50'); // the form and the server both refuse it
  assert.equal(typedAmount('15,000'), '15000');
});

test('request keys are UUIDs', () => {
  assert.match(requestKey(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('the previewed reminder matches what the server writes', () => {
  // Same case as backend/src/services/fees.test.ts.
  assert.equal(
    reminderText('{name}: {amount} for {course} since {date}', { student: 'Asha Verma', course: '{name}', overdue: 125000, next: { due: '2026-01-10', amount: 1 } }),
    'Asha: ₹1,25,000 for {name} since 10 Jan 2026',
  );
});

test('an old receipt shows the balance as it stood after that payment, not today', () => {
  const pay = (id, amount, paid_on, voided_at = null) => ({ id, amount, method: 'upi', reference: '', paid_on, created_by: 'root@pam', voided_at, void_reason: null });
  const e = {
    student: 'Asha Verma',
    course: 'RHCSA',
    fee: 15000,
    plan: [{ due: '2026-01-10', amount: 5000 }, { due: '2026-02-10', amount: 5000 }, { due: '2026-03-10', amount: 5000 }],
    // Newest first, as the server sends them: a later payment, a cancelled one, and two on the same day.
    payments: [pay(14, 5000, '2026-02-08'), pay(13, 2000, '2026-01-20', '2026-01-21T10:00:00Z'), pay(12, 1000, '2026-01-09'), pay(11, 4000, '2026-01-09')],
  };
  const lines = receiptText('Skynet Linux Training Institute', e, e.payments[2]).split('\n');
  assert.equal(lines[0], 'Skynet Linux Training Institute');
  assert.ok(lines.includes('Received ₹1,000 from Asha Verma'));
  assert.ok(lines.includes('Paid so far: ₹5,000'));
  assert.ok(lines.includes('Balance: ₹10,000'));
  assert.ok(lines.includes('Next instalment: ₹5,000 by 10 Feb 2026'));
  assert.ok(receiptText('', e, e.payments[0]).startsWith('Receipt no. 14'), 'no name set: no heading line');
  assert.ok(receiptText('X', e, e.payments[0]).includes('Paid so far: ₹10,000'), 'the cancelled payment never counts');
});

test('the standard reminder is signed with the institute name', () => {
  assert.match(reminderTemplate('Skynet Linux Training Institute'), /^Hello \{name\}, this is a reminder from Skynet Linux Training Institute\. \{amount\}/);
  assert.match(reminderTemplate(''), /^Hello \{name\}, this is a reminder\. \{amount\}/);
});
