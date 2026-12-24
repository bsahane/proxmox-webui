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

