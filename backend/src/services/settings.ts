import { query } from '../database/index.js';
import { config } from '../config/index.js';
import { encryptSecret } from '../utils/crypto.js';
import type { ModelByType, ProviderId } from './ai.js';

export interface AutoscaleSettings {
  enabled: boolean;
  scaleUpRamPct: number; // wake a standby node when fleet RAM crosses this %
  scaleDownRamPct: number; // drain/shut down a surplus worker when remaining fleet stays below this %
  minFreeLabSlots: number; // proactively wake if fewer than N lab slots remain online
  minOnlineNodes: number; // minimum nodes kept online at all times (>= 1)
  reclaimAfterMinutes: number; // destroy stopped non-pinned on-demand labs after N min (0 = off)
  idleShutdownMinutes: number; // shut down drained worker after N min with 0 running VMs
  minUptimeMinutes: number; // minimum uptime after boot before a worker may shut down again
  bootTimeoutSeconds: number; // mark waking node as error and try next standby after N sec
}

export const DEFAULT_AUTOSCALE: AutoscaleSettings = {
  enabled: false,
  scaleUpRamPct: 75,
  scaleDownRamPct: 50,
  minFreeLabSlots: 1,
  minOnlineNodes: 1,
  reclaimAfterMinutes: 30,
  idleShutdownMinutes: 20,
  minUptimeMinutes: 30,
  bootTimeoutSeconds: 300,
};

const intOr = (v: unknown, fallback: number) => {
  const n = Number(v);
  return Number.isInteger(n) ? n : fallback;
};

export function normalizeAutoscale(raw: Partial<AutoscaleSettings> | undefined | null): AutoscaleSettings {
  const r = raw ?? {};
  return {
    enabled: Boolean(r.enabled ?? DEFAULT_AUTOSCALE.enabled),
    scaleUpRamPct: intOr(r.scaleUpRamPct, DEFAULT_AUTOSCALE.scaleUpRamPct),
    scaleDownRamPct: intOr(r.scaleDownRamPct, DEFAULT_AUTOSCALE.scaleDownRamPct),
    minFreeLabSlots: intOr(r.minFreeLabSlots, DEFAULT_AUTOSCALE.minFreeLabSlots),
    minOnlineNodes: intOr(r.minOnlineNodes, DEFAULT_AUTOSCALE.minOnlineNodes),
    reclaimAfterMinutes: intOr(r.reclaimAfterMinutes, DEFAULT_AUTOSCALE.reclaimAfterMinutes),
    idleShutdownMinutes: intOr(r.idleShutdownMinutes, DEFAULT_AUTOSCALE.idleShutdownMinutes),
    minUptimeMinutes: intOr(r.minUptimeMinutes, DEFAULT_AUTOSCALE.minUptimeMinutes),
    bootTimeoutSeconds: intOr(r.bootTimeoutSeconds, DEFAULT_AUTOSCALE.bootTimeoutSeconds),
  };
}

export function autoscaleErrors(a: AutoscaleSettings): string[] {
  const e: string[] = [];
  if (a.scaleUpRamPct < 50 || a.scaleUpRamPct > 95) e.push('Scale-up RAM threshold must be between 50% and 95%.');
  if (a.scaleDownRamPct < 15 || a.scaleDownRamPct > 85) e.push('Scale-down RAM threshold must be between 15% and 85%.');
  if (a.scaleDownRamPct > a.scaleUpRamPct - 10) e.push('Keep scale-down at least 10% below scale-up so nodes do not flap on and off.');
  if (a.minFreeLabSlots < 0 || a.minFreeLabSlots > 20) e.push('Minimum free lab slots must be between 0 and 20.');
  if (a.minOnlineNodes < 1 || a.minOnlineNodes > 50) e.push('Minimum online nodes must be at least 1.');
  if (a.reclaimAfterMinutes < 0 || a.reclaimAfterMinutes > 1440) e.push('Idle lab reclaim time must be 0 (off) or 1–1440 minutes.');
  if (a.idleShutdownMinutes < 5 || a.idleShutdownMinutes > 1440) e.push('Idle node shutdown delay must be 5–1440 minutes.');
  if (a.minUptimeMinutes < 5 || a.minUptimeMinutes > 1440) e.push('Minimum node uptime must be 5–1440 minutes.');
  if (a.bootTimeoutSeconds < 60 || a.bootTimeoutSeconds > 1800) e.push('Node boot timeout must be 60–1800 seconds.');
  return e;
}

