// Needs PostgreSQL: POSTGRES_HOST=localhost POSTGRES_PORT=5433 POSTGRES_PASSWORD=… npm test
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import axios from 'axios';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { closePool, initDatabase, query } from '../database/index.js';
import { gatewayUrl, sendOutcome, timedOut, type SendResult } from './openwa.js';
import { deletePost, excerpt, forgetInPosts, openPost, readPost, savePost, visiblePosts, type PostInput } from './posts.js';
import { broadcastMessages, createBroadcast, getContact, normalizePhone, pausedNumbers, personalise, retryBroadcast, saveContacts, saveOwnContact, sendNext, unpause } from './whatsapp.js';

const post = (p: Partial<PostInput>): PostInput => ({ kind: 'announcement', title: 'T', body: 'B', pinned: false, published: true, everyone: false, cohorts: [], userids: [], ...p });
const ids: number[] = [];
const save = async (p: Partial<PostInput>) => {
  const id = (await savePost(null, post(p), 'msgtest@pve'))!;
  ids.push(id);
  return id;
};
const seen = async (userid: string, cohorts: string[] | null) => (await visiblePosts({ userid, cohorts })).map((p) => p.id).filter((id) => ids.includes(id)).sort((a, b) => a - b);

const cleanUp = async () => {
  await query(`DELETE FROM posts WHERE updated_by = 'msgtest@pve'`);
  await query(`DELETE FROM wa_broadcasts WHERE created_by = 'msgtest@pve'`);
  await query(`DELETE FROM student_contacts WHERE userid LIKE 'msgtest-%'`);
};
before(async () => {
  await initDatabase();
  await cleanUp();
});
after(async () => {
  await cleanUp();
  await closePool();
});

test('phone numbers need a country code', () => {
  assert.equal(normalizePhone('+91 98000-00000'), '919800000000');
  assert.equal(normalizePhone('0091 9800000000'), '919800000000');
  assert.equal(normalizePhone('919800000000'), '919800000000');
  assert.equal(normalizePhone('  '), '');
  for (const bad of ['9800000000', '09800000000', '+12', 'call me', '919800000000@g.us', '+1234567890123456']) assert.equal(normalizePhone(bad), null, bad);
});

test('gateway address is cleaned and checked', () => {
  assert.equal(gatewayUrl('http://openwa:2785/'), 'http://openwa:2785');
  assert.equal(gatewayUrl('https://wa.example.org/api'), 'https://wa.example.org');
  for (const bad of ['', 'openwa:2785', 'file:///etc/passwd', 'http://u:p@host', 'http://host/?x=1']) assert.equal(gatewayUrl(bad), null, bad);
});

test('a post must say who it is for', () => {
  const raw = { ...post({ everyone: true }) } as Record<string, unknown>;
  assert.ok(!('error' in readPost(raw)));
  assert.ok('error' in readPost({ ...raw, everyone: undefined }));
  assert.ok('error' in readPost({ ...raw, everyone: false }));
  assert.ok(!('error' in readPost({ ...raw, everyone: false, published: false })));
  assert.ok('error' in readPost({ ...raw, everyone: false, userids: ['root@pam'] }));
});

test('excerpts read as plain text', () => {
  assert.equal(excerpt('# Title\n\nHello **all**, see [the notes](http://x) on `my_file`.\n\n- [ ] one\n- two'), 'Hello all, see the notes on my_file. one two');
  assert.equal(excerpt('Plan:\n\n| Day | Focus |\n|---|---|\n| Mon | LVM |\n\nReboot often.'), 'Plan: Reboot often.');
  assert.ok(excerpt('word '.repeat(100)).length <= 181);
});

test('students see only published posts meant for them', async () => {
  const all = await save({ everyone: true });
  const jan = await save({ cohorts: ['msgtest-jan'] });
  const bob = await save({ userids: ['msgtest-bob@pve'] });
  const draft = await save({ everyone: true, published: false });

  assert.deepEqual(await seen('msgtest-ann@pve', ['msgtest-jan']), [all, jan]);
  assert.deepEqual(await seen('msgtest-bob@pve', []), [all, bob]);
  assert.deepEqual(await seen('root@pam', null), [all, jan, bob]);
  // Opening is checked too, not just the list.
  assert.equal(await openPost(jan, { userid: 'msgtest-bob@pve', cohorts: [] }), null);
  assert.equal(await openPost(draft, { userid: 'root@pam', cohorts: null }), null);

  assert.equal(await openPost(all, { userid: 'msgtest-bob@pve', cohorts: [] }), 'B');
  const list = await visiblePosts({ userid: 'msgtest-bob@pve', cohorts: [] });
  assert.equal(list.find((p) => p.id === all)?.read, true);
  assert.equal(list.find((p) => p.id === bob)?.read, false);

  // A new account with a deleted student's name inherits nothing.
  await forgetInPosts({ userid: 'msgtest-bob@pve' });
  assert.deepEqual(await seen('msgtest-bob@pve', []), [all]);
  await deletePost(all);
});

