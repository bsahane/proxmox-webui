-- 007: Phase 5 Growth, Scale & DPDP — student referral codes & ledger, opt-in batch leaderboard,
-- extended corporate contract fields & quote proposals, mock interview slots & bookings,
-- and persistent daily WhatsApp AI Desk draft quotas.

-- 1. People additions: unique referral code & opt-in batch leaderboard flag
ALTER TABLE people ADD COLUMN IF NOT EXISTS referral_code TEXT UNIQUE;
ALTER TABLE people ADD COLUMN IF NOT EXISTS leaderboard_opt_in BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. Student & alumni referral ledger
CREATE TABLE IF NOT EXISTS referrals (
  id SERIAL PRIMARY KEY,
  referrer_userid TEXT NOT NULL,
  enquiry_id INTEGER REFERENCES enquiries(id) ON DELETE SET NULL,
  referred_userid TEXT,
  referred_name TEXT NOT NULL DEFAULT '',
  reward_amount INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'lead'
    CHECK (status IN ('lead', 'admitted', 'rewarded', 'cancelled')),
  reward_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  rewarded_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_referrals_enquiry
  ON referrals (enquiry_id) WHERE enquiry_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_referrals_referrer_created
  ON referrals (referrer_userid, created_at DESC);

-- 3. Extended corporate client contract & billing tracking
ALTER TABLE corporate_clients ADD COLUMN IF NOT EXISTS contract_value INTEGER NOT NULL DEFAULT 0;
ALTER TABLE corporate_clients ADD COLUMN IF NOT EXISTS po_number TEXT NOT NULL DEFAULT '';
ALTER TABLE corporate_clients ADD COLUMN IF NOT EXISTS headcount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE corporate_clients ADD COLUMN IF NOT EXISTS starts_on DATE;
ALTER TABLE corporate_clients ADD COLUMN IF NOT EXISTS ends_on DATE;
ALTER TABLE corporate_clients ADD COLUMN IF NOT EXISTS invoiced_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE corporate_clients ADD COLUMN IF NOT EXISTS paid_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE corporate_clients ADD COLUMN IF NOT EXISTS billing_gstin TEXT NOT NULL DEFAULT '';
ALTER TABLE corporate_clients ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';

-- 4. Corporate training proposals / quotes (SKY-Q-YYYY-NNN)
CREATE TABLE IF NOT EXISTS corporate_proposals (
  id SERIAL PRIMARY KEY,
  enquiry_id INTEGER REFERENCES enquiries(id) ON DELETE SET NULL,
  client_id INTEGER REFERENCES corporate_clients(id) ON DELETE SET NULL,
  quote_no TEXT NOT NULL UNIQUE,
  company TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  contact_email TEXT NOT NULL DEFAULT '',
  contact_phone TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  headcount INTEGER NOT NULL DEFAULT 10,
  amount INTEGER NOT NULL DEFAULT 0,
  gst_rate NUMERIC(5,2) NOT NULL DEFAULT 18,
  deliverables TEXT NOT NULL DEFAULT '',
  valid_until DATE,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'accepted', 'declined')),
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_corporate_proposals_created
  ON corporate_proposals (created_at DESC, id DESC);

-- 5. Mock interview slots & student bookings
CREATE TABLE IF NOT EXISTS interview_slots (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  track TEXT NOT NULL DEFAULT 'linux',
  interviewer TEXT NOT NULL DEFAULT '',
  starts_at TIMESTAMPTZ NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 30,
  mode TEXT NOT NULL DEFAULT 'online',
  meeting_link TEXT NOT NULL DEFAULT '',
  seats INTEGER NOT NULL DEFAULT 1,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_interview_slots_starts
  ON interview_slots (starts_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS interview_bookings (
  id SERIAL PRIMARY KEY,
  slot_id INTEGER NOT NULL REFERENCES interview_slots(id) ON DELETE CASCADE,
  userid TEXT NOT NULL,
  student TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'booked'
    CHECK (status IN ('booked', 'completed', 'cancelled')),
  rating INTEGER CHECK (rating BETWEEN 1 AND 5),
  feedback TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (slot_id, userid)
);

CREATE INDEX IF NOT EXISTS idx_interview_bookings_userid
  ON interview_bookings (userid, created_at DESC);

-- 6. Persistent daily AI Desk draft quotas
CREATE TABLE IF NOT EXISTS desk_quota_usage (
  day DATE NOT NULL,
  chat_id INTEGER NOT NULL,
  drafts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, chat_id)
);
