import { randomInt } from 'node:crypto';
import { getClient, query } from '../database/index.js';
import { logger } from '../utils/logger.js';
import { isDay, standing, today, type EnrolmentStatus, type Instalment } from './fees.js';
import {
  computeReadiness,
  getStudentReadinessAndStreak,
  listStudentLessons,
  type ReadinessSummary,
} from './learning.js';
import { notify, type NotifyDeps, type NotifyResult } from './notify.js';
import { settings, type GrowthSettings } from './settings.js';
import { USERID_RE } from './students.js';
import {
  MAX_TEXT,
  createBroadcast,
  normalizePhone,
  personalise,
  readySender,
  type Recipient,
} from './whatsapp.js';
import type { WaNumber } from './openwa.js';

/**
 * Phase 5 Growth, Career Readiness & DPDP Compliance:
 *   1. Student/alumni referral codes (`SKY-XXXX`), enquiry->admit auto-linking, and scholarship reward credits
 *   2. Google review automation (deduped once per student on certificate or Red Hat pass, plus manual trigger)
 *   3. Segmented WhatsApp campaigns (`SEGMENT_IDS`, strictly respecting `opted_out`)
 *   4. Corporate training proposals (`SKY-Q-YYYY-NNN` gap-safe quote numbers)
 *   5. Curated interview question bank (`INTERVIEW_TRACKS`), `FOR UPDATE` mock interview slots, badges & opt-in leaderboard
 *   6. DPDP Act 2023 personal data export & erasure/anonymisation (preserving 8-year statutory tax records)
 */

const trimText = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => list.includes(v as T);
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
const HTTPS_LINK_RE = /^https:\/\/[^\s]{4,392}$/;
const MEETING_LINK_RE = /^https?:\/\/[^\s]{4,300}$/;
const MAX_MONEY = 100_000_000;

function toWhatsappDigits(raw: unknown): string | null {
  const digits = String(raw ?? '').replace(/[\s().-]/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) return `91${digits}`;
  const normalized = normalizePhone(raw);
  return normalized && /^[1-9]\d{7,14}$/.test(normalized) ? normalized : null;
}

/* ── 1. Growth Settings & Google Review Automation ────────────────────── */

export function readGrowthSettings(raw: unknown): GrowthSettings | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'Send growth settings as an object.' };
  }
  const r = raw as Record<string, unknown>;
  const cur = settings().growth;

  const googleReviewUrl =
    r.googleReviewUrl !== undefined ? trimText(r.googleReviewUrl, 400) : cur.googleReviewUrl;
  if (googleReviewUrl && !HTTPS_LINK_RE.test(googleReviewUrl)) {
    return { error: 'Enter a valid https:// Google review link, or leave it empty.' };
  }

  const googleReviewAutoSend =
    r.googleReviewAutoSend !== undefined ? Boolean(r.googleReviewAutoSend) : cur.googleReviewAutoSend;

  if (googleReviewAutoSend && !googleReviewUrl) {
    return { error: 'Enter your Google review link before turning on automatic review requests.' };
  }

  const rawReward =
    r.defaultReferralRewardInr !== undefined ? Number(r.defaultReferralRewardInr) : cur.defaultReferralRewardInr;
  if (!Number.isInteger(rawReward) || rawReward < 0 || rawReward > 100_000) {
    return { error: 'Default referral reward must be a whole number of rupees between ₹0 and ₹1,00,000.' };
  }

  return {
    googleReviewUrl,
    googleReviewAutoSend,
    defaultReferralRewardInr: rawReward,
  };
}

export interface ReviewRequestOutcome {
  sent: boolean;
  deduped: boolean;
  skipped?: 'disabled' | 'no_url' | 'invalid_user';
  notifyResult?: NotifyResult;
}

/**
 * Send a warm congratulations + Google review link once per student (`dedupeKey: review.request:${userid}`).
 * Automatic triggers pass `force: false` (default) so `googleReviewAutoSend` controls whether anything fires;
 * the 1-click admin trigger passes `force: true` and only requires `googleReviewUrl`.
 */
export async function queueGoogleReviewRequest(
  userid: string,
  studentName: string,
  milestone: string,
  opts?: { force?: boolean; actor?: string; deps?: NotifyDeps },
): Promise<ReviewRequestOutcome> {
  if (!USERID_RE.test(userid)) {
    return { sent: false, deduped: false, skipped: 'invalid_user' };
  }
  const { growth, institute } = settings();
  if (!growth.googleReviewUrl) {
    return { sent: false, deduped: false, skipped: 'no_url' };
  }
  if (!opts?.force && !growth.googleReviewAutoSend) {
    return { sent: false, deduped: false, skipped: 'disabled' };
  }

  const cleanName = trimText(studentName, 100) || userid.replace(/@pve$/, '');
  const first = cleanName.split(/\s+/)[0] || cleanName;
  const school = trimText(institute.name, 100) || 'Skynet Linux Training Institute';
  const achievement = trimText(milestone, 140) || 'completing your course';

  const title = `Congratulations on ${achievement}!`;
  const body = `Congratulations ${first} on ${achievement} at ${school}! If our hands-on labs and training helped your journey, a quick Google review means a lot to future learners: ${growth.googleReviewUrl}`;

  const res = await notify(
    {
      event: 'review.request',
      userid,
      name: cleanName,
      senderNumberId: institute.enquiryNumberId || undefined,
      title,
      body,
      whatsappBody: `Hi ${first}, huge congratulations from all of us at ${school} on ${achievement}! 🎉\n\nIf you enjoyed the hands-on labs and classes, could you spare 30 seconds to share an honest Google review? It helps other engineers find us:\n${growth.googleReviewUrl}\n\nThank you and keep building!`,
      link: '/course',
      dedupeKey: `review.request:${userid}`,
      actor: opts?.actor ?? 'Exam Lab (growth)',
    },
    opts?.deps,
  );

  return {
    sent: res.inApp || res.whatsapp,
    deduped: res.deduped,
    notifyResult: res,
  };
}

export async function sendManualReviewRequests(
  rawUserids: unknown,
  actor: string,
  deps?: NotifyDeps,
): Promise<{ sent: number; deduped: number; total: number } | { error: string; status?: number }> {
  if (!settings().growth.googleReviewUrl) {
    return { error: 'Save your Google review link under Growth settings first.', status: 400 };
  }
  if (!Array.isArray(rawUserids) || rawUserids.length === 0 || rawUserids.length > 200) {
    return { error: 'Pick between 1 and 200 students to request a review from.', status: 400 };
  }
  const unique = [...new Set(rawUserids.map((u) => String(u ?? '').trim()))];
  if (!unique.every((u) => USERID_RE.test(u))) {
    return { error: 'One or more student IDs are invalid.', status: 400 };
  }

  const peopleRows = (
    await query('SELECT userid, username, firstname, lastname FROM people WHERE userid = ANY($1::text[])', [unique])
  ).rows;
  const nameById = new Map<string, string>(
    peopleRows.map((p) => [
      String(p.userid),
      `${String(p.firstname ?? '')} ${String(p.lastname ?? '')}`.trim() || String(p.username),
    ]),
  );

  let sent = 0;
  let deduped = 0;
  for (const userid of unique) {
    const name = nameById.get(userid) ?? userid.replace(/@pve$/, '');
    const out = await queueGoogleReviewRequest(userid, name, 'your certification milestone', {
      force: true,
      actor,
      deps,
    });
    if (out.deduped) deduped++;
    else if (out.sent) sent++;
  }
  return { sent, deduped, total: unique.length };
}

/* ── 2. Referral Programme (`SKY-XXXX`) ───────────────────────────────── */

const REFERRAL_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const REFERRAL_CODE_RE = /^SKY-[A-HJ-NP-Z2-9]{4,8}$/;
export const REFERRAL_STATUSES = ['lead', 'admitted', 'rewarded', 'cancelled'] as const;
export type ReferralStatus = (typeof REFERRAL_STATUSES)[number];

export function generateReferralCode(): string {
  const suffix = Array.from({ length: 4 }, () => REFERRAL_ALPHABET[randomInt(REFERRAL_ALPHABET.length)]).join('');
  return `SKY-${suffix}`;
}

/**
 * Ensure `people.referral_code` is populated for `userid` with a collision-safe code like `SKY-A7K9`.
 * Creates a minimal `people` row first if a valid Proxmox student hasn't synced to `people` yet.
 */
export async function ensureReferralCode(userid: string): Promise<string | null> {
  if (!USERID_RE.test(userid)) return null;
  const existing = (await query('SELECT referral_code FROM people WHERE userid = $1', [userid])).rows[0];
  if (existing?.referral_code) return String(existing.referral_code);

  if (!existing) {
    const username = userid.replace(/@pve$/, '');
    await query(
      `INSERT INTO people (userid, username) VALUES ($1, $2) ON CONFLICT (userid) DO NOTHING`,
      [userid, username],
    );
  }

  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = generateReferralCode();
    try {
      const upd = await query(
        `UPDATE people
         SET referral_code = COALESCE(referral_code, $2), updated_at = NOW()
         WHERE userid = $1
         RETURNING referral_code`,
        [userid, candidate],
      );
      if (upd.rows[0]?.referral_code) return String(upd.rows[0].referral_code);
    } catch (e) {
      if ((e as { code?: string }).code !== '23505' || attempt === 7) throw e;
    }
  }
  const reload = (await query('SELECT referral_code FROM people WHERE userid = $1', [userid])).rows[0];
  return reload?.referral_code ? String(reload.referral_code) : null;
}

/** Called from `addEnquiry`: when `referrerCode` matches `people.referral_code`, upserts a `'lead'` referral row. */
export async function linkReferralOnEnquiry(
  enquiryId: number,
  referrerCode: string | null | undefined,
  referredName: string,
): Promise<boolean> {
  const code = trimText(referrerCode, 32).toUpperCase();
  if (!code || !enquiryId) return false;

  const referrer = (
    await query('SELECT userid FROM people WHERE UPPER(referral_code) = $1 AND enabled = TRUE LIMIT 1', [code])
  ).rows[0];
  if (!referrer?.userid) return false;

  const defaultReward = settings().growth.defaultReferralRewardInr;
  await query(
    `INSERT INTO referrals (referrer_userid, enquiry_id, referred_name, reward_amount, status)
     VALUES ($1, $2, $3, $4, 'lead')
     ON CONFLICT (enquiry_id) WHERE enquiry_id IS NOT NULL
     DO UPDATE SET
       referred_name = CASE WHEN EXCLUDED.referred_name <> '' THEN EXCLUDED.referred_name ELSE referrals.referred_name END`,
    [String(referrer.userid), enquiryId, trimText(referredName, 120), defaultReward],
  );
  return true;
}

