import pg from 'pg';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';

const { Pool } = pg;

export const pool = new Pool({
  host: config.database.host,
  port: config.database.port,
  database: config.database.database,
  user: config.database.user,
  password: config.database.password,
  max: config.database.maxConnections,
  idleTimeoutMillis: config.database.idleTimeout,
  connectionTimeoutMillis: config.database.connectionTimeout,
});

// Test connection on startup
export async function initDatabase(): Promise<void> {
  try {
    const client = await pool.connect();
    // Older volumes had UNIQUE(vmid, node_name, status), which broke the second
    // executed/cancelled row for the same VM. Only one *pending* row must be unique.
    await client.query(`
      ALTER TABLE autostop_schedules DROP CONSTRAINT IF EXISTS unique_active_schedule;
      ALTER TABLE autostop_schedules ADD COLUMN IF NOT EXISTS node_id INTEGER;
      ALTER TABLE autostop_schedules ADD COLUMN IF NOT EXISTS node_slug TEXT NOT NULL DEFAULT 'primary';
      DROP INDEX IF EXISTS uniq_pending_schedule;
      CREATE UNIQUE INDEX IF NOT EXISTS uniq_pending_node_schedule
        ON autostop_schedules (node_slug, vmid) WHERE status = 'pending';

      CREATE TABLE IF NOT EXISTS app_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        value JSONB NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS proxmox_nodes (
        id SERIAL PRIMARY KEY,
        slug TEXT UNIQUE NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
        name TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL DEFAULT 8006 CHECK (port BETWEEN 1 AND 65535),
        pve_node TEXT NOT NULL,
        api_token_enc TEXT,
        token_id TEXT,
        is_primary BOOLEAN NOT NULL DEFAULT FALSE,
        priority INTEGER NOT NULL DEFAULT 100,
        sched_state TEXT NOT NULL DEFAULT 'online'
          CHECK (sched_state IN ('online', 'draining', 'maintenance')),
        power_state TEXT NOT NULL DEFAULT 'online'
          CHECK (power_state IN ('online', 'waking', 'shutting_down', 'offline', 'error')),
        max_ram_ratio NUMERIC(4,2) NOT NULL DEFAULT 0.85
          CHECK (max_ram_ratio >= 0.30 AND max_ram_ratio <= 0.98),
        power_driver TEXT NOT NULL DEFAULT 'none'
          CHECK (power_driver IN ('none', 'wol', 'redfish', 'ipmi', 'webhook')),
        power_config_enc TEXT,
        cached_maxmem BIGINT NOT NULL DEFAULT 0,
        cached_mem BIGINT NOT NULL DEFAULT 0,
        cached_maxcpu INTEGER NOT NULL DEFAULT 0,
        cached_cpu NUMERIC(5,4) NOT NULL DEFAULT 0,
        foreign_guests INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        last_seen_at TIMESTAMPTZ,
        last_boot_at TIMESTAMPTZ,
        wake_sent_at TIMESTAMPTZ,
        idle_since TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (host, port)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uniq_primary_proxmox_node
        ON proxmox_nodes (is_primary) WHERE is_primary = TRUE;

      CREATE TABLE IF NOT EXISTS jobs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        kind TEXT NOT NULL,
        payload JSONB NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued','running','waiting_for_admin','done','failed','cancelled')),
        steps JSONB NOT NULL DEFAULT '[]',
        error TEXT,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        finished_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs (status);
      CREATE TABLE IF NOT EXISTS audit_log (
        id BIGSERIAL PRIMARY KEY,
        at TIMESTAMPTZ DEFAULT NOW(),
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT,
        detail JSONB
      );
      CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log (at DESC);
      CREATE TABLE IF NOT EXISTS blueprints (
        id SERIAL PRIMARY KEY,
        slug TEXT UNIQUE NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{1,23}$'),
        name TEXT NOT NULL,
        spec JSONB NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS labs (
        id SERIAL PRIMARY KEY,
        username TEXT NOT NULL,
        blueprint_id INTEGER NOT NULL REFERENCES blueprints(id),
        blueprint_version INTEGER NOT NULL,
        pool TEXT UNIQUE NOT NULL,
        vnet TEXT UNIQUE NOT NULL,
        subnet_index INTEGER NOT NULL DEFAULT 0,
        node TEXT,
        node_id INTEGER REFERENCES proxmox_nodes(id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'assigned',
        pinned BOOLEAN NOT NULL DEFAULT FALSE,
        stopped_since TIMESTAMPTZ,
        last_active_at TIMESTAMPTZ,
        launch_error TEXT,
        job_id UUID,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        ends_at TIMESTAMPTZ,
        UNIQUE (username, blueprint_id)
      );
      ALTER TABLE labs ALTER COLUMN node DROP NOT NULL;
      ALTER TABLE labs ADD COLUMN IF NOT EXISTS node_id INTEGER REFERENCES proxmox_nodes(id) ON DELETE RESTRICT;
      ALTER TABLE labs ADD COLUMN IF NOT EXISTS pinned BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE labs ADD COLUMN IF NOT EXISTS stopped_since TIMESTAMPTZ;
      ALTER TABLE labs ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ;
      ALTER TABLE labs ADD COLUMN IF NOT EXISTS launch_error TEXT;
      ALTER TABLE labs DROP CONSTRAINT IF EXISTS labs_status_check;
      ALTER TABLE labs ADD CONSTRAINT labs_status_check
        CHECK (status IN ('assigned','waiting_for_node','provisioning','ready','reclaiming','failed','destroying'));
      ALTER TABLE labs ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ;
      ALTER TABLE labs ADD COLUMN IF NOT EXISTS quota_seconds BIGINT;
      ALTER TABLE labs ADD COLUMN IF NOT EXISTS used_seconds BIGINT NOT NULL DEFAULT 0;
      ALTER TABLE labs ADD COLUMN IF NOT EXISTS subnet_index INTEGER;
      WITH base AS (
        SELECT COALESCE(MAX(subnet_index) + 1, 0) AS start_idx FROM labs WHERE subnet_index IS NOT NULL
      ), numbered AS (
        SELECT l.id, (base.start_idx + ROW_NUMBER() OVER (ORDER BY l.id) - 1)::integer AS idx
        FROM labs l, base WHERE l.subnet_index IS NULL
      )
      UPDATE labs SET subnet_index = numbered.idx FROM numbered WHERE labs.id = numbered.id;
      ALTER TABLE labs ALTER COLUMN subnet_index SET DEFAULT 0;
      ALTER TABLE labs ALTER COLUMN subnet_index SET NOT NULL;

      -- Course documents (Markdown). Visible to everyone on the course, or only to the labs in note_labs.
      CREATE TABLE IF NOT EXISTS notes (
        id SERIAL PRIMARY KEY,
        blueprint_id INTEGER NOT NULL REFERENCES blueprints(id) ON DELETE RESTRICT,
        kind TEXT NOT NULL CHECK (kind IN ('paper', 'notes')),
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        everyone BOOLEAN NOT NULL DEFAULT FALSE,
        updated_by TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS note_labs (
        note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        lab_id INTEGER NOT NULL REFERENCES labs(id) ON DELETE CASCADE,
        PRIMARY KEY (note_id, lab_id)
      );

      CREATE TABLE IF NOT EXISTS student_points (
        userid TEXT PRIMARY KEY,
        balance_seconds BIGINT NOT NULL DEFAULT 1080000 CHECK (balance_seconds >= 0),
        total_granted_seconds BIGINT NOT NULL DEFAULT 1080000,
        total_used_seconds BIGINT NOT NULL DEFAULT 0,
        running_vms INTEGER NOT NULL DEFAULT 0,
        last_metered_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS point_ledger (
        id BIGSERIAL PRIMARY KEY,
        at TIMESTAMPTZ DEFAULT NOW(),
        userid TEXT NOT NULL,
        delta_seconds BIGINT NOT NULL,
        balance_after BIGINT NOT NULL,
        reason TEXT NOT NULL,
        actor TEXT NOT NULL,
        lab_id INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_point_ledger_user_at ON point_ledger (userid, at DESC);

      -- Timed practice exams. Task counts are the student's own marks, not a grade.
      CREATE TABLE IF NOT EXISTS exam_attempts (
        id SERIAL PRIMARY KEY,
        userid TEXT NOT NULL,
        pool TEXT NOT NULL,
        course TEXT,
        paper TEXT,
        minutes INTEGER NOT NULL CHECK (minutes BETWEEN 10 AND 600),
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        ended_at TIMESTAMPTZ,
        tasks_total INTEGER NOT NULL DEFAULT 0,
        tasks_done INTEGER NOT NULL DEFAULT 0,
        tasks_review INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_exam_attempts_user ON exam_attempts (userid, started_at DESC);

      -- Announcements and articles. No published_at = draft. The audience is everyone, or cohorts and/or students.
      CREATE TABLE IF NOT EXISTS posts (
        id SERIAL PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('announcement', 'article')),
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        pinned BOOLEAN NOT NULL DEFAULT FALSE,
        everyone BOOLEAN NOT NULL DEFAULT FALSE,
        cohorts TEXT[] NOT NULL DEFAULT '{}',
        userids TEXT[] NOT NULL DEFAULT '{}',
        published_at TIMESTAMPTZ,
        updated_by TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS post_reads (
        post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
        userid TEXT NOT NULL,
        read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (post_id, userid)
      );

      -- WhatsApp numbers (digits with country code) and the outbox that OpenWA is fed from.
      CREATE TABLE IF NOT EXISTS student_contacts (
        userid TEXT PRIMARY KEY,
        phone TEXT CHECK (phone ~ '^[1-9][0-9]{7,14}$'),
        opted_out BOOLEAN NOT NULL DEFAULT FALSE,
        updated_by TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS wa_broadcasts (
        id SERIAL PRIMARY KEY,
        session_id TEXT NOT NULL,
        session_name TEXT NOT NULL,
        body TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS wa_messages (
        id BIGSERIAL PRIMARY KEY,
        broadcast_id INTEGER NOT NULL REFERENCES wa_broadcasts(id) ON DELETE CASCADE,
        userid TEXT NOT NULL,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued', 'sent', 'failed', 'unknown', 'skipped', 'cancelled')),
        send_key UUID NOT NULL DEFAULT gen_random_uuid(),
        error TEXT,
        queued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        done_at TIMESTAMPTZ,
        UNIQUE (broadcast_id, userid)
      );
      -- Fee reminders: each student's own text, and hidden from admins who aren't owners.
      ALTER TABLE wa_broadcasts ADD COLUMN IF NOT EXISTS fees BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE wa_messages ADD COLUMN IF NOT EXISTS body TEXT;
      ALTER TABLE wa_messages ADD COLUMN IF NOT EXISTS enrolment_id INTEGER;
      ALTER TABLE wa_messages DROP CONSTRAINT IF EXISTS wa_messages_broadcast_id_userid_key;
      CREATE UNIQUE INDEX IF NOT EXISTS uniq_wa_message ON wa_messages (broadcast_id, userid, COALESCE(enrolment_id, 0));
      CREATE INDEX IF NOT EXISTS idx_wa_messages_enrolment ON wa_messages (enrolment_id) WHERE enrolment_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_wa_messages_queued ON wa_messages (broadcast_id, id) WHERE status = 'queued';

      -- Enquiry desk: people who wrote to the desk number, and the reply drafted for their newest message.
      CREATE TABLE IF NOT EXISTS desk_chats (
        id SERIAL PRIMARY KEY,
        session_id TEXT NOT NULL,
        wa_chat TEXT NOT NULL,
        name TEXT,
        phone TEXT, -- NULL = not looked up yet, '' = WhatsApp hides it
        muted BOOLEAN NOT NULL DEFAULT FALSE,
        lead JSONB,
        draft TEXT,
        draft_error TEXT,
        check_reason TEXT,
        draft_for BIGINT, -- the desk_messages id the draft answers
        handled_id BIGINT,
        cleared_at TIMESTAMPTZ,
        UNIQUE (session_id, wa_chat)
      );
      -- For numbers that send AI replies by themselves: when an admin last handed the chat to the AI,
      -- and the message whose reply must wait for an admin.
      ALTER TABLE desk_chats ADD COLUMN IF NOT EXISTS auto_from TIMESTAMPTZ;
      ALTER TABLE desk_chats ADD COLUMN IF NOT EXISTS hold_for BIGINT;
      CREATE TABLE IF NOT EXISTS desk_messages (
        id BIGSERIAL PRIMARY KEY,
        chat_id INTEGER NOT NULL REFERENCES desk_chats(id) ON DELETE CASCADE,
        wa_id TEXT NOT NULL,
        from_me BOOLEAN NOT NULL,
        body TEXT NOT NULL,
        at TIMESTAMPTZ NOT NULL,
        sent_by TEXT,
        UNIQUE (chat_id, wa_id)
      );
      CREATE INDEX IF NOT EXISTS idx_desk_messages_latest ON desk_messages (chat_id, at DESC, id DESC);

      -- Written by database/backup.sh after each backup that passed its test restore.
      CREATE TABLE IF NOT EXISTS last_backup (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        at TIMESTAMP WITH TIME ZONE NOT NULL
      );

      -- Courses, enrolments and fees (owner only; services/fees.ts). Amounts are whole rupees.
      -- An enrolment keeps the student's name and has no link to the account: fee records outlive a deleted student.
      CREATE TABLE IF NOT EXISTS courses (
        id SERIAL PRIMARY KEY,
        name TEXT UNIQUE NOT NULL,
        duration TEXT NOT NULL DEFAULT '',
        fee INTEGER NOT NULL CHECK (fee >= 0),
        instalments INTEGER NOT NULL DEFAULT 1 CHECK (instalments BETWEEN 1 AND 24),
        blueprint_id INTEGER REFERENCES blueprints(id) ON DELETE SET NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS enrolments (
        id SERIAL PRIMARY KEY,
        userid TEXT NOT NULL,
        student TEXT NOT NULL,
        batch TEXT NOT NULL,
        course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE RESTRICT,
        list_fee INTEGER NOT NULL, -- the course's fee on the day, so a discount stays visible
        fee INTEGER NOT NULL CHECK (fee >= 0),
        plan JSONB NOT NULL, -- [{ due: 'YYYY-MM-DD', amount }], adding up to fee
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'left')),
        note TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uniq_active_enrolment ON enrolments (userid, course_id) WHERE status = 'active';
      -- Never edited or deleted: a mistake is voided with a reason and stays on record.
      CREATE TABLE IF NOT EXISTS payments (
        id SERIAL PRIMARY KEY, -- the receipt number
        enrolment_id INTEGER NOT NULL REFERENCES enrolments(id) ON DELETE RESTRICT,
        request_key UUID UNIQUE NOT NULL, -- made by the browser, so a repeated click can't record it twice
        amount INTEGER NOT NULL CHECK (amount > 0),
        method TEXT NOT NULL CHECK (method IN ('cash', 'upi', 'bank', 'card', 'cheque')),
        reference TEXT NOT NULL DEFAULT '',
        paid_on DATE NOT NULL,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        voided_at TIMESTAMPTZ,
        voided_by TEXT,
        void_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_payments_enrolment ON payments (enrolment_id);

      -- The public course page (services/academy.ts). A course shows there only when the owner lists it.
      ALTER TABLE courses ADD COLUMN IF NOT EXISTS summary TEXT NOT NULL DEFAULT '';
      ALTER TABLE courses ADD COLUMN IF NOT EXISTS syllabus TEXT NOT NULL DEFAULT '';
      ALTER TABLE courses ADD COLUMN IF NOT EXISTS modes TEXT NOT NULL DEFAULT 'both';
      ALTER TABLE courses ADD COLUMN IF NOT EXISTS listed BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE courses ADD COLUMN IF NOT EXISTS show_fee BOOLEAN NOT NULL DEFAULT FALSE;

      -- Enquiries sent from the public course page, worked through by any admin.
      CREATE TABLE IF NOT EXISTS enquiries (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        email TEXT NOT NULL DEFAULT '',
        course_id INTEGER REFERENCES courses(id) ON DELETE SET NULL,
        course TEXT NOT NULL DEFAULT '', -- the name on the day, so it survives a rename or delete
        mode TEXT NOT NULL DEFAULT '',
        message TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'demo', 'joined', 'lost')),
        note TEXT NOT NULL DEFAULT '',
        follow_up DATE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_by TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_enquiries_created ON enquiries (created_at DESC);
      -- When the WhatsApp reply and staff alert were queued, so each enquiry gets them once.
      ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS alerted_at TIMESTAMPTZ;

      -- A batch's timetable is its cohort's class sessions; attendance is one mark per student per session.
      CREATE TABLE IF NOT EXISTS class_sessions (
        id SERIAL PRIMARY KEY,
        cohort TEXT NOT NULL,
        topic TEXT NOT NULL,
        starts_at TIMESTAMPTZ NOT NULL,
        minutes INTEGER NOT NULL CHECK (minutes BETWEEN 15 AND 600),
        mode TEXT NOT NULL DEFAULT 'offline' CHECK (mode IN ('offline', 'online')),
        link TEXT NOT NULL DEFAULT '',
        cancelled BOOLEAN NOT NULL DEFAULT FALSE,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_class_sessions_cohort ON class_sessions (cohort, starts_at);
      CREATE TABLE IF NOT EXISTS attendance (
        session_id INTEGER NOT NULL REFERENCES class_sessions(id) ON DELETE CASCADE,
        userid TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('present', 'late', 'absent')),
        marked_by TEXT NOT NULL,
        marked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (session_id, userid)
      );
      CREATE INDEX IF NOT EXISTS idx_attendance_userid ON attendance (userid);

      -- Course certificates. Anyone holding the code can check one; a mistake is revoked, never deleted.
      CREATE TABLE IF NOT EXISTS certificates (
        id SERIAL PRIMARY KEY,
        code TEXT UNIQUE NOT NULL,
        userid TEXT NOT NULL,
        student TEXT NOT NULL,
        course TEXT NOT NULL,
        cohort TEXT NOT NULL DEFAULT '',
        issued_on DATE NOT NULL,
        remark TEXT NOT NULL DEFAULT '',
        issued_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        revoked_at TIMESTAMPTZ,
        revoked_by TEXT,
        revoke_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_certificates_userid ON certificates (userid);

      -- Automatic WhatsApp class reminders and absence check-ins (services/academy.ts).
      ALTER TABLE class_sessions ADD COLUMN IF NOT EXISTS reminded_at TIMESTAMPTZ;
      ALTER TABLE attendance ADD COLUMN IF NOT EXISTS alerted_at TIMESTAMPTZ;

      -- Syllabus progress per batch (a batch is a cohort linked to one course).
      CREATE TABLE IF NOT EXISTS batch_courses (
        cohort TEXT PRIMARY KEY,
        course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_by TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS syllabus_progress (
        cohort TEXT NOT NULL,
        course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
        item_key TEXT NOT NULL,
        covered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        covered_by TEXT NOT NULL,
        PRIMARY KEY (cohort, course_id, item_key)
      );

      -- Student doubts / tickets per lab or note, with optional AI-drafted instructor replies.
      CREATE TABLE IF NOT EXISTS doubts (
        id SERIAL PRIMARY KEY,
        userid TEXT NOT NULL,
        student TEXT NOT NULL,
        cohort TEXT NOT NULL DEFAULT '',
        pool TEXT NOT NULL DEFAULT '',
        note_id INTEGER REFERENCES notes(id) ON DELETE SET NULL,
        subject TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'resolved')),
        draft TEXT,
        draft_error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_doubts_status_updated ON doubts (status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_doubts_userid ON doubts (userid, updated_at DESC);
      CREATE TABLE IF NOT EXISTS doubt_messages (
        id SERIAL PRIMARY KEY,
        doubt_id INTEGER NOT NULL REFERENCES doubts(id) ON DELETE CASCADE,
        author TEXT NOT NULL,
        from_staff BOOLEAN NOT NULL DEFAULT FALSE,
        body TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_doubt_messages_doubt ON doubt_messages (doubt_id, id);

      -- Batch module feedback surveys and student responses.
      CREATE TABLE IF NOT EXISTS feedback_surveys (
        id SERIAL PRIMARY KEY,
        cohort TEXT NOT NULL,
        title TEXT NOT NULL,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_feedback_surveys_cohort ON feedback_surveys (cohort, id DESC);
      CREATE TABLE IF NOT EXISTS feedback_responses (
        survey_id INTEGER NOT NULL REFERENCES feedback_surveys(id) ON DELETE CASCADE,
        userid TEXT NOT NULL,
        rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
        pace TEXT NOT NULL DEFAULT 'right' CHECK (pace IN ('slow', 'right', 'fast')),
        liked TEXT NOT NULL DEFAULT '',
        improve TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (survey_id, userid)
      );

      -- Placement and internship board: student career profiles, openings and applications.
      CREATE TABLE IF NOT EXISTS student_profiles (
        userid TEXT PRIMARY KEY,
        headline TEXT NOT NULL DEFAULT '',
        skills TEXT NOT NULL DEFAULT '',
        experience TEXT NOT NULL DEFAULT '',
        resume_url TEXT NOT NULL DEFAULT '',
        github_url TEXT NOT NULL DEFAULT '',
        linkedin_url TEXT NOT NULL DEFAULT '',
        open_to_work BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS placement_jobs (
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        company TEXT NOT NULL,
        location TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'job' CHECK (kind IN ('job', 'internship')),
        mode TEXT NOT NULL DEFAULT 'onsite' CHECK (mode IN ('onsite', 'hybrid', 'remote')),
        ctc TEXT NOT NULL DEFAULT '',
        skills TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        apply_by DATE,
        cohorts TEXT[] NOT NULL DEFAULT '{}',
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS placement_applications (
        id SERIAL PRIMARY KEY,
        job_id INTEGER NOT NULL REFERENCES placement_jobs(id) ON DELETE CASCADE,
        userid TEXT NOT NULL,
        student TEXT NOT NULL,
        cohort TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'shortlisted', 'interview', 'offered', 'placed', 'rejected')),
        admin_note TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (job_id, userid)
      );
      CREATE INDEX IF NOT EXISTS idx_placement_apps_userid ON placement_applications (userid);

      -- Red Hat certification exam centre slots and student seat bookings.
      CREATE TABLE IF NOT EXISTS exam_slots (
        id SERIAL PRIMARY KEY,
        exam_code TEXT NOT NULL,
        title TEXT NOT NULL,
        starts_at TIMESTAMPTZ NOT NULL,
        minutes INTEGER NOT NULL DEFAULT 180 CHECK (minutes BETWEEN 30 AND 600),
        seats INTEGER NOT NULL CHECK (seats BETWEEN 1 AND 100),
        room TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS exam_bookings (
        id SERIAL PRIMARY KEY,
        slot_id INTEGER NOT NULL REFERENCES exam_slots(id) ON DELETE RESTRICT,
        userid TEXT NOT NULL,
        student TEXT NOT NULL,
        cohort TEXT NOT NULL DEFAULT '',
        redhat_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'confirmed', 'cancelled', 'completed')),
        result TEXT NOT NULL DEFAULT 'pending' CHECK (result IN ('pending', 'pass', 'fail', 'noshow')),
        score INTEGER CHECK (score IS NULL OR score BETWEEN 0 AND 300),
        admin_note TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (slot_id, userid)
      );
      CREATE INDEX IF NOT EXISTS idx_exam_bookings_userid ON exam_bookings (userid);

      -- Corporate training clients linked to cohorts, with shareable read-only HR report codes.
      CREATE TABLE IF NOT EXISTS corporate_clients (
        id SERIAL PRIMARY KEY,
        company TEXT NOT NULL,
        contact_name TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        cohorts TEXT[] NOT NULL DEFAULT '{}',
        portal_code TEXT UNIQUE NOT NULL,
        portal_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        note TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      -- Auto-graded practice exams via the QEMU guest agent (docs/GRADING-PLAN.md, services/grading.ts).
      ALTER TABLE notes ADD COLUMN IF NOT EXISTS checks TEXT;
      ALTER TABLE exam_attempts ADD COLUMN IF NOT EXISTS note_id INTEGER REFERENCES notes(id) ON DELETE SET NULL;
      ALTER TABLE exam_attempts ADD COLUMN IF NOT EXISTS rebuilt BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE exam_attempts ADD COLUMN IF NOT EXISTS agent_ok JSONB;
      ALTER TABLE exam_attempts ADD COLUMN IF NOT EXISTS grade_state TEXT CHECK (grade_state IN ('queued', 'running', 'done', 'error'));
      ALTER TABLE exam_attempts ADD COLUMN IF NOT EXISTS grade JSONB;
      CREATE INDEX IF NOT EXISTS idx_exam_attempts_grading ON exam_attempts (grade_state) WHERE grade_state IN ('queued', 'running');
      -- The student's Done/Review marks by task position (validated by readMarks: at most 200 entries).
      ALTER TABLE exam_attempts ADD COLUMN IF NOT EXISTS marks JSONB;
    `);
    client.release();
    logger.info('Database connection established successfully');
  } catch (error) {
    logger.error('Failed to connect to database', error);
    throw error;
  }
}

// Query helper with error handling
export async function query(text: string, params?: any[]) {
  const start = Date.now();
  try {
    const result = await pool.query(text, params);
    const duration = Date.now() - start;
    logger.debug({ text, duration, rows: result.rowCount }, 'Executed query');
    return result;
  } catch (error) {
    logger.error('Database query error', { text, error });
    throw error;
  }
}

// Get a client from the pool
export async function getClient() {
  return await pool.connect();
}

// Close all connections
export async function closePool(): Promise<void> {
  await pool.end();
  logger.info('Database pool closed');
}

