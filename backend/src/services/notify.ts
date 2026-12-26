import { query } from '../database/index.js';
import { encryptSecret } from '../utils/crypto.js';
import { logger } from '../utils/logger.js';
import { CLOUD_PHONE_ID_RE, whatsappCloudConfig, type WaNumber } from './openwa.js';
import {
  EMPTY_WHATSAPP_CLOUD,
  settings,
  type NotificationChannelRule,
  type Settings,
  type WhatsAppCloudSettings,
  type WhatsAppDriverName,
} from './settings.js';
import { MAX_TEXT, createBroadcast, defaultReadySender, getContact, normalizePhone, readySender } from './whatsapp.js';

/**
 * Notification hub: one event catalogue for student & staff alerts across the in-app bell (`notifications` table)
 * and WhatsApp outbox (`wa_broadcasts` / `wa_messages`), with per-event channel toggles and deduplication keys.
 */

export const NOTIFICATION_EVENTS = {
  'enquiry.ack': { label: 'Enquiry reply to visitor', inApp: false, whatsapp: true },
  'enquiry.staff_alert': { label: 'New enquiry alert to staff', inApp: false, whatsapp: true },
  'class.reminder': { label: 'Upcoming class reminder', inApp: true, whatsapp: true },
  'class.absent': { label: 'Missed class check-in', inApp: true, whatsapp: true },
  'fee.reminder': { label: 'Overdue fee reminder', inApp: true, whatsapp: true },
  'doubt.reply': { label: 'Instructor reply to a doubt', inApp: true, whatsapp: true },
  'placement.stage': { label: 'Placement application update', inApp: true, whatsapp: true },
  'exam.graded': { label: 'Practice exam graded', inApp: true, whatsapp: true },
  'points.low': { label: 'Low lab time warning (25% and 10%)', inApp: true, whatsapp: true },
  'access.expiring': { label: 'Lab access expiring soon', inApp: true, whatsapp: true },
  'digest.owner': { label: 'Daily owner summary', inApp: false, whatsapp: true },
  'referral.reward': { label: 'Referral reward credited', inApp: true, whatsapp: true },
  'review.request': { label: 'Google review request after certification', inApp: true, whatsapp: true },
} as const;

export type NotificationEvent = keyof typeof NOTIFICATION_EVENTS;

export const NOTIFICATION_EVENT_IDS = Object.keys(NOTIFICATION_EVENTS) as NotificationEvent[];

export const isNotificationEvent = (v: string): v is NotificationEvent =>
  Object.prototype.hasOwnProperty.call(NOTIFICATION_EVENTS, v);

/** Pure channel lookup combining event defaults with saved admin overrides. */
export function resolveChannels(
  event: NotificationEvent,
  overrides: Record<string, Partial<NotificationChannelRule>> = settings().notifications,
): NotificationChannelRule {
  const base = NOTIFICATION_EVENTS[event];
  const over = overrides?.[event];
  return {
    inApp: typeof over?.inApp === 'boolean' ? over.inApp : base.inApp,
    whatsapp: typeof over?.whatsapp === 'boolean' ? over.whatsapp : base.whatsapp,
  };
}

/* ── Points low threshold math (25% and 10% of total_granted_seconds) ─── */

export type LowPointsPct = 25 | 10;

/**
 * Pure detector for when a student's balance crosses downward across <= 25% or <= 10% of total_granted_seconds.
 * Returns the tightest threshold crossed (10 first, then 25), or null if neither boundary was crossed on this change.
 */
export function crossedPointsThreshold(
  prevBalanceSeconds: number,
  nextBalanceSeconds: number,
  totalGrantedSeconds: number,
): LowPointsPct | null {
  const granted = Math.floor(Number(totalGrantedSeconds) || 0);
  const prev = Math.max(0, Math.floor(Number(prevBalanceSeconds) || 0));
  const next = Math.max(0, Math.floor(Number(nextBalanceSeconds) || 0));
  if (granted <= 0 || next >= prev) return null;

  for (const pct of [10, 25] as const) {
    if (prev * 100 > pct * granted && next * 100 <= pct * granted) {
      return pct;
    }
  }
  return null;
}