/**
 * Called from `admitLead`: upgrades an existing `referrals` row for `enquiryId` (or creates one if `referrerCode`
 * was attached later) to `status = 'admitted'` and records `referred_userid`. Refuses self-referrals.
 */
export async function linkReferralOnAdmit(opts: {
  enquiryId: number;
  referredUserid: string;
  referredName: string;
  referrerCode?: string | null;
}): Promise<boolean> {
  const defaultReward = settings().growth.defaultReferralRewardInr;
  const cleanName = trimText(opts.referredName, 120);

  const existing = (
    await query('SELECT id, referrer_userid, status FROM referrals WHERE enquiry_id = $1', [opts.enquiryId])
  ).rows[0];

  if (existing) {
    if (String(existing.referrer_userid) === opts.referredUserid) {
      await query(`UPDATE referrals SET status = 'cancelled', reward_note = 'Self-referral' WHERE id = $1`, [
        existing.id,
      ]);
      return false;
    }
    await query(
      `UPDATE referrals
       SET referred_userid = $2,
           referred_name = CASE WHEN $3 <> '' THEN $3 ELSE referred_name END,
           reward_amount = CASE WHEN reward_amount = 0 THEN $4 ELSE reward_amount END,
           status = CASE WHEN status = 'lead' THEN 'admitted' ELSE status END
       WHERE id = $1`,
      [existing.id, opts.referredUserid, cleanName, defaultReward],
    );
    return true;
  }

  const code = trimText(opts.referrerCode, 32).toUpperCase();
  if (!code) return false;

  const referrer = (
    await query('SELECT userid FROM people WHERE UPPER(referral_code) = $1 LIMIT 1', [code])
  ).rows[0];
  if (!referrer?.userid || String(referrer.userid) === opts.referredUserid) return false;

  await query(
    `INSERT INTO referrals (referrer_userid, enquiry_id, referred_userid, referred_name, reward_amount, status)
     VALUES ($1, $2, $3, $4, $5, 'admitted')
     ON CONFLICT (enquiry_id) WHERE enquiry_id IS NOT NULL
     DO UPDATE SET
       referred_userid = EXCLUDED.referred_userid,
       referred_name = CASE WHEN EXCLUDED.referred_name <> '' THEN EXCLUDED.referred_name ELSE referrals.referred_name END,
       status = CASE WHEN referrals.status = 'lead' THEN 'admitted' ELSE referrals.status END`,
    [String(referrer.userid), opts.enquiryId, opts.referredUserid, cleanName, defaultReward],
  );
  return true;
}

export async function listStudentReferrals(userid: string) {
  const code = await ensureReferralCode(userid);
  const items = code
    ? (
        await query(
          `SELECT id, referred_name, status, reward_amount, reward_note, created_at, rewarded_at
           FROM referrals
           WHERE referrer_userid = $1
           ORDER BY created_at DESC, id DESC
           LIMIT 200`,
          [userid],
        )
      ).rows
    : [];
  return {
    code,
    defaultRewardInr: settings().growth.defaultReferralRewardInr,
    items,
  };
}

export async function listAdminReferrals() {
  const [rowsRes, enrolRes] = await Promise.all([
    query(
      `SELECT r.id, r.referrer_userid,
              COALESCE(NULLIF(TRIM(p.firstname || ' ' || p.lastname), ''), p.username, r.referrer_userid) AS referrer_name,
              COALESCE(p.cohort, '') AS referrer_cohort,
              p.referral_code,
              r.enquiry_id,
              e.status AS enquiry_status,
              e.course AS enquiry_course,
              r.referred_userid,
              r.referred_name,
              r.reward_amount,
              r.status,
              r.reward_note,
              r.created_at,
              r.rewarded_at
       FROM referrals r
       LEFT JOIN people p ON p.userid = r.referrer_userid
       LEFT JOIN enquiries e ON e.id = r.enquiry_id
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT 500`,
    ),
    query(
      `SELECT e.id, e.userid, c.name AS course, e.fee,
              COALESCE((SELECT SUM(amount) FROM payments pm WHERE pm.enrolment_id = e.id AND pm.voided_at IS NULL), 0)::int AS paid,
              COALESCE((SELECT SUM(amount) FROM fee_adjustments fa WHERE fa.enrolment_id = e.id AND fa.kind IN ('write_off', 'scholarship')), 0)::int AS write_offs
       FROM enrolments e
       JOIN courses c ON c.id = e.course_id
       WHERE e.status = 'active'
       ORDER BY e.id DESC`,
    ),
  ]);

  const enrolByUser = new Map<string, { id: number; course: string; unpaidBalance: number }[]>();
  for (const e of enrolRes.rows) {
    const unpaid = Math.max(0, Number(e.fee) - Number(e.paid) - Number(e.write_offs));
    const list = enrolByUser.get(String(e.userid)) ?? [];
    list.push({ id: Number(e.id), course: String(e.course), unpaidBalance: unpaid });
    enrolByUser.set(String(e.userid), list);
  }

  return rowsRes.rows.map((r) => ({
    ...r,
    referrerActiveEnrolments: enrolByUser.get(String(r.referrer_userid)) ?? [],
  }));
}

export interface ReferralRewardInput {
  status: 'rewarded' | 'cancelled';
  rewardAmount: number;
  rewardNote: string;
  applyToEnrolmentId: number | null;
}

export function readReferralRewardInput(raw: unknown): ReferralRewardInput | { error: string } {
  const r = asRecord(raw);
  const status = r.status === 'cancelled' ? 'cancelled' : 'rewarded';

  const fallbackReward = settings().growth.defaultReferralRewardInr;
  const rewardAmount =
    r.rewardAmount !== undefined && r.rewardAmount !== null && r.rewardAmount !== ''
      ? Number(r.rewardAmount)
      : status === 'cancelled'
        ? 0
        : fallbackReward;

  if (!Number.isInteger(rewardAmount) || rewardAmount < 0 || rewardAmount > 1_000_000) {
    return { error: 'Reward amount must be a whole number of rupees between ₹0 and ₹10,00,000.' };
  }
  if (status === 'rewarded' && rewardAmount === 0) {
    return { error: 'Enter a reward amount above ₹0, or cancel the referral instead.' };
  }

  let applyToEnrolmentId: number | null = null;
  const rawEnrol = r.applyToEnrolmentId ?? r.apply_to_enrolment_id ?? null;
  if (rawEnrol !== null && rawEnrol !== '') {
    const eid = Number(rawEnrol);
    if (!Number.isInteger(eid) || eid < 1) {
      return { error: 'Pick a valid active enrolment to credit, or leave it empty for a cash/UPI payout.' };
    }
    if (status === 'cancelled') {
      return { error: 'A cancelled referral cannot credit an enrolment.' };
    }
    applyToEnrolmentId = eid;
  }

  return {
    status,
    rewardAmount,
    rewardNote: trimText(r.rewardNote ?? r.reward_note, 300),
    applyToEnrolmentId,
  };
}

export async function rewardReferral(
  referralId: number,
  input: ReferralRewardInput,
  actor: string,
  nowDay = today(),
  notifyDeps?: NotifyDeps,
): Promise<
  | {
      id: number;
      referrerUserid: string;
      status: 'rewarded' | 'cancelled';
      rewardAmount: number;
      adjustmentId: number | null;
    }
  | { error: string; status?: number }