test('a student who stopped messages can’t be switched on by an admin', async () => {
  await saveContacts([{ userid: 'msgtest-ann@pve', phone: '919800000001' }], 'msgtest@pve');
  await saveOwnContact('msgtest-ann@pve', null);
  assert.deepEqual(await saveContacts([{ userid: 'msgtest-ann@pve', phone: '919800000001' }], 'msgtest@pve'), ['msgtest-ann@pve']);
  assert.deepEqual(await getContact('msgtest-ann@pve'), { phone: null, opted_out: true });
});

test('each answer from OpenWA is final, unsure or a pause', () => {
  assert.equal(sendOutcome(201).kind, 'sent');
  assert.deepEqual(sendOutcome(400, { message: ['bad', 'number'] }), { kind: 'failed', error: 'bad; number' });
  assert.equal(sendOutcome(409, { code: 'IDEMPOTENCY_OUTCOME_UNKNOWN' }).kind, 'unknown');
  assert.equal(sendOutcome(500).kind, 'unknown');
  assert.equal(sendOutcome(undefined).kind, 'wait');
  assert.equal(sendOutcome(409, { code: 'ENGINE_PAGE_RELOADING' }).kind, 'wait');
  const inProgress = sendOutcome(409, { code: 'IDEMPOTENCY_KEY_IN_PROGRESS' });
  assert.equal(inProgress.kind === 'wait' && inProgress.seconds, 10);
  const limited = sendOutcome(429, { retryAfterSeconds: 900 });
  assert.equal(limited.kind === 'wait' && limited.seconds, 900);
  assert.equal(personalise('Hi {name}, {name}!', '$&'), 'Hi $&, $&!');
});

test('a slow OpenWA is told apart from one that is down', async () => {
  const slow = createServer(() => {}).listen(0, '127.0.0.1'); // accepts, never answers
  await once(slow, 'listening');
  const url = `http://127.0.0.1:${(slow.address() as AddressInfo).port}`;
  const get = () => axios.get(url, { timeout: 100 }).then(() => null, (e: unknown) => e);
  assert.equal(timedOut(await get()), true);
  slow.closeAllConnections();
  await new Promise((done) => slow.close(done));
  assert.equal(timedOut(await get()), false); // refused
});

test('the outbox sends in order, waits out a pause with the same key, and retries only real failures', async () => {
  const people = ['a', 'b', 'c', 'd'].map((n, i) => ({ userid: `msgtest-${n}@pve`, name: n, phone: `91980000001${i}` }));
  await saveContacts(people, 'msgtest@pve');
  const id = await createBroadcast({ id: 'msgtest-number', name: 'desk' }, 'Hi {name}', people, 'msgtest@pve');
  await saveOwnContact('msgtest-d@pve', null); // stops after the message was queued

  const calls: string[][] = [];
  const answers: SendResult[] = [{ kind: 'sent' }, { kind: 'wait', seconds: 60, reason: 'limit' }, { kind: 'unknown', error: '?' }, { kind: 'failed', error: 'no such number' }];
  // Other queued rows in a shared dev database are held, never touched.
  const send = async (session: string, phone: string, text: string, key: string): Promise<SendResult> => {
    if (session !== 'msgtest-number') return { kind: 'wait', seconds: 1, reason: 'not this test' };
    calls.push([phone, text, key]);
    return answers.shift()!;
  };

  await sendNext(send); // a: sent
  await sendNext(send); // b: pause
  await sendNext(send); // still paused: nothing goes out
  assert.equal(calls.length, 2);
  assert.equal(pausedNumbers()['msgtest-number'].reason, 'limit');
  unpause('msgtest-number');
  await sendNext(send); // b again: unknown
  await sendNext(send); // c: failed
  await sendNext(send); // d: skipped without a call
  assert.deepEqual(calls.map((c) => c[1]), ['Hi a', 'Hi b', 'Hi b', 'Hi c']);
  assert.equal(calls[1][2], calls[2][2]);
  assert.deepEqual((await broadcastMessages(id)).map((m) => m.status), ['sent', 'unknown', 'failed', 'skipped']);

  assert.equal(await retryBroadcast(id), 1); // only c
  assert.deepEqual((await broadcastMessages(id)).map((m) => m.status), ['sent', 'unknown', 'queued', 'skipped']);
});
