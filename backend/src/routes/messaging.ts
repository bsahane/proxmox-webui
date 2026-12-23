import { Router, type Response } from 'express';
import { requireAdmin, wrap } from '../middleware/admin.js';
import { audit } from '../services/audit.js';
import {
  NUMBER_ID_RE, NUMBER_NAME_RE, createNumber, gateway, gatewayUrl, getNumber, listNumbers, numberQr, removeNumber, startNumber,
} from '../services/openwa.js';
import {
  MAX_FACTS, chatMessages, checkAiKey, clearChat, deskError, isChatChange, listChats, reply as sendDeskReply, updateChat,
} from '../services/desk.js';
import { deletePost, inAudience, listPosts, openPost, postBody, readAudience, readPost, savePost, visiblePosts, type Reader } from '../services/posts.js';
import { asAdmin, authCookie, verifyTicketIdentity } from '../services/proxmox.js';
import { saveSettings, settings } from '../services/settings.js';
import { USERID_RE, isActive, listStudents, ownCohorts } from '../services/students.js';
import {
  MAX_TEXT, PHONE_HELP, broadcastMessages, cancelBroadcast, createBroadcast, getContact, listBroadcasts, listContacts, normalizePhone,
  pausedNumbers, retryBroadcast, saveContacts, saveOwnContact, unpause,
} from '../services/whatsapp.js';
import { encryptSecret } from '../utils/crypto.js';

const rowId = (raw: string) => (/^\d{1,9}$/.test(raw) ? Number(raw) : null);
const reply = (res: Response, status: number, message: string) => void res.status(status).json({ message });

/* ── Admin: /api/admin/messaging ─────────────────────────────────────── */

export const adminMessagingRouter = Router();
adminMessagingRouter.use(requireAdmin);

const students = (res: Response) => listStudents(asAdmin({ ticket: res.locals.ticket, csrf: res.locals.csrf }));

const POST_GONE = 'That post doesn’t exist any more.';

adminMessagingRouter.get('/posts', wrap(async (_req, res) => {
  res.json(await listPosts());
}));

adminMessagingRouter.get('/posts/:id', wrap(async (req, res) => {
  const id = rowId(req.params.id);
  const body = id === null ? null : await postBody(id);
  if (body === null) return reply(res, 404, POST_GONE);
  res.json({ body });
}));

const putPost = wrap(async (req, res) => {
  const id = req.params.id === undefined ? null : rowId(req.params.id);
  const post = readPost(req.body);
  if ('error' in post) return reply(res, 400, post.error);
  const saved = req.params.id !== undefined && id === null ? null : await savePost(id, post, res.locals.admin);
  if (saved === null) return reply(res, 404, POST_GONE);
  await audit(res.locals.admin, id === null ? 'post.create' : 'post.update', post.title, {
    published: post.published,
    everyone: post.everyone,
    cohorts: post.cohorts,
    students: post.userids.length,
  });
  res.status(id === null ? 201 : 200).json({ id: saved });
});
adminMessagingRouter.post('/posts', putPost);
adminMessagingRouter.put('/posts/:id', putPost);

adminMessagingRouter.delete('/posts/:id', wrap(async (req, res) => {
  const id = rowId(req.params.id);
  const title = id === null ? null : await deletePost(id);
  if (title === null) return reply(res, 404, POST_GONE);
  await audit(res.locals.admin, 'post.delete', title);
  res.status(204).end();
}));

/** Students' WhatsApp numbers, by userid. */
adminMessagingRouter.get('/contacts', wrap(async (_req, res) => {
  res.json(await listContacts());
}));

adminMessagingRouter.put('/contacts/:userid', wrap(async (req, res) => {
  const { userid } = req.params;
  if (!USERID_RE.test(userid) || !(await students(res)).some((s) => s.userid === userid)) return reply(res, 404, `${userid} isn’t a student here.`);
  const phone = normalizePhone(req.body?.phone);
  if (phone === null) return reply(res, 400, `The number ${PHONE_HELP}.`);
  const stopped = await saveContacts([{ userid, phone }], res.locals.admin);
  if (stopped.length) return reply(res, 409, 'This student stopped WhatsApp messages. Only they can turn them on again, on their Updates page.');
  await audit(res.locals.admin, 'student.contact', userid, { phone: phone ? 'set' : 'removed' }); // never the number itself
  res.status(204).end();
}));

