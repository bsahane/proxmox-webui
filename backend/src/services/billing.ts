import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { getClient, query } from '../database/index.js';
import { decryptSecret, encryptSecret } from '../utils/crypto.js';
import { logger } from '../utils/logger.js';
import { attendanceSummary, type Mark } from './academy.js';
import { METHODS, isDay, pay, readTerms, standing, today, type EnrolmentStatus, type Instalment, type Method } from './fees.js';
import { notify, recordInAppNotification, type NotifyDeps } from './notify.js';
import {
  DEFAULT_BILLING,
  settings,
  type BillingSettings,
  type BillingTaxMode,
  type CertificateGates,
  type Settings,
} from './settings.js';
import { normalizePhone } from './whatsapp.js';

/**
 * Phase 4 Money & Operations:
 *   - Indian Financial-Year numbering (`SKY/26-27/0001`, `SKY/CN/26-27/0001`) & GST paise breakup
 *   - Billing & Certificate-gate settings validation and secret-redacted views
 *   - Coupons, refunds (credit notes), write-offs & scholarships
 *   - Razorpay Payment Links + HMAC-verified webhook auto-receipts
 *   - Direct static UPI QR + student 12-char UTR claim + 1-click staff verification
 *   - Financial reports (12-mo trend, per-course infra margin, forecast, ageing, unit economics), CSV & Tally Prime XML
 *   - 9 PM IST Daily Owner WhatsApp Digest
 */

export const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const SAC_CODE_RE = /^[0-9]{4,8}$/;
export const INVOICE_PREFIX_RE = /^[A-Z0-9][A-Z0-9-]{0,11}$/;
export const UPI_VPA_RE = /^[A-Za-z0-9._-]{2,64}@[A-Za-z0-9.-]{2,64}$/;
export const UTR_RE = /^[A-Z0-9]{12}$/;
export const COUPON_CODE_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;

const MAX_AMOUNT = 10_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const trimStr = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isWholeRupees = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= MAX_AMOUNT;
const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