> {
  const client = await getClient();
  let referrerUserid = '';
  let referredName = '';
  let adjustmentId: number | null = null;

  try {
    await client.query('BEGIN');
    const ref = (
      await client.query(
        'SELECT id, referrer_userid, referred_userid, referred_name, status FROM referrals WHERE id = $1 FOR UPDATE',
        [referralId],
      )
    ).rows[0];
    if (!ref) {
      await client.query('ROLLBACK');
      return { error: 'That referral wasn’t found.', status: 404 };
    }
    if (ref.status === 'rewarded' && input.status === 'rewarded') {
      await client.query('ROLLBACK');
      return { error: 'This referral has already been rewarded.', status: 409 };
    }

    referrerUserid = String(ref.referrer_userid);
    referredName = String(ref.referred_name || ref.referred_userid || 'a referred student');

    if (input.status === 'rewarded' && input.applyToEnrolmentId !== null) {
      const enrolRow = (
        await client.query(
          'SELECT id, userid, fee, status FROM enrolments WHERE id = $1 FOR UPDATE',
          [input.applyToEnrolmentId],
        )
      ).rows[0];
      if (!enrolRow || String(enrolRow.userid) !== referrerUserid) {
        await client.query('ROLLBACK');
        return { error: 'That enrolment does not belong to the referring student.', status: 400 };
      }
      if (enrolRow.status !== 'active') {
        await client.query('ROLLBACK');
        return { error: 'Fee credits can only be applied to an active enrolment.', status: 409 };
      }
      const paid = Number(
        (
          await client.query(
            'SELECT COALESCE(SUM(amount), 0)::int AS paid FROM payments WHERE enrolment_id = $1 AND voided_at IS NULL',
            [input.applyToEnrolmentId],
          )
        ).rows[0].paid,
      );
      const prevAdj = Number(
        (
          await client.query(
            `SELECT COALESCE(SUM(amount), 0)::int AS w
             FROM fee_adjustments
             WHERE enrolment_id = $1 AND kind IN ('write_off', 'scholarship')`,
            [input.applyToEnrolmentId],
          )
        ).rows[0].w,
      );
      const unpaid = Math.max(0, Number(enrolRow.fee) - paid - prevAdj);
      if (input.rewardAmount > unpaid) {
        await client.query('ROLLBACK');
        return {
          error: `Only ₹${unpaid.toLocaleString('en-IN')} is unpaid on that enrolment; reduce the fee credit or pay out directly.`,
          status: 409,
        };
      }

      const reason =
        input.rewardNote || `Referral scholarship credit (${referredName})`;
      const insAdj = await client.query(
        `INSERT INTO fee_adjustments (enrolment_id, kind, amount, reason, adjusted_on, created_by)
         VALUES ($1, 'scholarship', $2, $3, $4, $5)
         RETURNING id`,
        [input.applyToEnrolmentId, input.rewardAmount, reason, nowDay, actor],
      );
      adjustmentId = Number(insAdj.rows[0].id);
    }

    await client.query(
      `UPDATE referrals
       SET status = $2,
           reward_amount = $3,
           reward_note = $4,
           rewarded_at = CASE WHEN $2 = 'rewarded' THEN NOW() ELSE rewarded_at END
       WHERE id = $1`,
      [referralId, input.status, input.rewardAmount, input.rewardNote],
    );

    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  if (input.status === 'rewarded' && USERID_RE.test(referrerUserid)) {
    const how =
      adjustmentId !== null
        ? 'credited directly towards your course fee balance'
        : input.rewardNote
          ? `approved (${input.rewardNote})`
          : 'approved for payout';
    await notify(
      {
        event: 'referral.reward',
        userid: referrerUserid,
        title: `Referral reward: ₹${input.rewardAmount.toLocaleString('en-IN')}`,
        body: `Thank you for referring ${referredName}! Your ₹${input.rewardAmount.toLocaleString('en-IN')} referral reward has been ${how}.`,
        link: '/course',
        dedupeKey: `referral.reward:${referralId}`,
        actor,
      },
      notifyDeps,
    ).catch((e) => logger.warn(`Referral reward notification failed: ${(e as Error).message}`));
  }

  return {
    id: referralId,
    referrerUserid,
    status: input.status,
    rewardAmount: input.rewardAmount,
    adjustmentId,
  };
}

/* ── 3. Segmented WhatsApp Campaigns ──────────────────────────────────── */

export const SEGMENT_IDS = [
  'graduates_next_course',
  'warm_leads',
  'alumni_all',
  'active_students',
  'overdue_fees',
] as const;

export type CampaignSegmentId = (typeof SEGMENT_IDS)[number];

export const isSegmentId = (v: unknown): v is CampaignSegmentId =>
  typeof v === 'string' && oneOf(SEGMENT_IDS, v);

export interface CampaignAudienceMember {
  userid: string;
  name: string;
  phone: string;
  detail: string;
}

/**
 * Resolve all opted-in recipients with valid international WhatsApp numbers for `segment`.
 * Strictly filters out `student_contacts.opted_out = TRUE` (both by `userid` and by normalized `phone`)
 * and deduplicates by phone so one number never receives duplicate campaign messages.
 */
export async function resolveCampaignSegment(
  segment: CampaignSegmentId,
  nowDay = today(),
): Promise<CampaignAudienceMember[]> {
  const contactsRes = await query('SELECT userid, phone, opted_out FROM student_contacts');
  const contactByUser = new Map<string, { phone: string | null; optedOut: boolean }>();
  const optedOutPhones = new Set<string>();

  for (const r of contactsRes.rows) {
    const uid = String(r.userid);
    const optedOut = Boolean(r.opted_out);
    const phone = r.phone ? toWhatsappDigits(r.phone) : null;
    contactByUser.set(uid, { phone, optedOut });
    if (optedOut && phone) optedOutPhones.add(phone);
  }

  const seenPhones = new Set<string>();
  const out: CampaignAudienceMember[] = [];

  const pushCandidate = (userid: string, rawName: string, fallbackPhone: string | null, detail: string) => {
    const c = contactByUser.get(userid);
    if (c?.optedOut) return;
    const phone = c?.phone ?? (fallbackPhone ? toWhatsappDigits(fallbackPhone) : null);
    if (!phone || optedOutPhones.has(phone) || seenPhones.has(phone)) return;
    seenPhones.add(phone);
    const cleanName = trimText(rawName, 80) || userid.replace(/@[^@]+$/, '') || 'Student';
    out.push({ userid, name: cleanName, phone, detail: trimText(detail, 160) });
  };

  if (segment === 'warm_leads') {
    const rows = (
      await query(
        `SELECT id, name, phone, course, status
         FROM enquiries
         WHERE archived_at IS NULL
           AND converted_userid IS NULL
           AND status IN ('new', 'contacted', 'demo')
         ORDER BY created_at DESC
         LIMIT 2000`,
      )
    ).rows;
    for (const r of rows) {
      const phone = toWhatsappDigits(r.phone);
      if (!phone || optedOutPhones.has(phone) || seenPhones.has(phone)) continue;
      seenPhones.add(phone);
      const courseLabel = String(r.course ?? '').trim() || 'General enquiry';
      out.push({
        userid: `lead:${r.id}`,
        name: trimText(r.name, 80) || 'Learner',
        phone,
        detail: `${courseLabel} (${String(r.status)})`,
      });
    }
    return out;
  }

  if (segment === 'graduates_next_course') {
    const rows = (
      await query(
        `SELECT c.userid,
                MAX(COALESCE(NULLIF(TRIM(p.firstname || ' ' || p.lastname), ''), c.student)) AS name,
                MAX(p.phone) AS person_phone,
                STRING_AGG(DISTINCT c.course, ', ' ORDER BY c.course) AS courses
         FROM certificates c
         LEFT JOIN people p ON p.userid = c.userid
         WHERE c.revoked_at IS NULL
           AND (p.enabled IS NULL OR p.enabled = TRUE)
           AND NOT EXISTS (
             SELECT 1 FROM enrolments e
             JOIN courses co ON co.id = e.course_id
             WHERE e.userid = c.userid
               AND e.status = 'active'
               AND LOWER(co.name) NOT IN (
                 SELECT LOWER(c2.course) FROM certificates c2
                 WHERE c2.userid = c.userid AND c2.revoked_at IS NULL
               )
           )
         GROUP BY c.userid
         ORDER BY MAX(c.issued_on) DESC`,
      )
    ).rows;
    for (const r of rows) {
      pushCandidate(
        String(r.userid),
        String(r.name ?? ''),
        r.person_phone ? String(r.person_phone) : null,
        `Certified: ${String(r.courses ?? '')}`,
      );
    }
    return out;
  }

  if (segment === 'alumni_all') {
    const nowSec = Math.floor(Date.now() / 1000);
    const rows = (
      await query(
        `SELECT p.userid, p.username, p.firstname, p.lastname, p.phone, p.cohort
         FROM people p
         WHERE p.enabled = TRUE
           AND (
             p.is_alumni = TRUE
             OR (p.expire > 0 AND p.expire <= $1)
             OR EXISTS (SELECT 1 FROM certificates c WHERE c.userid = p.userid AND c.revoked_at IS NULL)
             OR EXISTS (SELECT 1 FROM enrolments e WHERE e.userid = p.userid AND e.status = 'completed')
           )
         ORDER BY p.updated_at DESC`,
        [nowSec],
      )
    ).rows;
    for (const r of rows) {
      const full = `${String(r.firstname ?? '')} ${String(r.lastname ?? '')}`.trim() || String(r.username);
      pushCandidate(
        String(r.userid),
        full,
        r.phone ? String(r.phone) : null,
        r.cohort ? `Alumni (${String(r.cohort)})` : 'Alumni',
      );
    }
    return out;
  }

  if (segment === 'active_students') {
    const nowSec = Math.floor(Date.now() / 1000);
    const rows = (
      await query(
        `SELECT p.userid, p.username, p.firstname, p.lastname, p.phone, p.cohort
         FROM people p
         WHERE p.enabled = TRUE
           AND p.is_alumni = FALSE
           AND (p.expire = 0 OR p.expire > $1)
           AND (
             p.cohort <> ''
             OR EXISTS (SELECT 1 FROM enrolments e WHERE e.userid = p.userid AND e.status = 'active')
           )
         ORDER BY p.cohort ASC, p.username ASC`,
        [nowSec],
      )
    ).rows;
    for (const r of rows) {
      const full = `${String(r.firstname ?? '')} ${String(r.lastname ?? '')}`.trim() || String(r.username);
      pushCandidate(
        String(r.userid),
        full,
        r.phone ? String(r.phone) : null,
        r.cohort ? `Batch ${String(r.cohort)}` : 'Active student',
      );
    }
    return out;
  }

  // segment === 'overdue_fees'
  const [enrolRes, payRes, adjRes] = await Promise.all([
    query(
      `SELECT e.id, e.userid, e.student, e.fee, e.plan, e.status, c.name AS course, p.phone AS person_phone
       FROM enrolments e
       JOIN courses c ON c.id = e.course_id
       LEFT JOIN people p ON p.userid = e.userid
       WHERE e.status = 'active'
       ORDER BY e.id DESC`,
    ),
    query(
      `SELECT enrolment_id, COALESCE(SUM(amount), 0)::int AS paid
       FROM payments
       WHERE voided_at IS NULL
       GROUP BY enrolment_id`,
    ),
    query(
      `SELECT enrolment_id, COALESCE(SUM(amount), 0)::int AS w
       FROM fee_adjustments
       WHERE kind IN ('write_off', 'scholarship')
       GROUP BY enrolment_id`,
    ),
  ]);
  const paidMap = new Map<number, number>(payRes.rows.map((r) => [Number(r.enrolment_id), Number(r.paid)]));
  const adjMap = new Map<number, number>(adjRes.rows.map((r) => [Number(r.enrolment_id), Number(r.w)]));

  for (const e of enrolRes.rows) {
    const st = standing(
      {
        fee: Number(e.fee),
        plan: Array.isArray(e.plan) ? (e.plan as Instalment[]) : [],
        status: e.status as EnrolmentStatus,
      },
      paidMap.get(Number(e.id)) ?? 0,
      nowDay,
      adjMap.get(Number(e.id)) ?? 0,
    );
    if (st.overdue > 0) {
      pushCandidate(
        String(e.userid),
        String(e.student),
        e.person_phone ? String(e.person_phone) : null,
        `${String(e.course)} — ₹${st.overdue.toLocaleString('en-IN')} overdue`,
      );
    }
  }
  return out;
}

export async function previewCampaignSegment(segment: CampaignSegmentId, nowDay = today()) {
  const members = await resolveCampaignSegment(segment, nowDay);
  return {
    segment,
    count: members.length,
    sample: members.slice(0, 15).map(({ name, phone, detail }) => ({ name, phone, detail })),
  };
}

export async function sendSegmentedCampaign(
  raw: unknown,
  actor: string,
  opts?: {
    nowDay?: string;
    resolveSender?: (numberId: unknown) => Promise<WaNumber | { error: string }>;
  },
): Promise<{ id: number; segment: CampaignSegmentId; queued: number; senderName: string } | { error: string; status?: number }> {
  const r = asRecord(raw);
  if (!isSegmentId(r.segment)) {
    return { error: 'Choose a valid campaign audience segment.', status: 400 };
  }
  const template = typeof r.template === 'string' ? r.template.trim() : '';
  if (!template || template.length > MAX_TEXT) {
    return { error: `Write a campaign message of up to ${MAX_TEXT} characters.`, status: 400 };
  }

  const pickSender = opts?.resolveSender ?? readySender;
  const sender = await pickSender(r.numberId);
  if ('error' in sender) {
    return { error: sender.error, status: 409 };
  }

  const members = await resolveCampaignSegment(r.segment, opts?.nowDay ?? today());
  if (!members.length) {
    return {
      error: 'No opted-in recipients with a valid WhatsApp number match this segment right now.',
      status: 400,
    };
  }

  const recipients: Recipient[] = members.map((m) => {
    const firstName = m.name.split(/\s+/)[0] || m.name;
    return {
      userid: m.userid,
      name: m.name,
      phone: m.phone,
      body: personalise(template, firstName).slice(0, 4000),
    };
  });

  const id = await createBroadcast(sender, template, recipients, actor);
  return { id, segment: r.segment, queued: recipients.length, senderName: sender.name };
}

/* ── 4. Corporate Proposals (`SKY-Q-YYYY-NNN`) ────────────────────────── */

export const PROPOSAL_STATUSES = ['draft', 'sent', 'accepted', 'declined'] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

const QUOTE_LOCK_ID = 7_406_650;

export function formatQuoteNo(year: number, seq: number): string {
  const seqStr = seq < 1000 ? String(Math.max(1, Math.trunc(seq))).padStart(3, '0') : String(Math.trunc(seq));
  return `SKY-Q-${year}-${seqStr}`;
}

export interface CorporateProposalInput {
  enquiryId: number | null;
  clientId: number | null;
  company: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  title: string;
  headcount: number;
  amount: number;
  gstRate: number;
  deliverables: string;
  validUntil: string | null;
  status: ProposalStatus;
}

export function readCorporateProposal(raw: unknown): CorporateProposalInput | { error: string } {
  const r = asRecord(raw);
  const company = trimText(r.company, 160);
  if (company.length < 2) return { error: 'Enter the client company’s name.' };

  const title = trimText(r.title, 200);
  if (title.length < 2) {
    return { error: 'Give the proposal a title, for example “RHCSA + Ansible Batch Training (20 Engineers)”.' };
  }

  const contactEmail = trimText(r.contactEmail ?? r.contact_email, 200);
  if (contactEmail && !EMAIL_RE.test(contactEmail)) {
    return { error: 'That contact email address doesn’t look right.' };
  }

  const rawEnq = r.enquiryId ?? r.enquiry_id ?? null;
  let enquiryId: number | null = null;
  if (rawEnq !== null && rawEnq !== '') {
    const n = Number(rawEnq);
    if (!Number.isInteger(n) || n < 1) return { error: 'Invalid linked corporate enquiry ID.' };
    enquiryId = n;
  }

  const rawClient = r.clientId ?? r.client_id ?? null;
  let clientId: number | null = null;
  if (rawClient !== null && rawClient !== '') {
    const n = Number(rawClient);
    if (!Number.isInteger(n) || n < 1) return { error: 'Invalid linked corporate client ID.' };
    clientId = n;
  }

  const headcount = r.headcount === undefined || r.headcount === '' ? 10 : Number(r.headcount);
  if (!Number.isInteger(headcount) || headcount < 1 || headcount > 100_000) {
    return { error: 'Headcount must be a whole number of learners (1 or more).' };
  }

  const amount = r.amount === undefined || r.amount === '' ? 0 : Number(r.amount);
  if (!Number.isInteger(amount) || amount < 0 || amount > MAX_MONEY) {
    return { error: 'Proposal amount must be a whole number of rupees (0 to 10 crore).' };
  }

  const rawGst = r.gstRate ?? r.gst_rate;
  const gstRate = rawGst === undefined || rawGst === '' ? 18 : Number(rawGst);
  if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 50) {
    return { error: 'GST rate must be between 0% and 50%.' };
  }

  const rawValid = r.validUntil ?? r.valid_until ?? null;
  const validUntil = rawValid === null || rawValid === '' ? null : String(rawValid);
  if (validUntil !== null && !isDay(validUntil)) {
    return { error: 'Choose a valid quote expiry date (YYYY-MM-DD), or leave it empty.' };
  }

  const rawStatus = r.status ?? 'draft';
  if (!oneOf(PROPOSAL_STATUSES, rawStatus)) {
    return { error: 'Proposal status must be draft, sent, accepted or declined.' };
  }

  return {
    enquiryId,
    clientId,
    company,
    contactName: trimText(r.contactName ?? r.contact_name, 120),
    contactEmail,
    contactPhone: trimText(r.contactPhone ?? r.contact_phone, 40),
    title,
    headcount,
    amount,
    gstRate: Math.round(gstRate * 100) / 100,
    deliverables: trimText(r.deliverables, 8000),
    validUntil,
    status: rawStatus,
  };
}