/** Dedupe key includes total_granted_seconds so granting more points resets future 25% and 10% warnings. */
export const pointsLowDedupeKey = (userid: string, pct: LowPointsPct, totalGrantedSeconds: number): string =>
  `points.low:${userid}:${pct}:${Math.floor(totalGrantedSeconds)}`;

/* ── Dispatch (`notify`) ──────────────────────────────────────────────── */

export interface NotifyInput {
  event: NotificationEvent;
  userid?: string;
  name?: string;
  phone?: string;
  senderNumberId?: string;
  title: string;
  body: string;
  whatsappBody?: string;
  link?: string | null;
  dedupeKey?: string | null;
  actor?: string;
  broadcastKind?: string;
}

export interface NotifyResult {
  inApp: boolean;
  whatsapp: boolean;
  deduped: boolean;
}

export interface NotifyDeps {
  resolveSender?: (preferredNumberId?: string) => Promise<WaNumber | { error: string }>;
}

const MAX_MEMORY_DEDUPE = 4000;
const whatsappOnlyDedupe = new Set<string>();

function rememberWhatsappOnlyDedupe(key: string): boolean {
  if (whatsappOnlyDedupe.has(key)) return false;
  if (whatsappOnlyDedupe.size >= MAX_MEMORY_DEDUPE) {
    const oldest = whatsappOnlyDedupe.values().next().value;
    if (oldest !== undefined) whatsappOnlyDedupe.delete(oldest);
  }
  whatsappOnlyDedupe.add(key);
  return true;
}

