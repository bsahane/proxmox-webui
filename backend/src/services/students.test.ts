import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cohortOf, generatePassword, groupList, studentProblems, withCohort } from './students.js';

test('group lists parse from either Proxmox shape', () => {
  assert.deepEqual(groupList('cohort-a,admins'), ['cohort-a', 'admins']);
  assert.deepEqual(groupList(['cohort-a']), ['cohort-a']);
  assert.deepEqual(groupList(''), []);
  assert.deepEqual(groupList(undefined), []);
});

test('moving cohorts swaps only the cohort group', () => {
  assert.equal(cohortOf(['admins', 'cohort-rhcsa-jan']), 'rhcsa-jan');
  assert.equal(cohortOf(['admins']), null);
  assert.deepEqual(withCohort(['admins', 'cohort-old'], 'new'), ['admins', 'cohort-new']);
  assert.deepEqual(withCohort([], 'new'), ['cohort-new']);
});

test('import rows are checked before anything is created', () => {
  assert.deepEqual(studentProblems({ username: 'alice', email: 'a@example.com' }), []);
  assert.equal(studentProblems({ username: 'Alice' }).length, 1);
  assert.equal(studentProblems({ username: 'a' }).length, 1);
  assert.match(studentProblems({ username: 'root' })[0], /reserved/);
  assert.match(studentProblems({ username: 'bob', email: 'not-an-email' })[0], /email/);
  assert.equal(studentProblems({ username: 'bob@pve' }).length, 1, 'realm is added by the app, never typed');
});

test('passwords are long, unambiguous and different', () => {
  const a = generatePassword();
  assert.equal(a.length, 14);
  assert.doesNotMatch(a, /[0O1lI]/);
  assert.notEqual(a, generatePassword());
});
