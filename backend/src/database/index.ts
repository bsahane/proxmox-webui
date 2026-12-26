import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';
import { MIGRATIONS_DIR, pendingMigrations, planMigrations } from './migrations.js';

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

// Advisory lock key for the migration run (any constant; only this app uses it).
const MIGRATION_LOCK = 7406517;

// Applies the pending files in backend/database/migrations/, in order, each in its own transaction.
// The advisory lock lets several processes (replicas, parallel test files) boot at once safely.
// ponytail: no checksums (editing an applied file does nothing: add a new file), no down migrations
// (restore a backup instead), and CREATE INDEX CONCURRENTLY can't run inside the per-file transaction.
export async function initDatabase(): Promise<void> {
  let client: pg.PoolClient | undefined;
  let broken: Error | undefined;
  try {
    client = await pool.connect();
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      const { rows } = await client.query<{ version: number }>('SELECT version FROM schema_migrations');
      const todo = pendingMigrations(planMigrations(readdirSync(MIGRATIONS_DIR)), rows.map((r) => r.version));
      for (const m of todo) {
        const sql = readFileSync(new URL(m.file, MIGRATIONS_DIR), 'utf8');
        try {
          await client.query('BEGIN');
          await client.query(sql);
          await client.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [m.version, m.name]);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw new Error(`Migration ${m.file} failed: ${(error as Error).message}`, { cause: error });
        }
        logger.info(`Applied migration ${m.file}`);
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK]);
    }
    logger.info('Database connection established successfully');
  } catch (error) {
    broken = error as Error;
    logger.error('Failed to connect to or migrate the database', error);
    throw error;
  } finally {
    // A failed run discards the connection, so no half-open transaction or lock returns to the pool.
    client?.release(broken);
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

