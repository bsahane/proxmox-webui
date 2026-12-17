// Needs PostgreSQL: POSTGRES_HOST=localhost POSTGRES_PORT=5433 POSTGRES_PASSWORD=… npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { initDatabase, query, closePool } from '../database/index.js';
import { defineJob, enqueue, resume, getJob, type Job } from './jobs.js';

const admin = { username: 'test@pve', ticket: 'PVE:test@pve:0::x', csrf: '' };

async function until(id: string, ...statuses: Job['status'][]): Promise<Job> {
  for (let i = 0; i < 100; i++) {
    const j = await getJob(id);
    if (j && statuses.includes(j.status)) return j;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`job ${id} never reached ${statuses.join('/')}`);
}

after(async () => {
  await query(`DELETE FROM jobs WHERE created_by = $1`, [admin.username]);
  await closePool();
});

test('a failed job resumes from the failed step and skips finished ones', async () => {
  await initDatabase();
  const runs = { a: 0, b: 0 };
  defineJob('test-resume', async (ctx) => {
    await ctx.step('a', async () => {
      runs.a++;
    });
    await ctx.step('b', async () => {
      runs.b++;
      if (runs.b === 1) throw new Error('boom');
    });
  });

  const id = await enqueue('test-resume', {}, admin);
  const failed = await until(id, 'failed', 'done');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'boom');
  assert.deepEqual(failed.steps.map((s) => [s.label, s.status]), [['a', 'done'], ['b', 'failed']]);

  assert.equal(await resume(id, admin), true);
  const done = await until(id, 'done', 'failed');
  assert.equal(done.status, 'done');
  assert.deepEqual(runs, { a: 1, b: 2 });
  assert.deepEqual(done.steps.map((s) => s.status), ['done', 'done']);

  assert.equal(await resume(id, admin), false, 'a finished job cannot be resumed');
});
