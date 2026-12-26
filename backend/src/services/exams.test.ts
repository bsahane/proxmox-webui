import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readExamProgress, readExamStart, readMarks } from './exams.js';

test('exam start: accepts a lab or none, refuses bad pools and time limits', () => {
  assert.deepEqual(readExamStart({ pool: 'rhcsa-9-asha', minutes: 180, paper: ' Paper A ', tasksTotal: 10 }), {
    pool: 'rhcsa-9-asha',
    minutes: 180,
    paper: 'Paper A',
    tasksTotal: 10,
  });
  assert.deepEqual(readExamStart({ minutes: 10 }), { pool: '', minutes: 10, paper: null, tasksTotal: 0 });
  for (const bad of [null, {}, { minutes: 9 }, { minutes: 601 }, { minutes: '60' }, { minutes: 60, pool: 'a/b' }, { minutes: 60, pool: 5 }, { minutes: 60, tasksTotal: 201 }])
    assert.ok('error' in readExamStart(bad), JSON.stringify(bad));
});

test('exam progress: counts must fit the paper, and only `true` ends it', () => {
  assert.deepEqual(readExamProgress({ tasksTotal: 3, tasksDone: 2, tasksReview: 1 }), { tasksTotal: 3, tasksDone: 2, tasksReview: 1, end: false });
  assert.equal((readExamProgress({ tasksTotal: 0, tasksDone: 0, tasksReview: 0, end: 'yes' }) as { end: boolean }).end, false);
  for (const bad of [null, {}, { tasksTotal: 3, tasksDone: 3, tasksReview: 1 }, { tasksTotal: 3, tasksDone: -1, tasksReview: 0 }])
    assert.ok('error' in readExamProgress(bad), JSON.stringify(bad));
  assert.deepEqual(readExamProgress({ tasksTotal: 3, tasksDone: 1, tasksReview: 0, marks: { 0: 'done' } }), {
    tasksTotal: 3, tasksDone: 1, tasksReview: 0, end: false, marks: { 0: 'done' },
  });
  assert.ok('error' in readExamProgress({ tasksTotal: 3, tasksDone: 0, tasksReview: 0, marks: { 0: 'maybe' } }));
});

test('exam marks: done or review for tasks 0-199 only, nothing else stored', () => {
  assert.deepEqual(readMarks({ '0': 'done', '07': 'review' }), { 0: 'done', 7: 'review' });
  assert.deepEqual(readMarks({}), {});
  const tooMany = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [String(i), 'done']));
  for (const bad of [null, 'done', ['done'], { 200: 'done' }, { '-1': 'done' }, { x: 'done' }, { 1: 'yes' }, { 1: { a: 1 } }, tooMany])
    assert.equal(readMarks(bad), null, JSON.stringify(bad).slice(0, 40));
});
