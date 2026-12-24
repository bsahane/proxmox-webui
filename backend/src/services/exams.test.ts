import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readExamProgress, readExamStart } from './exams.js';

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
});
