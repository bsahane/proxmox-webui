import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reminderText, requestKey, splitFee, typedAmount } from './fees.ts';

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
