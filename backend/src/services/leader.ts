import type pg from 'pg';
import { getClient } from '../database/index.js';
import { logger } from '../utils/logger.js';

/**
 * Background loop heartbeats & non-blocking PostgreSQL advisory leader locks.
 *
 * Ensures running >1 backend replica never double-fires cron alerts, autoscaler actions,
 * or practice-exam grading ticks, while exposing per-loop liveness on `GET /health/detailed`.
 */

export const LOOP_NAMES = ['scheduler', 'pointsMeter', 'autoscaler', 'outbox', 'desk', 'grader'] as const;
export type LoopName = (typeof LOOP_NAMES)[number];

export const LOOP_EXPECTED_INTERVAL_MS: Record<LoopName, number> = {
  scheduler: 60_000,
  pointsMeter: 15_000,
  autoscaler: 30_000,
  outbox: 5_000,
  desk: 10_000,
  grader: 15_000,
};

export const LEADER_LOCKS = {
  scheduler: 7_406_601,
  autoscaler: 7_406_602,
  grader: 7_406_603,
} as const;

const bootedAtMs = Date.now();
const lastTicks = new Map<LoopName, number>();

/** Stamp the latest tick timestamp for a background loop. */
export function recordLoopHeartbeat(name: LoopName, atMs = Date.now()): void {
  lastTicks.set(name, atMs);
}

export interface LoopHeartbeatStatus {
  lastTickAt: string | null;
  ageMs: number | null;
  healthy: boolean;
}

/**
 * Snapshot all 6 background loops for `/health/detailed`.
 * A loop is healthy if it ticked within 3x its expected interval (min 90s slack) or if the
 * process is still within its initial startup grace window before the first cron interval fires.
 */
export function getLoopHeartbeats(nowMs = Date.now()): Record<LoopName, LoopHeartbeatStatus> {
  const out = {} as Record<LoopName, LoopHeartbeatStatus>;
  for (const name of LOOP_NAMES) {
    const tickMs = lastTicks.get(name);
    const maxSilenceMs = Math.max(LOOP_EXPECTED_INTERVAL_MS[name] * 3, 90_000);
    if (tickMs === undefined) {
      const withinBootGrace = nowMs - bootedAtMs <= maxSilenceMs;
      out[name] = {
        lastTickAt: null,
        ageMs: null,
        healthy: withinBootGrace,
      };
    } else {
      const ageMs = Math.max(0, nowMs - tickMs);
      out[name] = {
        lastTickAt: new Date(tickMs).toISOString(),
        ageMs,
        healthy: ageMs <= maxSilenceMs,
      };
    }
  }
  return out;
}

/**
 * Attempt to acquire a non-blocking session-level Postgres advisory lock (`pg_try_advisory_lock`)
 * for `lockId`, run `fn` if acquired, and release the lock cleanly in `finally`.
 *
 * Uses a session lock rather than `pg_try_advisory_xact_lock` so long-running Proxmox calls
 * inside `scheduler`, `autoscaler`, or `grader` never hold open an idle Postgres transaction.
 */
export async function withLeaderLock<T>(
  lockId: number,
  fn: () => Promise<T>,
): Promise<{ acquired: true; result: T } | { acquired: false }> {
  let client: pg.PoolClient | undefined;
  let broken: Error | undefined;
  let locked = false;
  try {
    client = await getClient();
    const got = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [lockId]);
    locked = Boolean(got.rows[0]?.locked);
    if (!locked) {
      return { acquired: false };
    }
    const result = await fn();
    return { acquired: true, result };
  } finally {
    if (client && locked) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [lockId]);
      } catch (e) {
        broken = e as Error;
        logger.warn(`Failed to release advisory leader lock ${lockId}: ${broken.message}`);
      }
    }
    client?.release(broken);
  }
}
