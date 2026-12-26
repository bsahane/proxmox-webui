// Needs PostgreSQL: POSTGRES_HOST=localhost POSTGRES_PORT=5433 POSTGRES_PASSWORD=… npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { closePool, initDatabase, query } from '../database/index.js';
import type { Pve } from './proxmox.js';
import { getContact } from './whatsapp.js';
import {
  createWalkInStudent,
  getPerson,
  listRosterCohorts,
  listRosterStudents,
  markStudentsProvisioned,
  removeCohortFromDb,
  removePersonFromDb,
} from './people.js';

const COHORT_A = 'peopletest-jan';
const COHORT_B = 'peopletest-feb';

async function cleanUp() {
  await query("DELETE FROM student_contacts WHERE userid LIKE 'peopletest_%'");
  await query("DELETE FROM people WHERE userid LIKE 'peopletest_%'");
  await query("DELETE FROM batches WHERE id LIKE 'peopletest-%'");
}

before(async () => {
  await initDatabase();
  await cleanUp();
});

after(async () => {
  await cleanUp();
  await closePool();
});

function fakePveClient(data: {
  groups: { groupid: string; comment?: string }[];
  users: Record<string, unknown>[];
}): Pve {
  return {
    get: async (url: string) => {
      if (url === 'access/groups') return { data: { data: data.groups } };
      if (url === 'access/users') return { data: { data: data.users } };
      throw new Error(`unexpected Proxmox call: ${url}`);
    },
  } as unknown as Pve;
}

test('walk-in student registration stores app-only person + WhatsApp contact and merges with Proxmox roster', async () => {
  // 1) Invalid walk-in input is rejected at the boundary
  const bad = await createWalkInStudent({ username: 'ROOT', cohort: COHORT_A }, 'counsellor@staff');
  assert.ok('error' in bad);

  // 2) Walk-in student created before any Proxmox account exists
  const created = await createWalkInStudent(
    {
      username: 'peopletest_walkin',
      firstname: 'Sneha',
      lastname: 'Kulkarni',
      email: 'sneha@example.com',
      phone: '+91 98765 43210',
      cohort: COHORT_A,
    },
    'priya@staff',
  );
  assert.ok(!('error' in created));
  assert.equal(created.student.userid, 'peopletest_walkin@pve');
  assert.equal(created.student.has_pve_account, false);
  assert.equal(created.student.phone, '919876543210');

  // Duplicate walk-in username is rejected with 409
  const dup = await createWalkInStudent({ username: 'peopletest_walkin', cohort: COHORT_A }, 'priya@staff');
  assert.ok('error' in dup && dup.status === 409);

  // Contact was saved to student_contacts
  const contact = await getContact('peopletest_walkin@pve');
  assert.equal(contact.phone, '919876543210');

  // 3) Without a Proxmox client, non-Proxmox staff still read batches & walk-in students from Postgres
  const dbOnlyCohorts = (await listRosterCohorts(null)).filter((c) => c.id.startsWith('peopletest-'));
  assert.deepEqual(dbOnlyCohorts.map((c) => c.id), [COHORT_A]);

  const dbOnlyStudents = (await listRosterStudents(null)).filter((s) => s.userid.startsWith('peopletest_'));
  assert.equal(dbOnlyStudents.length, 1);
  assert.equal(dbOnlyStudents[0].userid, 'peopletest_walkin@pve');
  assert.equal(dbOnlyStudents[0].has_pve_account, false);

  // 4) With a Proxmox client, Proxmox students/cohorts sync to DB and merge seamlessly with walk-ins
  const mockPve = fakePveClient({
    groups: [{ groupid: `cohort-${COHORT_B}`, comment: 'February Evening Batch' }],
    users: [
      {
        userid: 'peopletest_pve@pve',
        firstname: 'Rahul',
        lastname: 'Patil',
        email: 'rahul@example.com',
        enable: 1,
        expire: 0,
        groups: [`cohort-${COHORT_B}`],
      },
    ],
  });

  const mergedCohorts = (await listRosterCohorts(mockPve)).filter((c) => c.id.startsWith('peopletest-'));
  assert.deepEqual(mergedCohorts, [
    { id: COHORT_B, comment: 'February Evening Batch' },
    { id: COHORT_A, comment: '' },
  ]);

  const mergedStudents = (await listRosterStudents(mockPve)).filter((s) => s.userid.startsWith('peopletest_'));
  assert.deepEqual(
    mergedStudents.map((s) => ({ userid: s.userid, cohort: s.cohort, hasPve: s.has_pve_account })),
    [
      { userid: 'peopletest_pve@pve', cohort: COHORT_B, hasPve: true },
      { userid: 'peopletest_walkin@pve', cohort: COHORT_A, hasPve: false },
    ],
  );

  // 5) Subsequent DB-only reads (e.g. Counsellor/Accountant without Proxmox ticket) now include the synced Proxmox student too
  const failingPve = {
    get: async () => {
      throw new Error('403 Permission check failed');
    },
  } as unknown as Pve;
  const fallbackStudents = (await listRosterStudents(failingPve)).filter((s) => s.userid.startsWith('peopletest_'));
  assert.equal(fallbackStudents.length, 2);

  // 6) When lab_admin later provisions the walk-in student in Proxmox, has_pve_account flips to TRUE while preserving phone
  await markStudentsProvisioned(
    COHORT_A,
    0,
    [{ username: 'peopletest_walkin', firstname: 'Sneha', lastname: 'Kulkarni', email: 'sneha@example.com' }],
    ['peopletest_walkin@pve'],
  );
  const upgraded = await getPerson('peopletest_walkin@pve');
  assert.ok(upgraded);
  assert.equal(upgraded.has_pve_account, true);
  assert.equal(upgraded.phone, '919876543210');

  await removePersonFromDb('peopletest_walkin@pve');
  await removePersonFromDb('peopletest_pve@pve');
  await removeCohortFromDb(COHORT_A);
  await removeCohortFromDb(COHORT_B);
});