function hydrateProposalRow(row: Record<string, unknown>) {
  const amount = Number(row.amount ?? 0);
  const gstRate = Number(row.gst_rate ?? 0);
  const gstAmount = Math.round((amount * gstRate) / 100);
  return {
    ...row,
    amount,
    gst_rate: gstRate,
    headcount: Number(row.headcount ?? 0),
    gst_amount: gstAmount,
    total_with_gst: amount + gstAmount,
  };
}

export async function listCorporateProposals() {
  const rows = (
    await query(
      `SELECT p.id, p.enquiry_id, p.client_id, p.quote_no, p.company,
              p.contact_name, p.contact_email, p.contact_phone,
              p.title, p.headcount, p.amount, p.gst_rate, p.deliverables,
              p.valid_until::text AS valid_until, p.status, p.created_by, p.created_at
       FROM corporate_proposals p
       ORDER BY p.id DESC
       LIMIT 500`,
    )
  ).rows;
  return rows.map((r) => hydrateProposalRow(r as Record<string, unknown>));
}

export async function saveCorporateProposal(
  id: number | null,
  input: CorporateProposalInput,
  actor: string,
  yearOverride?: number,
): Promise<{ id: number; quoteNo: string } | { error: string; status?: number } | null> {
  if (id !== null) {
    try {
      const upd = await query(
        `UPDATE corporate_proposals
         SET enquiry_id = $2, client_id = $3, company = $4,
             contact_name = $5, contact_email = $6, contact_phone = $7,
             title = $8, headcount = $9, amount = $10, gst_rate = $11,
             deliverables = $12, valid_until = $13, status = $14
         WHERE id = $1
         RETURNING id, quote_no`,
        [
          id,
          input.enquiryId,
          input.clientId,
          input.company,
          input.contactName,
          input.contactEmail,
          input.contactPhone,
          input.title,
          input.headcount,
          input.amount,
          input.gstRate,
          input.deliverables,
          input.validUntil,
          input.status,
        ],
      );
      if (!upd.rows[0]) return null;
      return { id: Number(upd.rows[0].id), quoteNo: String(upd.rows[0].quote_no) };
    } catch (e) {
      if ((e as { code?: string }).code === '23503') {
        return { error: 'The linked corporate enquiry or client does not exist.', status: 400 };
      }
      throw e;
    }
  }

  const year = yearOverride ?? Number(today().slice(0, 4));
  const prefixPattern = `^SKY-Q-${year}-([0-9]+)$`;
  const likePattern = `SKY-Q-${year}-%`;

  const client = await getClient();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [QUOTE_LOCK_ID]);
    const seqRes = await client.query(
      `SELECT COALESCE(MAX(SUBSTRING(quote_no FROM $1)::int), 0) + 1 AS next_seq
       FROM corporate_proposals
       WHERE quote_no LIKE $2`,
      [prefixPattern, likePattern],
    );
    const quoteNo = formatQuoteNo(year, Number(seqRes.rows[0]?.next_seq ?? 1));

    const ins = await client.query(
      `INSERT INTO corporate_proposals (
         enquiry_id, client_id, quote_no, company,
         contact_name, contact_email, contact_phone,
         title, headcount, amount, gst_rate, deliverables,
         valid_until, status, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING id, quote_no`,
      [
        input.enquiryId,
        input.clientId,
        quoteNo,
        input.company,
        input.contactName,
        input.contactEmail,
        input.contactPhone,
        input.title,
        input.headcount,
        input.amount,
        input.gstRate,
        input.deliverables,
        input.validUntil,
        input.status,
        actor,
      ],
    );
    await client.query('COMMIT');
    return { id: Number(ins.rows[0].id), quoteNo: String(ins.rows[0].quote_no) };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    if ((e as { code?: string }).code === '23503') {
      return { error: 'The linked corporate enquiry or client does not exist.', status: 400 };
    }
    throw e;
  } finally {
    client.release();
  }
}

export async function deleteCorporateProposal(id: number): Promise<string | null> {
  const r = (await query('DELETE FROM corporate_proposals WHERE id = $1 RETURNING quote_no', [id])).rows[0];
  return r?.quote_no ? String(r.quote_no) : null;
}

/* ── 5. Curated Interview Question Bank, Mock Interviews, Badges & Leaderboard ── */

export const INTERVIEW_TRACK_IDS = ['linux', 'ansible', 'openshift', 'devops'] as const;
export type InterviewTrackId = (typeof INTERVIEW_TRACK_IDS)[number];

export interface InterviewQuestion {
  id: string;
  question: string;
  talkingPoints: string[];
}

export interface InterviewTrack {
  id: InterviewTrackId;
  title: string;
  role: string;
  questions: InterviewQuestion[];
}

