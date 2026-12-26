-- 006: Phase 4 Money, Invoices, Online Payments, Adjustments, Reports & Node Unit Economics
-- Gap-free FY invoice/credit-note counters, GST snapshots & gateway tracking on payments,
-- coupons, refunds/write-offs/scholarships, Razorpay & UPI UTR payment orders, and node cost fields.

-- 1. Gap-free Financial-Year counters for receipts/invoices and credit notes
CREATE TABLE IF NOT EXISTS invoice_counters (
  fy TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('receipt', 'credit_note')),
  last_number INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (fy, kind)
);

-- 2. Payments additions: FY invoice number, GST breakup in paise, and payment gateway tracking
ALTER TABLE payments ADD COLUMN IF NOT EXISTS invoice_no TEXT UNIQUE;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS gst_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS gstin TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS sac_code TEXT NOT NULL DEFAULT '999293';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS tax_mode TEXT NOT NULL DEFAULT 'none'
  CHECK (tax_mode IN ('none', 'intra', 'inter'));
ALTER TABLE payments ADD COLUMN IF NOT EXISTS taxable_paise BIGINT NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS cgst_paise BIGINT NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS sgst_paise BIGINT NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS igst_paise BIGINT NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS gateway TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS gateway_payment_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_gateway_id
  ON payments (gateway, gateway_payment_id)
  WHERE gateway <> '' AND gateway_payment_id IS NOT NULL;

-- Backfill invoice_no & taxable_paise for existing payments using Indian Financial Year (Apr-Mar)
WITH cfg AS (
  SELECT COALESCE(
    NULLIF(UPPER(BTRIM((SELECT value->'billing'->>'invoicePrefix' FROM app_settings WHERE id = 1))), ''),
    'SKY'
  ) AS prefix
),
missing AS (
  SELECT
    p.id,
    CASE
      WHEN EXTRACT(MONTH FROM p.paid_on) >= 4 THEN
        LPAD((EXTRACT(YEAR FROM p.paid_on)::int % 100)::text, 2, '0')
        || '-' ||
        LPAD(((EXTRACT(YEAR FROM p.paid_on)::int + 1) % 100)::text, 2, '0')
      ELSE
        LPAD(((EXTRACT(YEAR FROM p.paid_on)::int - 1) % 100)::text, 2, '0')
        || '-' ||
        LPAD((EXTRACT(YEAR FROM p.paid_on)::int % 100)::text, 2, '0')
    END AS fy,
    p.paid_on
  FROM payments p
  WHERE p.invoice_no IS NULL
),
numbered AS (
  SELECT
    m.id,
    m.fy,
    (
      COALESCE((SELECT ic.last_number FROM invoice_counters ic WHERE ic.fy = m.fy AND ic.kind = 'receipt'), 0)
      + ROW_NUMBER() OVER (PARTITION BY m.fy ORDER BY m.paid_on ASC, m.id ASC)
    )::int AS seq
  FROM missing m
)
UPDATE payments p
SET
  invoice_no = cfg.prefix || '/' || n.fy || '/' || (
    CASE WHEN n.seq < 10000 THEN LPAD(n.seq::text, 4, '0') ELSE n.seq::text END
  ),
  taxable_paise = CASE WHEN p.taxable_paise = 0 THEN p.amount::bigint * 100 ELSE p.taxable_paise END
FROM numbered n, cfg
WHERE p.id = n.id;

-- Ensure taxable_paise is populated for any non-GST historical payment rows
UPDATE payments
SET taxable_paise = amount::bigint * 100
WHERE taxable_paise = 0 AND NOT gst_enabled;

-- Sync invoice_counters to the max sequence per FY so subsequent payments never collide
INSERT INTO invoice_counters (fy, kind, last_number)
SELECT
  sub.fy,
  'receipt',
  GREATEST(MAX(sub.seq), COUNT(*)::int) AS max_seq
FROM (
  SELECT
    COALESCE(
      substring(p.invoice_no FROM '/([0-9]{2}-[0-9]{2})/'),
      CASE
        WHEN EXTRACT(MONTH FROM p.paid_on) >= 4 THEN
          LPAD((EXTRACT(YEAR FROM p.paid_on)::int % 100)::text, 2, '0')
          || '-' ||
          LPAD(((EXTRACT(YEAR FROM p.paid_on)::int + 1) % 100)::text, 2, '0')
        ELSE
          LPAD(((EXTRACT(YEAR FROM p.paid_on)::int - 1) % 100)::text, 2, '0')
          || '-' ||
          LPAD((EXTRACT(YEAR FROM p.paid_on)::int % 100)::text, 2, '0')
      END
    ) AS fy,
    COALESCE(substring(p.invoice_no FROM '/([0-9]+)$')::int, 0) AS seq
  FROM payments p
  WHERE p.invoice_no IS NOT NULL
) sub
GROUP BY sub.fy
ON CONFLICT (fy, kind) DO UPDATE
  SET last_number = GREATEST(invoice_counters.last_number, EXCLUDED.last_number);

-- 3. Enrolments additions: coupon & discount metadata
ALTER TABLE enrolments ADD COLUMN IF NOT EXISTS coupon_code TEXT NOT NULL DEFAULT '';
ALTER TABLE enrolments ADD COLUMN IF NOT EXISTS discount_reason TEXT NOT NULL DEFAULT '';

-- 4. Fee coupons
CREATE TABLE IF NOT EXISTS fee_coupons (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('flat', 'percent')),
  value INTEGER NOT NULL CHECK (value > 0),
  max_uses INTEGER NOT NULL DEFAULT 0,
  used_count INTEGER NOT NULL DEFAULT 0,
  expires_on DATE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Fee adjustments (refunds with credit notes, audited write-offs, scholarships)
CREATE TABLE IF NOT EXISTS fee_adjustments (
  id SERIAL PRIMARY KEY,
  enrolment_id INTEGER NOT NULL REFERENCES enrolments(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('refund', 'write_off', 'scholarship')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  credit_note_no TEXT UNIQUE,
  method TEXT NOT NULL DEFAULT '',
  reference TEXT NOT NULL DEFAULT '',
  adjusted_on DATE NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fee_adjustments_enrolment_date
  ON fee_adjustments (enrolment_id, adjusted_on DESC);

-- 6. Online payment orders (Razorpay Payment Links & Direct UPI QR UTR claims)
CREATE TABLE IF NOT EXISTS payment_orders (
  id SERIAL PRIMARY KEY,
  enrolment_id INTEGER NOT NULL REFERENCES enrolments(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('razorpay', 'upi_qr')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'submitted', 'paid', 'cancelled', 'expired')),
  razorpay_link_id TEXT UNIQUE,
  short_url TEXT NOT NULL DEFAULT '',
  utr_reference TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  payment_id INTEGER REFERENCES payments(id) ON DELETE SET NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_orders_enrolment_created
  ON payment_orders (enrolment_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_orders_active_utr
  ON payment_orders (UPPER(utr_reference))
  WHERE provider = 'upi_qr' AND utr_reference <> '' AND status IN ('pending', 'submitted', 'paid');

-- 7. Proxmox node fixed cost & power draw for per-lab-hour unit economics
ALTER TABLE proxmox_nodes ADD COLUMN IF NOT EXISTS monthly_cost_inr INTEGER NOT NULL DEFAULT 0;
ALTER TABLE proxmox_nodes ADD COLUMN IF NOT EXISTS watts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE proxmox_nodes ADD COLUMN IF NOT EXISTS kwh_rate_inr NUMERIC(6,2) NOT NULL DEFAULT 8.50;