export const DEFAULT_HOURS_PER_VM = 300; // 300 hours = 1,200 points (1 point = 15 min)

/** What this app does with one linked WhatsApp number. No entry = used for sending only. */
export interface NumberUse {
  off?: boolean; // neither sends nor reads
  deskSince?: number; // epoch ms the enquiry desk was switched on for it; older messages are never read. 0 = not on the desk
  ai?: boolean; // draft replies for its chats
  autoSince?: number; // epoch ms the AI was allowed to send by itself; only newer messages get that. 0 = an admin sends
}

/** Answers to students' questions about the course subject. auto = sent without an admin, on numbers that allow that. */
export interface StudyHelp {
  mode: 'off' | 'draft' | 'auto';
  rules: string; // the courses it may help with, and how
}

/** Per-event delivery channel overrides stored in app_settings.value.notifications. */
export interface NotificationChannelRule {
  inApp: boolean;
  whatsapp: boolean;
}

export type WhatsAppDriverName = 'openwa' | 'cloud_api';

/** Official Meta WhatsApp Business Cloud API credentials (accessTokenEnc encrypted via encryptSecret). */
export interface WhatsAppCloudSettings {
  phoneNumberId: string;
  accessTokenEnc: string; // encryptSecret(); never sent to a browser
  businessAccountId: string;
}

export const EMPTY_WHATSAPP_CLOUD: WhatsAppCloudSettings = {
  phoneNumberId: '',
  accessTokenEnc: '',
  businessAccountId: '',
};

export type BillingTaxMode = 'intra' | 'inter';

/** Institute billing, GST, online gateway (Razorpay + static UPI QR) and 9 PM owner digest settings. */
export interface BillingSettings {
  invoicePrefix: string; // e.g. 'SKY' -> SKY/26-27/0001
  gstEnabled: boolean;
  gstin: string; // 15-char Indian GSTIN when registered
  sacCode: string; // default '999293' (Commercial training & coaching services)
  gstRate: number; // default 18 (%)
  taxMode: BillingTaxMode; // 'intra' = CGST+SGST, 'inter' = IGST
  gstInclusive: boolean; // default true
  upiVpa: string; // e.g. 'skynet@upi'
  upiPayeeName: string; // e.g. 'Skynet Linux Training Institute'
  razorpayKeyId: string;
  razorpayKeySecretEnc: string; // encryptSecret(); never sent to browser
  razorpayWebhookSecretEnc: string; // encryptSecret(); never sent to browser
  ownerDigestEnabled: boolean;
  ownerDigestHourIst: number; // 0..23 IST, default 21 (9 PM)
}

export const DEFAULT_BILLING: BillingSettings = {
  invoicePrefix: 'SKY',
  gstEnabled: false,
  gstin: '',
  sacCode: '999293',
  gstRate: 18,
  taxMode: 'intra',
  gstInclusive: true,
  upiVpa: '',
  upiPayeeName: '',
  razorpayKeyId: '',
  razorpayKeySecretEnc: '',
  razorpayWebhookSecretEnc: '',
  ownerDigestEnabled: false,
  ownerDigestHourIst: 21,
};

