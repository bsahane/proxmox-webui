import assert from 'node:assert/strict';
import { test } from 'node:test';
import { glance } from './glance.ts';

const student = (u, more) => ({ userid: `${u}@pve`, username: u, firstname: u, lastname: '', cohort: 'jan', enabled: true, expire: 0, ...more });
const enrolment = (u, more) => ({ userid: `${u}@pve`, student: u, batch: 'jan', course_id: 1, status: 'active', balance: 0, overdue: 0, ...more });
const lab = (u, more) => ({ username: `${u}@pve`, blueprint_id: 9, cohort: 'jan', machines: [{ status: 'running' }, { status: 'stopped' }], ...more });
const courses = [{ id: 1, blueprint_id: 9 }, { id: 2, blueprint_id: null }];
const flags = (rows) => Object.fromEntries(rows.map((r) => [r.name, r.flags]));

test('fees, labs and accounts are joined, and mismatches are flagged', () => {
  const rows = glance(
    [student('fine'), student('late'), student('nolab'), student('theory'), student('new'), student('left'), student('moved'), student('expired', { expire: 1 })],
    [lab('fine'), lab('late'), lab('nolab', { blueprint_id: 8 }), lab('left'), lab('moved'), lab('expired'), lab('ghost')],
    [
      enrolment('fine'),
      enrolment('late', { balance: 900, overdue: 300 }),
      enrolment('late', { course_id: 2, balance: 100 }),
      enrolment('nolab'),
      enrolment('theory', { course_id: 2 }),
      enrolment('left', { status: 'left' }),
      enrolment('moved', { status: 'completed' }),
      enrolment('moved', { course_id: 2 }),
      enrolment('expired'),
      enrolment('gone', { balance: 50 }),
    ],
    courses,
  );
  assert.deepEqual(flags(rows), {
    expired: ['spareLab'],
    fine: [],
    ghost: ['spareLab'],
    gone: [], // no account to give a lab to
    late: ['overdue'],
    left: ['spareLab'],
    moved: ['spareLab'], // finished the course it came with, still on another
    new: ['notEnrolled'],
    nolab: ['noLab'],
    theory: [],
  });
  const late = rows.find((r) => r.name === 'late');
  assert.deepEqual([late.balance, late.overdue, late.on, late.machines, late.enrolments.length], [1000, 300, 1, 2, 2]);
  assert.equal(rows.find((r) => r.name === 'gone').account, 'deleted');
});

test('when Proxmox can’t be asked, nothing is concluded from the gap', () => {
  const [r] = glance(undefined, undefined, [enrolment('a', { overdue: 5 })], courses);
  assert.deepEqual([r.account, r.flags], [null, ['overdue']]);
});