/** Gateway and linked numbers. A gateway that is down is a state to show, not a failed request. */
adminMessagingRouter.get('/whatsapp', wrap(async (_req, res) => {
  const { openwaUrl } = settings();
  if (!gateway()) return void res.json({ configured: false, url: openwaUrl, numbers: [], paused: {} });
  try {
    res.json({ configured: true, url: openwaUrl, numbers: await listNumbers(), paused: pausedNumbers() });
  } catch (e) {
    res.json({ configured: true, url: openwaUrl, numbers: [], paused: {}, error: (e as Error).message });
  }
}));

/** Save the gateway once it answers. An empty key keeps the current one; an empty address turns WhatsApp off. */
adminMessagingRouter.put('/whatsapp', wrap(async (req, res) => {
  const { url, apiKey } = req.body ?? {};
  if (url === '') {
    await saveSettings({ openwaUrl: '', openwaKeyEnc: '' });
    await audit(res.locals.admin, 'whatsapp.gateway', null, { off: true });
    return void res.status(204).end();
  }
  const clean = gatewayUrl(url);
  if (!clean) return reply(res, 400, 'Enter the address like http://openwa:2785.');
  const typed = typeof apiKey === 'string' ? apiKey.trim() : '';
  // The saved key only ever goes to the address it was saved for.
  if (!typed && clean !== settings().openwaUrl) return reply(res, 400, 'Enter the API key for this address.');
  const key = typed || gateway()?.apiKey;
  if (!key || !/^[\x21-\x7e]{1,512}$/.test(key)) return reply(res, 400, 'Enter OpenWA’s API key.');
  await listNumbers({ url: clean, apiKey: key });
  await saveSettings({ openwaUrl: clean, openwaKeyEnc: encryptSecret(key) });
  await audit(res.locals.admin, 'whatsapp.gateway', clean);
  res.status(204).end();
}));

adminMessagingRouter.post('/whatsapp/numbers', wrap(async (req, res) => {
  const name = String(req.body?.name ?? '').trim();
  if (!NUMBER_NAME_RE.test(name)) return reply(res, 400, 'Name it with 3–50 letters, digits and hyphens, for example rhcsa-desk.');
  const n = await createNumber(name);
  await audit(res.locals.admin, 'whatsapp.number.add', name);
  res.status(201).json(n);
}));

adminMessagingRouter.param('number', (_req, res, next, id) => {
  if (NUMBER_ID_RE.test(id)) next();
  else reply(res, 404, 'No such number.');
});

/** One number while it is being linked: its state, and the QR code when there is one to scan. */
adminMessagingRouter.get('/whatsapp/numbers/:number', wrap(async (req, res) => {
  const n = await getNumber(req.params.number);
  const qr = n.status === 'qr_ready' ? await numberQr(n.id).catch(() => null) : null; // the code may just have been scanned
  if (n.status === 'ready') unpause(n.id);
  res.set('Cache-Control', 'no-store').json({ ...n, qr });
}));

adminMessagingRouter.post('/whatsapp/numbers/:number/start', wrap(async (req, res) => {
  res.json(await startNumber(req.params.number));
}));

adminMessagingRouter.delete('/whatsapp/numbers/:number', wrap(async (req, res) => {
  const n = await getNumber(req.params.number);
  await removeNumber(n.id);
  await audit(res.locals.admin, 'whatsapp.number.remove', n.name);
  res.status(204).end();
}));

adminMessagingRouter.get('/whatsapp/messages', wrap(async (_req, res) => {
  res.json(await listBroadcasts());
}));

