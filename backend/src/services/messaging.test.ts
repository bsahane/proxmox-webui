// Needs PostgreSQL: POSTGRES_HOST=localhost POSTGRES_PORT=5433 POSTGRES_PASSWORD=… npm test
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import axios from 'axios';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod/v4';
import { closePool, initDatabase, query } from '../database/index.js';
import { gatewayUrl, sendOutcome, timedOut, type SendResult } from './openwa.js';
import { chatMessages, clearChat, draftWaiting, listChats, readRow, reply, storeMessage, studyProblem, takeDraft, unsupported, updateChat, type DraftReply } from './desk.js';
import { askAi, explainAi, listModels, modelFor, type AiTarget } from './ai.js';
import { aiTarget } from '../routes/messaging.js';
import { encryptSecret } from '../utils/crypto.js';
import { loadSettings, saveSettings, settings, type NumberUse } from './settings.js';
import { deletePost, excerpt, forgetInPosts, openPost, readPost, savePost, visiblePosts, type PostInput } from './posts.js';
import { broadcastMessages, createBroadcast, getContact, normalizePhone, pausedNumbers, personalise, resetCodeText, retryBroadcast, saveContacts, saveOwnContact, sendNext, sendResetCode, unpause } from './whatsapp.js';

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
  await query(`DELETE FROM desk_chats WHERE session_id = 'msgtest-desk'`);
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

  const { waNumbers } = settings();
  await saveSettings({ waNumbers: { 'msgtest-number': { off: true } } });
  await sendNext(send); // switched off: the queue is held
  assert.equal(calls.length, 0);
  await saveSettings({ waNumbers });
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

test('the desk keeps one-to-one messages sent since it was switched on, and nothing else', () => {
  const row = { id: 'r', createdAt: '2026-01-01T00:00:00Z', chatId: '919800000009@c.us', waMessageId: 'w1', direction: 'incoming', type: 'text', body: ' Fees? ', timestamp: 2000 };
  assert.equal(readRow(row, 1_000_000)?.body, 'Fees?');
  assert.equal(readRow(row, 3_000_000), null); // older than the switch-on
  assert.equal(readRow({ ...row, chatId: '1203@g.us' }, 0), null);
  assert.equal(readRow({ ...row, chatId: 'status@broadcast' }, 0), null);
  assert.equal(readRow({ ...row, type: 'revoked' }, 0), null);
  assert.equal(readRow({ ...row, timestamp: null }, 1), null);
  assert.equal(readRow({ ...row, type: 'voice', body: '' }, 0)?.body, '[voice]');
  // Counsellors read the desk, so a reset code the number sent out must not land there.
  for (const staff of [true, false]) assert.equal(readRow({ ...row, direction: 'outgoing', body: resetCodeText('012345', 10, staff) }, 0), null);
  assert.equal(readRow({ ...row, direction: 'outgoing', body: 'Your batch starts Monday.' }, 0)?.fromMe, true);
});

test('a reset code is retried with the same key, but only while it is valid', async () => {
  const keys: string[] = [];
  const answers: SendResult[] = [{ kind: 'wait', seconds: 0.01, reason: 'busy' }, { kind: 'sent' }];
  assert.equal(await sendResetCode({ id: 'n' }, '919800000009', 't', 1000, async (_n, _to, _t, key) => (keys.push(key), answers.shift()!)), 'sent');
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  let tries = 0;
  assert.equal(await sendResetCode({ id: 'n' }, '919800000009', 't', 1000, async () => (tries++, { kind: 'wait', seconds: 60, reason: 'offline' })), 'wait');
  assert.equal(tries, 1);
});