export function normalizeBilling(raw: Partial<BillingSettings> | undefined | null): BillingSettings {
  const r = raw ?? {};
  const rate = Number(r.gstRate);
  const hour = intOr(r.ownerDigestHourIst, DEFAULT_BILLING.ownerDigestHourIst);
  return {
    invoicePrefix:
      typeof r.invoicePrefix === 'string' && r.invoicePrefix.trim()
        ? r.invoicePrefix.trim().toUpperCase().slice(0, 12)
        : DEFAULT_BILLING.invoicePrefix,
    gstEnabled: Boolean(r.gstEnabled ?? DEFAULT_BILLING.gstEnabled),
    gstin: typeof r.gstin === 'string' ? r.gstin.trim().toUpperCase().slice(0, 15) : '',
    sacCode:
      typeof r.sacCode === 'string' && r.sacCode.trim()
        ? r.sacCode.trim().slice(0, 8)
        : DEFAULT_BILLING.sacCode,
    gstRate: Number.isFinite(rate) && rate >= 0 && rate <= 50 ? rate : DEFAULT_BILLING.gstRate,
    taxMode: r.taxMode === 'inter' ? 'inter' : 'intra',
    gstInclusive: r.gstInclusive !== undefined ? Boolean(r.gstInclusive) : DEFAULT_BILLING.gstInclusive,
    upiVpa: typeof r.upiVpa === 'string' ? r.upiVpa.trim().slice(0, 120) : '',
    upiPayeeName: typeof r.upiPayeeName === 'string' ? r.upiPayeeName.trim().slice(0, 120) : '',
    razorpayKeyId: typeof r.razorpayKeyId === 'string' ? r.razorpayKeyId.trim().slice(0, 80) : '',
    razorpayKeySecretEnc: typeof r.razorpayKeySecretEnc === 'string' ? r.razorpayKeySecretEnc : '',
    razorpayWebhookSecretEnc: typeof r.razorpayWebhookSecretEnc === 'string' ? r.razorpayWebhookSecretEnc : '',
    ownerDigestEnabled: Boolean(r.ownerDigestEnabled ?? DEFAULT_BILLING.ownerDigestEnabled),
    ownerDigestHourIst: hour >= 0 && hour <= 23 ? hour : DEFAULT_BILLING.ownerDigestHourIst,
  };
}

/** Optional eligibility gates checked before issuing a course certificate (with audited owner override). */
export interface CertificateGates {
  requireFeesCleared: boolean;
  minAttendancePct: number; // 0..100 (0 = disabled)
  minExamScorePct: number; // 0..100 (0 = disabled)
}

export const DEFAULT_CERTIFICATE_GATES: CertificateGates = {
  requireFeesCleared: false,
  minAttendancePct: 0,
  minExamScorePct: 0,
};

export function normalizeCertificateGates(raw: Partial<CertificateGates> | undefined | null): CertificateGates {
  const r = raw ?? {};
  const att = intOr(r.minAttendancePct, DEFAULT_CERTIFICATE_GATES.minAttendancePct);
  const exam = intOr(r.minExamScorePct, DEFAULT_CERTIFICATE_GATES.minExamScorePct);
  return {
    requireFeesCleared: Boolean(r.requireFeesCleared ?? DEFAULT_CERTIFICATE_GATES.requireFeesCleared),
    minAttendancePct: att >= 0 && att <= 100 ? att : DEFAULT_CERTIFICATE_GATES.minAttendancePct,
    minExamScorePct: exam >= 0 && exam <= 100 ? exam : DEFAULT_CERTIFICATE_GATES.minExamScorePct,
  };
}

/** Phase 5 Admissions & Growth settings: referral rewards and automated Google review requests. */
export interface GrowthSettings {
  googleReviewUrl: string;
  googleReviewAutoSend: boolean;
  defaultReferralRewardInr: number;
}

export const DEFAULT_GROWTH: GrowthSettings = {
  googleReviewUrl: '',
  googleReviewAutoSend: false,
  defaultReferralRewardInr: 1000,
};

export function normalizeGrowth(raw: Partial<GrowthSettings> | undefined | null): GrowthSettings {
  const r = raw ?? {};
  const reward = intOr(r.defaultReferralRewardInr, DEFAULT_GROWTH.defaultReferralRewardInr);
  return {
    googleReviewUrl: typeof r.googleReviewUrl === 'string' ? r.googleReviewUrl.trim().slice(0, 400) : '',
    googleReviewAutoSend: Boolean(r.googleReviewAutoSend ?? DEFAULT_GROWTH.googleReviewAutoSend),
    defaultReferralRewardInr: reward >= 0 && reward <= 1_000_000 ? reward : DEFAULT_GROWTH.defaultReferralRewardInr,
  };
}