export const INTERVIEW_TRACKS: readonly InterviewTrack[] = [
  {
    id: 'linux',
    title: 'RHEL / Linux System Administration (RHCSA)',
    role: 'Linux Systems Engineer / L2-L3 Production Admin',
    questions: [
      {
        id: 'linux-1',
        question: 'A production RHEL server drops into emergency mode after a reboot following a storage change. How do you recover it safely?',
        talkingPoints: [
          'Sign in with root emergency shell or append rd.break at GRUB, remount /sysroot read-write, and chroot /sysroot.',
          'Run mount -a and inspect journalctl -xb or /etc/fstab for a typo in UUID/LV path or missing x-systemd.device-timeout / _netdev.',
          'Verify block UUIDs with blkid / lsblk -f, fix /etc/fstab, touch /.autorelabel if SELinux context was altered offline, and reboot cleanly.',
        ],
      },
      {
        id: 'linux-2',
        question: 'An Apache/Nginx service works when setenforce 0 is run, but fails with 403 Forbidden under Enforcing. Walk through fixing it without disabling SELinux.',
        talkingPoints: [
          'Check AVC denials in /var/log/audit/audit.log via ausearch -m AVC -ts recent or journalctl -t setroubleshoot.',
          'Verify file labels with ls -Z; persist custom DocumentRoot labels with semanage fcontext -a -t httpd_sys_content_t "/srv/web(/.*)?" && restorecon -Rv /srv/web.',
          'If listening on a non-standard port or proxying upstream, check semanage port -l | grep http and getsebool -a | grep httpd_can_network_connect.',
        ],
      },
      {
        id: 'linux-3',
        question: '/var is 99% full on a live database server backed by LVM on XFS. How do you grow it online with zero downtime?',
        talkingPoints: [
          'Confirm free extents in the VG with vgs / pvs (or add a new PV via pvcreate + vgextend).',
          ' check open deleted files first (lsof +L1 /var) so space isn’t simply held by an unrotated daemon.',
          'Extend LV and XFS filesystem in one atomic command: lvextend -r -L +20G /dev/vg_sys/lv_var ( note: XFS can grow online via xfs_growfs but cannot shrink).',
        ],
      },
      {
        id: 'linux-4',
        question: 'How do systemd service unit dependencies After= and Requires= (or Wants=) differ when designing reliable boot order?',
        talkingPoints: [
          'Requires=/Wants= define activation dependencies (what else starts), NOT ordering; without After=, systemd launches them in parallel.',
          'Prefer Wants= + After=network-online.target over hard Requires= unless the daemon must stop whenever its dependency restarts.',
          'Use drop-in overrides via systemctl edit <unit> (/etc/systemd/system/<unit>.d/override.conf) so rpm updates never overwrite changes.',
        ],
      },
      {
        id: 'linux-5',
        question: 'An application team complains their server is "slow", yet CPU utilization is only 15%. What do you check first?',
        talkingPoints: [
          'Inspect load average vs iowait and steal time in top / vmstat 1 / iostat -xz 1 (high %iowait points to disk latency).',
          'Check memory pressure, swap thrashing (si/so in vmstat), and dmesg -T for OOM-killer invocations.',
          'Check network retransmits / DNS lookup delays (ss -s, resolv.conf timeouts) that stall synchronous worker threads without burning CPU.',
        ],
      },
      {
        id: 'linux-6',
        question: 'Explain how you lock down SSH and privilege escalation on internet-facing RHEL hosts.',
        talkingPoints: [
          'Disable PasswordAuthentication and PermitRootLogin in /etc/ssh/sshd_config.d/; enforce Ed25519 keys or short-lived SSH certificates.',
          'Grant least-privilege sudo rules in /etc/sudoers.d/ validated via visudo -cf, avoiding NOPASSWD: ALL.',
          'Restrict ingress zones in firewalld (firewall-cmd --list-all) to bastion/VPN CIDRs and log sudo sessions.',
        ],
      },
      {
        id: 'linux-7',
        question: 'How does autofs with NFS help compared to static /etc/fstab mounts across 50 workstations?',
        talkingPoints: [
          'autofs mounts shares on demand when accessed and unmounts after idle timeout, preventing boot hangs when an NFS filer is unreachable.',
          'Indirect maps (/etc/auto.master.d/*.autofs -> * -rw,sync nfs:/exports/home/&) automatically mount any user’s home directory with a single wildcard rule.',
        ],
      },
    ],
  },
  {
    id: 'ansible',
    title: 'Ansible Automation & Configuration Management (RHCE)',
    role: 'Automation Engineer / Infrastructure-as-Code Specialist',
    questions: [
      {
        id: 'ansible-1',
        question: 'What makes an Ansible playbook truly idempotent, and why are command / shell tasks risky?',
        talkingPoints: [
          'Declarative modules (ansible.builtin.package, service, template, lineinfile, sefcontext) inspect target state first and only mutate when needed.',
          'command/shell run blindly every time and report changed=true unless guarded with creates:, removes:, changed_when:, and failed_when:.',
          'Always verify playbooks with --check --diff before rolling across production.',
        ],
      },
      {
        id: 'ansible-2',
        question: 'Walk through Ansible variable precedence and how you structure inventories for dev, staging, and prod.',
        talkingPoints: [
          'Keep environment inventories separated with group_vars/<group>/ and host_vars/<host>/ rather than scattering vars inside playbooks.',
          'Remember extra vars (-e) always win highest precedence, followed by task/block/play vars, host_vars, group_vars, and role defaults (lowest).',
          'Put sane fallback values in roles/<role>/defaults/main.yml so consumers can override them cleanly via group_vars.',
        ],
      },
      {
        id: 'ansible-3',
        question: 'How do handlers work when a mid-play task fails on half your fleet?',
        talkingPoints: [
          'Notified handlers run once at the end of the play even if notified by multiple tasks, in the order defined under handlers:.',
          'If a subsequent task fails on a host, queued handlers on that host do NOT fire by default unless force_handlers: true is set or meta: flush_handlers ran earlier.',
        ],
      },
      {
        id: 'ansible-4',
        question: 'How do you store database passwords and TLS private keys in a Git-tracked Ansible repository?',
        talkingPoints: [
          'Encrypt sensitive variable files (group_vars/prod/vault.yml) with ansible-vault using per-environment vault IDs (--vault-id prod@prompt).',
          'Reference vault_db_password inside plain group_vars/prod/vars.yml so git diffs on variable names remain searchable without decrypting.',
          'Set no_log: true on tasks handling secrets so credentials never leak to CI stdout or syslog.',
        ],
      },
      {
        id: 'ansible-5',
        question: 'A playbook takes 25 minutes across 300 RHEL nodes. How do you speed it up safely?',
        talkingPoints: [
          'Enable SSH pipelining in ansible.cfg, raise forks (e.g., 25–50), and cache facts (gather_facts: smart + JSON/Redis fact caching).',
          'Replace per-item package loops with a single list passed to ansible.builtin.dnf (1 RPM transaction instead of 15).',
          'Use serial: [5, "25%"] with max_fail_percentage on stateful upgrades so speed never turns a bad change into a fleet-wide outage.',
        ],
      },
      {
        id: 'ansible-6',
        question: 'When do you use RHEL System Roles / Ansible Content Collections instead of writing custom roles?',
        talkingPoints: [
          'redhat.rhel_system_roles (timesync, selinux, storage, network, firewall) abstract RHEL 8/9/10 differences and are Red Hat tested and supported.',
          'Pin collection versions in collections/requirements.yml so upgrades are deliberate and reproducible across controller hosts.',
        ],
      },
    ],
  },
  {
    id: 'openshift',
    title: 'Red Hat OpenShift & Kubernetes Platform Engineering (EX280)',
    role: 'OpenShift / Kubernetes Administrator',
    questions: [
      {
        id: 'ocp-1',
        question: 'A Pod in OpenShift is stuck in CrashLoopBackOff, whereas the exact same image worked on a developer’s Docker laptop. Why?',
        talkingPoints: [
          'OpenShift’s restricted-v2 Security Context Constraint (SCC) runs containers as an arbitrary non-root UID from the project’s range, with root group (GID 0).',
          'Images expecting UID 0 or writing to /var/run or /etc without g+rw permissions fail on startup; inspect oc logs --previous and oc get pod -o yaml (securityContext).',
          'Fix the container image permissions (chgrp -R 0 && chmod -R g=u) rather than granting anyuid SCC unless vendor software strictly mandates root.',
        ],
      },
      {
        id: 'ocp-2',
        question: 'How do livenessProbe, readinessProbe, and startupProbe interact during a slow Java/Spring Boot rollout?',
        talkingPoints: [
          'startupProbe protects slow-booting containers from being killed by livenessProbe before initialization finishes.',
          'readinessProbe removes the Pod from Service Endpoints when downstream dependencies stall, without restarting the container.',
          'livenessProbe restarts deadlocked processes; never point livenessProbe at an external DB check or a DB blip will cascade-restart every Pod.',
        ],
      },
      {
        id: 'ocp-3',
        question: 'Explain the traffic path from a user’s browser to a Pod in OpenShift, and the difference between Edge, Passthrough, and Re-encrypt Routes.',
        talkingPoints: [
          'External DNS/LB -> OpenShift HAProxy Router -> Service (ClusterIP/Endpoints) -> Pod OVN-Kubernetes network.',
          'Edge terminates TLS at the Router and speaks plain HTTP on the cluster network; Passthrough forwards encrypted TLS straight to the Pod.',
          'Re-encrypt terminates public TLS at the Router and opens a fresh TLS connection to the Pod verified against a service-serving CA.',
        ],
      },
      {
        id: 'ocp-4',
        question: 'A team’s new Deployment shows 0/3 replicas and no Pods are even created. How do you debug it?',
        talkingPoints: [
          'Run oc describe deployment/<name> and oc describe rs/<latest> plus oc get events --sort-by=.lastTimestamp.',
          'Common culprits: ResourceQuota exceeded (or missing CPU/Memory requests/limits when a ResourceQuota exists without a LimitRange) or disallowed SCC on the ServiceAccount.',
        ],
      },
      {
        id: 'ocp-5',
        question: 'How do NetworkPolicies isolate multi-tenant namespaces in OpenShift?',
        talkingPoints: [
          'By default namespaces may reach each other unless isolated; start each tenant project with a default-deny-ingress NetworkPolicy.',
          'Explicitly allow ingress from the OpenShift ingress router namespace (network.openshift.io/policy-group: ingress) and same-namespace pods.',
        ],
      },
      {
        id: 'ocp-6',
        question: 'When choosing persistent storage for a StatefulSet vs a scaled web Deployment, how do RWO and RWX access modes guide your StorageClass choice?',
        talkingPoints: [
          'ReadWriteOnce (RWO, block storage like EBS/Ceph RBD) mounts on a single node — ideal for databases and StatefulSets with volumeClaimTemplates.',
          'ReadWriteMany (RWX, shared filesystem like CephFS/NFS) mounts concurrently across nodes — required when multiple Deployment replicas share uploads.',
        ],
      },
    ],
  },
  {
    id: 'devops',
    title: 'DevOps, CI/CD, Containers & Production Reliability',
    role: 'DevOps / Site Reliability Engineer',
    questions: [
      {
        id: 'devops-1',
        question: 'How do you shrink a 1.2 GB container image and harden it for production?',
        talkingPoints: [
          'Use multi-stage Containerfiles: compile dependencies in a builder stage and copy only the artifact into a minimal ubi9-micro / distroless runtime.',
          'Pin base image digests, run as a non-root USER, drop unnecessary capabilities, and add a .dockerignore so .git and secrets never enter build layers.',
          'Scan images in CI (Trivy/Clair) and sign artifacts before promotion.',
        ],
      },
      {
        id: 'devops-2',
        question: 'Walk through designing a zero-downtime deployment pipeline that includes a database schema change.',
        talkingPoints: [
          'Use expand-and-contract migrations: first add nullable columns/tables backward-compatibly so both old (v1) and new (v2) app replicas work simultaneously.',
          'Roll out v2 with readiness probes, graceful SIGTERM drain (preStop sleep + connection draining), and automated rollback on error-rate spikes.',
          'Only drop deprecated columns in a follow-up release once v1 is completely retired.',
        ],
      },
      {
        id: 'devops-3',
        question: 'What happens when a CI pipeline stores cloud credentials as static long-lived keys, and what is the modern alternative?',
        talkingPoints: [
          'Static keys leak via forks, logs, or compromised runners and rarely get rotated.',
          'Use OIDC workload federation (GitHub Actions / GitLab OIDC -> AWS STS / GCP Workforce / Vault) to mint short-lived, branch-scoped tokens per job.',
        ],
      },
      {
        id: 'devops-4',
        question: 'Explain GitOps (Argo CD / Flux) vs push-based CI deployments (`kubectl apply` from CI).',
        talkingPoints: [
          'Push-based CI requires giving your CI runner cluster-admin credentials and leaves manual cluster drift undetected.',
          'In GitOps, an in-cluster controller pulls desired state from Git, continuously reconciles drift, and keeps an auditable commit trail for every change and rollback.',
        ],
      },
      {
        id: 'devops-5',
        question: 'During a P1 outage at 2 AM, users see 502 Bad Gateway errors right after a config push. How do you respond in the first 10 minutes?',
        talkingPoints: [
          'Mitigate before root-causing: declare the incident, revert/roll back the last change immediately if blast radius matches the deploy timestamp, and verify user error rates drop.',
          'Preserve evidence (logs, metrics snapshots, pod describe) before destroying failing instances, then run a blameless post-mortem with concrete guardrails.',
        ],
      },
      {
        id: 'devops-6',
        question: 'Which observability signals matter most for alerting without waking on-call engineers on false alarms?',
        talkingPoints: [
          'Page humans on user-facing symptoms (SLO burn rate on latency & error ratio — RED/Golden Signals), not raw CPU spikes that self-heal.',
          'Correlate Prometheus metrics, structured JSON logs, and request IDs so every page links directly to a runbook and recent deployments.',
        ],
      },
    ],
  },
] as const;