test('the desk drafts once per message and sends only what an admin approves for the newest one', async () => {
  const before = { waNumbers: settings().waNumbers, deskFacts: settings().deskFacts };
  const at = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000);
  const say = (waId: string, body: string, secondsAgo: number, fromMe = false) =>
    storeMessage('msgtest-desk', { chatId: '919800000009@c.us', waId, fromMe, body, name: 'Asha', at: at(secondsAgo) });
  const chat = async () => (await listChats())[0];
  try {
    const use = (u: NumberUse) => saveSettings({ waNumbers: { 'msgtest-desk': u } });
    await saveSettings({ deskFacts: 'RHCSA costs 1' });
    await use({ deskSince: 1, ai: false });
    await say('m0', 'our own outreach', 200, true);
    assert.equal(await chat(), undefined); // sending to somebody doesn't open a chat
    await say('m1', 'RHCSA fees?', 100);
    await say('m1', 'RHCSA fees?', 100); // fetched twice

    let asked = 0;
    const ask = async (facts: string, talk: string): Promise<DraftReply> => {
      asked++;
      assert.equal(facts, 'RHCSA costs 1');
      assert.match(talk, /RHCSA fees\?/);
      return { reply: ' It costs 1. ', check_reason: '', study: false, lead: { name: '', course: 'RHCSA', note: '' } };
    };
    await draftWaiting(ask);
    assert.equal(asked, 0); // AI is off for this number
    await use({ deskSince: 1, ai: true, off: true });
    await draftWaiting(ask);
    assert.deepEqual([asked, await chat()], [0, undefined]); // the number is off: nothing read, shown or drafted
    await use({ deskSince: 1, ai: true });
    await draftWaiting(ask);
    await draftWaiting(ask);
    assert.equal(asked, 1);
    const c = await chat();
    assert.deepEqual([c.waiting, c.draft, c.lead.course, (await chatMessages(c.id)).length], [true, 'It costs 1.', 'RHCSA', 1]);

    const sent: string[] = [];
    let answer: SendResult = { kind: 'wait', seconds: 10, reason: 'Busy.' };
    const send = async (_n: string, to: string, text: string, key: string) => {
      sent.push(`${to} ${text} ${key}`);
      return answer;
    };
    assert.equal((await reply(c.id, 'It costs 1.', c.last_id, 'msgtest@pve', send)).ok, false);
    answer = { kind: 'sent', messageId: 'out1' };
    await say('m2', 'And timings?', 50); // they wrote again: the old draft must not go out
    assert.equal((await reply(c.id, 'It costs 1.', c.last_id, 'msgtest@pve', send)).ok, false);
    assert.equal(sent.length, 1);
    const now = await chat();
    assert.equal(now.draft, null);
    assert.equal((await reply(c.id, 'Evenings.', now.last_id, 'msgtest@pve', send)).ok, true);
    await say('out1', 'Evenings.', 0, true); // the same message, fetched back
    assert.equal((await chatMessages(c.id)).length, 3);
    assert.equal((await chat()).waiting, false);

    await say('m3', 'Thanks', -1);
    await updateChat(c.id, 'done');
    assert.equal((await chat()).waiting, false);
    await clearChat(c.id);
    await say('m1', 'RHCSA fees?', 100);
    assert.equal(await chat(), undefined); // deleted stays deleted
  } finally {
    await saveSettings(before);
  }
});

test('AI drafts stop at the daily limit for one chat and start again the next day', () => {
  for (let i = 0; i < 20; i++) assert.equal(takeDraft(-1, 'day-1'), true);
  assert.equal(takeDraft(-1, 'day-1'), false);
  assert.equal(takeDraft(-2, 'day-1'), true);
  assert.equal(takeDraft(-1, 'day-2'), true);
});