export interface Settings {
  host: string; // empty until first-run setup (or PROXMOX_HOST) sets it
  port: number;
  apiToken: string; // user@realm!tokenid=secret — primary node fallback / auto-stop
  labSnapshot: string;
  defaultHoursPerVm: number;
  autoscale: AutoscaleSettings;
  owners: string[]; // who may see courses and fees; empty until somebody claims it
  feeReminder: string; // the owner's wording from last time; empty = the standard text
  openwaUrl: string; // empty = WhatsApp off
  openwaKeyEnc: string; // encryptSecret(); never sent to a browser
  waNumbers: Record<string, NumberUse>; // by OpenWA session id
  deskFacts: string; // what the AI may tell people about the classes
  study: StudyHelp;
  aiProvider: ProviderId; // the one in use
  ai: Partial<Record<ProviderId, { keyEnc: string; model: string; url: string; models?: ModelByType }>>; // keyEnc: encryptSecret()
  institute: Institute; // shown on the public course page and on certificates
  classAlerts: ClassAlerts; // automatic WhatsApp class reminders and absence check-ins
  notifications: Record<string, Partial<NotificationChannelRule>>; // per-event channel overrides
  whatsappDriver: WhatsAppDriverName; // outgoing WhatsApp transport ('openwa' default, or 'cloud_api')
  whatsappCloud: WhatsAppCloudSettings; // Meta Graph API v20.0 credentials
  billing: BillingSettings; // FY invoices, GST, Razorpay, static UPI QR & 9 PM owner digest
  certificateGates: CertificateGates; // certificate eligibility thresholds
  growth: GrowthSettings; // referrals & Google review automation
}

/** Automatic WhatsApp alerts for scheduled classes and absences, sent through the existing outbox. */
export interface ClassAlerts {
  enabled: boolean;
  numberId: string; // OpenWA session id to send from
  remindMinutesBefore: number; // 0 = off, else 15..1440
  absenceAlert: boolean; // send a check-in when an instructor marks a student absent
}
export const DEFAULT_CLASS_ALERTS: ClassAlerts = {
  enabled: false,
  numberId: '',
  remindMinutesBefore: 60,
  absenceAlert: true,
};

/** The school's own details. Empty fields are simply left out where they would show. */
export interface Institute {
  name: string;
  tagline: string;
  phone: string;
  email?: string;
  address: string;
  signatory: string; // who signs certificates, e.g. "Kishor Ahire, Director"
  showLiveStats?: boolean; // publish aggregate verified certs / Red Hat pass rate / placements on the public site
  enquiryNumberId: string; // linked WhatsApp number that answers new enquiries; '' = none sent
  enquiryReply: string; // sent to the visitor; '' = no reply, staff alerts only
  staffPhones: string[]; // digits with country code, told about every new enquiry
}
export const DEFAULT_ENQUIRY_REPLY = 'Hi {name}, thanks for asking about {course} at {institute}. We’ll call you soon. Reply here for quick answers.';
export const EMPTY_INSTITUTE: Institute = {
  name: '',
  tagline: '',
  phone: '',
  email: '',
  address: '',
  signatory: '',
  showLiveStats: true,
  enquiryNumberId: '',
  enquiryReply: DEFAULT_ENQUIRY_REPLY,
  staffPhones: [],
};

/** What visitors and students may see: never the staff numbers or WhatsApp set-up. */
export const publicInstitute = ({ name, tagline, phone, email, address, signatory, showLiveStats }: Institute) => ({
  name,
  tagline,
  phone,
  email: email ?? '',
  address,
  signatory,
  showLiveStats: showLiveStats !== false,
});