/** Insert an in-app notification row directly when `inApp` is enabled for `event`. Returns false if disabled or deduped. */
export async function recordInAppNotification(input: {
  event: NotificationEvent;
  userid: string;
  title: string;
  body: string;
  link?: string | null;
  dedupeKey?: string | null;
}): Promise<{ inserted: boolean; deduped: boolean }> {
  if (!input.userid || !resolveChannels(input.event).inApp) {
    return { inserted: false, deduped: false };
  }
  const dedupe = input.dedupeKey ? String(input.dedupeKey).trim().slice(0, 240) || null : null;
  const r = await query(
    `INSERT INTO notifications (userid, event, title, body, link, dedupe_key)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      input.userid,
      input.event,
      input.title.trim().slice(0, 240),
      input.body.trim().slice(0, 2000),
      input.link ? input.link.trim().slice(0, 400) : null,
      dedupe,
    ],
  );
  const inserted = (r.rowCount ?? 0) > 0;
  return { inserted, deduped: Boolean(dedupe) && !inserted };
}

/**
 * Unified notification entry point:
 *  1. Writes an in-app `notifications` row when `userid` is set and `inApp` is enabled.
 *     If `dedupeKey` conflicts with an existing row, skips WhatsApp too so retries never double-message.
 *  2. Queues a WhatsApp message via `createBroadcast` when `whatsapp` is enabled, respecting `opted_out`
 *     and catching unconfigured/offline gateways so in-app alerts always succeed when WhatsApp is off.
 */
export async function notify(input: NotifyInput, deps: NotifyDeps = {}): Promise<NotifyResult> {
  const channels = resolveChannels(input.event);
  const dedupe = input.dedupeKey ? String(input.dedupeKey).trim().slice(0, 240) || null : null;
  let inAppSent = false;

  if (input.userid && channels.inApp) {
    const r = await query(
      `INSERT INTO notifications (userid, event, title, body, link, dedupe_key)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        input.userid,
        input.event,
        input.title.trim().slice(0, 240),
        input.body.trim().slice(0, 2000),
        input.link ? input.link.trim().slice(0, 400) : null,
        dedupe,
      ],
    );
    if ((r.rowCount ?? 0) === 0 && dedupe) {
      return { inApp: false, whatsapp: false, deduped: true };
    }
    inAppSent = (r.rowCount ?? 0) > 0;
  } else if (dedupe && channels.whatsapp) {
    // When in-app is switched off (or no userid applies), still honour dedupeKey against earlier rows and ticks.
    const seen = await query('SELECT 1 FROM notifications WHERE dedupe_key = $1 LIMIT 1', [dedupe]);
    if ((seen.rowCount ?? 0) > 0 || !rememberWhatsappOnlyDedupe(dedupe)) {
      return { inApp: false, whatsapp: false, deduped: true };
    }
  }

  if (!channels.whatsapp) {
    return { inApp: inAppSent, whatsapp: false, deduped: false };
  }

  // Resolve target phone while strictly respecting student opt-out.
  let rawPhone = input.phone ? String(input.phone).trim() : '';
  if (input.userid) {
    const contact = await getContact(input.userid);
    if (contact.opted_out) {
      return { inApp: inAppSent, whatsapp: false, deduped: false };
    }
    if (!rawPhone && contact.phone) rawPhone = contact.phone;
  } else if (rawPhone) {
    const digits = normalizePhone(rawPhone) || (/^[1-9]\d{7,14}$/.test(rawPhone) ? rawPhone : '');
    if (digits) {
      const optedOut = await query('SELECT 1 FROM student_contacts WHERE phone = $1 AND opted_out LIMIT 1', [digits]);
      if ((optedOut.rowCount ?? 0) > 0) {
        return { inApp: inAppSent, whatsapp: false, deduped: false };
      }
    }
  }

  const targetPhone = /^[1-9]\d{7,14}$/.test(rawPhone) ? rawPhone : normalizePhone(rawPhone);
  if (!targetPhone) {
    return { inApp: inAppSent, whatsapp: false, deduped: false };
  }

  try {
    const pickSender =
      deps.resolveSender ??
      ((id?: string) => (id ? readySender(id) : defaultReadySender()));
    const sender = await pickSender(input.senderNumberId);
    if ('error' in sender) {
      logger.debug(`Notification ${input.event}: WhatsApp skipped (${sender.error})`);
      return { inApp: inAppSent, whatsapp: false, deduped: false };
    }

    const textBody = (input.whatsappBody ?? `${input.title}\n${input.body}`).trim().slice(0, MAX_TEXT);
    if (!textBody) return { inApp: inAppSent, whatsapp: false, deduped: false };

    const recipientId = input.userid || `${input.event}:${targetPhone}`;
    const recipientName =
      (input.name ?? (input.userid ? input.userid.replace(/@[^@]+$/, '') : 'Student')).trim().slice(0, 80) || 'Student';
    const actor = input.actor ?? `Exam Lab (${input.broadcastKind ?? input.event})`;

    await createBroadcast(
      sender,
      textBody,
      [{ userid: recipientId, name: recipientName, phone: targetPhone, body: textBody }],
      actor,
    );
    return { inApp: inAppSent, whatsapp: true, deduped: false };
  } catch (e) {
    logger.warn(`Notification ${input.event}: WhatsApp queue failed, in-app preserved: ${(e as Error).message}`);
    return { inApp: inAppSent, whatsapp: false, deduped: false };
  }
}

/* ── Student inbox queries (`/api/me/notifications`) ──────────────────── */

export interface NotificationItem {
  id: number;
  event: string;
  title: string;
  body: string;
  link: string | null;
  created_at: string;
  read_at: string | null;
  read: boolean;
}

export async function listUserNotifications(
  userid: string,
  limit = 50,
): Promise<{ items: NotificationItem[]; unread: number }> {
  if (!userid) return { items: [], unread: 0 };
  const cap = Math.min(200, Math.max(1, Math.trunc(limit)));
  const [rowsRes, unreadRes] = await Promise.all([
    query(
      `SELECT id, event, title, body, link, created_at, read_at
       FROM notifications
       WHERE userid = $1
       ORDER BY created_at DESC, id DESC
       LIMIT $2`,
      [userid, cap],
    ),
    query(
      `SELECT COUNT(*)::int AS unread
       FROM notifications
       WHERE userid = $1 AND read_at IS NULL`,
      [userid],
    ),
  ]);
  const items: NotificationItem[] = rowsRes.rows.map((r) => ({
    id: Number(r.id),
    event: String(r.event),
    title: String(r.title),
    body: String(r.body),
    link: r.link ? String(r.link) : null,
    created_at: new Date(r.created_at).toISOString(),
    read_at: r.read_at ? new Date(r.read_at).toISOString() : null,
    read: r.read_at !== null,
  }));
  return { items, unread: Number(unreadRes.rows[0]?.unread ?? 0) };
}

