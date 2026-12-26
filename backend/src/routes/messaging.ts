import { Router, type Response } from 'express';
import { hasRole, requireAuthenticated, requireRole, requireStaff, wrap, type Caller } from '../middleware/admin.js';
import { audit } from '../services/audit.js';
import {
  NUMBER_ID_RE, NUMBER_NAME_RE, createNumber, gateway, cleanUrl, gatewayUrl, getNumber, listNumbers, numberQr, removeNumber, startNumber,
} from '../services/openwa.js';
import {
  MAX_FACTS, chatMessages, clearChat, deskError, deskNumbers, isChatChange, listAutoSentDeskMessages, listChats, reply as sendDeskReply, updateChat,
} from '../services/desk.js';
import { PROVIDERS, QUESTION_TYPES, activeAi, isProvider, listModels, savedAi, type AiTarget, type ModelByType, type ProviderId, type QuestionType } from '../services/ai.js';
import { getPerson, listRosterStudents, rosterPve } from '../services/people.js';
import { deletePost, inAudience, listPosts, openPost, postBody, readAudience, readPost, savePost, visiblePosts, type Reader } from '../services/posts.js';
import { saveSettings, settings } from '../services/settings.js';
import { USERID_RE, isActive, ownCohorts } from '../services/students.js';
import {
  MAX_TEXT, PHONE_HELP, broadcastMessages, cancelBroadcast, createBroadcast, getContact, listBroadcasts, listContacts, normalizePhone,
  pausedNumbers, readySender, retryBroadcast, saveContacts, saveOwnContact, unpause,
} from '../services/whatsapp.js';
import { encryptSecret } from '../utils/crypto.js';

const rowId = (raw: string) => (/^\d{1,9}$/.test(raw) ? Number(raw) : null);
const reply = (res: Response, status: number, message: string) => void res.status(status).json({ message });

/* ── Admin: /api/admin/messaging ─────────────────────────────────────── */

export const adminMessagingRouter = Router();
adminMessagingRouter.use(requireStaff);

const students = (res: Response) => listRosterStudents(rosterPve(res.locals));
const callerIsOwner = (res: Response) => hasRole(res.locals.caller as Caller, 'owner');

const canPosts = requireRole('owner', 'trainer');
const canContactsAndMessages = requireRole('owner', 'counsellor', 'trainer', 'accountant', 'placement');
const canWaConfig = requireRole('owner', 'lab_admin');
const canDeskWork = requireRole('owner', 'counsellor');
const canDeskAutoReview = requireRole('owner', 'counsellor', 'lab_admin');
const canDeskConfig = requireRole('owner');

const POST_GONE = 'That post doesn’t exist any more.';

adminMessagingRouter.get('/posts', canPosts, wrap(async (_req, res) => {
  res.json(await listPosts());
}));

