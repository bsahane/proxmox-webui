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
      CREATE UNIQUE INDEX IF NOT EXISTS uniq_pending_schedule
        ON autostop_schedules (vmid, node_name) WHERE status = 'pending';
      CREATE TABLE IF NOT EXISTS app_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        value JSONB NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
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
        node TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'provisioning'
          CHECK (status IN ('provisioning','ready','failed','destroying')),
        job_id UUID,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        ends_at TIMESTAMPTZ,
        UNIQUE (username, blueprint_id)
      );
      ALTER TABLE labs ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ;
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