// Env values are only the starting point; once an admin saves, the database row wins.
let current: Settings = {
  host: config.proxmox.host,
  port: config.proxmox.port,
  apiToken: config.proxmox.apiToken,
  labSnapshot: config.labSnapshot,
  defaultHoursPerVm: DEFAULT_HOURS_PER_VM,
  autoscale: { ...DEFAULT_AUTOSCALE },
  owners: [],
  feeReminder: '',
  openwaUrl: config.openwa.url,
  openwaKeyEnc: encryptSecret(config.openwa.apiKey),
  waNumbers: {},
  deskFacts: '',
  study: { mode: 'off', rules: '' },
  aiProvider: 'anthropic',
  ai: {},
  institute: { ...EMPTY_INSTITUTE },
  classAlerts: { ...DEFAULT_CLASS_ALERTS },
  notifications: {},
  whatsappDriver: 'openwa',
  whatsappCloud: { ...EMPTY_WHATSAPP_CLOUD },
  billing: { ...DEFAULT_BILLING },
  certificateGates: { ...DEFAULT_CERTIFICATE_GATES },
  growth: { ...DEFAULT_GROWTH },
};

export const settings = (): Settings => current;

/** Owners are the only ones who see courses, fees and fee reminders. */
export const isOwner = (userid: string): boolean => current.owners.includes(userid);

/** Keep in-memory primary host/port/token aligned when the primary node changes in proxmox_nodes. */
export function setInMemoryPrimary(patch: Partial<Pick<Settings, 'host' | 'port' | 'apiToken'>>): void {
  current = { ...current, ...patch };
}

export async function loadSettings(): Promise<void> {
  const r = await query('SELECT value FROM app_settings WHERE id = 1');
  if (r.rows[0]) {
    // The desk's first version had one number and one Anthropic key.
    const { deskNumberId, deskSince, aiKeyEnc, ...val } = r.rows[0].value ?? {};
    if (deskNumberId && !val.waNumbers) val.waNumbers = { [deskNumberId]: { deskSince, ai: true } };
    if (aiKeyEnc && !val.ai) val.ai = { anthropic: { keyEnc: aiKeyEnc, model: 'claude-opus-5-6', url: '' } };
    const hours = intOr(val.defaultHoursPerVm, DEFAULT_HOURS_PER_VM);
    current = {
      ...current,
      ...val,
      defaultHoursPerVm: hours >= 1 && hours <= 10_000 ? hours : DEFAULT_HOURS_PER_VM,
      autoscale: normalizeAutoscale(val.autoscale),
      institute: { ...EMPTY_INSTITUTE, ...val.institute },
      classAlerts: { ...DEFAULT_CLASS_ALERTS, ...val.classAlerts },
      notifications: val.notifications && typeof val.notifications === 'object' && !Array.isArray(val.notifications) ? val.notifications : {},
      whatsappDriver: val.whatsappDriver === 'cloud_api' ? 'cloud_api' : 'openwa',
      whatsappCloud: { ...EMPTY_WHATSAPP_CLOUD, ...val.whatsappCloud },
      billing: normalizeBilling(val.billing),
      certificateGates: normalizeCertificateGates(val.certificateGates),
      growth: normalizeGrowth(val.growth),
    };
  }
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const hours = patch.defaultHoursPerVm !== undefined ? intOr(patch.defaultHoursPerVm, current.defaultHoursPerVm) : current.defaultHoursPerVm;
  const next: Settings = {
    ...current,
    ...patch,
    defaultHoursPerVm: hours >= 1 && hours <= 10_000 ? hours : current.defaultHoursPerVm,
    autoscale: patch.autoscale ? normalizeAutoscale(patch.autoscale) : current.autoscale,
    billing: patch.billing ? normalizeBilling({ ...current.billing, ...patch.billing }) : current.billing,
    certificateGates: patch.certificateGates
      ? normalizeCertificateGates({ ...current.certificateGates, ...patch.certificateGates })
      : current.certificateGates,
    growth: patch.growth
      ? normalizeGrowth({ ...current.growth, ...patch.growth })
      : current.growth,
  };
  await query(
    `INSERT INTO app_settings (id, value) VALUES (1, $1)
     ON CONFLICT (id) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [next],
  );
  current = next;
  return current;
}
