import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildClientUpiUri, receiptText, reminderTemplate, reminderText, requestKey, splitFee, typedAmount } from './fees.ts';
import { encodeQrMatrix } from './qr.ts';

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

test('an old receipt shows invoice_no or #id, optional GST summary, and the balance as it stood after that payment', () => {
  const pay = (id, amount, paid_on, voided_at = null, extra = {}) => ({
    id,
    amount,
    method: 'upi',
    reference: '',
    paid_on,
    created_by: 'root@pam',
    voided_at,
    void_reason: null,
    ...extra,
  });
  const e = {
    student: 'Asha Verma',
    course: 'RHCSA',
    fee: 15000,
    plan: [{ due: '2026-01-10', amount: 5000 }, { due: '2026-02-10', amount: 5000 }, { due: '2026-03-10', amount: 5000 }],
    // Newest first, as the server sends them: a later payment, a cancelled one, and two on the same day.
    payments: [
      pay(14, 5000, '2026-02-08'),
      pay(13, 2000, '2026-01-20', '2026-01-21T10:00:00Z'),
      pay(12, 1000, '2026-01-09', null, { invoice_no: 'SKY/25-26/0012' }),
      pay(11, 4000, '2026-01-09'),
    ],
  };
  const lines = receiptText('Skynet Linux Training Institute', e, e.payments[2]).split('\n');
  assert.equal(lines[0], 'Skynet Linux Training Institute');
  assert.equal(lines[1], 'Receipt no. SKY/25-26/0012');
  assert.ok(lines.includes('Received ₹1,000 from Asha Verma'));
  assert.ok(lines.includes('Paid so far: ₹5,000'));
  assert.ok(lines.includes('Balance: ₹10,000'));
  assert.ok(lines.includes('Next instalment: ₹5,000 by 10 Feb 2026'));
  assert.ok(receiptText('', e, e.payments[0]).startsWith('Receipt no. #14'), 'no invoice_no falls back to #id');
  assert.ok(receiptText('X', e, e.payments[0]).includes('Paid so far: ₹10,000'), 'the cancelled payment never counts');

  // GST-enabled intra-state tax invoice receipt text
  const gstPay = pay(15, 11800, '2026-02-20', null, {
    invoice_no: 'SKY/25-26/0015',
    gst_enabled: true,
    gstin: '27AABCU9603R1ZM',
    sac_code: '999293',
    gst_rate: 18,
    tax_mode: 'intra',
    taxable_paise: 1000000,
    cgst_paise: 90000,
    sgst_paise: 90000,
    igst_paise: 0,
  });
  const gstText = receiptText('Skynet Institute', { ...e, payments: [gstPay, ...e.payments] }, gstPay);
  assert.ok(gstText.includes('Tax invoice no. SKY/25-26/0015'));
  assert.ok(gstText.includes('GSTIN: 27AABCU9603R1ZM · SAC: 999293'));
  assert.ok(gstText.includes('Taxable value: ₹10,000.00'));
  assert.ok(gstText.includes('CGST (9%): ₹900.00 · SGST (9%): ₹900.00'));

  // GST-enabled inter-state tax invoice receipt text
  const igstPay = pay(16, 11800, '2026-02-21', null, {
    invoice_no: 'SKY/25-26/0016',
    gst_enabled: true,
    gstin: '27AABCU9603R1ZM',
    sac_code: '999293',
    gst_rate: 18,
    tax_mode: 'inter',
    taxable_paise: 1000000,
    cgst_paise: 0,
    sgst_paise: 0,
    igst_paise: 180000,
  });
  const igstText = receiptText('Skynet Institute', { ...e, payments: [igstPay, ...e.payments] }, igstPay);
  assert.ok(igstText.includes('IGST (18%): ₹1,800.00'));
});

test('buildClientUpiUri produces valid NPCI UPI links <= 120 bytes that encode into crisp QR matrices', () => {
  const shortUri = buildClientUpiUri({
    vpa: 'skynet@icici',
    payeeName: 'Skynet Linux',
    amount: 5000,
    invoiceRef: 'RHCSA #42',
  });
  assert.equal(shortUri, 'upi://pay?pa=skynet@icici&pn=Skynet%20Linux&am=5000&cu=INR&tn=RHCSA%20%2342');
  assert.ok(new TextEncoder().encode(shortUri).length <= 120);
  assert.ok(encodeQrMatrix(shortUri).length > 0);

  // Even with a very long VPA, Unicode payee name and long note, total UTF-8 length stays <= 120 bytes
  const longUri = buildClientUpiUri({
    vpa: 'skynet.linux.training.institute.nashik.branch@okhdfcbank',
    payeeName: 'Skynet Linux Training Institute — Nashik Campus ₹',
    amount: 125000,
    invoiceRef: 'RHCSA & RHCE Bundle Instalment #1042',
  });
  const byteLen = new TextEncoder().encode(longUri).length;
  assert.ok(byteLen <= 120, `expected <= 120 bytes, got ${byteLen}: ${longUri}`);
  assert.ok(longUri.startsWith('upi://pay?pa=skynet.linux.training.institute.nashik.branch@okhdfcbank&'));
  assert.ok(longUri.includes('&am=125000&cu=INR'));
  assert.ok(encodeQrMatrix(longUri).length > 0, 'QR encoder produces a non-empty matrix');
});

test('the standard reminder is signed with the institute name', () => {
  assert.match(reminderTemplate('Skynet Linux Training Institute'), /^Hello \{name\}, this is a reminder from Skynet Linux Training Institute\. \{amount\}/);
  assert.match(reminderTemplate(''), /^Hello \{name\}, this is a reminder\. \{amount\}/);
});