const addDaysIso = (yyyyMmDd: string, days: number): string => {
  const d = new Date(`${yyyyMmDd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return yyyyMmDd;
  return new Date(d.getTime() + days * DAY_MS).toISOString().slice(0, 10);
};

const addMonthsIso = (yyyyMmDd: string, months: number): string => {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const targetMonthIndex = y * 12 + (m - 1) + months;
  const ny = Math.floor(targetMonthIndex / 12);
  const nm = (targetMonthIndex % 12) + 1;
  const maxDay = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const nd = Math.min(d, maxDay);
  return `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}-${String(nd).padStart(2, '0')}`;
};

export function buildEqualPlan(fee: number, instalments: number, startDay: string): Instalment[] {
  if (fee <= 0) return [];
  const count = Math.max(1, Math.min(24, Math.trunc(instalments)));
  const base = Math.floor(fee / count);
  const rem = fee - base * count;
  const out: Instalment[] = [];
  for (let i = 0; i < count; i++) {
    const amt = i === 0 ? base + rem : base;
    if (amt > 0) {
      out.push({ due: i === 0 ? startDay : addMonthsIso(startDay, i), amount: amt });
    }
  }
  return out;
}

/** Deterministic v4-shaped UUID from an external idempotency seed (`razorpay:pay_...` or `order:42`). */
export function deterministicUuid(seed: string): string {
  const hex = createHash('sha256').update(seed, 'utf8').digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/* ── 1. Pure helpers (FY numbering, GST split, UPI URI, HMAC, CSV & Tally XML) ─ */

/**
 * Indian Financial Year string (`YY-YY`) for a `YYYY-MM-DD` date:
 *   - `'2026-12-26'` -> `'26-27'`
 *   - `'2027-03-31'` -> `'26-27'`
 *   - `'2027-04-01'` -> `'27-28'`
 */
// ponytail: Indian Apr–Mar financial year; make FY start month configurable if a non-Indian branch opens.
export function indianFy(dateStr: string): string {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(dateStr ?? '').trim());
  if (!m) throw new Error(`Invalid date "${dateStr}" for Indian Financial Year.`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) throw new Error(`Invalid month in "${dateStr}".`);
  const startYear = month >= 4 ? year : year - 1;
  const endYear = startYear + 1;
  const yy = (y: number) => String(((y % 100) + 100) % 100).padStart(2, '0');
  return `${yy(startYear)}-${yy(endYear)}`;
}

/** Format a gap-free receipt/invoice (`SKY/26-27/0001`) or refund credit note (`SKY/CN/26-27/0001`). */
export function formatInvoiceNo(
  prefix: string,
  fy: string,
  seq: number,
  kind: 'receipt' | 'credit_note' = 'receipt',
): string {
  const cleanPrefix =
    String(prefix ?? '')
      .trim()
      .toUpperCase()
      .replace(/^\/+|\/+$/g, '') || 'SKY';
  const seqStr = String(Math.max(1, Math.trunc(seq))).padStart(4, '0');
  return kind === 'credit_note'
    ? `${cleanPrefix}/CN/${fy}/${seqStr}`
    : `${cleanPrefix}/${fy}/${seqStr}`;
}

export interface GstBreakupConfig {
  gstEnabled: boolean;
  gstRate: number;
  gstInclusive: boolean;
  taxMode: 'none' | 'intra' | 'inter';
}

export interface GstBreakup {
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
}

/**
 * Exact paise-conserving GST split:
 * - When `gstInclusive` is true, `taxablePaise + cgstPaise + sgstPaise + igstPaise === amountRupees * 100`.
 * - In `'intra'` mode, `cgstPaise === sgstPaise` always (GSTR-1 compliant) and `taxablePaise` absorbs any odd paisa.
 */
export function computeGstBreakup(amountRupees: number, cfg: GstBreakupConfig): GstBreakup {
  const basePaise = Math.round(Number(amountRupees) * 100);
  if (!cfg.gstEnabled || cfg.taxMode === 'none' || !(cfg.gstRate > 0) || basePaise <= 0) {
    return {
      taxablePaise: basePaise,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      totalPaise: basePaise,
    };
  }

  const rate = Number(cfg.gstRate);
  if (cfg.gstInclusive) {
    const totalPaise = basePaise;
    if (cfg.taxMode === 'intra') {
      const halfTax = Math.round((totalPaise * (rate / 2)) / (100 + rate));
      const cgstPaise = halfTax;
      const sgstPaise = halfTax;
      const taxablePaise = totalPaise - cgstPaise - sgstPaise;
      return { taxablePaise, cgstPaise, sgstPaise, igstPaise: 0, totalPaise };
    }
    const taxablePaise = Math.round((totalPaise * 100) / (100 + rate));
    const igstPaise = totalPaise - taxablePaise;
    return { taxablePaise, cgstPaise: 0, sgstPaise: 0, igstPaise, totalPaise };
  }

  const taxablePaise = basePaise;
  if (cfg.taxMode === 'intra') {
    const halfTax = Math.round((taxablePaise * (rate / 2)) / 100);
    const cgstPaise = halfTax;
    const sgstPaise = halfTax;
    return {
      taxablePaise,
      cgstPaise,
      sgstPaise,
      igstPaise: 0,
      totalPaise: taxablePaise + cgstPaise + sgstPaise,
    };
  }
  const igstPaise = Math.round((taxablePaise * rate) / 100);
  return {
    taxablePaise,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise,
    totalPaise: taxablePaise + igstPaise,
  };
}

/** Standard NPCI UPI deep link (`upi://pay?pa=...&pn=...&am=...&cu=INR&tn=...`). */
export function buildUpiUri(opts: {
  vpa: string;
  payeeName: string;
  amount: number;
  note?: string;
}): string {
  const pa = encodeURIComponent(String(opts.vpa ?? '').trim()).replace(/%40/g, '@');
  const pn = encodeURIComponent(String(opts.payeeName ?? '').trim() || 'Institute');
  const amtNum = Number(opts.amount);
  const am = Number.isInteger(amtNum) ? String(amtNum) : amtNum.toFixed(2);
  const tn = encodeURIComponent(String(opts.note ?? '').trim().slice(0, 80));
  return `upi://pay?pa=${pa}&pn=${pn}&am=${am}&cu=INR&tn=${tn}`;
}

/** Constant-time HMAC-SHA256 verification of Razorpay webhook payloads against `X-Razorpay-Signature`. */
export function verifyRazorpayWebhookSignature(
  rawBody: Buffer,
  signature: string,
  secret: string,
): boolean {
  if (!Buffer.isBuffer(rawBody) || !rawBody.length || !signature || !secret) return false;
  const expectedHex = createHmac('sha256', secret).update(rawBody).digest('hex');
  const providedHex = String(signature).trim().toLowerCase();
  const a = Buffer.from(expectedHex, 'utf8');
  const b = Buffer.from(providedHex, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Escape a single CSV cell against both RFC-4180 delimiters and spreadsheet formula injection (`=`, `+`, `-`, `@`). */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n']/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export interface PaymentCsvRow {
  date: string;
  voucherType: 'Receipt' | 'Credit Note';
  invoiceNo: string;
  enrolmentId: number;
  userid: string;
  student: string;
  course: string;
  batch: string;
  method: string;
  reference: string;
  gateway?: string;
  gatewayPaymentId?: string;
  grossInr: number;
  taxableInr: string;
  cgstInr: string;
  sgstInr: string;
  igstInr: string;
  gstRate: number;
  gstin?: string;
  sacCode?: string;
  status: string;
  createdBy: string;
}

const CSV_HEADERS = [
  'Date',
  'VoucherType',
  'InvoiceOrNoteNo',
  'EnrolmentId',
  'StudentId',
  'StudentName',
  'Course',
  'Batch',
  'Method',
  'Reference',
  'Gateway',
  'GatewayPaymentId',
  'GrossAmountInr',
  'TaxableInr',
  'CgstInr',
  'SgstInr',
  'IgstInr',
  'GstRatePct',
  'Gstin',
  'SacCode',
  'Status',
  'CreatedBy',
] as const;

/** UTF-8 BOM CSV builder with formula-injection protection on every string cell. */
export function buildPaymentsCsv(rows: PaymentCsvRow[]): string {
  const lines: string[] = [CSV_HEADERS.join(',')];
  for (const r of rows) {
    lines.push(
      [
        escapeCsvCell(r.date),
        escapeCsvCell(r.voucherType),
        escapeCsvCell(r.invoiceNo),
        escapeCsvCell(r.enrolmentId),
        escapeCsvCell(r.userid),
        escapeCsvCell(r.student),
        escapeCsvCell(r.course),
        escapeCsvCell(r.batch),
        escapeCsvCell(r.method),
        escapeCsvCell(r.reference),
        escapeCsvCell(r.gateway ?? ''),
        escapeCsvCell(r.gatewayPaymentId ?? ''),
        escapeCsvCell(r.grossInr),
        escapeCsvCell(r.taxableInr),
        escapeCsvCell(r.cgstInr),
        escapeCsvCell(r.sgstInr),
        escapeCsvCell(r.igstInr),
        escapeCsvCell(r.gstRate),
        escapeCsvCell(r.gstin ?? ''),
        escapeCsvCell(r.sacCode ?? ''),
        escapeCsvCell(r.status),
        escapeCsvCell(r.createdBy),
      ].join(','),
    );
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export interface TallyVoucherInput {
  date: string; // YYYY-MM-DD
  voucherType: 'Receipt' | 'Credit Note';
  voucherNumber: string;
  partyName: string;
  course: string;
  method: string;
  reference?: string;
  totalPaise: number;
  taxablePaise: number;
  cgstPaise?: number;
  sgstPaise?: number;
  igstPaise?: number;
  narration?: string;
}

const escapeXml = (s: string): string =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const paiseToDecimal = (paise: number): string => (Math.round(paise) / 100).toFixed(2);

/** Build Tally Prime XML import envelope (`<ENVELOPE>`) with paise-balanced Receipt & Credit Note vouchers. */
export function buildTallyXml(vouchers: TallyVoucherInput[]): string {
  const messages = vouchers
    .map((v) => {
      const tallyDate = v.date.replace(/-/g, '');
      const bankOrCashLedger = v.method === 'cash' ? 'Cash' : 'Bank / UPI';
      const narration =
        v.narration ??
        [
          `${v.voucherType} ${v.voucherNumber}`,
          v.partyName,
          v.course,
          v.method ? `via ${v.method.toUpperCase()}` : '',
          v.reference ? `Ref ${v.reference}` : '',
        ]
          .filter(Boolean)
          .join(' - ');

      const entries: { ledger: string; debit: boolean; paise: number }[] = [];
      if (v.voucherType === 'Receipt') {
        entries.push({ ledger: bankOrCashLedger, debit: true, paise: v.totalPaise });
        entries.push({ ledger: 'Course Fees', debit: false, paise: v.taxablePaise });
        if ((v.cgstPaise ?? 0) > 0) entries.push({ ledger: 'Output CGST', debit: false, paise: v.cgstPaise! });
        if ((v.sgstPaise ?? 0) > 0) entries.push({ ledger: 'Output SGST', debit: false, paise: v.sgstPaise! });
        if ((v.igstPaise ?? 0) > 0) entries.push({ ledger: 'Output IGST', debit: false, paise: v.igstPaise! });
      } else {
        entries.push({ ledger: 'Course Fee Refunds', debit: true, paise: v.totalPaise });
        entries.push({ ledger: bankOrCashLedger, debit: false, paise: v.totalPaise });
      }

      const ledgerXml = entries
        .map((e) => {
          const signedAmount = e.debit ? `-${paiseToDecimal(e.paise)}` : paiseToDecimal(e.paise);
          return [
            '            <ALLLEDGERENTRIES.LIST>',
            `              <LEDGERNAME>${escapeXml(e.ledger)}</LEDGERNAME>`,
            `              <ISDEEMEDPOSITIVE>${e.debit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>`,
            `              <AMOUNT>${signedAmount}</AMOUNT>`,
            '            </ALLLEDGERENTRIES.LIST>',
          ].join('\n');
        })
        .join('\n');

      return [
        '          <TALLYMESSAGE xmlns:UDF="TallyUDF">',
        `            <VOUCHER VCHTYPE="${escapeXml(v.voucherType)}" ACTION="Create">`,
        `              <DATE>${escapeXml(tallyDate)}</DATE>`,
        `              <VOUCHERTYPENAME>${escapeXml(v.voucherType)}</VOUCHERTYPENAME>`,
        `              <VOUCHERNUMBER>${escapeXml(v.voucherNumber)}</VOUCHERNUMBER>`,
        `              <PARTYLEDGERNAME>${escapeXml(v.partyName)}</PARTYLEDGERNAME>`,
        `              <NARRATION>${escapeXml(narration)}</NARRATION>`,
        ledgerXml,
        '            </VOUCHER>',
        '          </TALLYMESSAGE>',
      ].join('\n');
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ENVELOPE>',
    '  <HEADER>',
    '    <TALLYREQUEST>Import Data</TALLYREQUEST>',
    '  </HEADER>',
    '  <BODY>',
    '    <IMPORTDATA>',
    '      <REQUESTDESC>',
    '        <REPORTNAME>Vouchers</REPORTNAME>',
    '      </REQUESTDESC>',
    '      <REQUESTDATA>',
    messages,
    '      </REQUESTDATA>',
    '    </IMPORTDATA>',
    '  </BODY>',
    '</ENVELOPE>\n',
  ].join('\n');
}

export function computeCouponDiscount(
  listFee: number,
  coupon: { kind: 'flat' | 'percent'; value: number },
): { discount: number; finalFee: number } {
  const safeList = Math.max(0, Math.trunc(listFee));
  const rawDiscount =
    coupon.kind === 'percent'
      ? Math.round((safeList * coupon.value) / 100)
      : Math.trunc(coupon.value);
  const discount = Math.min(safeList, Math.max(0, rawDiscount));
  return { discount, finalFee: safeList - discount };
}

/* ── 2. Gap-free FY invoice/credit-note counter allocation ────────────── */

export async function allocateInvoiceNo(
  q: (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>,
  dateStr: string,
  kind: 'receipt' | 'credit_note' = 'receipt',
  prefix = settings().billing.invoicePrefix,
): Promise<{ fy: string; seq: number; invoiceNo: string }> {
  const fy = indianFy(dateStr);
  const r = await q(
    `INSERT INTO invoice_counters (fy, kind, last_number)
     VALUES ($1, $2, 1)
     ON CONFLICT (fy, kind) DO UPDATE
       SET last_number = invoice_counters.last_number + 1
     RETURNING last_number`,
    [fy, kind],
  );
  const seq = Number(r.rows[0]?.last_number ?? 1);
  return { fy, seq, invoiceNo: formatInvoiceNo(prefix, fy, seq, kind) };
}

/* ── 3. Billing & Certificate Gate Settings Views + Validators ────────── */

export interface BillingSettingsView {
  invoicePrefix: string;
  gstEnabled: boolean;
  gstin: string;
  sacCode: string;
  gstRate: number;
  taxMode: BillingTaxMode;
  gstInclusive: boolean;
  upiVpa: string;
  upiPayeeName: string;
  razorpayKeyId: string;
  hasRazorpaySecret: boolean;
  hasWebhookSecret: boolean;
  razorpayEnabled: boolean;
  upiEnabled: boolean;
  ownerDigestEnabled: boolean;
  ownerDigestHourIst: number;
}

export interface UpiPayView {
  enabled: boolean;
  vpa: string;
  payeeName: string;
}

export function getBillingSettingsView(cur: Settings = settings()): BillingSettingsView {
  const b = cur.billing;
  return {
    invoicePrefix: b.invoicePrefix,
    gstEnabled: b.gstEnabled,
    gstin: b.gstin,
    sacCode: b.sacCode,
    gstRate: b.gstRate,
    taxMode: b.taxMode,
    gstInclusive: b.gstInclusive,
    upiVpa: b.upiVpa,
    upiPayeeName: b.upiPayeeName,
    razorpayKeyId: b.razorpayKeyId,
    hasRazorpaySecret: Boolean(b.razorpayKeySecretEnc),
    hasWebhookSecret: Boolean(b.razorpayWebhookSecretEnc),
    razorpayEnabled: Boolean(b.razorpayKeyId && b.razorpayKeySecretEnc),
    upiEnabled: Boolean(b.upiVpa),
    ownerDigestEnabled: b.ownerDigestEnabled,
    ownerDigestHourIst: b.ownerDigestHourIst,
  };
}

export function getUpiPayView(cur: Settings = settings()): UpiPayView {
  const vpa = cur.billing.upiVpa.trim();
  if (!vpa) return { enabled: false, vpa: '', payeeName: '' };
  return {
    enabled: true,
    vpa,
    payeeName: cur.billing.upiPayeeName.trim() || cur.institute.name.trim() || 'Skynet Institute',
  };
}

export function readBillingSettings(
  raw: unknown,
  cur: BillingSettings = settings().billing,
): BillingSettings | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'Send billing settings as an object.' };
  }
  const r = raw as Record<string, unknown>;

  const invoicePrefix =
    r.invoicePrefix !== undefined
      ? trimStr(r.invoicePrefix, 12).toUpperCase()
      : cur.invoicePrefix || DEFAULT_BILLING.invoicePrefix;
  if (!INVOICE_PREFIX_RE.test(invoicePrefix)) {
    return { error: 'Invoice prefix must be 1–12 uppercase letters, digits or hyphens (for example SKY).' };
  }

  const gstEnabled = r.gstEnabled !== undefined ? Boolean(r.gstEnabled) : cur.gstEnabled;
  const gstin = r.gstin !== undefined ? trimStr(r.gstin, 15).toUpperCase() : cur.gstin;
  if (gstin && !GSTIN_RE.test(gstin)) {
    return { error: 'Enter a valid 15-character Indian GSTIN (for example 27AABCU9603R1ZM), or leave it empty.' };
  }
  if (gstEnabled && !gstin) {
    return { error: 'Enter the institute’s 15-character GSTIN before switching on GST invoices.' };
  }

  const sacCode = r.sacCode !== undefined ? trimStr(r.sacCode, 8) : cur.sacCode || DEFAULT_BILLING.sacCode;
  if (!SAC_CODE_RE.test(sacCode)) {
    return { error: 'SAC code must be 4 to 8 digits (default 999293 for training services).' };
  }

  const gstRate = r.gstRate !== undefined ? Number(r.gstRate) : cur.gstRate;
  if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 50) {
    return { error: 'GST rate must be between 0% and 50% (typically 18%).' };
  }

  const taxMode: BillingTaxMode =
    r.taxMode !== undefined
      ? r.taxMode === 'inter'
        ? 'inter'
        : r.taxMode === 'intra'
          ? 'intra'
          : (null as unknown as BillingTaxMode)
      : cur.taxMode;
  if (!taxMode) {
    return { error: 'Tax mode must be intra (CGST + SGST) or inter (IGST).' };
  }

  const gstInclusive = r.gstInclusive !== undefined ? Boolean(r.gstInclusive) : cur.gstInclusive;

  const upiVpa = r.upiVpa !== undefined ? trimStr(r.upiVpa, 120) : cur.upiVpa;
  if (upiVpa && !UPI_VPA_RE.test(upiVpa)) {
    return { error: 'Enter a valid UPI ID / VPA (for example skynet@upi), or leave it empty.' };
  }
  const upiPayeeName = r.upiPayeeName !== undefined ? trimStr(r.upiPayeeName, 120) : cur.upiPayeeName;

  const razorpayKeyId = r.razorpayKeyId !== undefined ? trimStr(r.razorpayKeyId, 80) : cur.razorpayKeyId;
  if (razorpayKeyId && !/^rzp_(test|live)_[A-Za-z0-9]{6,64}$/.test(razorpayKeyId)) {
    return { error: 'Razorpay Key ID must start with rzp_test_ or rzp_live_.' };
  }

  let razorpayKeySecretEnc = cur.razorpayKeySecretEnc;
  if (r.clearRazorpaySecret === true) {
    razorpayKeySecretEnc = '';
  } else if (typeof r.razorpayKeySecret === 'string' && r.razorpayKeySecret.trim()) {
    const secret = r.razorpayKeySecret.trim();
    if (secret.length < 8 || secret.length > 200) {
      return { error: 'Razorpay Key Secret must be between 8 and 200 characters.' };
    }
    razorpayKeySecretEnc = encryptSecret(secret);
  }

  let razorpayWebhookSecretEnc = cur.razorpayWebhookSecretEnc;
  if (r.clearWebhookSecret === true) {
    razorpayWebhookSecretEnc = '';
  } else if (typeof r.razorpayWebhookSecret === 'string' && r.razorpayWebhookSecret.trim()) {
    const whSecret = r.razorpayWebhookSecret.trim();
    if (whSecret.length < 8 || whSecret.length > 200) {
      return { error: 'Razorpay Webhook Secret must be between 8 and 200 characters.' };
    }
    razorpayWebhookSecretEnc = encryptSecret(whSecret);
  }

  const ownerDigestEnabled =
    r.ownerDigestEnabled !== undefined ? Boolean(r.ownerDigestEnabled) : cur.ownerDigestEnabled;
  const ownerDigestHourIst =
    r.ownerDigestHourIst !== undefined ? Number(r.ownerDigestHourIst) : cur.ownerDigestHourIst;
  if (!Number.isInteger(ownerDigestHourIst) || ownerDigestHourIst < 0 || ownerDigestHourIst > 23) {
    return { error: 'Owner digest hour must be a whole hour between 0 and 23 IST (21 = 9 PM).' };
  }

  return {
    invoicePrefix,
    gstEnabled,
    gstin,
    sacCode,
    gstRate,
    taxMode,
    gstInclusive,
    upiVpa,
    upiPayeeName,
    razorpayKeyId,
    razorpayKeySecretEnc,
    razorpayWebhookSecretEnc,
    ownerDigestEnabled,
    ownerDigestHourIst,
  };
}

export function readCertificateGates(raw: unknown): CertificateGates | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'Send certificate gate rules as an object.' };
  }
  const r = raw as Record<string, unknown>;
  const requireFeesCleared = Boolean(r.requireFeesCleared);
  const minAttendancePct = r.minAttendancePct === undefined ? 0 : Number(r.minAttendancePct);
  const minExamScorePct = r.minExamScorePct === undefined ? 0 : Number(r.minExamScorePct);
  if (!Number.isInteger(minAttendancePct) || minAttendancePct < 0 || minAttendancePct > 100) {
    return { error: 'Minimum attendance percentage must be a whole number from 0 to 100.' };
  }
  if (!Number.isInteger(minExamScorePct) || minExamScorePct < 0 || minExamScorePct > 100) {
    return { error: 'Minimum exam score percentage must be a whole number from 0 to 100.' };
  }
  return { requireFeesCleared, minAttendancePct, minExamScorePct };
}

