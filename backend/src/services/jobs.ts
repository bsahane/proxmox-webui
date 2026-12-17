import { query } from '../database/index.js';
import { asAdmin, pveError, renewSession, type AdminSession, type Pve } from './proxmox.js';
import { logger } from '../utils/logger.js';

/**
 * Long-running admin work (provision a class, destroy a lab, …) that survives page reloads.
 *
 * Jobs run as the admin who started them: their Proxmox ticket is kept in memory only, never in
 * the database. If the backend restarts, the ticket is gone and the job waits for an admin to
 * press Resume (which hands over a fresh ticket). Steps are named and recorded, so a resumed job
 * skips the steps that already finished; each step must also be safe to re-run if it was cut
 * off half-way ("ensure X exists", not "create X").
 */

export interface Step {
  label: string;
  status: 'running' | 'done' | 'failed';
  error?: string;
}

export interface Job {
  id: string;
  kind: string;
  payload: Record<string, unknown>;
  status: 'queued' | 'running' | 'waiting_for_admin' | 'done' | 'failed' | 'cancelled';
  steps: Step[];
  error: string | null;
  created_by: string;
  created_at: string;
  finished_at: string | null;
}

export interface JobContext {
  job: Job;
  /** A Proxmox client acting as the admin; renews their ticket when it gets old. */
  api(): Promise<Pve>;
  /** Run `fn` once under `label`. Skipped if a previous run of this job already finished it. */
  step(label: string, fn: () => Promise<void>): Promise<void>;
}

type Handler = (ctx: JobContext) => Promise<void>;

const RENEW_AFTER_MS = 15 * 60_000;
const handlers = new Map<string, Handler>();
const sessions = new Map<string, AdminSession>(); // job id → admin ticket, memory only

/** Thrown inside a job when it was cancelled; per-item error handling must rethrow it. */
export class Cancelled extends Error {}

export function defineJob(kind: string, handler: Handler): void {
  handlers.set(kind, handler);
}

export async function enqueue(kind: string, payload: object, session: Omit<AdminSession, 'renewedAt'>): Promise<string> {
  if (!handlers.has(kind)) throw new Error(`Unknown job kind: ${kind}`);
  const r = await query('INSERT INTO jobs (kind, payload, created_by) VALUES ($1, $2, $3) RETURNING id', [kind, payload, session.username]);
  const id: string = r.rows[0].id;
  sessions.set(id, { ...session, renewedAt: Date.now() });
  kick();
  return id;
}

/**
 * A job the app proposes on its own (no admin signed in, so no ticket): it starts paused, and an
 * admin pressing Resume on the Jobs page is both the confirmation and the ticket it runs with.
 */
export async function proposeJob(kind: string, payload: object, createdBy: string): Promise<string> {
  if (!handlers.has(kind)) throw new Error(`Unknown job kind: ${kind}`);
  const r = await query(`INSERT INTO jobs (kind, payload, created_by, status) VALUES ($1, $2, $3, 'waiting_for_admin') RETURNING id`, [kind, payload, createdBy]);
  return r.rows[0].id;
}

/** Restart a paused or failed job with the caller's ticket. Finished steps are skipped. */
export async function resume(id: string, session: Omit<AdminSession, 'renewedAt'>): Promise<boolean> {
  const r = await query(
    `UPDATE jobs SET status = 'queued', error = NULL, finished_at = NULL
     WHERE id = $1 AND status IN ('waiting_for_admin', 'failed') RETURNING id`,
    [id],
  );
  if (!r.rowCount) return false;
  sessions.set(id, { ...session, renewedAt: Date.now() });
  kick();
  return true;
}

/** A running job stops before its next step; the step in progress is allowed to finish. */
export async function cancel(id: string): Promise<boolean> {
  const r = await query(
    `UPDATE jobs SET status = 'cancelled', finished_at = NOW()
     WHERE id = $1 AND status IN ('queued', 'running', 'waiting_for_admin', 'failed') RETURNING id`,
    [id],
  );
  sessions.delete(id);
  return Boolean(r.rowCount);
}

export async function getJob(id: string): Promise<Job | null> {
  return (await query('SELECT * FROM jobs WHERE id = $1', [id])).rows[0] ?? null;
}

// ponytail: newest 50 only; add paging when the Jobs page needs history.
export async function listJobs(): Promise<Job[]> {
  return (await query('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 50')).rows;
}

/** On boot: tickets were in memory, so anything unfinished now needs an admin to resume it. */
export async function recoverJobs(): Promise<void> {
  const r = await query(`UPDATE jobs SET status = 'waiting_for_admin' WHERE status IN ('queued', 'running')`);
  if (r.rowCount) logger.warn(`${r.rowCount} admin job(s) were interrupted by a restart and are waiting for an admin to resume them`);
}

// ponytail: one job at a time in this process. Parallelism (e.g. several clones) belongs inside a job.
let busy = false;

function kick(): void {
  if (busy) return;
  busy = true;
  drain()
    .catch((e) => logger.error(`Job runner error: ${(e as Error).message}`))
    .finally(() => {
      busy = false;
    });
}

async function drain(): Promise<void> {
  for (;;) {
    const ids = [...sessions.keys()];
    if (!ids.length) return;
    const r = await query(
      `UPDATE jobs SET status = 'running'
       WHERE id = (SELECT id FROM jobs WHERE status = 'queued' AND id = ANY($1::uuid[])
                   ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING *`,
      [ids],
    );
    if (!r.rows[0]) return;
    await run(r.rows[0] as Job);
  }
}

async function run(job: Job): Promise<void> {
  const steps = job.steps;
  const saveSteps = () => query('UPDATE jobs SET steps = $2 WHERE id = $1', [job.id, JSON.stringify(steps)]);

  const ctx: JobContext = {
    job,
    async api() {
      let s = sessions.get(job.id);
      if (!s) throw new Cancelled();
      if (Date.now() - s.renewedAt > RENEW_AFTER_MS) {
        s = await renewSession(s);
        sessions.set(job.id, s);
      }
      return asAdmin(s);
    },
    async step(label, fn) {
      let entry = steps.find((x) => x.label === label);
      if (entry?.status === 'done') return;
      if ((await getJob(job.id))?.status === 'cancelled') throw new Cancelled();
      if (!entry) steps.push((entry = { label, status: 'running' }));
      entry.status = 'running';
      delete entry.error;
      await saveSteps();
      try {
        await fn();
        entry.status = 'done';
      } catch (e) {
        entry.status = 'failed';
        entry.error = pveError(e);
        throw e;
      } finally {
        await saveSteps();
      }
    },
  };

  try {
    const handler = handlers.get(job.kind);
    if (!handler) throw new Error(`Unknown job kind: ${job.kind}`);
    await handler(ctx);
    await query(`UPDATE jobs SET status = 'done', finished_at = NOW() WHERE id = $1 AND status = 'running'`, [job.id]);
  } catch (e) {
    if (!(e instanceof Cancelled)) {
      await query(`UPDATE jobs SET status = 'failed', error = $2, finished_at = NOW() WHERE id = $1 AND status = 'running'`, [
        job.id,
        pveError(e),
      ]);
      logger.warn(`Job ${job.kind} ${job.id} failed: ${pveError(e)}`);
    }
  } finally {
    sessions.delete(job.id); // a retry must bring a fresh ticket
  }
}