adminMessagingRouter.get('/whatsapp/messages/:id', wrap(async (req, res) => {
  const id = rowId(req.params.id);
  res.json(id === null ? [] : await broadcastMessages(id));
}));

/** Queue one text for everyone in the audience who has a number and hasn't stopped messages. */
adminMessagingRouter.post('/whatsapp/messages', wrap(async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  const audience = readAudience(req.body);
  if (!text || text.length > MAX_TEXT) return reply(res, 400, `Write a message of up to ${MAX_TEXT} characters.`);
  if ('error' in audience) return reply(res, 400, audience.error);
  if (!NUMBER_ID_RE.test(String(req.body?.numberId ?? ''))) return reply(res, 400, 'Pick the number to send from.');
  const from = await getNumber(req.body.numberId);
  if (from.status !== 'ready') return reply(res, 409, `“${from.name}” isn’t connected. Connect it first or pick another number.`);

  const contacts = await listContacts();
  const people = (await students(res)).filter((s) => isActive(s) && inAudience(audience, s));
  const to = people.flatMap((s) => {
    const c = contacts[s.userid];
    return c?.phone && !c.opted_out ? [{ userid: s.userid, name: s.firstname || s.username, phone: c.phone }] : [];
  });
  if (!to.length) return reply(res, 400, 'Nobody in that audience has a WhatsApp number yet. Add numbers under Students.');
  const id = await createBroadcast(from, text, to, res.locals.admin);
  await audit(res.locals.admin, 'whatsapp.send', from.name, { messageId: id, students: to.length, withoutNumber: people.length - to.length });
  res.status(202).json({ id, queued: to.length });
}));

adminMessagingRouter.post('/whatsapp/messages/:id/cancel', wrap(async (req, res) => {
  const id = rowId(req.params.id);
  const n = id === null ? 0 : await cancelBroadcast(id);
  if (n) await audit(res.locals.admin, 'whatsapp.cancel', null, { messageId: id, students: n });
  res.json({ cancelled: n });
}));

adminMessagingRouter.post('/whatsapp/messages/:id/retry', wrap(async (req, res) => {
  const id = rowId(req.params.id);
  const n = id === null ? 0 : await retryBroadcast(id);
  if (!n) return reply(res, 409, 'None of the failed students has a number to try again. Fix the numbers under Students first.');
  await audit(res.locals.admin, 'whatsapp.retry', null, { messageId: id, students: n });
  res.json({ queued: n });
}));

/* ── Enquiry desk ── */

adminMessagingRouter.get('/desk', wrap(async (_req, res) => {
  const { deskNumberId, deskFacts, aiKeyEnc } = settings();
  res.json({ numberId: deskNumberId, facts: deskFacts, aiReady: Boolean(aiKeyEnc), error: deskError(), chats: deskNumberId ? await listChats(deskNumberId) : [] });
}));

/** An empty numberId switches the desk off. An empty key keeps the saved one; null removes it. */
adminMessagingRouter.put('/desk', wrap(async (req, res) => {
  const { numberId, facts, aiKey } = req.body ?? {};
  if (typeof numberId !== 'string' || typeof facts !== 'string') return reply(res, 400, 'Pick a number and write the class details.');
  if (facts.length > MAX_FACTS) return reply(res, 400, `Keep the class details under ${MAX_FACTS.toLocaleString('en')} characters.`);
  const moved = numberId !== settings().deskNumberId;
  if (numberId && moved && !(await listNumbers()).some((n) => n.id === numberId)) return reply(res, 400, 'That number isn’t linked any more.');
  const key = typeof aiKey === 'string' ? aiKey.trim() : '';
  if (key) {
    const problem = /^[\x21-\x7e]{1,512}$/.test(key) ? await checkAiKey(key) : 'That doesn’t look like an API key.';
    if (problem) return reply(res, 400, problem);
  }
  await saveSettings({
    deskNumberId: numberId,
    deskFacts: facts.trim(),
    ...(moved ? { deskSince: Date.now() } : {}),
    ...(key ? { aiKeyEnc: encryptSecret(key) } : aiKey === null ? { aiKeyEnc: '' } : {}),
  });
  await audit(res.locals.admin, 'desk.settings', null, { on: Boolean(numberId), numberChanged: moved, keyChanged: Boolean(key) || aiKey === null });
  res.status(204).end();
}));