export const INTERVIEW_MODES = ['online', 'offline'] as const;
export const INTERVIEW_BOOKING_STATUSES = ['booked', 'completed', 'cancelled'] as const;
export type InterviewMode = (typeof INTERVIEW_MODES)[number];
export type InterviewBookingStatus = (typeof INTERVIEW_BOOKING_STATUSES)[number];

export interface InterviewSlotInput {
  title: string;
  track: InterviewTrackId;
  interviewer: string;
  startsAt: Date;
  durationMinutes: number;
  mode: InterviewMode;
  meetingLink: string;
  seats: number;
  active: boolean;
}

export function readInterviewSlot(raw: unknown): InterviewSlotInput | { error: string } {
  const r = asRecord(raw);
  const title = trimText(r.title, 160);
  if (title.length < 2) {
    return { error: 'Give the mock interview slot a title, for example “RHCSA 1:1 Mock Technical Interview”.' };
  }
  const trackRaw = trimText(r.track, 32).toLowerCase() || 'linux';
  if (!oneOf(INTERVIEW_TRACK_IDS, trackRaw)) {
    return { error: 'Choose a valid interview track (linux, ansible, openshift or devops).' };
  }
  const rawStarts = r.startsAt ?? r.starts_at;
  const startsAt = new Date(typeof rawStarts === 'string' ? rawStarts : NaN);
  if (Number.isNaN(startsAt.getTime()) || startsAt.getUTCFullYear() < 2020 || startsAt.getUTCFullYear() > 2100) {
    return { error: 'Choose the date and time of the mock interview slot.' };
  }
  const durationMinutes = Number(r.durationMinutes ?? r.duration_minutes ?? 30);
  if (!Number.isInteger(durationMinutes) || durationMinutes < 15 || durationMinutes > 180) {
    return { error: 'Interview duration must be between 15 and 180 minutes.' };
  }
  const mode: InterviewMode = r.mode === 'offline' ? 'offline' : 'online';
  const meetingLink = trimText(r.meetingLink ?? r.meeting_link, 300);
  if (meetingLink && !MEETING_LINK_RE.test(meetingLink)) {
    return { error: 'The meeting link must start with https:// or http://' };
  }
  const seats = r.seats === undefined || r.seats === '' ? 1 : Number(r.seats);
  if (!Number.isInteger(seats) || seats < 1 || seats > 50) {
    return { error: 'Seats must be between 1 and 50.' };
  }

  return {
    title,
    track: trackRaw,
    interviewer: trimText(r.interviewer, 120),
    startsAt,
    durationMinutes,
    mode,
    meetingLink,
    seats,
    active: r.active !== false,
  };
}

export async function saveInterviewSlot(
  id: number | null,
  input: InterviewSlotInput,
  actor: string,
): Promise<number | null> {
  const vals = [
    input.title,
    input.track,
    input.interviewer,
    input.startsAt.toISOString(),
    input.durationMinutes,
    input.mode,
    input.meetingLink,
    input.seats,
    input.active,
  ];
  const r =
    id === null
      ? await query(
          `INSERT INTO interview_slots (
             title, track, interviewer, starts_at, duration_minutes, mode, meeting_link, seats, active, created_by
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           RETURNING id`,
          [...vals, actor],
        )
      : await query(
          `UPDATE interview_slots
           SET title=$1, track=$2, interviewer=$3, starts_at=$4, duration_minutes=$5,
               mode=$6, meeting_link=$7, seats=$8, active=$9
           WHERE id=$10
           RETURNING id`,
          [...vals, id],
        );
  return r.rows[0]?.id ? Number(r.rows[0].id) : null;
}

export async function deleteInterviewSlot(id: number): Promise<string | null> {
  const r = (await query('DELETE FROM interview_slots WHERE id = $1 RETURNING title', [id])).rows[0];
  return r?.title ? String(r.title) : null;
}

export async function listAdminInterviews() {
  const [slots, bookings] = await Promise.all([
    query(
      `SELECT s.id, s.title, s.track, s.interviewer, s.starts_at, s.duration_minutes,
              s.mode, s.meeting_link, s.seats, s.active, s.created_by, s.created_at,
              COUNT(b.*) FILTER (WHERE b.status IN ('booked', 'completed'))::int AS booked,
              GREATEST(0, s.seats - COUNT(b.*) FILTER (WHERE b.status IN ('booked', 'completed'))::int)::int AS seats_left
       FROM interview_slots s
       LEFT JOIN interview_bookings b ON b.slot_id = s.id
       GROUP BY s.id
       ORDER BY s.starts_at DESC, s.id DESC`,
    ),
    query(
      `SELECT b.id, b.slot_id, s.title AS slot_title, s.track, s.interviewer, s.starts_at,
              b.userid, b.student, b.status, b.rating, b.feedback, b.created_at
       FROM interview_bookings b
       JOIN interview_slots s ON s.id = b.slot_id
       ORDER BY s.starts_at DESC, b.id DESC`,
    ),
  ]);
  return {
    tracks: INTERVIEW_TRACKS,
    slots: slots.rows,
    bookings: bookings.rows,
  };
}

export async function listStudentInterviews(userid: string) {
  const [slots, bookings] = await Promise.all([
    query(
      `SELECT s.id, s.title, s.track, s.interviewer, s.starts_at, s.duration_minutes,
              s.mode, s.meeting_link, s.seats,
              GREATEST(0, s.seats - COUNT(b.*) FILTER (WHERE b.status IN ('booked', 'completed'))::int)::int AS seats_left
       FROM interview_slots s
       LEFT JOIN interview_bookings b ON b.slot_id = s.id
       WHERE s.active AND s.starts_at > NOW()
       GROUP BY s.id
       ORDER BY s.starts_at ASC, s.id ASC`,
    ),
    userid
      ? query(
          `SELECT b.id, b.slot_id, s.title, s.track, s.interviewer, s.starts_at,
                  s.duration_minutes, s.mode, s.meeting_link,
                  b.status, b.rating, b.feedback, b.created_at
           FROM interview_bookings b
           JOIN interview_slots s ON s.id = b.slot_id
           WHERE b.userid = $1
           ORDER BY s.starts_at DESC, b.id DESC`,
          [userid],
        )
      : Promise.resolve({ rows: [] }),
  ]);
  return {
    tracks: INTERVIEW_TRACKS,
    slots: slots.rows,
    bookings: bookings.rows,
  };
}

/**
 * Book a mock interview seat under a row-level `FOR UPDATE` lock on `interview_slots`
 * so concurrent clicks on a 1-seat slot cannot overbook.
 */
