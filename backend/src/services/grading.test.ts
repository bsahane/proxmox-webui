import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildMachineScript,
  GRADING_LOCK_MAX_MINUTES,
  lockedPools,
  parseChecks,
  parseMachineOutput,
  passThreshold,
  shouldAutoGradeAttempt,
} from './grading.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REAL_CHECKS_PATH = resolve(__dirname, '../../../docs/papers/rhcsa-practice-1.checks');

test('parseChecks: parses all 27 checks and 300 points of rhcsa-practice-1.checks', () => {
  const raw = readFileSync(REAL_CHECKS_PATH, 'utf8');
  const parsed = parseChecks(raw);
  assert.ok(!('error' in parsed), 'error' in parsed ? `${parsed.line}: ${parsed.error}` : '');
  if ('error' in parsed) return;
  assert.equal(parsed.checks.length, 27);
  assert.equal(parsed.maxScore, 300);
  assert.equal(passThreshold(parsed.maxScore), 210);
  assert.deepEqual([...new Set(parsed.checks.map((c) => c.machine))], ['node1', 'node2']);
});

test('parseChecks: reports exact line number on malformed headers or empty check bodies', () => {
  assert.deepEqual(parseChecks('   \n  '), { checks: [], maxScore: 0, paramsSpec: {} });
  const beforeHeader = parseChecks('echo stray\n## 1 node1 10 Title\ntrue');
  assert.ok('error' in beforeHeader && beforeHeader.line === 1);

  const badHeader = parseChecks('# comment\n## one node1 10 Bad task\ntrue');
  assert.ok('error' in badHeader && badHeader.line === 2);

  const emptyBody = parseChecks('## 1 node1 10 Empty body\n# only a comment\n## 2 node1 10 Next\ntrue');
  assert.ok('error' in emptyBody && emptyBody.line === 1);
});

test('buildMachineScript + parseMachineOutput: executes heredocs and top-level exits safely, rejects missing END', () => {
  const checks = [
    { index: 0, script: '[ "$EL_IP_utility" = "172.25.250.254" ]' },
    { index: 1, script: 'exit 1\necho unreachable' },
    {
      index: 2,
      script: `sh - <<'INNER'\n[ "$EL_IP_node2" = "172.25.250.12" ] || exit 1\nINNER`,
    },
  ];
  const nonce = 'nonce_test_1234';
  const script = buildMachineScript(checks, { utility: '172.25.250.254', node2: '172.25.250.12' }, nonce);

  // Execute the generated bash script in a local subshell (without timeout if macOS lacks GNU timeout).
  const portable = script.replaceAll('timeout 30s /bin/bash', '/bin/bash');
  const stdout = execFileSync('/bin/bash', ['-s'], { input: portable, encoding: 'utf8' });

  const map = parseMachineOutput(stdout, [0, 1, 2], nonce);
  assert.ok(map !== null);
  assert.equal(map?.get(0), true);
  assert.equal(map?.get(1), false);
  assert.equal(map?.get(2), true);

  // Cut-off output (missing END) must return null so the machine is marked not-graded, never 0.
  const truncated = stdout.replace(`${nonce} END`, '');
  assert.equal(parseMachineOutput(truncated, [0, 1, 2], nonce), null);
  // Missing check index also returns null.
  assert.equal(parseMachineOutput(stdout, [0, 1, 2, 99], nonce), null);
});

test('shouldAutoGradeAttempt: enforces ended, < 30m window, hasChecks, ungraded, and newest-on-lab', () => {
  const now = 1_800_000_000_000;
  const base = {
    id: 10,
    endedAtMs: now - 60_000,
    hasChecks: true,
    gradeState: null as string | null,
    isNewestForLab: true,
  };
  assert.equal(shouldAutoGradeAttempt(base, now), true);
  assert.equal(shouldAutoGradeAttempt({ ...base, gradeState: 'queued' }, now), true);
  assert.equal(shouldAutoGradeAttempt({ ...base, gradeState: 'done' }, now), false);
  assert.equal(shouldAutoGradeAttempt({ ...base, hasChecks: false }, now), false);
  assert.equal(shouldAutoGradeAttempt({ ...base, isNewestForLab: false }, now), false);
  assert.equal(shouldAutoGradeAttempt({ ...base, endedAtMs: now + 5000 }, now), false);
  assert.equal(shouldAutoGradeAttempt({ ...base, endedAtMs: now - 31 * 60_000 }, now), false);
});

test('a grading lock expires once it has gone on too long past the attempt end', () => {
  const now = Date.parse('2026-12-26T12:00:00Z');
  const min = 60_000;
  const rows = [
    { pool: 'fresh', endedAtMs: now - 5 * min },
    { pool: 'edge', endedAtMs: now - GRADING_LOCK_MAX_MINUTES * min },
    { pool: 'wedged', endedAtMs: now - (GRADING_LOCK_MAX_MINUTES + 1) * min },
    { pool: 'bad-date', endedAtMs: NaN },
  ];
  assert.deepEqual([...lockedPools(rows, now)].sort(), ['edge', 'fresh']);
  assert.equal(lockedPools([], now).size, 0);
});