const CHAT_GONE = 'That chat isn’t on the desk any more.';

adminMessagingRouter.get('/desk/chats/:id', wrap(async (req, res) => {
  const id = rowId(req.params.id);
  res.json(id === null ? [] : await chatMessages(id));
}));

/** The only way the desk sends anything: an admin pressed Send. */
adminMessagingRouter.post('/desk/chats/:id/reply', wrap(async (req, res) => {
  const id = rowId(req.params.id);
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (id === null) return reply(res, 404, CHAT_GONE);
  if (!text || text.length > MAX_TEXT) return reply(res, 400, `Write a reply of up to ${MAX_TEXT} characters.`);
  const r = await sendDeskReply(id, text, Number(req.body?.lastId), res.locals.admin);
  if (!r.ok) return reply(res, r.status, r.message);
  await audit(res.locals.admin, 'desk.reply', null, { chatId: id });
  res.status(204).end();
}));

adminMessagingRouter.patch('/desk/chats/:id', wrap(async (req, res) => {
  const id = rowId(req.params.id);
  const change = req.body?.change;
  if (!isChatChange(change)) return reply(res, 400, 'Unknown change.');
  if (id === null || !(await updateChat(id, change))) return reply(res, 404, CHAT_GONE);
  res.status(204).end();
}));

adminMessagingRouter.delete('/desk/chats/:id', wrap(async (req, res) => {
  const id = rowId(req.params.id);
  if (id === null || !(await clearChat(id))) return reply(res, 404, CHAT_GONE);
  await audit(res.locals.admin, 'desk.delete', null, { chatId: id });
  res.status(204).end();
}));

/* ── Everyone signed in: /api/updates ────────────────────────────────── */

export const updatesRouter = Router();

updatesRouter.use(wrap(async (req, res, next) => {
  const ticket = authCookie(req.headers.cookie);
  const caller = ticket ? await verifyTicketIdentity(ticket) : null;
  if (!ticket || !caller) return reply(res, 401, 'Your session has ended. Sign in again.');
  res.locals.caller = caller;
  res.locals.ticket = ticket;
  next();
}));

const reader = async (res: Response): Promise<Reader> => {
  const { username, isAdmin } = res.locals.caller;
  return { userid: username, cohorts: isAdmin ? null : await ownCohorts(res.locals.ticket, username) };
};

updatesRouter.get('/', wrap(async (_req, res) => {
  res.json(await visiblePosts(await reader(res)));
}));

/** A student's own WhatsApp choice. `enabled` is false while the school has no gateway, and for admins. */
updatesRouter.get('/whatsapp', wrap(async (_req, res) => {
  const { username, isAdmin } = res.locals.caller;
  res.json({ enabled: !isAdmin && USERID_RE.test(username) && gateway() !== null, ...(await getContact(username)) });
}));

updatesRouter.put('/whatsapp', wrap(async (req, res) => {
  const { username, isAdmin } = res.locals.caller;
  if (isAdmin || !USERID_RE.test(username)) return reply(res, 403, 'Only student accounts have a WhatsApp number here.');
  if (req.body?.stop === true) {
    await saveOwnContact(username, null);
  } else {
    const phone = normalizePhone(req.body?.phone);
    if (!phone) return reply(res, 400, `Your number ${PHONE_HELP}.`);
    await saveOwnContact(username, phone);
  }
  res.status(204).end();
}));

updatesRouter.get('/:id', wrap(async (req, res) => {
  const id = rowId(req.params.id);
  const body = id === null ? null : await openPost(id, await reader(res));
  if (body === null) return reply(res, 404, 'This update isn’t available to you any more.');
  res.json({ body });
}));
