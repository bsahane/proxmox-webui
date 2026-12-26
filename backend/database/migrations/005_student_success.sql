-- 005: Phase 3 Student Success — class session recordings, structured course lessons &
-- per-student progress, mini-drills & objective tags, parameterized exam variants,
-- daily per-pool lab usage ledger, alumni/student app passwords & WhatsApp OTP resets,
-- and doubt screenshot attachments.

-- 1. Class session recording links
ALTER TABLE class_sessions ADD COLUMN IF NOT EXISTS recording_url TEXT NOT NULL DEFAULT '';

-- 2. Structured learning path: modules -> lessons & per-student completion
CREATE TABLE IF NOT EXISTS course_lessons (
  id SERIAL PRIMARY KEY,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  module_title TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  note_id INTEGER REFERENCES notes(id) ON DELETE SET NULL,
  homework TEXT NOT NULL DEFAULT '',
  due_days_offset INTEGER,
  objective_tag TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_course_lessons_course_order
  ON course_lessons (course_id, sort_order, id);

CREATE TABLE IF NOT EXISTS student_lesson_progress (
  lesson_id INTEGER NOT NULL REFERENCES course_lessons(id) ON DELETE CASCADE,
  userid TEXT NOT NULL,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source TEXT NOT NULL DEFAULT 'self' CHECK (source IN ('self', 'exam', 'trainer')),
  PRIMARY KEY (lesson_id, userid)
);

CREATE INDEX IF NOT EXISTS idx_student_lesson_progress_userid
  ON student_lesson_progress (userid, completed_at DESC);

-- 3. Mini-drills & exam objective tags on notes/papers
ALTER TABLE notes ADD COLUMN IF NOT EXISTS is_drill BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE notes ADD COLUMN IF NOT EXISTS drill_minutes INTEGER NOT NULL DEFAULT 15;
ALTER TABLE notes ADD COLUMN IF NOT EXISTS objective_tag TEXT NOT NULL DEFAULT '';

-- 4. Parameterized question variants on exam attempts
ALTER TABLE exam_attempts ADD COLUMN IF NOT EXISTS params JSONB;

-- 5. Per-student, per-day, per-pool lab usage ledger
CREATE TABLE IF NOT EXISTS point_daily_usage (
  userid TEXT NOT NULL,
  day DATE NOT NULL,
  pool TEXT NOT NULL DEFAULT '',
  used_seconds BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (userid, day, pool)
);

CREATE INDEX IF NOT EXISTS idx_point_daily_usage_user_day
  ON point_daily_usage (userid, day DESC);

-- 6. Alumni & student app password fallback + WhatsApp OTP password resets
ALTER TABLE people ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE people ADD COLUMN IF NOT EXISTS is_alumni BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS student_password_resets (
  id BIGSERIAL PRIMARY KEY,
  userid TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_student_password_resets_user
  ON student_password_resets (userid, created_at DESC);

-- 7. Optional screenshot attachments on doubt messages
ALTER TABLE doubt_messages ADD COLUMN IF NOT EXISTS attachment_data TEXT;
