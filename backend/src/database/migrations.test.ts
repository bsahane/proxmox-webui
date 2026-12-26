// Needs PostgreSQL (last test): POSTGRES_HOST=localhost POSTGRES_PORT=5433 POSTGRES_PASSWORD=… npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { MIGRATIONS_DIR, pendingMigrations, planMigrations } from './migrations.js';
import { closePool, initDatabase, query } from './index.js';

after(async () => {
  await closePool();
});

test('migrations run in version order and ignore files that are not .sql', () => {
  const plan = planMigrations(['010_ten.sql', 'README.md', '002_two.sql', '001_baseline.sql']);
  assert.deepEqual(plan.map((m) => m.version), [1, 2, 10]);
  assert.deepEqual(plan[0], { version: 1, name: 'baseline', file: '001_baseline.sql' });
});

test('a badly named or duplicate migration stops the run', () => {
  assert.throws(() => planMigrations(['1_short.sql']), /must be named like/);
  assert.throws(() => planMigrations(['002_Add-Column.sql']), /must be named like/);
  assert.throws(() => planMigrations(['002_a.sql', '002_b.sql']), /share version 002/);
});

test('only migrations not yet recorded are pending', () => {
  const plan = planMigrations(['001_a.sql', '002_b.sql', '003_c.sql']);
  assert.deepEqual(pendingMigrations(plan, [1, 3]).map((m) => m.file), ['002_b.sql']);
  assert.deepEqual(pendingMigrations(plan, []).length, 3);
});

test('the shipped migrations directory is valid and starts with the baseline', () => {
  const plan = planMigrations(readdirSync(MIGRATIONS_DIR));
  assert.equal(plan[0]?.file, '001_baseline.sql');
});

// Each call holds its own pooled connection, so the 2nd and 3rd only finish if the 1st unlocks.
test('concurrent initDatabase calls serialise on the lock and record every migration', { timeout: 30_000 }, async () => {
  await Promise.all([initDatabase(), initDatabase(), initDatabase()]);
  const { rows } = await query(`SELECT version FROM schema_migrations ORDER BY version`);
  const shipped = planMigrations(readdirSync(MIGRATIONS_DIR)).map((m) => m.version);
  assert.deepEqual(rows.map((r) => r.version), shipped);
});