export async function bookInterviewSlot(
  slotId: number,
  who: { userid: string; student: string },
): Promise<{ id: number } | { error: string; status?: number }> {
  if (!USERID_RE.test(who.userid)) {
    return { error: 'Sign in with a student account to book a mock interview.', status: 403 };
  }
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const slot = (
      await client.query(
        'SELECT id, seats, active, starts_at > NOW() AS upcoming FROM interview_slots WHERE id = $1 FOR UPDATE',
        [slotId],
      )
    ).rows[0];
    if (!slot || !slot.active || !slot.upcoming) {
      await client.query('ROLLBACK');
      return { error: 'This mock interview slot is no longer open for booking.', status: 409 };
    }

    const existing = (
      await client.query(
        'SELECT id, status FROM interview_bookings WHERE slot_id = $1 AND userid = $2 FOR UPDATE',
        [slotId, who.userid],
      )
    ).rows[0];
    if (existing && existing.status !== 'cancelled') {
      await client.query('ROLLBACK');
      return { error: 'You already have a booking for this mock interview slot.', status: 409 };
    }

    const taken = Number(
      (
        await client.query(
          `SELECT COUNT(*)::int AS n FROM interview_bookings WHERE slot_id = $1 AND status IN ('booked', 'completed')`,
          [slotId],
        )
      ).rows[0].n,
    );
    if (taken >= Number(slot.seats)) {
      await client.query('ROLLBACK');
      return { error: 'All seats in this mock interview slot are taken. Pick another slot.', status: 409 };
    }

    const studentName = trimText(who.student, 120) || who.userid.replace(/@pve$/, '');
    const id: number = existing
      ? Number(
          (
            await client.query(
              `UPDATE interview_bookings
               SET status = 'booked', student = $2, rating = NULL, feedback = ''
               WHERE id = $1
               RETURNING id`,
              [existing.id, studentName],
            )
          ).rows[0].id,
        )
      : Number(
          (
            await client.query(
              `INSERT INTO interview_bookings (slot_id, userid, student)
               VALUES ($1, $2, $3)
               RETURNING id`,
              [slotId, who.userid, studentName],
            )
          ).rows[0].id,
        );

    await client.query('COMMIT');
    return { id };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function cancelOwnInterviewBooking(bookingId: number, userid: string): Promise<boolean> {
  const r = await query(
    `UPDATE interview_bookings b
     SET status = 'cancelled'
     FROM interview_slots s
     WHERE b.id = $1
       AND b.userid = $2
       AND b.slot_id = s.id
       AND b.status = 'booked'
       AND s.starts_at > NOW()`,
    [bookingId, userid],
  );
  return r.rowCount === 1;
}

export interface InterviewBookingPatch {
  status: InterviewBookingStatus;
  rating: number | null;
  feedback: string;
}

export function readInterviewBookingPatch(raw: unknown): InterviewBookingPatch | { error: string } {
  const r = asRecord(raw);
  const status = r.status ?? 'completed';
  if (!oneOf(INTERVIEW_BOOKING_STATUSES, status)) {
    return { error: 'Choose booked, completed or cancelled.' };
  }
  let rating: number | null = null;
  if (r.rating !== undefined && r.rating !== null && r.rating !== '') {
    const n = Number(r.rating);
    if (!Number.isInteger(n) || n < 1 || n > 5) {
      return { error: 'Rating must be between 1 and 5 stars, or empty.' };
    }
    rating = n;
  }
  return {
    status,
    rating,
    feedback: trimText(r.feedback, 2000),
  };
}

export async function updateInterviewBooking(
  bookingId: number,
  patch: InterviewBookingPatch,
): Promise<{ student: string; userid: string; status: InterviewBookingStatus } | { error: string; status?: number }> {
  const r = await query(
    `UPDATE interview_bookings
     SET status = $2, rating = $3, feedback = $4
     WHERE id = $1
     RETURNING userid, student`,
    [bookingId, patch.status, patch.rating, patch.feedback],
  );
  const row = r.rows[0];
  if (!row) return { error: 'That interview booking wasn’t found.', status: 404 };
  return {
    student: String(row.student),
    userid: String(row.userid),
    status: patch.status,
  };
}

/* ── Student Badges & Opt-in Batch Leaderboard ────────────────────────── */

export interface StudentBadge {
  id: string;
  title: string;
  description: string;
  earned: boolean;
}

export interface BadgeInputs {
  readiness: ReadinessSummary;
  streakDays: number;
  certificatesCount: number;
  lessonsCompleted: number;
  lessonsTotal: number;
}

/** Pure badge evaluator computed entirely from readiness, streaks, lessons, and certificates (zero extra tables). */
export function computeBadges(input: BadgeInputs): StudentBadge[] {
  const { readiness, streakDays, certificatesCount, lessonsCompleted, lessonsTotal } = input;
  return [
    {
      id: 'first_exam',
      title: 'First Mock Attempt',
      description: 'Completed your first auto-graded practice exam.',
      earned: readiness.attemptsCount >= 1,
    },
    {
      id: 'streak_3',
      title: '3-Day Practice Streak',
      description: 'Practised in the lab, drills, or lessons 3 days in a row.',
      earned: streakDays >= 3,
    },
    {
      id: 'streak_7',
      title: '7-Day Consistent Labber',
      description: 'Maintained a 7-day consecutive hands-on practice streak.',
      earned: streakDays >= 7,
    },
    {
      id: 'objective_master',
      title: 'Objective Master',
      description: 'Reached 100% rolling mastery on at least one exam objective.',
      earned: readiness.objectives.some((o) => o.masteryPct >= 100),
    },
    {
      id: 'exam_ready',
      title: 'Exam Ready (80%+)',
      description: 'Achieved 80% or higher overall certification readiness.',
      earned: (readiness.readinessPct ?? 0) >= 80,
    },
    {
      id: 'path_finisher',
      title: 'Syllabus Finisher',
      description: 'Completed every lesson in your course learning path.',
      earned: lessonsTotal > 0 && lessonsCompleted >= lessonsTotal,
    },
    {
      id: 'certified',
      title: 'Skynet Certified',
      description: 'Earned an official Skynet course completion certificate.',
      earned: certificatesCount >= 1,
    },
  ];
}

export interface LeaderboardEntry {
  rank: number;
  firstName: string;
  readinessPct: number | null;
  streakDays: number;
  isMe: boolean;
}

export async function getStudentAchievements(
  me: { userid: string; student: string; cohorts: string[] },
  todayIst = today(),
) {
  const [personRes, certsRes, lessons, readinessAndStreak] = await Promise.all([
    query('SELECT cohort, leaderboard_opt_in FROM people WHERE userid = $1', [me.userid]),
    query('SELECT COUNT(*)::int AS n FROM certificates WHERE userid = $1 AND revoked_at IS NULL', [me.userid]),
    listStudentLessons(me.userid, me.cohorts),
    getStudentReadinessAndStreak(me.userid, todayIst),
  ]);

  const optIn = Boolean(personRes.rows[0]?.leaderboard_opt_in);
  const primaryCohort = me.cohorts[0] || String(personRes.rows[0]?.cohort ?? '');
  const cohorts = me.cohorts.length ? me.cohorts : primaryCohort ? [primaryCohort] : [];

  const certificatesCount = Number(certsRes.rows[0]?.n ?? 0);
  const lessonsCompleted = lessons.filter((l) => l.completed).length;
  const lessonsTotal = lessons.length;

  const badges = computeBadges({
    readiness: readinessAndStreak.readiness,
    streakDays: readinessAndStreak.streakDays,
    certificatesCount,
    lessonsCompleted,
    lessonsTotal,
  });

  // Top 10 opt-in classmates in the student's batch (first name + readiness % + streak only).
  let leaderboard: LeaderboardEntry[] = [];
  if (cohorts.length) {
    const optInPeers = (
      await query(
        `SELECT userid, username, firstname
         FROM people
         WHERE cohort = ANY($1::text[])
           AND enabled = TRUE
           AND leaderboard_opt_in = TRUE
         ORDER BY userid ASC
         LIMIT 100`,
        [cohorts],
      )
    ).rows;

    if (optInPeers.length) {
      const peerStats = await Promise.all(
        optInPeers.map(async (p) => {
          const uid = String(p.userid);
          const stats =
            uid === me.userid
              ? readinessAndStreak
              : await getStudentReadinessAndStreak(uid, todayIst);
          const rawFirst = String(p.firstname ?? '').trim() || String(p.username ?? '').trim();
          const firstName = rawFirst.split(/\s+/)[0] || 'Learner';
          return {
            userid: uid,
            firstName,
            readinessPct: stats.readiness.readinessPct,
            streakDays: stats.streakDays,
            isMe: uid === me.userid,
          };
        }),
      );

      peerStats.sort(
        (a, b) =>
          (b.readinessPct ?? -1) - (a.readinessPct ?? -1) ||
          b.streakDays - a.streakDays ||
          a.firstName.localeCompare(b.firstName),
      );

      leaderboard = peerStats.slice(0, 10).map((entry, idx) => ({
        rank: idx + 1,
        firstName: entry.firstName,
        readinessPct: entry.readinessPct,
        streakDays: entry.streakDays,
        isMe: entry.isMe,
      }));
    }
  }

  return {
    optIn,
    cohort: primaryCohort,
    stats: {
      readinessPct: readinessAndStreak.readiness.readinessPct,
      streakDays: readinessAndStreak.streakDays,
      certificatesCount,
      lessonsCompleted,
      lessonsTotal,
    },
    badges,
    earnedCount: badges.filter((b) => b.earned).length,
    leaderboard,
  };
}

export async function setStudentLeaderboardOptIn(userid: string, optIn: boolean): Promise<boolean> {
  if (!USERID_RE.test(userid)) return false;
  const username = userid.replace(/@pve$/, '');
  await query(
    `INSERT INTO people (userid, username, leaderboard_opt_in, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (userid) DO UPDATE
     SET leaderboard_opt_in = EXCLUDED.leaderboard_opt_in,
         updated_at = NOW()`,
    [userid, username, optIn],
  );
  return optIn;
}

/* ── 6. DPDP Act 2023 Personal Data Export & Anonymisation (§6.3) ─────── */

export async function exportStudentData(userid: string) {
  if (!USERID_RE.test(userid)) return null;

  const [
    personRes,
    contactRes,
    profileRes,
    enrolmentsRes,
    paymentsRes,
    adjustmentsRes,
    attendanceRes,
    lessonsRes,
    doubtsRes,
    doubtMsgsRes,
    attemptsRes,
    examBookingsRes,
    interviewBookingsRes,
    placementsRes,
    certsRes,
    pointsRes,
    referralsRes,
    notificationsRes,
  ] = await Promise.all([
    query(
      `SELECT userid, username, firstname, lastname, email, phone, cohort, enabled, expire,
              has_pve_account, is_alumni, referral_code, leaderboard_opt_in, created_at, updated_at
       FROM people WHERE userid = $1`,
      [userid],
    ),
    query('SELECT phone, opted_out, updated_at FROM student_contacts WHERE userid = $1', [userid]),
    query(
      `SELECT headline, skills, experience, resume_url, github_url, linkedin_url, open_to_work, updated_at
       FROM student_profiles WHERE userid = $1`,
      [userid],
    ),
    query(
      `SELECT e.id, e.student, e.batch, c.name AS course, e.list_fee, e.fee, e.plan, e.status,
              e.coupon_code, e.discount_reason, e.created_at
       FROM enrolments e JOIN courses c ON c.id = e.course_id
       WHERE e.userid = $1 ORDER BY e.id DESC`,
      [userid],
    ),
    query(
      `SELECT p.id, p.enrolment_id, p.invoice_no, p.amount, p.method, p.reference, p.paid_on::text AS paid_on,
              p.gst_enabled, p.gstin, p.sac_code, p.gst_rate, p.tax_mode,
              p.taxable_paise, p.cgst_paise, p.sgst_paise, p.igst_paise, p.voided_at
       FROM payments p JOIN enrolments e ON e.id = p.enrolment_id
       WHERE e.userid = $1 ORDER BY p.paid_on DESC, p.id DESC`,
      [userid],
    ),
    query(
      `SELECT a.id, a.enrolment_id, a.kind, a.amount, a.reason, a.credit_note_no, a.method, a.adjusted_on::text AS adjusted_on
       FROM fee_adjustments a JOIN enrolments e ON e.id = a.enrolment_id
       WHERE e.userid = $1 ORDER BY a.adjusted_on DESC, a.id DESC`,
      [userid],
    ),
    query(
      `SELECT s.cohort, s.topic, s.starts_at, a.status, a.marked_at
       FROM attendance a JOIN class_sessions s ON s.id = a.session_id
       WHERE a.userid = $1 ORDER BY s.starts_at DESC`,
      [userid],
    ),
    query(
      `SELECT cl.module_title, cl.title, p.completed_at, p.source
       FROM student_lesson_progress p JOIN course_lessons cl ON cl.id = p.lesson_id
       WHERE p.userid = $1 ORDER BY p.completed_at DESC`,
      [userid],
    ),
    query(
      `SELECT id, student, cohort, pool, subject, status, created_at, updated_at
       FROM doubts WHERE userid = $1 ORDER BY id DESC`,
      [userid],
    ),
    query(
      `SELECT m.id, m.doubt_id, m.author, m.from_staff, m.body,
              (m.attachment_data IS NOT NULL) AS has_attachment, m.created_at
       FROM doubt_messages m JOIN doubts d ON d.id = m.doubt_id
       WHERE d.userid = $1 ORDER BY m.doubt_id DESC, m.id ASC`,
      [userid],
    ),
    query(
      `SELECT id, pool, course, paper, minutes, started_at, ended_at, grade_state, grade, marks
       FROM exam_attempts WHERE userid = $1 ORDER BY started_at DESC, id DESC`,
      [userid],
    ),
    query(
      `SELECT b.id, s.exam_code, s.title, s.starts_at, b.redhat_id, b.status, b.result, b.score, b.created_at
       FROM exam_bookings b JOIN exam_slots s ON s.id = b.slot_id
       WHERE b.userid = $1 ORDER BY s.starts_at DESC`,
      [userid],
    ),
    query(
      `SELECT b.id, s.title, s.track, s.starts_at, b.status, b.rating, b.feedback, b.created_at
       FROM interview_bookings b JOIN interview_slots s ON s.id = b.slot_id
       WHERE b.userid = $1 ORDER BY s.starts_at DESC`,
      [userid],
    ),
    query(
      `SELECT a.id, j.company, j.title, a.status, a.note, a.admin_note, a.created_at, a.updated_at
       FROM placement_applications a JOIN placement_jobs j ON j.id = a.job_id
       WHERE a.userid = $1 ORDER BY a.id DESC`,
      [userid],
    ),
    query(
      `SELECT code, student, course, cohort, issued_on::text AS issued_on, remark, revoked_at
       FROM certificates WHERE userid = $1 ORDER BY issued_on DESC`,
      [userid],
    ),
    query(
      `SELECT balance_seconds, total_granted_seconds, total_used_seconds, updated_at
       FROM student_points WHERE userid = $1`,
      [userid],
    ),
    query(
      `SELECT id, referred_name, reward_amount, status, reward_note, created_at, rewarded_at
       FROM referrals WHERE referrer_userid = $1 ORDER BY created_at DESC`,
      [userid],
    ),
    query(
      `SELECT id, event, title, body, link, created_at, read_at
       FROM notifications WHERE userid = $1 ORDER BY created_at DESC LIMIT 500`,
      [userid],
    ),
  ]);

  const hasAnyRecord =
    (personRes.rowCount ?? 0) > 0 ||
    (contactRes.rowCount ?? 0) > 0 ||
    (enrolmentsRes.rowCount ?? 0) > 0 ||
    (certsRes.rowCount ?? 0) > 0 ||
    (attemptsRes.rowCount ?? 0) > 0;
  if (!hasAnyRecord) return null;

  const doubtsWithMessages = doubtsRes.rows.map((d) => ({
    ...d,
    messages: doubtMsgsRes.rows.filter((m) => Number(m.doubt_id) === Number(d.id)),
  }));

  const enrolments = enrolmentsRes.rows.map((e) => ({
    ...e,
    receipts: paymentsRes.rows.filter((p) => Number(p.enrolment_id) === Number(e.id)),
    adjustments: adjustmentsRes.rows.filter((a) => Number(a.enrolment_id) === Number(e.id)),
  }));

  return {
    schemaVersion: 'dpdp-2026-12',
    exportedAt: new Date().toISOString(),
    userid,
    profile: personRes.rows[0] ?? null,
    contact: contactRes.rows[0] ?? null,
    careerProfile: profileRes.rows[0] ?? null,
    enrolments,
    attendance: attendanceRes.rows,
    lessonProgress: lessonsRes.rows,
    doubts: doubtsWithMessages,
    examAttempts: attemptsRes.rows,
    examCentreBookings: examBookingsRes.rows,
    interviewBookings: interviewBookingsRes.rows,
    placementApplications: placementsRes.rows,
    certificates: certsRes.rows,
    labPoints: pointsRes.rows[0] ?? null,
    referrals: referralsRes.rows,
    notifications: notificationsRes.rows,
    readiness: computeReadiness(attemptsRes.rows),
  };
}

export const ANONYMISED_STUDENT_NAME = 'Anonymised Student';

/**
 * DPDP Right to Erasure / Anonymisation:
 * - Wipes phone, email, password hash, referral code, career profile, doubt attachments, notifications,
 *   active `app_sessions`, OTP tokens, placement applications, and WhatsApp outbox/desk copies.
 * - Renames `enrolments.student` to `'Anonymised Student'` while retaining invoice numbers, paise GST
 *   breakups, and credit notes for India's 8-year statutory tax retention window.
 * - Disables the `people` row (`enabled = FALSE`).
 */
export async function anonymizeStudentData(
  userid: string,
  _actor: string,
): Promise<{ userid: string; enrolmentsAnonymised: number; sessionsRevoked: number } | { error: string; status?: number }> {
  if (!USERID_RE.test(userid)) {
    return { error: 'Enter a valid student ID.', status: 400 };
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');

    const [personRes, contactRes, enrolCountRes] = await Promise.all([
      client.query('SELECT phone FROM people WHERE userid = $1 FOR UPDATE', [userid]),
      client.query('SELECT phone FROM student_contacts WHERE userid = $1 FOR UPDATE', [userid]),
      client.query('SELECT COUNT(*)::int AS n FROM enrolments WHERE userid = $1', [userid]),
    ]);

    const exists =
      (personRes.rowCount ?? 0) > 0 ||
      (contactRes.rowCount ?? 0) > 0 ||
      Number(enrolCountRes.rows[0]?.n ?? 0) > 0;
    if (!exists) {
      await client.query('ROLLBACK');
      return { error: `${userid} wasn’t found.`, status: 404 };
    }

    const phones = [
      personRes.rows[0]?.phone ? String(personRes.rows[0].phone) : '',
      contactRes.rows[0]?.phone ? String(contactRes.rows[0].phone) : '',
    ].filter(Boolean);

    if (phones.length) {
      await client.query('DELETE FROM desk_chats WHERE phone = ANY($1::text[])', [phones]);
    }
    await client.query('DELETE FROM student_contacts WHERE userid = $1', [userid]);
    await client.query('DELETE FROM wa_messages WHERE userid = $1', [userid]);
    await client.query('DELETE FROM student_profiles WHERE userid = $1', [userid]);
    await client.query('DELETE FROM notifications WHERE userid = $1', [userid]);
    await client.query('DELETE FROM student_password_resets WHERE userid = $1', [userid]);
    await client.query('DELETE FROM placement_applications WHERE userid = $1', [userid]);
    await client.query('DELETE FROM feedback_responses WHERE userid = $1', [userid]);

    const sessDel = await client.query('DELETE FROM app_sessions WHERE actor = $1', [userid]);

    // Scrub doubt screenshot attachments & student author display name while keeping technical Q&A context
    await client.query(
      `UPDATE doubt_messages
       SET attachment_data = NULL,
           author = CASE WHEN NOT from_staff THEN $2 ELSE author END
       WHERE doubt_id IN (SELECT id FROM doubts WHERE userid = $1)`,
      [userid, ANONYMISED_STUDENT_NAME],
    );
    await client.query('UPDATE doubts SET student = $2 WHERE userid = $1', [userid, ANONYMISED_STUDENT_NAME]);

    await client.query(
      `UPDATE interview_bookings
       SET student = $2,
           status = CASE WHEN status = 'booked' THEN 'cancelled' ELSE status END
       WHERE userid = $1`,
      [userid, ANONYMISED_STUDENT_NAME],
    );
    await client.query(
      `UPDATE exam_bookings
       SET student = $2,
           redhat_id = '',
           status = CASE WHEN status = 'requested' THEN 'cancelled' ELSE status END
       WHERE userid = $1`,
      [userid, ANONYMISED_STUDENT_NAME],
    );

    await client.query(
      `UPDATE enquiries
       SET name = $2, phone = '', email = '', message = '', note = ''
       WHERE converted_userid = $1`,
      [userid, ANONYMISED_STUDENT_NAME],
    );
    await client.query(
      'UPDATE referrals SET referred_name = $2 WHERE referred_userid = $1',
      [userid, ANONYMISED_STUDENT_NAME],
    );

    // Statutory 8-year tax retention: keep fee, payments, GST & invoice_no intact, anonymize student name & notes
    const enrolUpd = await client.query(
      `UPDATE enrolments SET student = $2, note = '' WHERE userid = $1`,
      [userid, ANONYMISED_STUDENT_NAME],
    );

    const username = userid.replace(/@pve$/, '');
    await client.query(
      `INSERT INTO people (
         userid, username, firstname, lastname, email, phone,
         password_hash, referral_code, leaderboard_opt_in, enabled, updated_at
       )
       VALUES ($1, $2, 'Anonymised', 'Student', '', NULL, NULL, NULL, FALSE, FALSE, NOW())
       ON CONFLICT (userid) DO UPDATE SET
         firstname = 'Anonymised',
         lastname = 'Student',
         email = '',
         phone = NULL,
         password_hash = NULL,
         referral_code = NULL,
         leaderboard_opt_in = FALSE,
         enabled = FALSE,
         updated_at = NOW()`,
      [userid, username],
    );

    await client.query('COMMIT');
    return {
      userid,
      enrolmentsAnonymised: enrolUpd.rowCount ?? 0,
      sessionsRevoked: sessDel.rowCount ?? 0,
    };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
