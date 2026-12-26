// Run with `npm test` (Node strips the types itself).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAttemptParams, localDeadline, parseTasks } from './exam-tasks.ts';

const titles = (md) => parseTasks(md).map((t) => t.title);

test('numbered headings are the tasks; parts, prose and code are not', () => {
  const md = '# Paper\n\n2 hours\n\n## Part 1\n### 1. Set `hostname`\n```\n# 2. a comment\n```\n### 2) Repos ###\n## Part 2\n### Task 3: LVM\n### Question 4\n### 2 hours left';
  assert.deepEqual(titles(md), ['1. Set hostname', '2) Repos', 'Task 3: LVM', 'Question 4']);
  assert.equal(parseTasks(md)[0].line, 6);
});

test('without numbers, the most used heading level is the tasks', () => {
  assert.deepEqual(titles('# Paper\r\n## Network\r\n### hint\r\n## Users\r\n## Swap'), ['Network', 'Users', 'Swap']);
});

test('nothing to track when there are no headings, or only one', () => {
  assert.deepEqual(titles('# Paper\n\nDo this.\n\n## Notes'), []);
  assert.deepEqual(titles(''), []);
});

test('a longer fence is not closed by a shorter one inside it', () => {
  assert.deepEqual(titles('````\n```\n### 1. no\n```\n````\n### 1. a\n### 2. b'), ['1. a', '2. b']);
});

test('the countdown follows the server deadline, whatever the device clock says', () => {
  const ends = '2026-12-26T12:00:00.000Z';
  const serverNow = '2026-12-26T10:00:00.000Z';
  // Device clock 90 s fast: the local deadline is 90 s later on that clock, so the same time is left.
  const fast = Date.parse(serverNow) + 90_000;
  assert.equal(localDeadline(ends, serverNow, fast) - fast, 2 * 3600_000);
  const slow = Date.parse(serverNow) - 300_000;
  assert.equal(localDeadline(ends, serverNow, slow) - slow, 2 * 3600_000);
  // No server time (old answer): fall back to the deadline as given.
  assert.equal(localDeadline(ends, undefined, fast), Date.parse(ends));
});

test('applyAttemptParams replaces {{NAME}} tokens cleanly and leaves unknown or lowercase braces untouched', () => {
  const md = [
    '# Task 1: Bind httpd on port {{PORT}}',
    'Create user `{{USER}}` with LV `{{LV_SIZE_1}}` and leave `{{UNSET}}`, `{{port}}`, and `{PORT}` alone.',
    'Check `{{TOSTRING}}` does not read Object.prototype.',
  ].join('\n');
  assert.equal(
    applyAttemptParams(md, { PORT: '8082', USER: 'natasha', LV_SIZE_1: '400M' }),
    [
      '# Task 1: Bind httpd on port 8082',
      'Create user `natasha` with LV `400M` and leave `{{UNSET}}`, `{{port}}`, and `{PORT}` alone.',
      'Check `{{TOSTRING}}` does not read Object.prototype.',
    ].join('\n'),
  );
  assert.equal(applyAttemptParams(md, null), md);
  assert.equal(applyAttemptParams(md, undefined), md);
  assert.equal(applyAttemptParams(md, {}), md);
});
