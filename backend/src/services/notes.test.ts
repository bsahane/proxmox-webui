// Needs PostgreSQL: POSTGRES_HOST=localhost POSTGRES_PORT=5433 POSTGRES_PASSWORD=… npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { initDatabase, query, closePool } from '../database/index.js';
import { MAX_NOTE_BYTES, deleteNote, readNote, saveNote, visibleNoteBody, visibleNotes, type NoteInput } from './notes.js';

const T = 'notetest';
const [ann, ben] = [`${T}-ann@pve`, `${T}-ben@pve`];
const cleanup = async () => {
  await query(`DELETE FROM notes WHERE updated_by = $1`, [T]);
  await query(`DELETE FROM labs WHERE username LIKE '${T}-%'`);
  await query(`DELETE FROM blueprints WHERE slug LIKE '${T}-%'`);
};
after(async () => {
  await cleanup();
  await closePool();
});

test('readNote rejects bad input and never assumes who can see it', () => {
  const ok = { blueprintId: 1, kind: 'paper', title: ' Mock 1 ', body: '# Q1', everyone: false, labIds: [2, 2] };
  assert.deepEqual(readNote(ok), { ...ok, title: 'Mock 1', labIds: [2] });
  assert.deepEqual((readNote({ ...ok, everyone: true }) as NoteInput).labIds, []);
  for (const bad of [
    { blueprintId: '1' },
    { kind: 'x' },
    { title: ' ' },
    { body: ' ' },
    { body: 'a\0b' },
    { body: 'é'.repeat(MAX_NOTE_BYTES / 2 + 1) },
    { everyone: undefined },
    { everyone: 'true' },
    { labIds: ['1'] },
    { labIds: 1 },
  ])
    assert.ok('error' in readNote({ ...ok, ...bad }), JSON.stringify(bad).slice(0, 60));
  assert.ok('error' in readNote(undefined));
});

test('students read only the notes shared with their own lab', async () => {
  await initDatabase();
  await cleanup();
  const course = async (s: string): Promise<number> =>
    (await query(`INSERT INTO blueprints (slug, name, spec) VALUES ($1, $1, '{}') RETURNING id`, [`${T}-${s}`])).rows[0].id;
  const lab = async (u: string, bp: number): Promise<number> =>
    (
      await query(`INSERT INTO labs (username, blueprint_id, blueprint_version, pool, vnet) VALUES ($1, $2, 1, $3, $3) RETURNING id`, [
        u,
        bp,
        `${T}-${bp}-${u}`,
      ])
    ).rows[0].id;
  const a = await course('a');
  const b = await course('b');
  const annA = await lab(ann, a);
  await lab(ben, a);
  const benB = await lab(ben, b);
  const base: NoteInput = { blueprintId: a, kind: 'paper', title: 'Paper', body: 'secret', everyone: false, labIds: [] };
  const titles = async (u: string) => (await visibleNotes(u)).map((n) => n.title);

  const id = (await saveNote(null, base, T))!;
  assert.deepEqual([await titles(ann), await titles(ben)], [[], []], 'a draft is hidden from everyone');

  // benB is on another course, so ticking it must not give ben access.
  await saveNote(id, { ...base, labIds: [annA, benB] }, T);
  assert.deepEqual([await titles(ann), await titles(ben)], [['Paper'], []]);
  assert.equal(await visibleNoteBody(id, ann), 'secret');
  assert.equal(await visibleNoteBody(id, ben), null, 'guessing the id does not help');

  await saveNote(id, { ...base, everyone: true }, T);
  assert.deepEqual(await titles(ben), ['Paper']);
  assert.deepEqual((await visibleNotes(ben))[0].pools, [`${T}-${a}-${ben}`], 'other students’ pools stay private');

  await saveNote(id, base, T);
  assert.equal(await visibleNoteBody(id, ann), null, 'access can be withdrawn');
  assert.equal(await deleteNote(id), 'Paper');
  assert.equal(await saveNote(id, base, T), null);
});