export type MarkNotificationsInput = { all: true } | { all: false; ids: number[] };

export function readMarkNotificationsInput(raw: any): MarkNotificationsInput | { error: string } {
  if (raw?.all === true) return { all: true };
  if (!Array.isArray(raw?.ids) || raw.ids.length === 0 || raw.ids.length > 200) {
    return { error: 'Choose at least one notification to mark as read, or mark all as read.' };
  }
  const ids: number[] = [];
  for (const v of raw.ids) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) return { error: 'Notification ids must be positive whole numbers.' };
    ids.push(n);
  }
  return { all: false, ids: [...new Set(ids)] };
}

export async function markNotificationsRead(userid: string, input: MarkNotificationsInput): Promise<number> {
  if (!userid) return 0;
  const r = input.all
    ? await query('UPDATE notifications SET read_at = NOW() WHERE userid = $1 AND read_at IS NULL', [userid])
    : await query(
        'UPDATE notifications SET read_at = NOW() WHERE userid = $1 AND id = ANY($2::bigint[]) AND read_at IS NULL',
        [userid, input.ids],
      );
  return r.rowCount ?? 0;
}

/* ── Admin settings view & validation (`/api/admin/academy/notification-settings`) ── */

export interface NotificationEventRuleView {
  event: NotificationEvent;
  label: string;
  inApp: boolean;
  whatsapp: boolean;
  defaultInApp: boolean;
  defaultWhatsapp: boolean;
}

export interface WhatsAppCloudView {
  configured: boolean;
  phoneNumberId: string;
  businessAccountId: string;
  tokenSaved: boolean;
}

export interface NotificationSettingsView {
  events: NotificationEventRuleView[];
  whatsappDriver: WhatsAppDriverName;
  whatsappCloud: WhatsAppCloudView;
}

export function getNotificationSettingsView(cur: Settings = settings()): NotificationSettingsView {
  const events: NotificationEventRuleView[] = NOTIFICATION_EVENT_IDS.map((event) => {
    const base = NOTIFICATION_EVENTS[event];
    const resolved = resolveChannels(event, cur.notifications);
    return {
      event,
      label: base.label,
      inApp: resolved.inApp,
      whatsapp: resolved.whatsapp,
      defaultInApp: base.inApp,
      defaultWhatsapp: base.whatsapp,
    };
  });
  return {
    events,
    whatsappDriver: cur.whatsappDriver,
    whatsappCloud: {
      configured: whatsappCloudConfig() !== null,
      phoneNumberId: cur.whatsappCloud.phoneNumberId,
      businessAccountId: cur.whatsappCloud.businessAccountId,
      tokenSaved: Boolean(cur.whatsappCloud.accessTokenEnc),
    },
  };
}