test('OpenAI-compatible services: models, a strict answer, a fallback without JSON Schema, and clear errors', async () => {
  let strict = true;
  let content = '```json\n{"reply":"Hi"}\n```';
  const seen: any[] = [];
  const server = createServer(async (q, r) => {
    let raw = '';
    for await (const d of q) raw += d;
    const send = (code: number, o: object) => void r.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(o));
    if (q.headers.authorization !== 'Bearer k') return send(401, { error: { message: 'no' } });
    if (q.url === '/v1/models') return send(200, { data: [{ id: 'models/b' }, { id: 'a' }] });
    const body = JSON.parse(raw);
    seen.push(body);
    if (body.response_format && !strict) return send(400, { error: { message: 'response_format is not supported' } });
    send(200, { choices: [{ finish_reason: 'stop', message: { content } }] });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const t: AiTarget = { provider: 'custom', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, key: 'k', model: 'a' };
  const shape = z.object({ reply: z.string() });
  const fails = async (target: AiTarget) => explainAi(await askAi(target, shape, 'S', 'P').catch((e) => e), target);
  try {
    assert.deepEqual(await listModels(t), ['a', 'b']);
    await assert.rejects(listModels({ ...t, key: 'wrong' }), /refused the API key/);
    assert.deepEqual(await askAi(t, shape, 'S', 'P'), { reply: 'Hi' });
    assert.equal(seen[0].response_format.json_schema.schema.additionalProperties, false);
    strict = false;
    assert.deepEqual(await askAi(t, shape, 'S', 'P'), { reply: 'Hi' });
    assert.equal(seen.length, 3); // refused once, then asked without the schema option
    content = 'Sorry, no.';
    assert.match(await fails(t), /pick a more capable model/);
  } finally {
    await new Promise((done) => server.close(done));
  }
  assert.match(await fails(t), /Can’t reach/);
});

test('settings from the first desk carry over to per-number and per-provider settings', async () => {
  const before = settings();
  try {
    const { waNumbers: _n, ai: _a, aiProvider: _p, ...rest } = before;
    await query('UPDATE app_settings SET value = $1 WHERE id = 1', [{ ...rest, deskNumberId: 'old', deskSince: 5, aiKeyEnc: 'enc' }]);
    await loadSettings();
    assert.deepEqual(settings().waNumbers, { old: { deskSince: 5, ai: true } });
    assert.equal(settings().ai.anthropic?.keyEnc, 'enc');
  } finally {
    await saveSettings(before);
  }
});

test('a reply that states a number or link missing from the class details is caught', () => {
  const facts = 'RHCSA: ₹15,000 for 8 weeks. Batches 7-9 pm, weekends 10 am. www.example.in/join';
  for (const ok of ['It is 15000 rupees.', 'फीस ₹१५,००० है', 'At 10:00 am, 8 weeks.', 'See www.example.in/join.', 'Which batch suits you?']) assert.equal(unsupported(ok, facts), null, ok);
  for (const bad of ['It is 12,000.', 'You get 5% off', 'Starts on 15 January 2027', 'Pay at evil.example.com', 'फीस ₹१२,०००']) assert.ok(unsupported(bad, facts), bad);
});

test('auto-send answers only new, covered questions, and stops when a person steps in', async () => {
  const before = { waNumbers: settings().waNumbers, deskFacts: settings().deskFacts, study: settings().study };
  const S = 'msgtest-desk';
  const use = (autoSince: number) => saveSettings({ waNumbers: { [S]: { deskSince: 1, ai: true, autoSince } } });
  let n = 0;
  const say = async (who: string, secondsAgo = 30, sentBy?: 'phone') => {
    await storeMessage(S, { chatId: `91980000010${who}@c.us`, waId: `auto${++n}`, fromMe: Boolean(sentBy), body: 'Fees?', name: `p${who}`, at: new Date(Date.now() - secondsAgo * 1000) });
  };
  const chat = async (who: string) => (await listChats()).find((c) => c.name === `p${who}`)!;
  const sent: string[] = [];
  let result: SendResult = { kind: 'sent' };
  let answer: Partial<DraftReply> = {};
  let told: boolean | null = null;
  let onRefresh = async () => {};
  const run = () =>
    draftWaiting(
      async (_f, _t, byItself) => ((told = byItself), { reply: 'It costs 15000.', check_reason: '', study: false, lead: { name: '', course: '', note: '' }, ...answer }),
      async (_n, to, text) => (sent.push(`${to[11]} ${text}`), result.kind === 'sent' ? { kind: 'sent', messageId: `ai${++n}` } : result),
      () => onRefresh(),
    );
  try {
    await query(`DELETE FROM desk_chats WHERE session_id = $1`, [S]);
    await saveSettings({ deskFacts: 'RHCSA costs 15,000' });
    await use(0);
    await say('1');
    await run();
    assert.deepEqual([sent.length, told, (await chat('1')).draft], [0, false, 'It costs 15000.']); // off: only drafted

    await use(Date.now() - 60_000);
    await say('2', 90); // asked before it was switched on
    await run();
    assert.equal(sent.length, 0);
    await say('2');
    await run();
    await run();
    assert.deepEqual([sent, told], [['2 It costs 15000.'], true]); // once
    assert.deepEqual([(await chat('2')).waiting, (await chat('2')).taken_over], [false, false]);
    assert.equal((await chatMessages((await chat('2')).id)).at(-1)!.sent_by, 'AI');

    answer = { check_reason: 'Discount?' };
    await say('3');
    await run();
    answer = { reply: 'It costs 12000.' };
    await say('4');
    await run();
    assert.match((await chat('4')).check_reason!, /12000/);
    answer = {};
    await say('5', 40);
    onRefresh = () => say('5', 20, 'phone'); // answered on the phone meanwhile
    await run();
    onRefresh = async () => {};
    await say('5', 18);
    await run();
    assert.equal(sent.length, 1);
    const five = await chat('5');
    assert.deepEqual([five.taken_over, five.draft], [true, 'It costs 15000.']);
    await updateChat(five.id, 'handover');
    await updateChat(five.id, 'redraft');
    await run(); // asked for by an admin: shown, not sent
    assert.equal(sent.length, 1);
    await say('5', 16);
    await run();
    assert.equal(sent.at(-1), '5 It costs 15000.');

    // Course answers: only for saved students, and only as far as the admin allows.
    const student = 'msgtest-study@pve';
    await query(`INSERT INTO student_contacts (userid, phone, updated_by) VALUES ($1, '919800000107', 'test') ON CONFLICT (userid) DO UPDATE SET phone = EXCLUDED.phone`, [student]);
    const course = async (mode: 'off' | 'draft' | 'auto', who: string, secondsAgo: number) => {
      await saveSettings({ study: { mode, rules: 'RHCSA' } });
      await say(who, secondsAgo);
      await query(`UPDATE desk_chats SET phone = split_part(wa_chat, '@', 1) WHERE session_id = $1`, [S]); // fetching does this
      const was = sent.length;
      await run();
      return [sent.length - was, (await chat(who)).check_reason];
    };
    answer = { study: true, reply: 'Run lvextend -r -L +5G /dev/vg0/lv0, then check httpd.conf.' };
    assert.match((await course('off', '7', 45))[1] as string, /number 5 /);
    assert.match((await course('draft', '7', 40))[1] as string, /^Course answers wait/);
    assert.match((await course('auto', '8', 40))[1] as string, /number 5 /); // not a student
    assert.deepEqual(await course('auto', '7', 35), [1, null]);
    answer = {};
    await query(`DELETE FROM student_contacts WHERE userid = $1`, [student]);

    result = { kind: 'wait', seconds: 10, reason: 'Busy.' };
    await say('6');
    await run();
    assert.match((await chat('6')).check_reason!, /^Automatic reply: Not confirmed yet/);
    result = { kind: 'sent' };

    const two = (await chat('2')).id;
    await query(`INSERT INTO desk_messages (chat_id, wa_id, from_me, body, at, sent_by) SELECT $1, 'lim' || g, TRUE, 'x', NOW() - INTERVAL '1 hour', 'AI' FROM generate_series(1, 9) g`, [two]);
    await query(`UPDATE desk_messages SET at = NOW() - INTERVAL '1 hour' WHERE chat_id = $1`, [two]);
    const count = sent.length;
    await say('2', 16);
    await run();
    assert.equal(sent.length, count);
    assert.match((await chat('2')).check_reason!, /already sent 10/);
  } finally {
    await saveSettings(before);
    await query(`DELETE FROM desk_chats WHERE session_id = $1`, [S]);
  }
});

test('Claude at another address: used for every call, redirects refused, and a saved key stays with its address', async () => {
  const seen: string[] = [];
  let away = false;
  const server = createServer(async (q, r) => {
    for await (const _ of q);
    seen.push(`${q.method} ${q.url}`);
    const send = (code: number, o: object) => void r.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(o));
    if (away) return void r.writeHead(302, { location: '/elsewhere' }).end();
    if (q.url!.startsWith('/claude/v1/models?')) return send(200, { data: [{ id: 'my-claude', type: 'model' }], has_more: false });
    if (q.url!.startsWith('/claude/v1/messages')) return send(200, { id: 'm', type: 'message', role: 'assistant', model: 'my-claude', content: [{ type: 'text', text: '{"reply":"Hi"}' }], stop_reason: 'end_turn', usage: {} });
    send(404, { type: 'error', error: { type: 'not_found_error', message: 'no' } });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/claude`;
  const t: AiTarget = { provider: 'anthropic', url: `${url}/v1`, key: 'k', model: 'my-claude' };
  const before = settings().ai;
  try {
    assert.deepEqual(await listModels(t), ['my-claude']);
    assert.deepEqual(await askAi(t, z.object({ reply: z.string() }), 'S', 'P'), { reply: 'Hi' });
    away = true;
    await assert.rejects(listModels(t), /Can’t reach 127/);
    assert.ok(!seen.some((s) => s.includes('elsewhere')));

    await saveSettings({ ai: { ...before, anthropic: { keyEnc: encryptSecret('saved-key'), model: 'm', url: '' } } });
    const target = (typed: object) => aiTarget({ provider: 'anthropic', ...typed });
    assert.deepEqual(target({ url: '' }), { provider: 'anthropic', url: '', key: 'saved-key', model: '' });
    assert.equal((target({ url: 'https://api.anthropic.com/' }) as AiTarget).url, '');
    assert.match(target({ url }) as string, /only used with the address/);
    assert.equal((target({ url, key: 'new' }) as AiTarget).key, 'new');
    assert.equal((target({ url: 'https://gw.example/api/', key: 'new' }) as AiTarget).url, 'https://gw.example/api');
    assert.match(target({ url: 'nonsense', key: 'new' }) as string, /Enter the address/);
  } finally {
    await saveSettings({ ai: before });
    await new Promise((done) => server.close(done));
  }
});

test('each question type gets its own model, and sorting happens only when it can matter', async () => {
  let answer = '{"kind":"fees"}';
  let calls = 0;
  const server = createServer(async (q, r) => {
    for await (const _ of q);
    calls++;
    r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: answer } }] }));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const t: AiTarget = { provider: 'custom', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, key: '', model: 'main' };
  try {
    assert.equal(await modelFor(t, {}, 'Fees?', true), 'main');
    assert.equal(await modelFor(t, { fees: 'main' }, 'Fees?', false), 'main');
    assert.equal(await modelFor(t, { student: 's', fees: 'small' }, 'Fees?', true), 's');
    assert.equal(calls, 0);
    assert.equal(await modelFor(t, { fees: 'small' }, 'Fees?', false), 'small');
    answer = '{"kind":"course"}';
    assert.equal(await modelFor(t, { fees: 'small' }, 'Which course?', false), 'main');
    answer = 'no idea';
    assert.equal(await modelFor(t, { fees: 'small' }, 'Hm', false), 'main');
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test('a course answer may hold any command, but not money, promises or unknown links', () => {
  for (const ok of ['Use chmod 640 file, then ls -l.', 'Edit /etc/chrony.conf and add server 192.168.1.1', 'Mount it with mount -o rsize=8192']) assert.equal(studyProblem(ok, 'RHCSA 15,000'), null, ok);
  for (const bad of ['The fee is 9000', 'Only Rs 500 more', 'Read https://evil.example/x', 'फीस 9000 है']) assert.ok(studyProblem(bad, 'RHCSA 15,000'), bad);
});