/* ── 4. Coupons CRUD & Enrolment Coupon Redemption ────────────────────── */

export interface CouponInput {
  code: string;
  kind: 'flat' | 'percent';
  value: number;
  maxUses: number;
  expiresOn: string | null;
  active: boolean;
  note: string;
}

export function readCouponInput(raw: unknown): CouponInput | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'Send coupon details as an object.' };
  }
  const r = raw as Record<string, unknown>;
  const code = trimStr(r.code, 32).toUpperCase();
  if (!COUPON_CODE_RE.test(code)) {
    return { error: 'Coupon code must be 2–32 uppercase letters, digits, hyphens or underscores (for example EARLYBIRD10).' };
  }
  const kind = r.kind === 'flat' || r.kind === 'percent' ? r.kind : null;
  if (!kind) return { error: 'Coupon kind must be flat (rupees) or percent (%).' };
  const value = Number(r.value);
  if (!Number.isInteger(value) || value <= 0) {
    return { error: 'Coupon value must be a whole number above 0.' };
  }
  if (kind === 'percent' && value > 100) {
    return { error: 'Percentage coupon cannot exceed 100%.' };
  }
  if (kind === 'flat' && value > MAX_AMOUNT) {
    return { error: 'Flat discount cannot exceed ₹1,00,00,000.' };
  }
  const maxUses = r.maxUses === undefined || r.maxUses === '' ? 0 : Number(r.maxUses);
  if (!Number.isInteger(maxUses) || maxUses < 0 || maxUses > 1_000_000) {
    return { error: 'Maximum uses must be 0 (unlimited) or a whole number up to 10,00,000.' };
  }
  const rawExp = r.expiresOn ?? r.expires_on ?? null;
  const expiresOn = rawExp === '' || rawExp === null ? null : String(rawExp);
  if (expiresOn !== null && !isDay(expiresOn)) {
    return { error: 'Choose a valid expiry date (YYYY-MM-DD), or leave it empty.' };
  }
  return {
    code,
    kind,
    value,
    maxUses,
    expiresOn,
    active: r.active !== false,
    note: trimStr(r.note, 240),
  };
}

export async function listCoupons() {
  return (
    await query(
      `SELECT id, code, kind, value, max_uses, used_count, expires_on::text AS expires_on,
              active, note, created_by, created_at
       FROM fee_coupons
       ORDER BY active DESC, id DESC`,
    )
  ).rows;
}

export async function saveCoupon(
  id: number | null,
  input: CouponInput,
  actor: string,
): Promise<number | null> {
  if (id === null) {
    const r = await query(
      `INSERT INTO fee_coupons (code, kind, value, max_uses, expires_on, active, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [input.code, input.kind, input.value, input.maxUses, input.expiresOn, input.active, input.note, actor],
    );
    return Number(r.rows[0].id);
  }
  const r = await query(
    `UPDATE fee_coupons
     SET code = $2, kind = $3, value = $4, max_uses = $5, expires_on = $6, active = $7, note = $8
     WHERE id = $1
     RETURNING id`,
    [id, input.code, input.kind, input.value, input.maxUses, input.expiresOn, input.active, input.note],
  );
  return r.rows[0] ? Number(r.rows[0].id) : null;
}

export async function deleteCoupon(id: number): Promise<string | null> {
  const r = await query('DELETE FROM fee_coupons WHERE id = $1 RETURNING code', [id]);
  return r.rows[0]?.code ? String(r.rows[0].code) : null;
}

/**
 * Lock and redeem a coupon inside an open transaction (`client.query`).
 * Validates active status, expiry date, and `max_uses`, then increments `used_count`.
 */
export async function redeemCouponInTx(
  q: (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>,
  rawCode: string,
  listFee: number,
  nowDay = today(),
): Promise<{ code: string; discount: number; finalFee: number } | { error: string }> {
  const code = String(rawCode ?? '').trim().toUpperCase();
  if (!COUPON_CODE_RE.test(code)) return { error: 'Enter a valid coupon code.' };

  const coupon = (
    await q(
      `SELECT id, code, kind, value, max_uses, used_count, expires_on::text AS expires_on, active
       FROM fee_coupons
       WHERE code = $1
       FOR UPDATE`,
      [code],
    )
  ).rows[0];

  if (!coupon || !coupon.active) {
    return { error: `Coupon “${code}” is not active or doesn’t exist.` };
  }
  if (coupon.expires_on && String(coupon.expires_on) < nowDay) {
    return { error: `Coupon “${code}” expired on ${String(coupon.expires_on)}.` };
  }
  const maxUses = Number(coupon.max_uses ?? 0);
  const usedCount = Number(coupon.used_count ?? 0);
  if (maxUses > 0 && usedCount >= maxUses) {
    return { error: `Coupon “${code}” has reached its limit of ${maxUses} use${maxUses === 1 ? '' : 's'}.` };
  }

  const { discount, finalFee } = computeCouponDiscount(listFee, {
    kind: coupon.kind as 'flat' | 'percent',
    value: Number(coupon.value),
  });
  await q('UPDATE fee_coupons SET used_count = used_count + 1 WHERE id = $1', [coupon.id]);
  return { code, discount, finalFee };
}

/**
 * Atomic enrolment creation supporting optional `couponCode` and `discountReason`.
 * If `couponCode` is passed and `rawTerms.fee` is omitted (or equals the course list fee without custom plan),
 * automatically computes the discounted fee and equal instalment schedule.
 */
export async function enrolWithCoupon(
  who: { userid: string; student: string; batch: string },
  courseId: number,
  rawBody: Record<string, unknown>,
  actor: string,
  nowDay = today(),
): Promise<{ id: number; fee: number; listFee: number; couponCode: string; discountReason: string } | { error: string; status?: number }> {
  const couponCode = trimStr(rawBody.couponCode ?? rawBody.coupon_code, 32).toUpperCase();
  const typedReason = trimStr(rawBody.discountReason ?? rawBody.discount_reason, 240);

  const client = await getClient();
  try {
    await client.query('BEGIN');
    const course = (
      await client.query('SELECT id, fee, instalments, active FROM courses WHERE id = $1 FOR UPDATE', [courseId])
    ).rows[0];
    if (!course || !course.active) {
      await client.query('ROLLBACK');
      return { error: 'That course is closed to new students.', status: 400 };
    }

    const listFee = Number(course.fee);
    let effectiveFee = rawBody.fee !== undefined && rawBody.fee !== null && rawBody.fee !== '' ? Number(rawBody.fee) : listFee;
    let couponApplied = '';

    if (couponCode) {
      const redeemed = await redeemCouponInTx((s, p) => client.query(s, p), couponCode, listFee, nowDay);
      if ('error' in redeemed) {
        await client.query('ROLLBACK');
        return { error: redeemed.error, status: 400 };
      }
      couponApplied = redeemed.code;
      if (rawBody.fee === undefined || rawBody.fee === null || rawBody.fee === '' || Number(rawBody.fee) === listFee) {
        effectiveFee = redeemed.finalFee;
      }
    }

    const hasCustomPlan = Array.isArray(rawBody.plan) && (!couponApplied || Number(rawBody.fee) === effectiveFee);
    const instCount =
      rawBody.instalments !== undefined && rawBody.instalments !== null && rawBody.instalments !== ''
        ? Number(rawBody.instalments)
        : Number(course.instalments);
    const candidatePlan = hasCustomPlan
      ? rawBody.plan
      : buildEqualPlan(effectiveFee, Number.isInteger(instCount) && instCount >= 1 ? instCount : 1, nowDay);

    const terms = readTerms({ fee: effectiveFee, plan: candidatePlan, note: rawBody.note });
    if ('error' in terms) {
      await client.query('ROLLBACK');
      return { error: terms.error, status: 400 };
    }

    const discountReason =
      typedReason || (couponApplied ? `Coupon ${couponApplied}` : '');

    const ins = await client.query(
      `INSERT INTO enrolments (userid, student, batch, course_id, list_fee, fee, plan, note, coupon_code, discount_reason, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id`,
      [
        who.userid,
        who.student,
        who.batch,
        courseId,
        listFee,
        terms.fee,
        JSON.stringify(terms.plan),
        terms.note,
        couponApplied,
        discountReason,
        actor,
      ],
    );
    await client.query('COMMIT');
    return {
      id: Number(ins.rows[0].id),
      fee: terms.fee,
      listFee,
      couponCode: couponApplied,
      discountReason,
    };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Apply a coupon retroactively to an existing active enrolment that hasn't redeemed one yet. */
export async function applyCoupon(
  enrolmentId: number,
  rawCode: string,
  _actor: string,
  rawReason?: string,
  nowDay = today(),
): Promise<{ userid: string; fee: number; discount: number; couponCode: string } | { error: string; status?: number }> {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const e = (
      await client.query(
        'SELECT id, userid, list_fee, fee, plan, status, coupon_code FROM enrolments WHERE id = $1 FOR UPDATE',
        [enrolmentId],
      )
    ).rows[0];
    if (!e) {
      await client.query('ROLLBACK');
      return { error: 'That enrolment doesn’t exist any more.', status: 404 };
    }
    if (e.status !== 'active') {
      await client.query('ROLLBACK');
      return { error: 'Coupons can only be applied to active enrolments.', status: 409 };
    }
    if (e.coupon_code) {
      await client.query('ROLLBACK');
      return { error: `Coupon “${String(e.coupon_code)}” is already applied to this enrolment.`, status: 409 };
    }

    const paid = Number(
      (
        await client.query(
          'SELECT COALESCE(SUM(amount), 0)::int AS paid FROM payments WHERE enrolment_id = $1 AND voided_at IS NULL',
          [enrolmentId],
        )
      ).rows[0].paid,
    );

    const redeemed = await redeemCouponInTx((s, p) => client.query(s, p), rawCode, Number(e.fee), nowDay);
    if ('error' in redeemed) {
      await client.query('ROLLBACK');
      return { error: redeemed.error, status: 400 };
    }
    if (redeemed.finalFee < paid) {
      await client.query('ROLLBACK');
      return {
        error: `${rupees(paid)} is already paid, so this coupon would drop the fee below what was paid.`,
        status: 409,
      };
    }

    const oldPlan = Array.isArray(e.plan) ? (e.plan as Instalment[]) : [];
    const newPlan = buildEqualPlan(redeemed.finalFee, Math.max(1, oldPlan.length), oldPlan[0]?.due ?? nowDay);
    const reason = trimStr(rawReason, 240) || `Coupon ${redeemed.code}`;

    await client.query(
      `UPDATE enrolments
       SET fee = $2, plan = $3, coupon_code = $4, discount_reason = $5
       WHERE id = $1`,
      [enrolmentId, redeemed.finalFee, JSON.stringify(newPlan), redeemed.code, reason],
    );
    await client.query(
      `UPDATE wa_messages SET status = 'cancelled', error = 'Coupon applied to enrolment.', done_at = NOW()
       WHERE enrolment_id = $1 AND status = 'queued'`,
      [enrolmentId],
    );
    await client.query('COMMIT');
    return {
      userid: String(e.userid),
      fee: redeemed.finalFee,
      discount: redeemed.discount,
      couponCode: redeemed.code,
    };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/* ── 5. Refunds (with FY Credit Note numbers) & Write-offs/Scholarships ── */

export interface RefundInput {
  amount: number;
  reason: string;
  method: Method | '';
  reference: string;
  adjustedOn: string;
}

export function readRefundInput(raw: unknown, nowDay = today()): RefundInput | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'Send refund details as an object.' };
  }
  const r = raw as Record<string, unknown>;
  if (!isWholeRupees(r.amount)) {
    return { error: 'Refund amount must be a whole number of rupees above 0.' };
  }
  const reason = trimStr(r.reason, 300);
  if (!reason) return { error: 'Say why this fee is being refunded.' };
  const rawMethod = r.method === undefined || r.method === '' ? 'upi' : r.method;
  if (!METHODS.includes(rawMethod as Method)) {
    return { error: 'Choose how the refund was sent (cash, upi, bank, card or cheque).' };
  }
  const adjustedOn = r.adjustedOn === undefined || r.adjustedOn === '' ? nowDay : String(r.adjustedOn);
  if (!isDay(adjustedOn)) return { error: 'Choose a valid refund date (YYYY-MM-DD).' };
  if (adjustedOn > nowDay) return { error: 'The refund date cannot be in the future.' };
  return {
    amount: r.amount,
    reason,
    method: rawMethod as Method,
    reference: trimStr(r.reference, 80),
    adjustedOn,
  };
}

export async function recordRefund(
  enrolmentId: number,
  input: RefundInput,
  actor: string,
): Promise<
  | { id: number; userid: string; creditNoteNo: string; amount: number; netPaidAfter: number }
  | { error: string; status?: number }
> {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const e = (
      await client.query('SELECT id, userid FROM enrolments WHERE id = $1 FOR UPDATE', [enrolmentId])
    ).rows[0];
    if (!e) {
      await client.query('ROLLBACK');
      return { error: 'That enrolment doesn’t exist any more.', status: 404 };
    }

    const paid = Number(
      (
        await client.query(
          'SELECT COALESCE(SUM(amount), 0)::int AS paid FROM payments WHERE enrolment_id = $1 AND voided_at IS NULL',
          [enrolmentId],
        )
      ).rows[0].paid,
    );
    const refunded = Number(
      (
        await client.query(
          `SELECT COALESCE(SUM(amount), 0)::int AS refunded
           FROM fee_adjustments
           WHERE enrolment_id = $1 AND kind = 'refund'`,
          [enrolmentId],
        )
      ).rows[0].refunded,
    );
    const netPaid = Math.max(0, paid - refunded);
    if (input.amount > netPaid) {
      await client.query('ROLLBACK');
      return {
        error: `Only ${rupees(netPaid)} in net payments is available to refund on this enrolment.`,
        status: 409,
      };
    }

    const { invoiceNo: creditNoteNo } = await allocateInvoiceNo(
      (s, p) => client.query(s, p),
      input.adjustedOn,
      'credit_note',
      settings().billing.invoicePrefix,
    );

    const ins = await client.query(
      `INSERT INTO fee_adjustments (
         enrolment_id, kind, amount, reason, credit_note_no, method, reference, adjusted_on, created_by
       )
       VALUES ($1, 'refund', $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        enrolmentId,
        input.amount,
        input.reason,
        creditNoteNo,
        input.method,
        input.reference,
        input.adjustedOn,
        actor,
      ],
    );
    await client.query('COMMIT');
    return {
      id: Number(ins.rows[0].id),
      userid: String(e.userid),
      creditNoteNo,
      amount: input.amount,
      netPaidAfter: netPaid - input.amount,
    };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export interface WriteOffInput {
  kind: 'write_off' | 'scholarship';
  amount: number;
  reason: string;
  adjustedOn: string;
}

export function readWriteOffInput(raw: unknown, nowDay = today()): WriteOffInput | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'Send adjustment details as an object.' };
  }
  const r = raw as Record<string, unknown>;
  const kind = r.kind === 'scholarship' ? 'scholarship' : 'write_off';
  if (!isWholeRupees(r.amount)) {
    return { error: 'Amount must be a whole number of rupees above 0.' };
  }
  const reason = trimStr(r.reason, 300);
  if (!reason) return { error: 'Give a reason for this write-off or scholarship.' };
  const adjustedOn = r.adjustedOn === undefined || r.adjustedOn === '' ? nowDay : String(r.adjustedOn);
  if (!isDay(adjustedOn) || adjustedOn > nowDay) {
    return { error: 'Choose a valid adjustment date (not in the future).' };
  }
  return { kind, amount: r.amount, reason, adjustedOn };
}

