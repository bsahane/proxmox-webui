// Run with `npm test` (Node strips the types itself).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTasks } from './exam-tasks.ts';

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
