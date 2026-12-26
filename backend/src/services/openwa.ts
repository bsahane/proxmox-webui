import { randomUUID } from 'node:crypto';
import axios, { isAxiosError } from 'axios';
import { decryptSecret } from '../utils/crypto.js';
import { settings, type WhatsAppDriverName } from './settings.js';

/**
 * Client for a self-hosted OpenWA gateway (github.com/rmyndharis/OpenWA). One WhatsApp number = one OpenWA session.
 * Only the backend talks to it: the API key can send as any linked number.
 */

export interface WaNumber {
  id: string;
  name: string;
  /** created | initializing | qr_ready | authenticating | ready | disconnected | action_required | failed */
  status: string;
  phone: string | null;
  lastError: string | null;
}

export const NUMBER_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
export const NUMBER_NAME_RE = /^[A-Za-z0-9-]{3,50}$/; // OpenWA's own rule

export interface Gateway {
  url: string;
  apiKey: string;
}

/** The configured gateway, or null while WhatsApp is off. */
export function gateway(): Gateway | null {
  const { openwaUrl, openwaKeyEnc } = settings();
  return openwaUrl && openwaKeyEnc ? { url: openwaUrl, apiKey: decryptSecret(openwaKeyEnc) } : null;
}

/** A clean base URL ("http://openwa:2785"), or null. */
export function cleanUrl(raw: unknown): string | null {
  try {
    const u = new URL(String(raw ?? '').trim());
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) return null;
    return (u.origin + u.pathname).replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** OpenWA's address; its paths all start with /api, so one typed at the end is dropped. */
export const gatewayUrl = (raw: unknown) => cleanUrl(raw)?.replace(/\/api$/, '') ?? null;

const httpError = (message: string, statusCode = 502) => Object.assign(new Error(message), { statusCode });

/** NestJS sends `message` as a string or a list of strings. */
const reasonOf = (data: any): string => (Array.isArray(data?.message) ? data.message.join('; ') : String(data?.message ?? '')).slice(0, 300);

/** An OpenWA failure in words an admin can act on. */
function explainFailure(e: unknown, url: string): Error {
  if (!isAxiosError(e)) return e as Error;
  if (!e.response) return httpError(`Can’t reach OpenWA at ${url}. Check that it is running and the address is right.`);
  const { status, data } = e.response;
  if (status === 401 || status === 403) return httpError('OpenWA refused the API key. It needs an operator or admin key.');
  if (status === 404) return httpError(reasonOf(data) || 'OpenWA doesn’t know that number any more.', 404);
  return httpError(`OpenWA: ${reasonOf(data) || `error ${status}`}`, status === 409 || status === 400 ? 409 : 502);
}

const http = (g: Gateway, timeout = 20_000) =>
  axios.create({ baseURL: `${g.url}/api/`, timeout, maxRedirects: 0, headers: { 'X-API-Key': g.apiKey } });

async function call<T>(method: 'get' | 'post' | 'delete', path: string, opts: { body?: object; timeout?: number; on?: Gateway } = {}): Promise<T> {
  const g = opts.on ?? gateway();
  if (!g) throw httpError('WhatsApp isn’t set up yet. Add your OpenWA address and API key first.', 409);
  try {
    return (await http(g, opts.timeout).request<T>({ method, url: path, data: opts.body })).data;
  } catch (e) {
    throw explainFailure(e, g.url);
  }
}

const toNumber = (s: any): WaNumber => ({
  id: String(s.id),
  name: String(s.name),
  status: String(s.status),
  phone: s.phone ? String(s.phone) : null,
  lastError: s.lastError ? String(s.lastError).slice(0, 300) : null,
});

/** `on` checks a gateway before it is saved. */
export async function listNumbers(on?: Gateway): Promise<WaNumber[]> {
  const rows = await call<unknown>('get', 'sessions', { on });
  // A wrong address often answers 200 with a web page.
  if (!Array.isArray(rows)) throw httpError('Something answered at that address, but it isn’t OpenWA.');
  return rows.map(toNumber);
}

export const getNumber = async (id: string) => toNumber(await call('get', `sessions/${id}`));

export const createNumber = async (name: string) => toNumber(await call('post', 'sessions', { body: { name } }));

/** Starting launches a WhatsApp client, which can take half a minute on a small host. */
export const startNumber = async (id: string) => toNumber(await call('post', `sessions/${id}/start`, { timeout: 60_000 }));

export async function numberQr(id: string): Promise<string | null> {
  const { qrCode } = await call<{ qrCode?: string }>('get', `sessions/${id}/qr`);
  return qrCode?.startsWith('data:image/') ? qrCode : null;
}

/** Unlink from the phone where possible, then forget the session. */
export async function removeNumber(id: string): Promise<void> {
  await call('post', `sessions/${id}/logout`, { timeout: 60_000 }).catch(() => {}); // refuses when it isn't running
  await call('delete', `sessions/${id}`, { timeout: 60_000 });
}

/** A stored message as OpenWA lists it; only the fields the desk reads. */
export interface WaRow {
  id: string;
  createdAt: string;
  chatId?: string;
  chatName?: string | null;
  waMessageId?: string | null;
  direction?: string;
  type?: string;
  body?: string | null;
  timestamp?: number | null; // seconds
}

/** 100 stored messages, newest arrival first. */
export async function listMessages(id: string, after?: string): Promise<WaRow[]> {
  const page = new URLSearchParams({ limit: '100', inlineMedia: 'false', ...(after ? { after } : {}) });
  return (await call<{ messages: WaRow[] }>('get', `sessions/${id}/messages?${page}`)).messages;
}

/** The phone number behind a WhatsApp id, or null when WhatsApp doesn't say. */
export async function contactPhone(id: string, contactId: string): Promise<string | null> {
  const r = await call<{ phone?: string | null }>('get', `sessions/${id}/contacts/${encodeURIComponent(contactId)}/phone`).catch(() => null);
  const digits = String(r?.phone ?? '').replace(/@.*$/, '').replace(/\D/g, '');
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

/* ── Sending ─────────────────────────────────────────────────────────── */

export type SendResult =
  | { kind: 'sent'; messageId?: string }
  | { kind: 'failed' | 'unknown'; error: string } // final; "unknown" may have arrived, so it is never retried
  | { kind: 'wait'; seconds: number; reason: string }; // the number, not the message, is the problem

/** Still working on it, common while a newly linked number loads its chats. The send key makes an early retry safe. */
const SLOW: SendResult = { kind: 'wait', seconds: 10, reason: 'OpenWA is busy. Trying again in a few seconds.' };

/** Connected, but no answer in time. */
export const timedOut = (e: unknown) => isAxiosError(e) && !e.response && e.code === 'ECONNABORTED';

/** What one send-text answer means for the outbox. `status` is undefined when OpenWA couldn't be reached. */
export function sendOutcome(status: number | undefined, data?: any): SendResult {
  if (status === undefined) return { kind: 'wait', seconds: 60, reason: 'OpenWA isn’t answering' };
  if (status >= 200 && status < 300) return { kind: 'sent' };
  const why = reasonOf(data);
  if (status === 429) {
    const s = Number(data?.retryAfterSeconds);
    return { kind: 'wait', seconds: Number.isFinite(s) && s > 0 ? Math.min(s, 86_400) : 60, reason: why || 'OpenWA’s sending limit was reached' };
  }
  if (data?.code === 'IDEMPOTENCY_OUTCOME_UNKNOWN' || status === 500) {
    return { kind: 'unknown', error: `May or may not have arrived. Check the chat before sending again.${why ? ` (${why})` : ''}` };
  }
  if (data?.code === 'IDEMPOTENCY_KEY_IN_PROGRESS') return SLOW;
  if (status === 401 || status === 403) return { kind: 'wait', seconds: 300, reason: 'OpenWA refused the API key' };
  if (status === 409 || status > 500) return { kind: 'wait', seconds: 60, reason: why || 'WhatsApp isn’t ready' };
  return { kind: 'failed', error: why || `OpenWA refused it (${status})` };
}

/** Send one text to a phone number or a chat id. The key makes a retry safe: OpenWA answers a repeat without sending again (24 h). */
export async function sendText(numberId: string, to: string, text: string, key: string): Promise<SendResult> {
  const g = gateway();
  if (!g) return { kind: 'wait', seconds: 60, reason: 'WhatsApp isn’t set up' };
  try {
    const session = await http(g).get(`sessions/${numberId}`);
    if (session.data?.status !== 'ready') return { kind: 'wait', seconds: 60, reason: 'The number isn’t connected' };
  } catch (e) {
    if (timedOut(e)) return SLOW;
    const status = isAxiosError(e) ? e.response?.status : undefined;
    if (status === 404) return { kind: 'failed', error: 'The number it was to be sent from was removed.' };
    return sendOutcome(status === 401 || status === 403 ? status : undefined);
  }
  try {
    const r = await http(g, 45_000).post(`sessions/${numberId}/messages/send-text`, { chatId: to.includes('@') ? to : `${to}@c.us`, text }, { headers: { 'Idempotency-Key': key } });
    return { kind: 'sent', messageId: r.data?.messageId ? String(r.data.messageId) : undefined };
  } catch (e) {
    if (timedOut(e)) return SLOW;
    return isAxiosError(e) ? sendOutcome(e.response?.status, e.response?.data) : sendOutcome(undefined);
  }
}

/* ── Pluggable WhatsApp Drivers (OpenWA & Meta Cloud API v20.0) ──────── */

export interface WhatsAppDriver {
  readonly name: WhatsAppDriverName;
  configured(): boolean;
  sendText(fromNumberId: string, toPhone: string, text: string): Promise<void>;
  /** Rich outbox delivery outcome so temporary rate-limits or network drops wait instead of failing. */
  deliver(fromNumberId: string, toPhone: string, text: string, key: string): Promise<SendResult>;
}

export interface CloudApiCredentials {
  phoneNumberId: string;
  accessToken: string;
}

export const CLOUD_PHONE_ID_RE = /^\d{5,25}$/;

/** Decrypted Meta Cloud API credentials, or null when unconfigured. */
export function whatsappCloudConfig(): CloudApiCredentials | null {
  const { phoneNumberId, accessTokenEnc } = settings().whatsappCloud;
  if (!CLOUD_PHONE_ID_RE.test(phoneNumberId) || !accessTokenEnc) return null;
  const accessToken = decryptSecret(accessTokenEnc);
  return accessToken ? { phoneNumberId, accessToken } : null;
}

export const openwaDriver: WhatsAppDriver = {
  name: 'openwa',
  configured: () => gateway() !== null,
  async sendText(fromNumberId: string, toPhone: string, text: string): Promise<void> {
    const r = await sendText(fromNumberId, toPhone, text, randomUUID());
    if (r.kind !== 'sent') {
      throw new Error(r.kind === 'wait' ? r.reason : r.error);
    }
  },
  deliver: (fromNumberId: string, toPhone: string, text: string, key: string) => sendText(fromNumberId, toPhone, text, key),
};

const GRAPH_BASE_URL = 'https://graph.facebook.com/v20.0';

function cloudSendOutcome(status: number | undefined, data?: any): SendResult {
  if (status === undefined) return { kind: 'wait', seconds: 60, reason: 'Meta Cloud API isn’t answering' };
  if (status >= 200 && status < 300) {
    const id = data?.messages?.[0]?.id;
    return { kind: 'sent', messageId: id ? String(id) : undefined };
  }
  const why = typeof data?.error?.message === 'string' ? data.error.message.slice(0, 300) : '';
  if (status === 429) return { kind: 'wait', seconds: 60, reason: why || 'Meta Cloud API rate limit reached' };
  if (status === 401 || status === 403) return { kind: 'wait', seconds: 300, reason: why || 'Meta Cloud API refused the access token' };
  if (status >= 500) return { kind: 'wait', seconds: 60, reason: why || `Meta Cloud API error (${status})` };
  return { kind: 'failed', error: why || `Meta Cloud API refused the message (${status})` };
}

// ponytail: Meta Cloud API delivers free-form `type: "text"` messages only within an active 24h customer-service window;
// business-initiated alerts outside a 24h session require pre-approved `type: "template"` messages per event.
export function createCloudApiDriver(
  postJson: (url: string, body: object, token: string) => Promise<{ status: number; data: any }> = async (url, body, token) => {
    const res = await axios.post(url, body, {
      timeout: 25_000,
      maxRedirects: 0,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
    return { status: res.status, data: res.data };
  },
): WhatsAppDriver {
  const deliver = async (fromNumberId: string, toPhone: string, text: string, _key: string): Promise<SendResult> => {
    const cfg = whatsappCloudConfig();
    if (!cfg) return { kind: 'wait', seconds: 60, reason: 'WhatsApp Cloud API isn’t set up' };
    const phoneId = CLOUD_PHONE_ID_RE.test(fromNumberId) ? fromNumberId : cfg.phoneNumberId;
    const to = toPhone.replace(/@.*$/, '').replace(/\D/g, '');
    if (!/^[1-9]\d{7,14}$/.test(to)) return { kind: 'failed', error: 'Recipient phone number isn’t valid.' };
    try {
      const r = await postJson(
        `${GRAPH_BASE_URL}/${encodeURIComponent(phoneId)}/messages`,
        {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to,
          type: 'text',
          text: { preview_url: false, body: text },
        },
        cfg.accessToken,
      );
      return cloudSendOutcome(r.status, r.data);
    } catch (e) {
      if (timedOut(e)) return { kind: 'wait', seconds: 15, reason: 'Meta Cloud API timed out. Trying again shortly.' };
      return isAxiosError(e) ? cloudSendOutcome(e.response?.status, e.response?.data) : cloudSendOutcome(undefined);
    }
  };

  return {
    name: 'cloud_api',
    configured: () => whatsappCloudConfig() !== null,
    async sendText(fromNumberId: string, toPhone: string, text: string): Promise<void> {
      const r = await deliver(fromNumberId, toPhone, text, '');
      if (r.kind !== 'sent') {
        throw new Error(r.kind === 'wait' ? r.reason : r.error);
      }
    },
    deliver,
  };
}

export const cloudApiDriver: WhatsAppDriver = createCloudApiDriver();

export function activeWhatsAppDriver(): WhatsAppDriver {
  return settings().whatsappDriver === 'cloud_api' ? cloudApiDriver : openwaDriver;
}
