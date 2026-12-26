-- 004: Phase 2 Front Door — course slugs/FAQs/brochures, public batch metadata,
-- unified leads store & timeline events, demo slots/bookings, public trust content,
-- and corporate report link expiry & view tracking.

-- 1. Courses: public URL slugs, structured FAQs, trainer attribution and brochure links
ALTER TABLE courses ADD COLUMN IF NOT EXISTS slug TEXT;
ALTER TABLE courses ADD COLUMN IF NOT EXISTS faq JSONB NOT NULL DEFAULT '[]';
ALTER TABLE courses ADD COLUMN IF NOT EXISTS trainer_name TEXT NOT NULL DEFAULT '';
ALTER TABLE courses ADD COLUMN IF NOT EXISTS brochure_url TEXT NOT NULL DEFAULT '';

WITH raw_slugs AS (
  SELECT id,
         COALESCE(
           NULLIF(TRIM(BOTH '-' FROM LOWER(REGEXP_REPLACE(name, '[^a-zA-Z0-9]+', '-', 'g'))), ''),
           'course-' || id::text
         ) AS base_slug
  FROM courses
  WHERE slug IS NULL OR slug = ''
),
ranked AS (
  SELECT r.id,
         r.base_slug,
         ROW_NUMBER() OVER (PARTITION BY r.base_slug ORDER BY r.id ASC) AS rn,
         EXISTS (
           SELECT 1 FROM courses existing
           WHERE existing.slug = r.base_slug AND existing.id <> r.id
         ) AS taken
  FROM raw_slugs r
)
UPDATE courses c
SET slug = CASE
  WHEN ranked.rn = 1 AND NOT ranked.taken THEN ranked.base_slug
  ELSE ranked.base_slug || '-' || c.id::text
END
FROM ranked
WHERE c.id = ranked.id;

CREATE UNIQUE INDEX IF NOT EXISTS idx_courses_slug
  ON courses (slug) WHERE slug IS NOT NULL;

-- 2. Batches: schedule, mode, seat capacity, trainer and public listing toggle
ALTER TABLE batches ADD COLUMN IF NOT EXISTS course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL;
ALTER TABLE batches ADD COLUMN IF NOT EXISTS starts_on DATE;
ALTER TABLE batches ADD COLUMN IF NOT EXISTS ends_on DATE;
ALTER TABLE batches ADD COLUMN IF NOT EXISTS timing TEXT NOT NULL DEFAULT '';
ALTER TABLE batches ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'both';
ALTER TABLE batches ADD COLUMN IF NOT EXISTS capacity INTEGER NOT NULL DEFAULT 0;
ALTER TABLE batches ADD COLUMN IF NOT EXISTS trainer TEXT NOT NULL DEFAULT '';
ALTER TABLE batches ADD COLUMN IF NOT EXISTS listed BOOLEAN NOT NULL DEFAULT FALSE;

-- 3. Unified Leads store on enquiries (preserving all existing columns)
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS lead_type TEXT NOT NULL DEFAULT 'student'
  CHECK (lead_type IN ('student', 'corporate'));
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'web';
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS utm_source TEXT NOT NULL DEFAULT '';
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS utm_medium TEXT NOT NULL DEFAULT '';
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS utm_campaign TEXT NOT NULL DEFAULT '';
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS referrer_code TEXT NOT NULL DEFAULT '';
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS company TEXT NOT NULL DEFAULT '';
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS headcount INTEGER;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS assigned_to TEXT;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS lost_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS converted_userid TEXT;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS desk_chat_id INTEGER;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS consent_at TIMESTAMPTZ;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS consent_version TEXT NOT NULL DEFAULT '';
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS first_responded_at TIMESTAMPTZ;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_enquiries_desk_chat
  ON enquiries (desk_chat_id) WHERE desk_chat_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_enquiries_phone
  ON enquiries (phone);

-- 4. Lead activity timeline
CREATE TABLE IF NOT EXISTS lead_events (
  id BIGSERIAL PRIMARY KEY,
  enquiry_id INTEGER NOT NULL REFERENCES enquiries(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  actor TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_lead_events_enquiry_created
  ON lead_events (enquiry_id, created_at ASC);

-- 5. Free demo class slots and visitor seat bookings
CREATE TABLE IF NOT EXISTS demo_slots (
  id SERIAL PRIMARY KEY,
  course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 60,
  mode TEXT NOT NULL DEFAULT 'both',
  meeting_link TEXT NOT NULL DEFAULT '',
  trainer TEXT NOT NULL DEFAULT '',
  seats INTEGER NOT NULL DEFAULT 25,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS demo_bookings (
  id SERIAL PRIMARY KEY,
  slot_id INTEGER NOT NULL REFERENCES demo_slots(id) ON DELETE CASCADE,
  enquiry_id INTEGER REFERENCES enquiries(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'booked'
    CHECK (status IN ('booked', 'attended', 'no_show', 'cancelled')),
  reminded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (slot_id, phone)
);

-- 6. Admin-curated public trainer profiles and student testimonials
CREATE TABLE IF NOT EXISTS public_trainers (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  certifications TEXT NOT NULL DEFAULT '',
  experience_years INTEGER NOT NULL DEFAULT 0,
  bio TEXT NOT NULL DEFAULT '',
  photo_url TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  listed BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS public_testimonials (
  id SERIAL PRIMARY KEY,
  student_name TEXT NOT NULL,
  role_company TEXT NOT NULL DEFAULT '',
  course TEXT NOT NULL DEFAULT '',
  quote TEXT NOT NULL,
  rating INTEGER NOT NULL DEFAULT 5 CHECK (rating BETWEEN 1 AND 5),
  verified_code TEXT NOT NULL DEFAULT '',
  listed BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Corporate client report expiry and view metrics (O6)
ALTER TABLE corporate_clients ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE corporate_clients ADD COLUMN IF NOT EXISTS views_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE corporate_clients ADD COLUMN IF NOT EXISTS last_viewed_at TIMESTAMPTZ;