export async function recordWriteOff(
  enrolmentId: number,
  input: WriteOffInput,
  actor: string,
): Promise<{ id: number; userid: string; kind: string; amount: number; balanceAfter: number } | { error: string; status?: number }> {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const e = (
      await client.query('SELECT id, userid, fee FROM enrolments WHERE id = $1 FOR UPDATE', [enrolmentId])
    ).rows[0];
    if (!e) {
      await client.query('ROLLBACK');
      return { error: 'That enrolment doesn’t exist any more.', status: 404 };
    }
    const paid = Number(
      (
        await client.query(
          'SELECT COALESCE(SUM(amount), 0)::int AS paid FROM payments WHERE enrolment_id = $1 AND voided_at IS NULL',
          [enrolmentId],
        )
      ).rows[0].paid,
    );
    const prevWriteOffs = Number(
      (
        await client.query(
          `SELECT COALESCE(SUM(amount), 0)::int AS w
           FROM fee_adjustments
           WHERE enrolment_id = $1 AND kind IN ('write_off', 'scholarship')`,
          [enrolmentId],
        )
      ).rows[0].w,
    );
    const unpaid = Math.max(0, Number(e.fee) - paid - prevWriteOffs);
    if (input.amount > unpaid) {
      await client.query('ROLLBACK');
      return { error: `Only ${rupees(unpaid)} is unpaid on this enrolment.`, status: 409 };
    }
    const ins = await client.query(
      `INSERT INTO fee_adjustments (enrolment_id, kind, amount, reason, adjusted_on, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [enrolmentId, input.kind, input.amount, input.reason, input.adjustedOn, actor],
    );
    await client.query(
      `UPDATE wa_messages SET status = 'cancelled', error = 'Fee balance adjusted.', done_at = NOW()
       WHERE enrolment_id = $1 AND status = 'queued'`,
      [enrolmentId],
    );
    await client.query('COMMIT');
    return {
      id: Number(ins.rows[0].id),
      userid: String(e.userid),
      kind: input.kind,
      amount: input.amount,
      balanceAfter: unpaid - input.amount,
    };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/* ── 6. Online Payments: Razorpay Payment Links, Webhook & Direct UPI QR ─ */

async function loadEnrolmentStanding(enrolmentId: number, nowDay = today()) {
  const row = (
    await query(
      `SELECT e.id, e.userid, e.student, e.batch, e.fee, e.plan, e.status, c.name AS course
       FROM enrolments e
       JOIN courses c ON c.id = e.course_id
       WHERE e.id = $1`,
      [enrolmentId],
    )
  ).rows[0];
  if (!row) return null;
  const [paidRes, woRes] = await Promise.all([
    query('SELECT COALESCE(SUM(amount), 0)::int AS paid FROM payments WHERE enrolment_id = $1 AND voided_at IS NULL', [
      enrolmentId,
    ]),
    query(
      `SELECT COALESCE(SUM(amount), 0)::int AS wo
       FROM fee_adjustments
       WHERE enrolment_id = $1 AND kind IN ('write_off', 'scholarship')`,
      [enrolmentId],
    ),
  ]);
  const paid = Number(paidRes.rows[0].paid);
  const writeOffs = Number(woRes.rows[0].wo);
  const st = standing(
    { fee: Number(row.fee), plan: (row.plan as Instalment[]) ?? [], status: row.status as EnrolmentStatus },
    paid,
    nowDay,
    writeOffs,
  );
  return {
    id: Number(row.id),
    userid: String(row.userid),
    student: String(row.student),
    batch: String(row.batch),
    course: String(row.course),
    fee: Number(row.fee),
    status: row.status as EnrolmentStatus,
    paid,
    writeOffs,
    balance: st.balance,
    next: st.next,
  };
}

export async function createRazorpayPaymentLink(
  enrolmentId: number,
  opts: {
    amount?: unknown;
    actor: string;
    expectUserid?: string;
    fetchFn?: typeof fetch;
  },
): Promise<{ orderId: number; shortUrl: string; amount: number; razorpayLinkId: string } | { error: string; status: number }> {
  const enrol = await loadEnrolmentStanding(enrolmentId);
  if (!enrol) return { error: 'That enrolment wasn’t found.', status: 404 };
  if (opts.expectUserid && enrol.userid !== opts.expectUserid) {
    return { error: 'You can only create a payment link for your own enrolment.', status: 403 };
  }
  if (enrol.status === 'left' || enrol.balance <= 0) {
    return { error: 'All fees on this enrolment are already cleared.', status: 409 };
  }

  let amount = enrol.next?.amount ?? enrol.balance;
  if (opts.amount !== undefined && opts.amount !== null && opts.amount !== '') {
    const reqAmt = Number(opts.amount);
    if (!isWholeRupees(reqAmt)) {
      return { error: 'Payment amount must be a whole number of rupees above 0.', status: 400 };
    }
    if (reqAmt > enrol.balance) {
      return { error: `Only ${rupees(enrol.balance)} is left to pay on this enrolment.`, status: 409 };
    }
    amount = reqAmt;
  }

  const b = settings().billing;
  const keyId = b.razorpayKeyId.trim();
  const keySecret = decryptSecret(b.razorpayKeySecretEnc);
  if (!keyId || !keySecret) {
    return {
      error: 'Razorpay online payments aren’t configured yet. Ask the institute owner to add Razorpay credentials.',
      status: 409,
    };
  }

  const personRow = (
    await query(
      `SELECT p.email, COALESCE(NULLIF(sc.phone, ''), p.phone) AS phone
       FROM people p
       LEFT JOIN student_contacts sc ON sc.userid = p.userid
       WHERE p.userid = $1`,
      [enrol.userid],
    )
  ).rows[0];

  const referenceId = `enrol-${enrolmentId}-${Date.now()}-${randomBytes(3).toString('hex')}`.slice(0, 40);
  const instName = settings().institute.name.trim() || 'Skynet Linux Training Institute';
  const customer: Record<string, string> = { name: enrol.student.slice(0, 80) || 'Student' };
  if (personRow?.phone) customer.contact = `+${String(personRow.phone).replace(/^\+/, '')}`;
  if (personRow?.email) customer.email = String(personRow.email);

  const authHeader = `Basic ${Buffer.from(`${keyId}:${keySecret}`, 'utf8').toString('base64')}`;
  const doFetch = opts.fetchFn ?? fetch;

  let resp: globalThis.Response;
  try {
    resp = await doFetch('https://api.razorpay.com/v1/payment_links', {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amount * 100,
        currency: 'INR',
        accept_partial: false,
        reference_id: referenceId,
        description: `${enrol.course} fee — ${instName}`.slice(0, 200),
        customer,
        notify: { sms: false, email: Boolean(customer.email) },
        reminder_enable: false,
        notes: {
          enrolment_id: String(enrolmentId),
          userid: enrol.userid,
          course: enrol.course.slice(0, 80),
        },
      }),
    });
  } catch (e) {
    logger.error(`Razorpay payment_links network error for enrolment ${enrolmentId}: ${(e as Error).message}`);
    return { error: 'Couldn’t reach Razorpay right now. Please try again or pay via UPI QR.', status: 502 };
  }

  let data: Record<string, unknown> = {};
  try {
    data = (await resp.json()) as Record<string, unknown>;
  } catch {
    data = {};
  }

  if (!resp.ok || !data.id || !data.short_url) {
    const errObj = data.error as { description?: string } | undefined;
    const desc = errObj?.description || `HTTP ${resp.status}`;
    logger.warn(`Razorpay rejected payment_links request for enrolment ${enrolmentId}: ${desc}`);
    return { error: `Razorpay couldn’t create the payment link: ${desc}`, status: 502 };
  }

  const razorpayLinkId = String(data.id);
  const shortUrl = String(data.short_url);

  const ins = await query(
    `INSERT INTO payment_orders (
       enrolment_id, provider, amount, status, razorpay_link_id, short_url, note, created_by
     )
     VALUES ($1, 'razorpay', $2, 'pending', $3, $4, $5, $6)
     RETURNING id`,
    [enrolmentId, amount, razorpayLinkId, shortUrl, referenceId, opts.actor],
  );

  return {
    orderId: Number(ins.rows[0].id),
    shortUrl,
    amount,
    razorpayLinkId,
  };
}

function mapRazorpayMethod(rawMethod: unknown): Method {
  const m = String(rawMethod ?? '').toLowerCase();
  if (m === 'card') return 'card';
  if (m === 'netbanking' || m === 'bank_transfer' || m === 'emandate' || m === 'nach') return 'bank';
  if (m === 'upi' || m === 'wallet') return 'upi';
  return 'upi';
}

async function notifyStudentFeeReceipt(
  info: { userid: string; student: string; course: string; amount: number; invoiceNo: string; receiptId: number },
  deps?: NotifyDeps,
): Promise<void> {
  const instName = settings().institute.name.trim() || 'Skynet Institute';
  const title = `Fee receipt ${info.invoiceNo}: ${rupees(info.amount)}`;
  const body = `We received ${rupees(info.amount)} towards ${info.course} at ${instName}. Receipt / Invoice No: ${info.invoiceNo}.`;
  await notify(
    {
      event: 'fee.reminder',
      broadcastKind: 'fee.receipt',
      userid: info.userid,
      name: info.student,
      senderNumberId: settings().institute.enquiryNumberId || undefined,
      title,
      body,
      whatsappBody: `${title}\n${body}`,
      link: '/course',
      dedupeKey: `fee.receipt:${info.receiptId}`,
    },
    deps,
  ).catch((e) => logger.warn(`Fee receipt notification for ${info.invoiceNo} failed: ${(e as Error).message}`));
}

interface RazorpayWebhookEntity {
  id?: string;
  amount?: number;
  amount_paid?: number;
  method?: string;
  created_at?: number;
  acquirer_data?: { rrn?: string; upi_transaction_id?: string };
  notes?: Record<string, string | undefined>;
}

interface RazorpayWebhookPayload {
  event?: string;
  payload?: {
    payment?: { entity?: RazorpayWebhookEntity };
    payment_link?: { entity?: RazorpayWebhookEntity };
  };
}

export async function handleRazorpayWebhook(
  rawBody: Buffer | undefined,
  signature: string,
  parsedBody: unknown,
  deps?: NotifyDeps,
  opts?: { onAudit?: (actor: string, action: string, target: string | null, detail: object) => Promise<void> },
): Promise<
  | { status: 200; body: { ok: true; ignored?: boolean; receipt?: number; invoiceNo?: string; repeated?: boolean } }
  | { status: 400 | 401 | 409 | 503; body: { message: string } }
> {
  const secret = decryptSecret(settings().billing.razorpayWebhookSecretEnc);
  if (!secret) {
    return { status: 503, body: { message: 'Razorpay webhook secret is not configured.' } };
  }
  if (!rawBody || !verifyRazorpayWebhookSignature(rawBody, signature, secret)) {
    return { status: 401, body: { message: 'Invalid Razorpay webhook signature.' } };
  }

  const body = (parsedBody && typeof parsedBody === 'object' ? parsedBody : {}) as RazorpayWebhookPayload;
  const event = String(body.event ?? '');

  if (event === 'payment_link.cancelled' || event === 'payment_link.expired') {
    const plinkId = String(body.payload?.payment_link?.entity?.id ?? '').trim();
    if (plinkId) {
      const nextStatus = event === 'payment_link.expired' ? 'expired' : 'cancelled';
      await query(
        `UPDATE payment_orders
         SET status = $2, updated_at = NOW()
         WHERE razorpay_link_id = $1 AND status = 'pending'`,
        [plinkId, nextStatus],
      );
    }
    return { status: 200, body: { ok: true, ignored: true } };
  }

  if (event !== 'payment_link.paid' && event !== 'payment.captured') {
    return { status: 200, body: { ok: true, ignored: true } };
  }

  const payEntity = body.payload?.payment?.entity ?? {};
  const plinkEntity = body.payload?.payment_link?.entity ?? {};

  const gatewayPaymentId = String(payEntity.id ?? plinkEntity.id ?? '').trim();
  const razorpayLinkId = String(plinkEntity.id ?? payEntity.notes?.payment_link_id ?? '').trim() || null;

  let enrolmentId = Number(plinkEntity.notes?.enrolment_id ?? payEntity.notes?.enrolment_id ?? 0);
  let matchedOrderId: number | null = null;

  if (razorpayLinkId) {
    const ord = (
      await query('SELECT id, enrolment_id FROM payment_orders WHERE razorpay_link_id = $1', [razorpayLinkId])
    ).rows[0];
    if (ord) {
      matchedOrderId = Number(ord.id);
      if (!enrolmentId) enrolmentId = Number(ord.enrolment_id);
    }
  }

  if (!Number.isInteger(enrolmentId) || enrolmentId < 1 || !gatewayPaymentId) {
    return { status: 200, body: { ok: true, ignored: true } };
  }

  const amountPaise = Number(payEntity.amount ?? plinkEntity.amount_paid ?? plinkEntity.amount ?? 0);
  const amountRupees = Math.round(amountPaise / 100);
  if (!isWholeRupees(amountRupees)) {
    return { status: 400, body: { message: 'Invalid payment amount in webhook payload.' } };
  }

  const method = mapRazorpayMethod(payEntity.method);
  const rrn = String(
    payEntity.acquirer_data?.rrn ??
      payEntity.acquirer_data?.upi_transaction_id ??
      gatewayPaymentId,
  )
    .trim()
    .slice(0, 80);

  const paidOn =
    typeof payEntity.created_at === 'number' && payEntity.created_at > 0
      ? today(new Date(payEntity.created_at * 1000))
      : today();
  const clampedPaidOn = paidOn > today() ? today() : paidOn;

  const payOut = await pay(
    enrolmentId,
    {
      key: deterministicUuid(`razorpay:${gatewayPaymentId}`),
      amount: amountRupees,
      method,
      reference: rrn || gatewayPaymentId.slice(0, 80),
      paidOn: clampedPaidOn,
      gateway: 'razorpay',
      gatewayPaymentId,
    },
    'razorpay:webhook',
  );

  if ('error' in payOut && payOut.error !== undefined) {
    logger.warn(`Razorpay webhook payment ${gatewayPaymentId} for enrolment ${enrolmentId} could not be recorded: ${payOut.error}`);
    return { status: 409, body: { message: payOut.error } };
  }

  if (matchedOrderId !== null) {
    await query(
      `UPDATE payment_orders
       SET status = 'paid', payment_id = $2, utr_reference = COALESCE(NULLIF($3, ''), utr_reference), updated_at = NOW()
       WHERE id = $1`,
      [matchedOrderId, payOut.receipt, rrn],
    );
  } else if (razorpayLinkId) {
    await query(
      `UPDATE payment_orders
       SET status = 'paid', payment_id = $2, utr_reference = COALESCE(NULLIF($3, ''), utr_reference), updated_at = NOW()
       WHERE razorpay_link_id = $1`,
      [razorpayLinkId, payOut.receipt, rrn],
    );
  }

  if (!payOut.repeated) {
    if (opts?.onAudit) {
      await opts.onAudit('razorpay:webhook', 'fee.payment.webhook', payOut.userid, {
        enrolment: enrolmentId,
        receipt: payOut.receipt,
        invoiceNo: payOut.invoiceNo,
        amount: amountRupees,
        method,
        gatewayPaymentId,
      });
    }
    const meta = (
      await query(
        'SELECT e.student, c.name AS course FROM enrolments e JOIN courses c ON c.id = e.course_id WHERE e.id = $1',
        [enrolmentId],
      )
    ).rows[0];
    if (meta) {
      await notifyStudentFeeReceipt(
        {
          userid: payOut.userid,
          student: String(meta.student),
          course: String(meta.course),
          amount: amountRupees,
          invoiceNo: payOut.invoiceNo,
          receiptId: payOut.receipt,
        },
        deps,
      );
    }
  }

  return {
    status: 200,
    body: {
      ok: true,
      receipt: payOut.receipt,
      invoiceNo: payOut.invoiceNo,
      repeated: payOut.repeated,
    },
  };
}

/* ── Direct UPI QR + Student UTR submission & 1-click Staff Approve/Reject ─ */

export async function submitUpiClaim(
  enrolmentId: number,
  userid: string,
  studentName: string,
  raw: unknown,
  deps?: NotifyDeps,
): Promise<{ orderId: number; status: 'submitted'; amount: number; utr: string } | { error: string; status: number }> {
  const upi = getUpiPayView();
  if (!upi.enabled) {
    return { error: 'Direct UPI QR payments aren’t enabled right now.', status: 409 };
  }

  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const amount = Number(r.amount);
  if (!isWholeRupees(amount)) {
    return { error: 'Enter the exact whole-rupee amount you paid via UPI.', status: 400 };
  }
  const utr = trimStr(r.utr, 20).replace(/\s+/g, '').toUpperCase();
  if (!UTR_RE.test(utr)) {
    return {
      error: 'Enter the 12-character UPI UTR / transaction reference number from your payment app.',
      status: 400,
    };
  }
  const note = trimStr(r.note, 200);

  const enrol = await loadEnrolmentStanding(enrolmentId);
  if (!enrol) return { error: 'That enrolment wasn’t found.', status: 404 };
  if (enrol.userid !== userid) {
    return { error: 'You can only submit a UPI payment claim for your own enrolment.', status: 403 };
  }
  if (enrol.status === 'left' || enrol.balance <= 0) {
    return { error: 'All fees on this enrolment are already cleared.', status: 409 };
  }
  if (amount > enrol.balance) {
    return { error: `Only ${rupees(enrol.balance)} is left to pay on this enrolment.`, status: 409 };
  }

  const dupPayment = await query(
    'SELECT 1 FROM payments WHERE voided_at IS NULL AND UPPER(reference) = $1 LIMIT 1',
    [utr],
  );
  if (dupPayment.rowCount) {
    return { error: 'This UTR reference has already been recorded as a payment.', status: 409 };
  }

  const dupOrder = await query(
    `SELECT 1 FROM payment_orders
     WHERE provider = 'upi_qr' AND UPPER(utr_reference) = $1 AND status IN ('pending', 'submitted', 'paid')
     LIMIT 1`,
    [utr],
  );
  if (dupOrder.rowCount) {
    return { error: 'This UTR reference has already been submitted for verification.', status: 409 };
  }

  let orderId: number;
  try {
    const ins = await query(
      `INSERT INTO payment_orders (
         enrolment_id, provider, amount, status, utr_reference, note, created_by
       )
       VALUES ($1, 'upi_qr', $2, 'submitted', $3, $4, $5)
       RETURNING id`,
      [enrolmentId, amount, utr, note, userid],
    );
    orderId = Number(ins.rows[0].id);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') {
      return { error: 'This UTR reference has already been submitted for verification.', status: 409 };
    }
    throw e;
  }

  // Alert owners & accountants in-app and alert configured staff WhatsApp numbers
  const staffActors = new Set<string>(settings().owners);
  const staffRows = await query(
    `SELECT username FROM staff_users WHERE enabled = TRUE AND roles && ARRAY['owner', 'accountant']::text[]`,
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  for (const s of staffRows.rows) staffActors.add(`staff:${String(s.username)}`);

  const alertTitle = `UPI payment claim: ${rupees(amount)} from ${studentName}`;
  const alertBody = `${studentName} submitted UTR ${utr} for ${rupees(amount)} (${enrol.course}). Verify and approve in Admin → Fees.`;
  for (const staffId of staffActors) {
    await recordInAppNotification({
      event: 'fee.reminder',
      userid: staffId,
      title: alertTitle,
      body: alertBody,
      link: '/admin/fees',
      dedupeKey: `fee.upi_claim:${orderId}:${staffId}`,
    }).catch(() => {});
  }

  for (const phone of settings().institute.staffPhones) {
    await notify(
      {
        event: 'enquiry.staff_alert',
        broadcastKind: 'fee.upi_claim',
        phone,
        name: 'Staff',
        senderNumberId: settings().institute.enquiryNumberId || undefined,
        title: alertTitle,
        body: alertBody,
        whatsappBody: `${alertTitle}\n${alertBody}`,
        dedupeKey: `fee.upi_claim:${orderId}:${phone}`,
      },
      deps,
    ).catch(() => {});
  }

  return { orderId, status: 'submitted', amount, utr };
}

export async function listPaymentOrders(opts?: { status?: string; limit?: number }) {
  const status = opts?.status ? String(opts.status).trim() : null;
  const limit = Math.min(500, Math.max(1, Math.trunc(opts?.limit ?? 200)));
  return (
    await query(
      `SELECT o.id, o.enrolment_id, e.userid, e.student, e.batch, c.name AS course,
              o.provider, o.amount, o.status, o.razorpay_link_id, o.short_url,
              o.utr_reference, o.note, o.payment_id, p.invoice_no,
              o.created_by, o.created_at, o.updated_at
       FROM payment_orders o
       JOIN enrolments e ON e.id = o.enrolment_id
       JOIN courses c ON c.id = e.course_id
       LEFT JOIN payments p ON p.id = o.payment_id
       WHERE ($1::text IS NULL OR o.status = $1)
       ORDER BY (o.status = 'submitted') DESC, o.created_at DESC, o.id DESC
       LIMIT $2`,
      [status, limit],
    )
  ).rows;
}

export async function approvePaymentOrder(
  orderId: number,
  actor: string,
  rawNote?: unknown,
  deps?: NotifyDeps,
): Promise<
  | { orderId: number; enrolmentId: number; userid: string; amount: number; utr: string; receipt: number; invoiceNo: string }
  | { error: string; status: number }
> {
  const order = (
    await query(
      `SELECT o.id, o.enrolment_id, o.provider, o.amount, o.status, o.utr_reference,
              e.userid, e.student, c.name AS course
       FROM payment_orders o
       JOIN enrolments e ON e.id = o.enrolment_id
       JOIN courses c ON c.id = e.course_id
       WHERE o.id = $1`,
      [orderId],
    )
  ).rows[0];
  if (!order) return { error: 'That payment order wasn’t found.', status: 404 };
  if (order.status === 'paid') {
    return { error: 'That payment claim was already approved.', status: 409 };
  }
  if (order.status !== 'submitted' && order.status !== 'pending') {
    return { error: 'Only a pending or submitted payment claim can be approved.', status: 409 };
  }

  const utr = String(order.utr_reference ?? '').trim();
  const note = trimStr(rawNote, 240);
  const payOut = await pay(
    Number(order.enrolment_id),
    {
      key: deterministicUuid(`order:${orderId}`),
      amount: Number(order.amount),
      method: 'upi',
      reference: utr || `ORDER-${orderId}`,
      paidOn: today(),
      gateway: String(order.provider),
      gatewayPaymentId: utr || `order_${orderId}`,
    },
    actor,
  );
  if ('error' in payOut && payOut.error !== undefined) {
    return { error: payOut.error, status: 409 };
  }

  const upd = await query(
    `UPDATE payment_orders
     SET status = 'paid',
         payment_id = $2,
         note = CASE WHEN $3 <> '' THEN $3 ELSE note END,
         updated_at = NOW()
     WHERE id = $1 AND status IN ('submitted', 'pending')
     RETURNING id`,
    [orderId, payOut.receipt, note],
  );
  if (!upd.rowCount && !payOut.repeated) {
    return { error: 'That payment claim was already processed.', status: 409 };
  }

  await notifyStudentFeeReceipt(
    {
      userid: String(order.userid),
      student: String(order.student),
      course: String(order.course),
      amount: Number(order.amount),
      invoiceNo: payOut.invoiceNo,
      receiptId: payOut.receipt,
    },
    deps,
  );

  return {
    orderId,
    enrolmentId: Number(order.enrolment_id),
    userid: String(order.userid),
    amount: Number(order.amount),
    utr,
    receipt: payOut.receipt,
    invoiceNo: payOut.invoiceNo,
  };
}

export async function rejectPaymentOrder(
  orderId: number,
  rawNote: unknown,
): Promise<{ orderId: number; enrolmentId: number; userid: string; amount: number; utr: string; note: string } | { error: string; status: number }> {
  const note = trimStr(rawNote, 300);
  if (!note) return { error: 'Say why this payment claim is being rejected.', status: 400 };

  const existing = (
    await query(
      `SELECT o.id, o.enrolment_id, o.amount, o.status, o.utr_reference, e.userid, c.name AS course
       FROM payment_orders o
       JOIN enrolments e ON e.id = o.enrolment_id
       JOIN courses c ON c.id = e.course_id
       WHERE o.id = $1`,
      [orderId],
    )
  ).rows[0];
  if (!existing) return { error: 'That payment order wasn’t found.', status: 404 };
  if (existing.status !== 'submitted' && existing.status !== 'pending') {
    return { error: 'Only a pending or submitted payment claim can be rejected.', status: 409 };
  }

  const r = await query(
    `UPDATE payment_orders
     SET status = 'cancelled', note = $2, updated_at = NOW()
     WHERE id = $1 AND status IN ('submitted', 'pending')
     RETURNING id`,
    [orderId, note],
  );
  if (!r.rowCount) return { error: 'That payment claim was already processed.', status: 409 };

  await recordInAppNotification({
    event: 'fee.reminder',
    userid: String(existing.userid),
    title: `UPI claim not verified (${rupees(Number(existing.amount))})`,
    body: `Your UPI UTR claim ${String(existing.utr_reference || '')} for ${String(existing.course)} could not be verified: ${note}`,
    link: '/course',
    dedupeKey: `fee.upi_reject:${orderId}`,
  }).catch(() => {});

  return {
    orderId,
    enrolmentId: Number(existing.enrolment_id),
    userid: String(existing.userid),
    amount: Number(existing.amount),
    utr: String(existing.utr_reference ?? ''),
    note,
  };
}

/* ── 7. Configurable Certificate Issuance Gates (A3) ─────────────────── */

export interface CertificateEligibility {
  eligible: boolean;
  unpaidBalance: number;
  attendancePct: number | null;
  bestExamPct: number | null;
  blockers: string[];
}

export async function checkCertificateEligibility(
  userid: string,
  gates: CertificateGates = settings().certificateGates,
): Promise<CertificateEligibility> {
  const [enrolRes, attRes, examAttemptsRes, examBookingsRes] = await Promise.all([
    query(
      `SELECT e.id, e.fee, e.status,
              COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.enrolment_id = e.id AND p.voided_at IS NULL), 0)::int AS paid,
              COALESCE((SELECT SUM(a.amount) FROM fee_adjustments a WHERE a.enrolment_id = e.id AND a.kind IN ('write_off', 'scholarship')), 0)::int AS write_offs
       FROM enrolments e
       WHERE e.userid = $1 AND e.status <> 'left'`,
      [userid],
    ),
    query(
      `SELECT a.status
       FROM attendance a
       JOIN class_sessions s ON s.id = a.session_id
       WHERE a.userid = $1 AND NOT s.cancelled`,
      [userid],
    ),
    query(
      `SELECT grade
       FROM exam_attempts
       WHERE userid = $1 AND grade_state = 'done' AND grade IS NOT NULL`,
      [userid],
    ),
    query(
      `SELECT score
       FROM exam_bookings
       WHERE userid = $1 AND status <> 'cancelled' AND score IS NOT NULL`,
      [userid],
    ),
  ]);

  let unpaidBalance = 0;
  for (const e of enrolRes.rows) {
    unpaidBalance += Math.max(0, Number(e.fee) - Number(e.paid) - Number(e.write_offs));
  }

  const attendancePct = attendanceSummary(attRes.rows as { status: Mark }[]).percent;

  let bestExamPct: number | null = null;
  for (const row of examAttemptsRes.rows) {
    const g = row.grade as { score?: unknown; maxScore?: unknown } | null;
    const score = Number(g?.score);
    const maxScore = Number(g?.maxScore);
    if (Number.isFinite(score) && Number.isFinite(maxScore) && maxScore > 0) {
      const pct = Math.round((score / maxScore) * 100);
      bestExamPct = bestExamPct === null ? pct : Math.max(bestExamPct, pct);
    }
  }
  for (const row of examBookingsRes.rows) {
    const score = Number(row.score);
    if (Number.isFinite(score) && score >= 0) {
      const pct = Math.round((score / 300) * 100);
      bestExamPct = bestExamPct === null ? pct : Math.max(bestExamPct, pct);
    }
  }

  const blockers: string[] = [];
  if (gates.requireFeesCleared && unpaidBalance > 0) {
    blockers.push(`Unpaid fee balance of ${rupees(unpaidBalance)} must be cleared.`);
  }
  if (gates.minAttendancePct > 0) {
    if (attendancePct === null) {
      blockers.push(`Attendance has not been recorded yet (minimum ${gates.minAttendancePct}% required).`);
    } else if (attendancePct < gates.minAttendancePct) {
      blockers.push(`Attendance is ${attendancePct}%, below the required ${gates.minAttendancePct}%.`);
    }
  }
  if (gates.minExamScorePct > 0) {
    if (bestExamPct === null) {
      blockers.push(`No graded exam score on record yet (minimum ${gates.minExamScorePct}% required).`);
    } else if (bestExamPct < gates.minExamScorePct) {
      blockers.push(`Best exam score is ${bestExamPct}%, below the required ${gates.minExamScorePct}%.`);
    }
  }

  return {
    eligible: blockers.length === 0,
    unpaidBalance,
    attendancePct,
    bestExamPct,
    blockers,
  };
}

/* ── 8. Financial Reports, Unit Economics, CSV & Tally Prime XML ──────── */

export function readReportRange(
  rawQuery: Record<string, unknown>,
  nowDay = today(),
): { from: string; to: string } | { error: string } {
  const rawTo = rawQuery.to ? String(rawQuery.to).trim() : nowDay;
  if (!isDay(rawTo)) return { error: 'Choose a valid end date (YYYY-MM-DD).' };

  const defaultFrom = `${addMonthsIso(`${rawTo.slice(0, 7)}-01`, -11).slice(0, 7)}-01`;
  const rawFrom = rawQuery.from ? String(rawQuery.from).trim() : defaultFrom;
  if (!isDay(rawFrom)) return { error: 'Choose a valid start date (YYYY-MM-DD).' };
  if (rawFrom > rawTo) return { error: 'The start date cannot be after the end date.' };
  return { from: rawFrom, to: rawTo };
}

function last12MonthsEnding(yyyyMmDd: string): string[] {
  const anchor = `${yyyyMmDd.slice(0, 7)}-01`;
  const months: string[] = [];
  for (let i = 11; i >= 0; i--) {
    months.push(addMonthsIso(anchor, -i).slice(0, 7));
  }
  return months;
}

export async function getFinancialReports(range: { from: string; to: string }, nowDay = today()) {
  const months = last12MonthsEnding(range.to);
  const trendStart = `${months[0]}-01`;

  const [
    coursesRes,
    enrolRes,
    allPaidRes,
    rangePaymentsRes,
    trendPaymentsRes,
    allAdjRes,
    trendAdjRes,
    nodesRes,
    labUsage30dRes,
    courseLabUsageRes,
  ] = await Promise.all([
    query('SELECT id, name, blueprint_id FROM courses ORDER BY active DESC, name ASC'),
    query(
      `SELECT id, userid, course_id, fee, plan, status, created_at::date::text AS created_on
       FROM enrolments`,
    ),
    query(
      `SELECT enrolment_id, COALESCE(SUM(amount), 0)::int AS paid
       FROM payments
       WHERE voided_at IS NULL
       GROUP BY enrolment_id`,
    ),
    query(
      `SELECT p.id, p.enrolment_id, e.course_id, p.amount, p.method, p.paid_on::text AS paid_on
       FROM payments p
       JOIN enrolments e ON e.id = p.enrolment_id
       WHERE p.voided_at IS NULL AND p.paid_on >= $1::date AND p.paid_on <= $2::date`,
      [range.from, range.to],
    ),
    query(
      `SELECT to_char(paid_on, 'YYYY-MM') AS month, COALESCE(SUM(amount), 0)::int AS gross
       FROM payments
       WHERE voided_at IS NULL AND paid_on >= $1::date AND paid_on <= $2::date
       GROUP BY 1`,
      [trendStart, range.to],
    ),
    query(
      `SELECT a.enrolment_id, e.course_id, a.kind, a.amount, a.adjusted_on::text AS adjusted_on
       FROM fee_adjustments a
       JOIN enrolments e ON e.id = a.enrolment_id`,
    ),
    query(
      `SELECT to_char(adjusted_on, 'YYYY-MM') AS month,
              COALESCE(SUM(amount) FILTER (WHERE kind = 'refund'), 0)::int AS refunded,
              COALESCE(SUM(amount) FILTER (WHERE kind IN ('write_off', 'scholarship')), 0)::int AS write_offs
       FROM fee_adjustments
       WHERE adjusted_on >= $1::date AND adjusted_on <= $2::date
       GROUP BY 1`,
      [trendStart, range.to],
    ),
    query(
      `SELECT monthly_cost_inr, watts, kwh_rate_inr, sched_state
       FROM proxmox_nodes`,
    ),
    query(
      `SELECT COALESCE(SUM(used_seconds), 0)::bigint AS sec
       FROM point_daily_usage
       WHERE day > ($1::date - 30) AND day <= $1::date`,
      [range.to],
    ),
    query(
      `SELECT COALESCE(c_bp.id, e_latest.course_id) AS course_id,
              COALESCE(SUM(pdu.used_seconds), 0)::bigint AS sec
       FROM point_daily_usage pdu
       LEFT JOIN labs l ON l.pool = pdu.pool
       LEFT JOIN courses c_bp ON c_bp.blueprint_id = l.blueprint_id
       LEFT JOIN LATERAL (
         SELECT e.course_id
         FROM enrolments e
         WHERE e.userid = pdu.userid
         ORDER BY (e.status = 'active') DESC, e.id DESC
         LIMIT 1
       ) e_latest ON c_bp.id IS NULL
       WHERE pdu.day >= $1::date AND pdu.day <= $2::date
       GROUP BY 1`,
      [range.from, range.to],
    ),
  ]);

  // 1. Unit Economics (node fixed cost + 30d power estimate / 30d lab hours)
  let monthlyNodeFixedInr = 0;
  let monthlyPowerEstFloat = 0;
  for (const n of nodesRes.rows) {
    monthlyNodeFixedInr += Number(n.monthly_cost_inr ?? 0);
    if (n.sched_state !== 'maintenance') {
      const watts = Number(n.watts ?? 0);
      const rate = Number(n.kwh_rate_inr ?? 8.5);
      monthlyPowerEstFloat += (watts / 1000) * 24 * 30 * rate;
    }
  }
  const monthlyPowerEstInr = Math.round(monthlyPowerEstFloat);
  const totalMonthlyInfraInr = monthlyNodeFixedInr + monthlyPowerEstInr;
  const monthlyLabHours = Math.round((Number(labUsage30dRes.rows[0]?.sec ?? 0) / 3600) * 100) / 100;
  const costPerLabHourInr =
    monthlyLabHours > 0 ? Math.round((totalMonthlyInfraInr / monthlyLabHours) * 100) / 100 : 0;

  // 2. 12-Month Trend
  const grossByMonth = new Map<string, number>(
    trendPaymentsRes.rows.map((r) => [String(r.month), Number(r.gross)]),
  );
  const adjByMonth = new Map<string, { refunded: number; writeOffs: number }>(
    trendAdjRes.rows.map((r) => [
      String(r.month),
      { refunded: Number(r.refunded), writeOffs: Number(r.write_offs) },
    ]),
  );
  const monthlyTrend = months.map((m) => {
    const grossCollected = grossByMonth.get(m) ?? 0;
    const adj = adjByMonth.get(m) ?? { refunded: 0, writeOffs: 0 };
    return {
      month: m,
      grossCollected,
      refunded: adj.refunded,
      netCollected: grossCollected - adj.refunded,
      writeOffs: adj.writeOffs,
    };
  });

  // 3. Standing, Forecast (next 30 / 60 / 90 days) & Overdue Ageing (1-30 / 31-60 / 61+ days)
  const paidByEnrol = new Map<number, number>(
    allPaidRes.rows.map((r) => [Number(r.enrolment_id), Number(r.paid)]),
  );
  const woByEnrol = new Map<number, number>();
  for (const a of allAdjRes.rows) {
    if (a.kind === 'write_off' || a.kind === 'scholarship') {
      const eid = Number(a.enrolment_id);
      woByEnrol.set(eid, (woByEnrol.get(eid) ?? 0) + Number(a.amount));
    }
  }

  const refDay = nowDay;
  const refMs = new Date(`${refDay}T00:00:00Z`).getTime();
  const day30 = addDaysIso(refDay, 30);
  const day60 = addDaysIso(refDay, 60);
  const day90 = addDaysIso(refDay, 90);

  let next30 = 0;
  let next60 = 0;
  let next90 = 0;

  let b1Amount = 0;
  let b2Amount = 0;
  let b3Amount = 0;
  const b1Students = new Set<string>();
  const b2Students = new Set<string>();
  const b3Students = new Set<string>();

  const overdueByCourse = new Map<number, number>();

  for (const e of enrolRes.rows) {
    const eid = Number(e.id);
    const cid = Number(e.course_id);
    const status = e.status as EnrolmentStatus;
    if (status === 'left') continue;

    const paid = paidByEnrol.get(eid) ?? 0;
    const wo = woByEnrol.get(eid) ?? 0;
    const settled = paid + wo;
    const balance = Math.max(0, Number(e.fee) - settled);
    if (balance <= 0) continue;

    let covered = settled;
    const plan = Array.isArray(e.plan) ? (e.plan as Instalment[]) : [];
    for (const inst of plan) {
      const open = inst.amount - Math.min(covered, inst.amount);
      covered -= inst.amount - open;
      if (open <= 0) continue;

      if (inst.due < refDay) {
        overdueByCourse.set(cid, (overdueByCourse.get(cid) ?? 0) + open);
        const daysOver = Math.max(
          1,
          Math.round((refMs - new Date(`${inst.due}T00:00:00Z`).getTime()) / DAY_MS),
        );
        if (daysOver <= 30) {
          b1Amount += open;
          b1Students.add(String(e.userid));
        } else if (daysOver <= 60) {
          b2Amount += open;
          b2Students.add(String(e.userid));
        } else {
          b3Amount += open;
          b3Students.add(String(e.userid));
        }
      } else if (status === 'active') {
        if (inst.due <= day30) next30 += open;
        if (inst.due <= day60) next60 += open;
        if (inst.due <= day90) next90 += open;
      }
    }
  }

  // 4. By Method (within [from, to])
  const methodAgg = new Map<string, { count: number; amount: number }>();
  const collectedByCourse = new Map<number, number>();
  for (const p of rangePaymentsRes.rows) {
    const m = String(p.method);
    const cur = methodAgg.get(m) ?? { count: 0, amount: 0 };
    cur.count += 1;
    cur.amount += Number(p.amount);
    methodAgg.set(m, cur);

    const cid = Number(p.course_id);
    collectedByCourse.set(cid, (collectedByCourse.get(cid) ?? 0) + Number(p.amount));
  }
  const byMethod = [...methodAgg.entries()]
    .map(([method, v]) => ({ method, count: v.count, amount: v.amount }))
    .sort((a, b) => b.amount - a.amount);

  // 5. By Course (within [from, to])
  const refundedByCourse = new Map<number, number>();
  const writeOffsByCourse = new Map<number, number>();
  for (const a of allAdjRes.rows) {
    const d = String(a.adjusted_on);
    if (d < range.from || d > range.to) continue;
    const cid = Number(a.course_id);
    if (a.kind === 'refund') {
      refundedByCourse.set(cid, (refundedByCourse.get(cid) ?? 0) + Number(a.amount));
    } else {
      writeOffsByCourse.set(cid, (writeOffsByCourse.get(cid) ?? 0) + Number(a.amount));
    }
  }

  const labSecByCourse = new Map<number, number>();
  for (const r of courseLabUsageRes.rows) {
    if (r.course_id !== null && r.course_id !== undefined) {
      labSecByCourse.set(Number(r.course_id), Number(r.sec));
    }
  }

  const byCourse = coursesRes.rows.map((c) => {
    const cid = Number(c.id);
    const courseEnrols = enrolRes.rows.filter(
      (e) => Number(e.course_id) === cid && String(e.created_on) <= range.to,
    );
    const agreed = courseEnrols.reduce((acc, e) => acc + Number(e.fee), 0);
    const collected = collectedByCourse.get(cid) ?? 0;
    const refunded = refundedByCourse.get(cid) ?? 0;
    const writeOffs = writeOffsByCourse.get(cid) ?? 0;
    const overdue = overdueByCourse.get(cid) ?? 0;
    const labHours = Math.round(((labSecByCourse.get(cid) ?? 0) / 3600) * 100) / 100;
    const estInfraCost = Math.round(labHours * costPerLabHourInr);
    const estNetMargin = collected - refunded - estInfraCost;

    return {
      courseId: cid,
      course: String(c.name),
      enrolments: courseEnrols.length,
      agreed,
      collected,
      overdue,
      refunded,
      writeOffs,
      labHours,
      estInfraCost,
      estNetMargin,
    };
  });

  return {
    range,
    monthlyTrend,
    byCourse,
    byMethod,
    forecast: { next30, next60, next90 },
    ageing: {
      bucket_1_30: { amount: b1Amount, students: b1Students.size },
      bucket_31_60: { amount: b2Amount, students: b2Students.size },
      bucket_61_plus: { amount: b3Amount, students: b3Students.size },
    },
    unitEconomics: {
      monthlyNodeFixedInr,
      monthlyPowerEstInr,
      totalMonthlyInfraInr,
      monthlyLabHours,
      costPerLabHourInr,
    },
  };
}

async function queryVouchersInRange(range: { from: string; to: string }) {
  const [paymentsRes, refundsRes] = await Promise.all([
    query(
      `SELECT p.id, p.enrolment_id, p.invoice_no, p.amount, p.method, p.reference,
              p.paid_on::text AS paid_on, p.created_by, p.voided_at,
              p.gst_enabled, p.gstin, p.sac_code, p.gst_rate, p.tax_mode,
              p.taxable_paise, p.cgst_paise, p.sgst_paise, p.igst_paise,
              p.gateway, p.gateway_payment_id,
              e.userid, e.student, e.batch, c.name AS course
       FROM payments p
       JOIN enrolments e ON e.id = p.enrolment_id
       JOIN courses c ON c.id = e.course_id
       WHERE p.paid_on >= $1::date AND p.paid_on <= $2::date
       ORDER BY p.paid_on ASC, p.id ASC`,
      [range.from, range.to],
    ),
    query(
      `SELECT a.id, a.enrolment_id, a.credit_note_no, a.amount, a.method, a.reference,
              a.reason, a.adjusted_on::text AS adjusted_on, a.created_by,
              e.userid, e.student, e.batch, c.name AS course
       FROM fee_adjustments a
       JOIN enrolments e ON e.id = a.enrolment_id
       JOIN courses c ON c.id = e.course_id
       WHERE a.kind = 'refund' AND a.adjusted_on >= $1::date AND a.adjusted_on <= $2::date
       ORDER BY a.adjusted_on ASC, a.id ASC`,
      [range.from, range.to],
    ),
  ]);
  return { payments: paymentsRes.rows, refunds: refundsRes.rows };
}

export async function exportPaymentsCsv(range: { from: string; to: string }): Promise<string> {
  const { payments, refunds } = await queryVouchersInRange(range);
  const rows: PaymentCsvRow[] = [];

  for (const p of payments) {
    const taxablePaise = Number(p.taxable_paise || Number(p.amount) * 100);
    const cgstPaise = Number(p.cgst_paise ?? 0);
    const sgstPaise = Number(p.sgst_paise ?? 0);
    const igstPaise = Number(p.igst_paise ?? 0);
    rows.push({
      date: String(p.paid_on),
      voucherType: 'Receipt',
      invoiceNo: String(p.invoice_no ?? `RCPT-${p.id}`),
      enrolmentId: Number(p.enrolment_id),
      userid: String(p.userid),
      student: String(p.student),
      course: String(p.course),
      batch: String(p.batch),
      method: String(p.method),
      reference: String(p.reference ?? ''),
      gateway: String(p.gateway ?? ''),
      gatewayPaymentId: String(p.gateway_payment_id ?? ''),
      grossInr: Number(p.amount),
      taxableInr: paiseToDecimal(taxablePaise),
      cgstInr: paiseToDecimal(cgstPaise),
      sgstInr: paiseToDecimal(sgstPaise),
      igstInr: paiseToDecimal(igstPaise),
      gstRate: Number(p.gst_rate ?? 0),
      gstin: String(p.gstin ?? ''),
      sacCode: String(p.sac_code ?? ''),
      status: p.voided_at ? 'voided' : 'valid',
      createdBy: String(p.created_by),
    });
  }

  for (const r of refunds) {
    const paise = Number(r.amount) * 100;
    rows.push({
      date: String(r.adjusted_on),
      voucherType: 'Credit Note',
      invoiceNo: String(r.credit_note_no ?? `CN-${r.id}`),
      enrolmentId: Number(r.enrolment_id),
      userid: String(r.userid),
      student: String(r.student),
      course: String(r.course),
      batch: String(r.batch),
      method: String(r.method || 'upi'),
      reference: String(r.reference ?? ''),
      grossInr: -Number(r.amount),
      taxableInr: `-${paiseToDecimal(paise)}`,
      cgstInr: '0.00',
      sgstInr: '0.00',
      igstInr: '0.00',
      gstRate: 0,
      status: 'refunded',
      createdBy: String(r.created_by),
    });
  }

  rows.sort((a, b) => a.date.localeCompare(b.date) || a.invoiceNo.localeCompare(b.invoiceNo));
  return buildPaymentsCsv(rows);
}

export async function exportTallyXml(range: { from: string; to: string }): Promise<string> {
  const { payments, refunds } = await queryVouchersInRange(range);
  const vouchers: TallyVoucherInput[] = [];

  for (const p of payments) {
    if (p.voided_at) continue;
    const taxablePaise = Number(p.taxable_paise || Number(p.amount) * 100);
    const cgstPaise = Number(p.cgst_paise ?? 0);
    const sgstPaise = Number(p.sgst_paise ?? 0);
    const igstPaise = Number(p.igst_paise ?? 0);
    const totalPaise = taxablePaise + cgstPaise + sgstPaise + igstPaise;
    vouchers.push({
      date: String(p.paid_on),
      voucherType: 'Receipt',
      voucherNumber: String(p.invoice_no ?? `RCPT-${p.id}`),
      partyName: String(p.student),
      course: String(p.course),
      method: String(p.method),
      reference: String(p.reference ?? ''),
      totalPaise,
      taxablePaise,
      cgstPaise,
      sgstPaise,
      igstPaise,
    });
  }

  for (const r of refunds) {
    const totalPaise = Number(r.amount) * 100;
    vouchers.push({
      date: String(r.adjusted_on),
      voucherType: 'Credit Note',
      voucherNumber: String(r.credit_note_no ?? `CN-${r.id}`),
      partyName: String(r.student),
      course: String(r.course),
      method: String(r.method || 'upi'),
      reference: String(r.reference ?? ''),
      totalPaise,
      taxablePaise: totalPaise,
      narration: `Refund Credit Note ${String(r.credit_note_no ?? r.id)} - ${String(r.student)} (${String(r.course)}): ${String(r.reason)}`,
    });
  }

  vouchers.sort((a, b) => a.date.localeCompare(b.date) || a.voucherNumber.localeCompare(b.voucherNumber));
  return buildTallyXml(vouchers);
}

/* ── 9. 9 PM Daily Owner WhatsApp Digest ──────────────────────────────── */

export interface OwnerDigestData {
  todayIst: string;
  tomorrowIst: string;
  collectionsToday: { count: number; amount: number };
  pendingUpiClaims: { count: number; amount: number };
  enquiries: { newToday: number; unattended: number };
  demosTomorrow: number;
  absenteesToday: number;
  overdue: { students: number; amount: number };
  backup: { lastAt: string | null; ageHours: number | null; warning: boolean };
  offlineNodes: { slug: string; name: string; powerState: string }[];
  text: string;
}

export async function buildOwnerDigest(now = new Date()): Promise<OwnerDigestData> {
  const todayIst = today(now);
  const tomorrowIst = addDaysIso(todayIst, 1);

  const [
    collectionsRes,
    upiClaimsRes,
    enquiriesRes,
    demosRes,
    absenteesRes,
    enrolRes,
    backupRes,
    nodesRes,
  ] = await Promise.all([
    query(
      `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(amount), 0)::int AS amt
       FROM payments
       WHERE voided_at IS NULL AND paid_on = $1::date`,
      [todayIst],
    ),
    query(
      `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(amount), 0)::int AS amt
       FROM payment_orders
       WHERE provider = 'upi_qr' AND status = 'submitted'`,
    ),
    query(
      `SELECT
         COUNT(*) FILTER (WHERE (created_at AT TIME ZONE 'Asia/Kolkata')::date = $1::date)::int AS new_today,
         COUNT(*) FILTER (WHERE status = 'new' AND archived_at IS NULL AND first_responded_at IS NULL)::int AS unattended
       FROM enquiries`,
      [todayIst],
    ),
    query(
      `SELECT COUNT(*)::int AS cnt
       FROM demo_bookings b
       JOIN demo_slots s ON s.id = b.slot_id
       WHERE b.status = 'booked'
         AND s.active = TRUE
         AND (s.starts_at AT TIME ZONE 'Asia/Kolkata')::date = $1::date`,
      [tomorrowIst],
    ),
    query(
      `SELECT COUNT(*)::int AS cnt
       FROM attendance a
       JOIN class_sessions s ON s.id = a.session_id
       WHERE a.status = 'absent'
         AND NOT s.cancelled
         AND (s.starts_at AT TIME ZONE 'Asia/Kolkata')::date = $1::date`,
      [todayIst],
    ),
    query(
      `SELECT e.id, e.userid, e.fee, e.plan, e.status,
              COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.enrolment_id = e.id AND p.voided_at IS NULL), 0)::int AS paid,
              COALESCE((SELECT SUM(a.amount) FROM fee_adjustments a WHERE a.enrolment_id = e.id AND a.kind IN ('write_off', 'scholarship')), 0)::int AS wo
       FROM enrolments e
       WHERE e.status <> 'left'`,
    ),
    query('SELECT at FROM last_backup WHERE id = 1'),
    query(
      `SELECT slug, name, power_state
       FROM proxmox_nodes
       WHERE (sched_state <> 'maintenance' AND power_state IN ('offline', 'error'))
          OR power_state = 'error'
       ORDER BY id ASC`,
    ),
  ]);

  let overdueAmount = 0;
  const overdueStudents = new Set<string>();
  for (const e of enrolRes.rows) {
    const st = standing(
      { fee: Number(e.fee), plan: (e.plan as Instalment[]) ?? [], status: e.status as EnrolmentStatus },
      Number(e.paid),
      todayIst,
      Number(e.wo),
    );
    if (st.overdue > 0) {
      overdueAmount += st.overdue;
      overdueStudents.add(String(e.userid));
    }
  }

  const lastBackupRow = backupRes.rows[0]?.at ? new Date(String(backupRes.rows[0].at)) : null;
  const ageHours =
    lastBackupRow && !Number.isNaN(lastBackupRow.getTime())
      ? Math.round(((now.getTime() - lastBackupRow.getTime()) / (60 * 60 * 1000)) * 10) / 10
      : null;
  const backupWarning = ageHours === null || ageHours > 36;

  const collectionsToday = {
    count: Number(collectionsRes.rows[0]?.cnt ?? 0),
    amount: Number(collectionsRes.rows[0]?.amt ?? 0),
  };
  const pendingUpiClaims = {
    count: Number(upiClaimsRes.rows[0]?.cnt ?? 0),
    amount: Number(upiClaimsRes.rows[0]?.amt ?? 0),
  };
  const enquiries = {
    newToday: Number(enquiriesRes.rows[0]?.new_today ?? 0),
    unattended: Number(enquiriesRes.rows[0]?.unattended ?? 0),
  };
  const demosTomorrow = Number(demosRes.rows[0]?.cnt ?? 0);
  const absenteesToday = Number(absenteesRes.rows[0]?.cnt ?? 0);
  const offlineNodes = nodesRes.rows.map((n) => ({
    slug: String(n.slug),
    name: String(n.name),
    powerState: String(n.power_state),
  }));

  const instName = settings().institute.name.trim() || 'Skynet Institute';
  const backupLine =
    ageHours === null
      ? 'Backup: WARNING — no verified backup recorded (>36h)'
      : backupWarning
        ? `Backup: WARNING — last backup ${ageHours}h ago (>36h)`
        : `Backup: OK (${ageHours}h ago)`;
  const nodesLine = offlineNodes.length
    ? `Nodes down/error: ${offlineNodes.map((n) => `${n.name} (${n.powerState})`).join(', ')}`
    : 'Nodes: all healthy';

  const lines = [
    `${instName} — Daily Summary (${todayIst})`,
    `Collections today: ${rupees(collectionsToday.amount)} (${collectionsToday.count} payment${collectionsToday.count === 1 ? '' : 's'})`,
    `Pending UPI claims: ${pendingUpiClaims.count}${pendingUpiClaims.count ? ` (${rupees(pendingUpiClaims.amount)})` : ''}`,
    `Enquiries: ${enquiries.newToday} new today · ${enquiries.unattended} unattended`,
    `Demos tomorrow: ${demosTomorrow} · Absentees today: ${absenteesToday}`,
    `Total overdue: ${rupees(overdueAmount)} across ${overdueStudents.size} student${overdueStudents.size === 1 ? '' : 's'}`,
    backupLine,
    nodesLine,
  ];

  return {
    todayIst,
    tomorrowIst,
    collectionsToday,
    pendingUpiClaims,
    enquiries,
    demosTomorrow,
    absenteesToday,
    overdue: { students: overdueStudents.size, amount: overdueAmount },
    backup: {
      lastAt: lastBackupRow ? lastBackupRow.toISOString() : null,
      ageHours,
      warning: backupWarning,
    },
    offlineNodes,
    text: lines.join('\n'),
  };
}

export async function runOwnerDigestTick(opts?: {
  now?: Date;
  force?: boolean;
  resolveSender?: NotifyDeps['resolveSender'];
}): Promise<{ sent: number; deduped: boolean; skipped?: string; digest?: OwnerDigestData }> {
  const now = opts?.now ?? new Date();
  const force = opts?.force === true;
  const b = settings().billing;

  if (!force) {
    if (!b.ownerDigestEnabled) return { sent: 0, deduped: false, skipped: 'disabled' };
    const istDate = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
    const istHour = istDate.getUTCHours();
    if (istHour < b.ownerDigestHourIst) return { sent: 0, deduped: false, skipped: 'before_hour' };
  }

  const todayIst = today(now);
  const dailyKey = `digest.owner:${todayIst}`;

  if (!force) {
    const already = await query('SELECT 1 FROM notifications WHERE dedupe_key = $1 LIMIT 1', [dailyKey]);
    if (already.rowCount) {
      return { sent: 0, deduped: true };
    }
  }

  const digest = await buildOwnerDigest(now);

  // Collect deduplicated owner/staff target phones
  const phones = new Set<string>();
  for (const p of settings().institute.staffPhones) {
    const norm = normalizePhone(p) || (/^[1-9]\d{7,14}$/.test(p) ? p : '');
    if (norm) phones.add(norm);
  }
  const ownerPhonesRes = await query(
    `SELECT phone FROM staff_users WHERE enabled = TRUE AND 'owner' = ANY(roles) AND phone IS NOT NULL AND phone <> ''`,
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  for (const r of ownerPhonesRes.rows) {
    const norm = normalizePhone(String(r.phone));
    if (norm) phones.add(norm);
  }

  const phoneList = [...phones];
  let sent = 0;
  let anyDeduped = false;

  for (let i = 0; i < phoneList.length; i++) {
    const phone = phoneList[i];
    const dedupeKey = force
      ? null
      : i === 0
        ? dailyKey
        : `${dailyKey}:${phone}`;
    const res = await notify(
      {
        event: 'digest.owner',
        phone,
        name: 'Owner',
        senderNumberId: settings().institute.enquiryNumberId || undefined,
        title: `Daily Summary (${todayIst})`,
        body: digest.text,
        whatsappBody: digest.text,
        dedupeKey,
      },
      opts?.resolveSender ? { resolveSender: opts.resolveSender } : {},
    );
    if (res.deduped) anyDeduped = true;
    if (res.whatsapp || res.inApp) sent++;
  }

  // Persist daily dedupe marker in notifications when scheduled so restarts in the same evening never re-send
  if (!force && sent > 0) {
    const markerOwner = settings().owners[0] || 'system:owner_digest';
    await query(
      `INSERT INTO notifications (userid, event, title, body, link, dedupe_key)
       VALUES ($1, 'digest.owner', $2, $3, '/admin/fees', $4)
       ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
      [markerOwner, `Daily Summary (${todayIst})`, digest.text, dailyKey],
    ).catch(() => {});
  }

  return { sent, deduped: anyDeduped && sent === 0, digest };
}