adminMessagingRouter.get('/posts/:id', canPosts, wrap(async (req, res) => {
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
adminMessagingRouter.post('/posts', canPosts, putPost);
adminMessagingRouter.put('/posts/:id', canPosts, putPost);

adminMessagingRouter.delete('/posts/:id', canPosts, wrap(async (req, res) => {
  const id = rowId(req.params.id);
  const title = id === null ? null : await deletePost(id);
  if (title === null) return reply(res, 404, POST_GONE);
  await audit(res.locals.admin, 'post.delete', title);
  res.status(204).end();
}));

/** Students' WhatsApp numbers, by userid. */
adminMessagingRouter.get('/contacts', canContactsAndMessages, wrap(async (_req, res) => {
  res.json(await listContacts());
}));

adminMessagingRouter.put('/contacts/:userid', canContactsAndMessages, wrap(async (req, res) => {
  const { userid } = req.params;
  if (!USERID_RE.test(userid) || !(await students(res)).some((s) => s.userid === userid)) return reply(res, 404, `${userid} isn’t a student here.`);
  const phone = normalizePhone(req.body?.phone);
  if (phone === null) return reply(res, 400, `The number ${PHONE_HELP}.`);
  const stopped = await saveContacts([{ userid, phone }], res.locals.admin);
  if (stopped.length) return reply(res, 409, 'This student stopped WhatsApp messages. Only they can turn them on again, on their Updates page.');
  await audit(res.locals.admin, 'student.contact', userid, { phone: phone ? 'set' : 'removed' }); // never the number itself
  res.status(204).end();
}));

const useOf = (id: string) => {
  const u = settings().waNumbers[id];
  return { on: !u?.off, desk: Boolean(u?.deskSince), ai: Boolean(u?.ai), auto: Boolean(u?.autoSince) };
};

/** Gateway and linked numbers. Readable by staff so message composers can pick a sender; gateway URL only shown to owner/lab_admin. */
adminMessagingRouter.get('/whatsapp', wrap(async (_req, res) => {
  const showUrl = hasRole(res.locals.caller as Caller, 'owner', 'lab_admin');
  const url = showUrl ? settings().openwaUrl : '';
  if (!gateway()) return void res.json({ configured: false, url, numbers: [], paused: {} });
  try {
    res.json({ configured: true, url, numbers: (await listNumbers()).map((n) => ({ ...n, ...useOf(n.id) })), paused: pausedNumbers() });
  } catch (e) {
    res.json({ configured: true, url, numbers: [], paused: {}, error: (e as Error).message });
  }
}));

/** Save the gateway once it answers. An empty key keeps the current one; an empty address turns WhatsApp off. */
adminMessagingRouter.put('/whatsapp', canWaConfig, wrap(async (req, res) => {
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

adminMessagingRouter.post('/whatsapp/numbers', canWaConfig, wrap(async (req, res) => {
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
adminMessagingRouter.get('/whatsapp/numbers/:number', canWaConfig, wrap(async (req, res) => {
  const n = await getNumber(req.params.number);
  const qr = n.status === 'qr_ready' ? await numberQr(n.id).catch(() => null) : null; // the code may just have been scanned
  if (n.status === 'ready') unpause(n.id);
  res.set('Cache-Control', 'no-store').json({ ...n, qr });
}));

adminMessagingRouter.post('/whatsapp/numbers/:number/start', canWaConfig, wrap(async (req, res) => {
  res.json(await startNumber(req.params.number));
}));

/** What this app does with a number: { on, desk, ai, auto }, each optional. The WhatsApp link itself stays as it is. */
adminMessagingRouter.patch('/whatsapp/numbers/:number', canWaConfig, wrap(async (req, res) => {
  const given = Object.entries(req.body ?? {});
  if (!given.length || given.some(([k, v]) => !['on', 'desk', 'ai', 'auto'].includes(k) || typeof v !== 'boolean')) return reply(res, 400, 'Unknown change.');
  const n = await getNumber(req.params.number);
  const before = useOf(n.id);
  const now = { ...before, ...(Object.fromEntries(given) as Partial<typeof before>) };
  if (now.desk && !before.desk && req.body.ai === undefined) now.ai = true;
  // Switching off anything it depends on also ends automatic sending; it must be chosen again.
  now.auto = now.auto && now.on && now.desk && now.ai;
  // Switched on again = starts from now: what came in while it was off is never read.
  const kept = before.on && before.desk ? settings().waNumbers[n.id].deskSince : Date.now();
  await saveSettings({ waNumbers: { ...settings().waNumbers, [n.id]: { off: !now.on, deskSince: now.desk ? kept : 0, ai: now.ai, autoSince: !now.auto ? 0 : before.auto ? settings().waNumbers[n.id].autoSince : Date.now() } } });
  await audit(res.locals.admin, 'whatsapp.number.use', n.name, now);
  res.status(204).end();
}));

adminMessagingRouter.delete('/whatsapp/numbers/:number', canWaConfig, wrap(async (req, res) => {
  const n = await getNumber(req.params.number);
  await removeNumber(n.id);
  const { [n.id]: _gone, ...rest } = settings().waNumbers;
  await saveSettings({ waNumbers: rest });
  await audit(res.locals.admin, 'whatsapp.number.remove', n.name);
  res.status(204).end();
}));

adminMessagingRouter.get('/whatsapp/messages', canContactsAndMessages, wrap(async (_req, res) => {
  res.json(await listBroadcasts(callerIsOwner(res)));
}));

adminMessagingRouter.get('/whatsapp/messages/:id', canContactsAndMessages, wrap(async (req, res) => {
  const id = rowId(req.params.id);
  res.json(id === null ? [] : await broadcastMessages(id, callerIsOwner(res)));
}));

/** Queue one text for everyone in the audience who has a number and hasn't stopped messages. */
adminMessagingRouter.post('/whatsapp/messages', canContactsAndMessages, wrap(async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  const audience = readAudience(req.body);
  if (!text || text.length > MAX_TEXT) return reply(res, 400, `Write a message of up to ${MAX_TEXT} characters.`);
  if ('error' in audience) return reply(res, 400, audience.error);
  const from = await readySender(req.body?.numberId);
  if ('error' in from) return reply(res, 409, from.error);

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

adminMessagingRouter.post('/whatsapp/messages/:id/cancel', canContactsAndMessages, wrap(async (req, res) => {
  const id = rowId(req.params.id);
  const n = id === null ? 0 : await cancelBroadcast(id, callerIsOwner(res));
  if (n) await audit(res.locals.admin, 'whatsapp.cancel', null, { messageId: id, students: n });
  res.json({ cancelled: n });
}));

adminMessagingRouter.post('/whatsapp/messages/:id/retry', canContactsAndMessages, wrap(async (req, res) => {
  const id = rowId(req.params.id);
  const n = id === null ? 0 : await retryBroadcast(id);
  if (!n) return reply(res, 409, 'None of the failed students has a number to try again. Fix the numbers under Students first.');
  await audit(res.locals.admin, 'whatsapp.retry', null, { messageId: id, students: n });
  res.json({ queued: n });
}));

/* ── Enquiry desk ── */

adminMessagingRouter.get('/desk', canDeskWork, wrap(async (_req, res) => {
  const { deskFacts, study, aiProvider, ai } = settings();
  const providers = (Object.keys(PROVIDERS) as ProviderId[]).map((id) => {
    const { model, url } = savedAi(id);
    return { id, label: PROVIDERS[id].label, model, url: PROVIDERS[id].url ? '' : url, keySaved: Boolean(ai[id]?.keyEnc), models: ai[id]?.models ?? {} };
  });
  const questionTypes = Object.entries(QUESTION_TYPES).map(([id, { label }]) => ({ id, label }));
  res.json({ study, questionTypes, on: deskNumbers().length > 0, facts: deskFacts, aiReady: activeAi() !== null, provider: aiProvider, providers, error: deskError(), chats: await listChats() });
}));

adminMessagingRouter.put('/desk', canDeskConfig, wrap(async (req, res) => {
  const facts = req.body?.facts;
  if (typeof facts !== 'string') return reply(res, 400, 'Write the class details.');
  if (facts.length > MAX_FACTS) return reply(res, 400, `Keep the class details under ${MAX_FACTS.toLocaleString('en')} characters.`);
  await saveSettings({ deskFacts: facts.trim() });
  await audit(res.locals.admin, 'desk.settings', null);
  res.status(204).end();
}));

/** Whether the AI may answer students' questions about the course subject, and within which rules. */
adminMessagingRouter.put('/desk/study', canDeskConfig, wrap(async (req, res) => {
  const { mode, rules } = req.body ?? {};
  if (!['off', 'draft', 'auto'].includes(mode) || typeof rules !== 'string') return reply(res, 400, 'Pick how course questions are answered.');
  if (rules.length > MAX_FACTS) return reply(res, 400, `Keep the rules under ${MAX_FACTS.toLocaleString('en')} characters.`);
  if (mode !== 'off' && !rules.trim()) return reply(res, 400, 'Write which courses the AI may help with.');
  await saveSettings({ study: { mode, rules: rules.trim() } });
  await audit(res.locals.admin, 'desk.study', null, { mode });
  res.status(204).end();
}));

/** The provider as typed, filled in from what is saved. A saved key only ever goes to the address it was saved for. */
export function aiTarget(body: any): AiTarget | string {
  if (!isProvider(body?.provider)) return 'Pick an AI provider.';
  const saved = savedAi(body.provider);
  const own = body.provider === 'custom';
  const typedUrl = PROVIDERS[body.provider as ProviderId].url || (!own && !String(body.url ?? '').trim()) ? '' : cleanUrl(body.url);
  if (typedUrl === null) return `Enter the address like ${own ? 'http://192.168.1.50:11434/v1' : 'https://api.anthropic.com'}.`;
  const url = PROVIDERS[body.provider as ProviderId].url || (/^https:\/\/api\.anthropic\.com(\/v1)?$/.test(typedUrl) && !own ? '' : typedUrl);
  const typed = typeof body.key === 'string' ? body.key.trim() : '';
  if (typed && !/^[\x21-\x7e]{1,512}$/.test(typed)) return 'That doesn’t look like an API key.';
  const key = typed || (url === saved.url ? saved.key : '');
  if (!key && !own) return saved.key ? 'Enter the API key for this address. The saved one is only used with the address it was saved for.' : 'Enter the API key.';
  return { provider: body.provider, url, key, model: typeof body.model === 'string' ? body.model.trim() : '' };
}

adminMessagingRouter.post('/desk/ai/models', canDeskConfig, wrap(async (req, res) => {
  const t = aiTarget(req.body);
  if (typeof t === 'string') return reply(res, 400, t);
  res.json(await listModels(t));
}));

/** Save a provider with its default model and use it for drafts. Each provider keeps its own key and model. */
adminMessagingRouter.put('/desk/ai', canDeskConfig, wrap(async (req, res) => {
  const t = aiTarget(req.body);
  if (typeof t === 'string') return reply(res, 400, t);
  if (!t.model || t.model.length > 200) return reply(res, 400, 'Pick a model.');
  const models = await listModels(t);
  const byType: ModelByType = {};
  for (const k of Object.keys(QUESTION_TYPES) as QuestionType[]) {
    const m = String(req.body?.models?.[k] ?? '').trim();
    if (m && !models.includes(m)) return reply(res, 400, `This account can’t use a model called “${m.slice(0, 200)}”. Pick another one for “${QUESTION_TYPES[k].label}”.`);
    if (m) byType[k] = m;
  }
  if (!models.includes(t.model)) return reply(res, 400, `This account can’t use a model called “${t.model}”. Load the models and pick one.`);
  await saveSettings({ aiProvider: t.provider, ai: { ...settings().ai, [t.provider]: { keyEnc: t.key ? encryptSecret(t.key) : '', model: t.model, url: PROVIDERS[t.provider].url ? '' : t.url, models: byType } } });
  await audit(res.locals.admin, 'desk.ai', PROVIDERS[t.provider].label, { model: t.model, ...byType, ...(PROVIDERS[t.provider].url || !t.url ? {} : { address: t.url }) });
  res.status(204).end();
}));

/** Forget a provider's key, model and address. */
adminMessagingRouter.delete('/desk/ai/:provider', canDeskConfig, wrap(async (req, res) => {
  const { provider } = req.params;
  if (!isProvider(provider)) return reply(res, 404, 'No such AI provider.');
  const { [provider]: _gone, ...rest } = settings().ai;
  await saveSettings({ ai: rest });
  await audit(res.locals.admin, 'desk.ai', PROVIDERS[provider].label, { removed: true });
  res.status(204).end();
}));

adminMessagingRouter.get('/desk/auto-sent', canDeskAutoReview, wrap(async (_req, res) => {
  res.json(await listAutoSentDeskMessages(50));
}));

const CHAT_GONE = 'That chat isn’t on the desk any more.';

adminMessagingRouter.get('/desk/chats/:id', canDeskWork, wrap(async (req, res) => {
  const id = rowId(req.params.id);
  res.json(id === null ? [] : await chatMessages(id));
}));

/** An admin or counsellor pressed Send. */
adminMessagingRouter.post('/desk/chats/:id/reply', canDeskWork, wrap(async (req, res) => {
  const id = rowId(req.params.id);
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (id === null) return reply(res, 404, CHAT_GONE);
  if (!text || text.length > MAX_TEXT) return reply(res, 400, `Write a reply of up to ${MAX_TEXT} characters.`);
  const r = await sendDeskReply(id, text, Number(req.body?.lastId), res.locals.admin);
  if (!r.ok) return reply(res, r.status, r.message);
  await audit(res.locals.admin, 'desk.reply', null, { chatId: id });
  res.status(204).end();
}));

adminMessagingRouter.patch('/desk/chats/:id', canDeskWork, wrap(async (req, res) => {
  const id = rowId(req.params.id);
  const change = req.body?.change;
  if (!isChatChange(change)) return reply(res, 400, 'Unknown change.');
  if (id === null || !(await updateChat(id, change))) return reply(res, 404, CHAT_GONE);
  if (change === 'handover') await audit(res.locals.admin, 'desk.handover', null, { chatId: id });
  res.status(204).end();
}));

adminMessagingRouter.delete('/desk/chats/:id', canDeskConfig, wrap(async (req, res) => {
  const id = rowId(req.params.id);
  if (id === null || !(await clearChat(id))) return reply(res, 404, CHAT_GONE);
  await audit(res.locals.admin, 'desk.delete', null, { chatId: id });
  res.status(204).end();
}));

/* ── Everyone signed in: /api/updates ────────────────────────────────── */

export const updatesRouter = Router();
updatesRouter.use(requireAuthenticated);

const reader = async (res: Response): Promise<Reader> => {
  const caller = res.locals.caller as Caller;
  if (!caller.isStudent) return { userid: caller.actor, cohorts: null };
  let cohorts: string[] = [];
  if (caller.pveTicket) {
    cohorts = await ownCohorts(caller.pveTicket, caller.actor).catch(() => []);
  }
  if (!cohorts.length) {
    const person = await getPerson(caller.actor);
    if (person?.cohort) cohorts = [person.cohort];
  }
  return { userid: caller.actor, cohorts };
};

updatesRouter.get('/', wrap(async (_req, res) => {
  res.json(await visiblePosts(await reader(res)));
}));

/** A student's own WhatsApp choice. `enabled` is false while the school has no gateway, and for staff/admins. */
updatesRouter.get('/whatsapp', wrap(async (_req, res) => {
  const caller = res.locals.caller as Caller;
  res.json({ enabled: caller.isStudent && USERID_RE.test(caller.actor) && gateway() !== null, ...(await getContact(caller.actor)) });
}));

updatesRouter.put('/whatsapp', wrap(async (req, res) => {
  const caller = res.locals.caller as Caller;
  if (!caller.isStudent || !USERID_RE.test(caller.actor)) return reply(res, 403, 'Only student accounts have a WhatsApp number here.');
  if (req.body?.stop === true) {
    await saveOwnContact(caller.actor, null);
  } else {
    const phone = normalizePhone(req.body?.phone);
    if (!phone) return reply(res, 400, `Your number ${PHONE_HELP}.`);
    await saveOwnContact(caller.actor, phone);
  }
  res.status(204).end();
}));

updatesRouter.get('/:id', wrap(async (req, res) => {
  const id = rowId(req.params.id);
  const body = id === null ? null : await openPost(id, await reader(res));
  if (body === null) return reply(res, 404, 'This update isn’t available to you any more.');
  res.json({ body });
}));
