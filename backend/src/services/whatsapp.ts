import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { getClient, query } from '../database/index.js';
import { logger } from '../utils/logger.js';
import { recordLoopHeartbeat } from './leader.js';
import { NUMBER_ID_RE, activeWhatsAppDriver, gateway, getNumber, listNumbers, sendText, whatsappCloudConfig, type SendResult, type WaNumber } from './openwa.js';
import { settings } from './settings.js';

/**
 * Students' WhatsApp numbers, and the outbox: every message is a row before it is sent, so a restart loses nothing.
 * Not a job (services/jobs.ts): jobs run one at a time and pause for an admin after a restart.
 */

/* ── Contacts ────────────────────────────────────────────────────────── */

export interface Contact {
  phone: string | null;
  opted_out: boolean;
}

/** Digits with country code, '' for "no number", or null when it can't be a full international number. */
export function normalizePhone(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (!/^(\+|00)?[\d\s().-]+$/.test(s)) return null;
  const international = /^(\+|00)/.test(s);
  const digits = s.replace(/\D/g, '').replace(/^00/, '');
  // Without a + or 00, ten digits or fewer is a local number: WhatsApp would message a stranger abroad.
  return /^[1-9]\d{7,14}$/.test(digits) && (international || digits.length > 10) ? digits : null;
}

export const PHONE_HELP = 'needs its country code, for example +91 98000 00000';

export async function listContacts(): Promise<Record<string, Contact>> {
  const rows = (await query('SELECT userid, phone, opted_out FROM student_contacts')).rows;
  return Object.fromEntries(rows.map((r) => [r.userid, { phone: r.phone, opted_out: r.opted_out }]));
}

export async function getContact(userid: string): Promise<Contact> {
  return (await query('SELECT phone, opted_out FROM student_contacts WHERE userid = $1', [userid])).rows[0] ?? { phone: null, opted_out: false };
}

/** Save numbers an admin entered ('' clears one). Students who stopped messages are left alone and returned. */
export async function saveContacts(rows: { userid: string; phone: string }[], actor: string): Promise<string[]> {
  const stopped: string[] = [];
  for (const { userid, phone } of rows) {
    const r = await query(
      `INSERT INTO student_contacts (userid, phone, updated_by) VALUES ($1, $2, $3)
       ON CONFLICT (userid) DO UPDATE SET phone = EXCLUDED.phone, updated_by = EXCLUDED.updated_by, updated_at = NOW()
         WHERE NOT student_contacts.opted_out`,
      [userid, phone || null, actor],
    );
    if (!r.rowCount) stopped.push(userid);
  }
  return stopped;
}