export function readNotificationSettings(
  raw: any,
  cur: Settings = settings(),
): Pick<Settings, 'notifications' | 'whatsappDriver' | 'whatsappCloud'> | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'Send the notification settings as an object.' };
  }

  let nextNotifications: Record<string, Partial<NotificationChannelRule>> = { ...cur.notifications };
  if (raw.notifications !== undefined) {
    if (!raw.notifications || typeof raw.notifications !== 'object' || Array.isArray(raw.notifications)) {
      return { error: 'Notification channel rules must be an object keyed by event.' };
    }
    const built: Record<string, Partial<NotificationChannelRule>> = { ...cur.notifications };
    for (const [key, val] of Object.entries(raw.notifications as Record<string, any>)) {
      if (!isNotificationEvent(key)) return { error: `Unknown notification event “${key.slice(0, 40)}”.` };
      if (!val || typeof val !== 'object') return { error: `Invalid channel rule for “${key}”.` };
      const rule: Partial<NotificationChannelRule> = { ...built[key] };
      if (val.inApp !== undefined) {
        if (typeof val.inApp !== 'boolean') return { error: 'Channel switches must be true or false.' };
        rule.inApp = val.inApp;
      }
      if (val.whatsapp !== undefined) {
        if (typeof val.whatsapp !== 'boolean') return { error: 'Channel switches must be true or false.' };
        rule.whatsapp = val.whatsapp;
      }
      const base = NOTIFICATION_EVENTS[key];
      if ((rule.inApp ?? base.inApp) === base.inApp && (rule.whatsapp ?? base.whatsapp) === base.whatsapp) {
        delete built[key];
      } else {
        built[key] = rule;
      }
    }
    nextNotifications = built;
  }

  let nextDriver: WhatsAppDriverName = cur.whatsappDriver;
  if (raw.whatsappDriver !== undefined) {
    if (raw.whatsappDriver !== 'openwa' && raw.whatsappDriver !== 'cloud_api') {
      return { error: 'Choose OpenWA or Meta Cloud API as the WhatsApp driver.' };
    }
    nextDriver = raw.whatsappDriver;
  }

  let nextCloud: WhatsAppCloudSettings = { ...cur.whatsappCloud };
  if (raw.whatsappCloud !== undefined) {
    if (!raw.whatsappCloud || typeof raw.whatsappCloud !== 'object' || Array.isArray(raw.whatsappCloud)) {
      return { error: 'Invalid Cloud API settings.' };
    }
    if (raw.whatsappCloud.clear === true) {
      nextCloud = { ...EMPTY_WHATSAPP_CLOUD };
      if (raw.whatsappDriver === undefined && nextDriver === 'cloud_api') {
        nextDriver = 'openwa';
      }
    } else {
      const phoneNumberId = typeof raw.whatsappCloud.phoneNumberId === 'string'
        ? raw.whatsappCloud.phoneNumberId.trim()
        : cur.whatsappCloud.phoneNumberId;
      if (!phoneNumberId || !CLOUD_PHONE_ID_RE.test(phoneNumberId)) {
        return { error: 'Enter Meta’s Phone Number ID (5 to 25 digits).' };
      }
      const businessAccountId = typeof raw.whatsappCloud.businessAccountId === 'string'
        ? raw.whatsappCloud.businessAccountId.trim()
        : cur.whatsappCloud.businessAccountId;
      if (businessAccountId && !CLOUD_PHONE_ID_RE.test(businessAccountId)) {
        return { error: 'Meta’s Business Account ID must be 5 to 25 digits, or left empty.' };
      }
      const typedToken = typeof raw.whatsappCloud.accessToken === 'string' ? raw.whatsappCloud.accessToken.trim() : '';
      if (!typedToken && phoneNumberId !== cur.whatsappCloud.phoneNumberId) {
        return { error: 'Enter the access token for this Phone Number ID.' };
      }
      if (typedToken && !/^[\x21-\x7e]{10,1024}$/.test(typedToken)) {
        return { error: 'That doesn’t look like a valid Meta access token.' };
      }
      const accessTokenEnc = typedToken ? encryptSecret(typedToken) : cur.whatsappCloud.accessTokenEnc;
      if (!accessTokenEnc) {
        return { error: 'Enter your Meta Cloud API permanent access token.' };
      }
      nextCloud = { phoneNumberId, accessTokenEnc, businessAccountId };
    }
  }

  if (nextDriver === 'cloud_api' && (!CLOUD_PHONE_ID_RE.test(nextCloud.phoneNumberId) || !nextCloud.accessTokenEnc)) {
    return { error: 'Save your Meta Phone Number ID and access token before switching to the Cloud API driver.' };
  }

  return {
    notifications: nextNotifications,
    whatsappDriver: nextDriver,
    whatsappCloud: nextCloud,
  };
}