/** The student's own choice. Stopping also erases the number. */
export async function saveOwnContact(userid: string, phone: string | null): Promise<void> {
  await query(
    `INSERT INTO student_contacts (userid, phone, opted_out, updated_by) VALUES ($1, $2, $3, $1)
     ON CONFLICT (userid) DO UPDATE SET phone = EXCLUDED.phone, opted_out = EXCLUDED.opted_out, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [userid, phone, phone === null],
  );
}

/** Forget a deleted student: their number, desk chat, and the copies kept with sent messages. */
export async function deleteContact(userid: string): Promise<void> {
  await query('DELETE FROM desk_chats WHERE phone = (SELECT phone FROM student_contacts WHERE userid = $1)', [userid]);
  await query('DELETE FROM student_contacts WHERE userid = $1', [userid]);
  await query('DELETE FROM wa_messages WHERE userid = $1', [userid]);
}

/* ── Messages ────────────────────────────────────────────────────────── */

export const MAX_TEXT = 3500; // WhatsApp's limit through OpenWA is 4096; {name} needs room

export interface Recipient {
  userid: string;
  name: string;
  phone: string;
  body?: string; // this recipient's own finished text, instead of the broadcast's with {name}
}

export const personalise = (body: string, name: string) => body.replaceAll('{name}', () => name);

/** The number to send from, or why it can't send right now. */
export async function readySender(numberId: unknown): Promise<WaNumber | { error: string }> {
  if (activeWhatsAppDriver().name === 'cloud_api') {
    const cfg = whatsappCloudConfig();
    if (!cfg) return { error: 'WhatsApp Cloud API isn’t set up yet. Add your Phone Number ID and access token first.' };
    return { id: cfg.phoneNumberId, name: 'Cloud API', status: 'ready', phone: null, lastError: null };
  }
  if (!NUMBER_ID_RE.test(String(numberId ?? ''))) return { error: 'Pick the number to send from.' };
  const from = await getNumber(String(numberId));
  if (settings().waNumbers[from.id]?.off) return { error: `“${from.name}” is switched off. Switch it on or pick another number.` };
  if (from.status !== 'ready') return { error: `“${from.name}” isn’t connected. Connect it first or pick another number.` };
  return from;
}

/** Pick an explicit sender when given, otherwise the active Cloud API number or first connected & enabled OpenWA number. */
export async function defaultReadySender(preferredNumberId?: string): Promise<WaNumber | { error: string }> {
  if (activeWhatsAppDriver().name === 'cloud_api') return readySender(preferredNumberId);
  if (preferredNumberId) return readySender(preferredNumberId);
  if (!gateway()) return { error: 'WhatsApp isn’t set up yet.' };

  for (const hint of [settings().classAlerts.numberId, settings().institute.enquiryNumberId]) {
    if (hint && NUMBER_ID_RE.test(hint)) {
      const candidate = await readySender(hint).catch(() => null);
      if (candidate && !('error' in candidate)) return candidate;
    }
  }
  const all = await listNumbers();
  const hit = all.find((n) => n.status === 'ready' && !settings().waNumbers[n.id]?.off);
  return hit ?? { error: 'No connected WhatsApp number is switched on.' };
}

export async function createBroadcast(from: Pick<WaNumber, 'id' | 'name'>, body: string, to: Recipient[], actor: string): Promise<number> {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const id: number = (
      await client.query('INSERT INTO wa_broadcasts (session_id, session_name, body, created_by) VALUES ($1, $2, $3, $4) RETURNING id', [from.id, from.name, body, actor])
    ).rows[0].id;
    await client.query(
      `INSERT INTO wa_messages (broadcast_id, userid, name, phone, body)
       SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[])`,
      [id, to.map((r) => r.userid), to.map((r) => r.name), to.map((r) => r.phone), to.map((r) => r.body ?? null)],
    );
    await client.query('COMMIT');
    return id;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Newest 50, with how many messages are in each state. `fees`: include fee reminders, which only owners may see. */
export async function listBroadcasts(fees: boolean) {
  return (
    await query(
      `SELECT b.*, (SELECT COALESCE(jsonb_object_agg(status, n), '{}') FROM
                     (SELECT status, COUNT(*)::int AS n FROM wa_messages WHERE broadcast_id = b.id GROUP BY status) s) AS counts
       FROM wa_broadcasts b WHERE ($1 OR NOT b.fees) ORDER BY b.id DESC LIMIT 50`,
      [fees],
    )
  ).rows;
}

export async function broadcastMessages(id: number, fees = false) {
  return (
    await query(
      `SELECT m.userid, m.phone, m.status, m.error, m.done_at, m.body FROM wa_messages m JOIN wa_broadcasts b ON b.id = m.broadcast_id
       WHERE m.broadcast_id = $1 AND ($2 OR NOT b.fees) ORDER BY m.userid, m.id`,
      [id, fees],
    )
  ).rows;
}

export async function cancelBroadcast(id: number, fees = false): Promise<number> {
  const r = await query(
    `UPDATE wa_messages m SET status = 'cancelled', done_at = NOW() FROM wa_broadcasts b
     WHERE b.id = m.broadcast_id AND m.broadcast_id = $1 AND m.status = 'queued' AND ($2 OR NOT b.fees)`,
    [id, fees],
  );
  return r.rowCount ?? 0;
}

/** Queue the failed ones again, to each student's current number. Not fee reminders: what is owed may have changed since. "Unknown" ones may have arrived, so they stay. */
export async function retryBroadcast(id: number): Promise<number> {
  const r = await query(
    `UPDATE wa_messages m SET status = 'queued', phone = c.phone, send_key = gen_random_uuid(), error = NULL, queued_at = NOW(), done_at = NULL
     FROM student_contacts c, wa_broadcasts b
     WHERE m.broadcast_id = $1 AND b.id = m.broadcast_id AND NOT b.fees AND m.status = 'failed' AND c.userid = m.userid AND c.phone IS NOT NULL AND NOT c.opted_out`,
    [id],
  );
  return r.rowCount ?? 0;
}

/* ── Outbox ──────────────────────────────────────────────────────────── */

const EVERY_MS = 5_000; // one message per number per tick
const paused = new Map<string, { until: number; reason: string }>(); // by session id

/** Numbers that are holding their queue, and why. */
export function pausedNumbers(): Record<string, { until: number; reason: string }> {
  return Object.fromEntries([...paused].filter(([, p]) => p.until > Date.now()));
}

/** Try a number again now, for example after it was reconnected. */
export const unpause = (id: string) => void paused.delete(id);

const finish = (id: string, status: string, error: string | null = null) =>
  query('UPDATE wa_messages SET status = $2, error = $3, done_at = NOW() WHERE id = $1', [id, status, error]);

let busy = false;

function dispatchViaActiveDriver(numberId: string, to: string, text: string, key: string): Promise<SendResult> {
  return activeWhatsAppDriver().deliver(numberId, to, text, key);
}

/* ── Password reset codes ────────────────────────────────────────────── */

export const resetCodeText = (code: string, minutes: number, staff = false) =>
  `${code} is your ${settings().institute.name || 'Exam Lab'} ${staff ? 'staff ' : ''}password reset code. It expires in ${minutes} minutes. Ignore this message if you didn’t request it.`;

/** Recognises resetCodeText(), so the desk never keeps a copy. Migration 008 matches the same words. */
export const isResetCodeText = (text: string) => /^\d{6} is your [\s\S]*password reset code\./.test(text);

/**
 * Send a reset code now, trying again only while it is still valid. Never through the outbox: its rows are
 * kept, and most staff roles can read them. Neither the code nor the text is logged.
 */
export async function sendResetCode(
  from: Pick<WaNumber, 'id'>,
  phone: string,
  text: string,
  validMs: number,
  send: typeof sendText = dispatchViaActiveDriver,
): Promise<SendResult['kind']> {
  const key = randomUUID(); // the same on every try, so a retry can't send it twice
  const until = Date.now() + validMs;
  for (;;) {
    const r = await send(from.id, phone, text, key);
    if (r.kind === 'wait' && Date.now() + r.seconds * 1000 < until) {
      await sleep(r.seconds * 1000, undefined, { ref: false });
      continue;
    }
    if (r.kind !== 'sent') logger.warn(`A password reset code may not have been delivered: ${r.kind === 'wait' ? r.reason : r.error}`);
    return r.kind;
  }
}

/** Send the next message of every number that isn't paused. Exported for tests. */
// ponytail: numbers share one tick, so a slow answer on one holds the others up to 45 s; give each its own loop if that shows.
export async function sendNext(send: typeof sendText = dispatchViaActiveDriver): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    await query(
      `UPDATE wa_messages SET status = 'failed', error = 'Couldn’t be sent within 24 hours.', done_at = NOW()
       WHERE status = 'queued' AND queued_at < NOW() - INTERVAL '24 hours'`,
    );
    const next = await query(
      `SELECT DISTINCT ON (b.session_id) b.session_id, b.body, m.body AS own, m.id, m.name, m.phone, m.send_key, COALESCE(c.opted_out, FALSE) AS opted_out
       FROM wa_messages m JOIN wa_broadcasts b ON b.id = m.broadcast_id LEFT JOIN student_contacts c ON c.userid = m.userid
       WHERE m.status = 'queued' AND b.session_id <> ALL($1::text[]) ORDER BY b.session_id, m.id`,
      [[...Object.keys(pausedNumbers()), ...Object.keys(settings().waNumbers).filter((id) => settings().waNumbers[id].off)]],
    );
    await Promise.all(
      next.rows.map(async (m) => {
        if (m.opted_out) {
          await finish(m.id, 'skipped', 'The student stopped WhatsApp messages.');
          return;
        }
        const r = await send(m.session_id, m.phone, m.own ?? personalise(m.body, m.name), m.send_key);
        if (r.kind === 'wait') paused.set(m.session_id, { until: Date.now() + r.seconds * 1000, reason: r.reason });
        else await finish(m.id, r.kind, r.kind === 'sent' ? null : r.error);
      }),
    );
  } catch (e) {
    logger.error(`WhatsApp outbox: ${(e as Error).message}`);
  } finally {
    busy = false;
  }
}

let timer: NodeJS.Timeout | null = null;

export function startOutbox(): void {
  timer ??= setInterval(() => {
    recordLoopHeartbeat('outbox');
    if (activeWhatsAppDriver().configured()) void sendNext();
  }, EVERY_MS);
}

export function stopOutbox(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
