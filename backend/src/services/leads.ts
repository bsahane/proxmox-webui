import { getClient, query } from '../database/index.js';
import { logger } from '../utils/logger.js';
import {
  CODE_RE,
  CONSENT_VERSION,
  LEAD_SOURCES,
  MODES,
  addEnquiry,
  catalogue,
  readEnquiry,
  visitorPhone,
  type EnquiryInput,
  type LeadExtraInput,
  type LeadSource,
  type LeadType,
  type Mode,
} from './academy.js';
import { COURSE_SLUG_RE, enrol, isDay, readTerms, today, type Instalment } from './fees.js';
import { COUPON_CODE_RE, computeCouponDiscount, enrolWithCoupon } from './billing.js';
import { linkReferralOnAdmit } from './growth.js';
import { recordInAppNotification } from './notify.js';
import { createWalkInStudent, getPerson, listRosterCohorts, listRosterStudents, type RosterStudent } from './people.js';
import type { Pve } from './proxmox.js';
import { publicInstitute, settings } from './settings.js';
import { COHORT_RE } from './students.js';
import { createBroadcast, defaultReadySender, readySender, type Recipient } from './whatsapp.js';
import type { WaNumber } from './openwa.js';

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => list.includes(v as T);
const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const LINK_RE = /^https?:\/\/[^\s]{3,300}$/;
const ASSET_URL_RE = /^(?:https?:\/\/[^\s]{3,395}|\/[^\s]{1,395})$/;
const ASSIGNEE_RE = /^[A-Za-z0-9._@-]{1,80}$/;

/* ── 1. Unified Leads: Source inference, validation, sync, archive, admit ─ */

export function inferLeadSource(input: {
  source?: string | null;
  utmSource?: string | null;
  referrerCode?: string | null;
  leadType?: LeadType;
}): LeadSource {
  const explicit = (input.source ?? '').trim().toLowerCase();
  if (explicit && explicit !== 'web' && oneOf(LEAD_SOURCES, explicit)) {
    return explicit;
  }
  if ((input.referrerCode ?? '').trim()) return 'referral';
  const utm = (input.utmSource ?? '').trim().toLowerCase();
  if (utm) {
    if (utm.includes('google') || utm === 'gads' || utm === 'adwords') return 'google';
    if (utm.includes('insta') || utm === 'ig') return 'instagram';
    if (utm.includes('whatsapp') || utm === 'wa') return 'whatsapp';
    if (utm.includes('referral') || utm === 'ref') return 'referral';
  }
  if (input.leadType === 'corporate') return 'corporate';
  return 'web';
}

export type LeadSubmission = EnquiryInput & LeadExtraInput;

export function readLeadSubmission(
  input: unknown,
  opts?: { requireConsent?: boolean; defaultLeadType?: LeadType; defaultSource?: LeadSource },
): LeadSubmission | { error: string } {
  const raw = asRecord(input);
  if (opts?.requireConsent && raw?.consent !== true) {
    return { error: 'Please tick the consent box so we can contact you about your enquiry.' };
  }
  const base = readEnquiry(raw);
  if ('error' in base) return base;

  const leadType: LeadType =
    raw?.leadType === 'corporate' || opts?.defaultLeadType === 'corporate' ? 'corporate' : 'student';
  const utmSource = text(raw?.utmSource ?? raw?.utm_source, 100);
  const utmMedium = text(raw?.utmMedium ?? raw?.utm_medium, 100);
  const utmCampaign = text(raw?.utmCampaign ?? raw?.utm_campaign, 120);
  const referrerCode = text(raw?.referrerCode ?? raw?.referrer_code, 64);

  const rawSource = text(raw?.source, 40).toLowerCase();
  if (rawSource && !oneOf(LEAD_SOURCES, rawSource)) {
    return { error: 'Pick a valid lead source.' };
  }
  const source = inferLeadSource({
    source: rawSource || opts?.defaultSource || 'web',
    utmSource,
    referrerCode,
    leadType,
  });

  const company = text(raw?.company, 120);
  if (leadType === 'corporate' && company.length < 2) {
    return { error: 'Enter your company or organisation’s name.' };
  }

  let headcount: number | null = null;
  if (raw?.headcount !== undefined && raw?.headcount !== null && raw?.headcount !== '') {
    const n = Number(raw.headcount);
    if (!Number.isInteger(n) || n < 1 || n > 100_000) {
      return { error: 'Headcount must be a whole number of learners (1 or more).' };
    }
    headcount = n;
  }

  return {
    ...base,
    leadType,
    source,
    utmSource,
    utmMedium,
    utmCampaign,
    referrerCode,
    company,
    headcount,
    consent: raw?.consent === true ? true : undefined,
  };
}

export function readCorporateEnquiry(raw: unknown): LeadSubmission | { error: string } {
  return readLeadSubmission(raw, {
    requireConsent: true,
    defaultLeadType: 'corporate',
    defaultSource: 'corporate',
  });
}

export function readManualLeadInput(input: unknown, actor: string): LeadSubmission | { error: string } {
  const raw = asRecord(input);
  const parsed = readLeadSubmission(
    { ...raw, source: raw?.source || 'walk_in' },
    { requireConsent: false },
  );
  if ('error' in parsed) return parsed;

  const note = text(raw?.note, 1000);
  const followUp = raw?.followUp || null;
  if (followUp !== null && !isDay(followUp)) {
    return { error: 'Choose a real date to follow up, or leave it empty.' };
  }

  let assignedTo: string | null = actor;
  if (raw?.assignedTo !== undefined) {
    if (raw.assignedTo === null || raw.assignedTo === '') {
      assignedTo = null;
    } else {
      const a = text(raw.assignedTo, 80);
      if (!ASSIGNEE_RE.test(a)) return { error: 'Pick a valid staff member to assign this lead to.' };
      assignedTo = a;
    }
  }

  return {
    ...parsed,
    note,
    followUp,
    assignedTo,
    actor,
    allowUnlistedCourse: true,
    skipDedupe: true,
  };
}

export const submitLead = (lead: LeadSubmission) => addEnquiry(lead);

/** Soft-archive a lead instead of hard-deleting funnel history (O4). */
export async function archiveEnquiry(id: number, actor: string): Promise<string | undefined> {
  const r = await query(
    `UPDATE enquiries
     SET archived_at = NOW(), updated_at = NOW(), updated_by = $2
     WHERE id = $1 AND archived_at IS NULL
     RETURNING name`,
    [id, actor],
  );
  const name = r.rows[0]?.name as string | undefined;
  if (name) {
    await query(
      `INSERT INTO lead_events (enquiry_id, kind, detail, actor) VALUES ($1, 'archived', 'Lead archived', $2)`,
      [id, actor],
    );
  }
  return name;
}

/** Timeline of lead events plus linked WhatsApp Desk messages preview when `desk_chat_id` is set. */
export async function getLeadTimeline(enquiryId: number) {
  const row = (await query('SELECT id, desk_chat_id FROM enquiries WHERE id = $1', [enquiryId])).rows[0];
  if (!row) return null;
  const eventsRes = await query(
    `SELECT id::int, enquiry_id, kind, detail, actor, created_at
     FROM lead_events
     WHERE enquiry_id = $1
     ORDER BY created_at ASC, id ASC`,
    [enquiryId],
  );
  const deskMessages = row.desk_chat_id
    ? (
        await query(
          `SELECT id::int, from_me, body, at, sent_by
           FROM desk_messages
           WHERE chat_id = $1
           ORDER BY at DESC, id DESC
           LIMIT 30`,
          [row.desk_chat_id],
        )
      ).rows.reverse()
    : [];
  return {
    events: eventsRes.rows,
    deskChatId: row.desk_chat_id ?? null,
    deskMessages,
  };
}

/* ── Desk -> Lead automatic sync ──────────────────────────────────────── */

export interface DeskLeadSyncInput {
  chatId: number;
  phone: string;
  name?: string | null;
  course?: string | null;
  note?: string | null;
  message?: string | null;
  fromAi?: boolean;
}

/**
 * Sync a non-student WhatsApp Desk chat into the unified `enquiries` table (`source = 'whatsapp'`,
 * `desk_chat_id = chatId`) and record a `whatsapp_in` event on `lead_events`.
 */
export async function syncDeskLead(input: DeskLeadSyncInput): Promise<{ id: number; isNew: boolean } | null> {
  const phone = visitorPhone(input.phone);
  if (!phone) return null;

  // Current students writing in on WhatsApp are handled in study/support mode, not as prospect leads.
  const existingStudent = await query(
    `SELECT 1 FROM student_contacts WHERE phone = $1
     UNION
     SELECT 1 FROM people WHERE phone = $1 AND cohort <> ''
     LIMIT 1`,
    [phone],
  );
  if (existingStudent.rowCount) return null;

  const typedCourse = text(input.course, 120);
  const matchedCourse = typedCourse
    ? (
        await query(
          `SELECT id, name FROM courses
           WHERE active AND (LOWER(name) = LOWER($1) OR LOWER(COALESCE(slug, '')) = LOWER($1))
           LIMIT 1`,
          [typedCourse],
        )
      ).rows[0]
    : null;
  const courseName = matchedCourse?.name ?? typedCourse;
  const cleanName = text(input.name, 80);
  const cleanNote = text(input.note, 500);
  const cleanMessage = text(input.message, 1000);

  const existing = (
    await query(
      `SELECT id, name, course_id, course, message, note, desk_chat_id
       FROM enquiries
       WHERE archived_at IS NULL
         AND (desk_chat_id = $1 OR (phone = $2 AND status NOT IN ('joined', 'lost')))
       ORDER BY (desk_chat_id = $1) DESC, id DESC
       LIMIT 1`,
      [input.chatId, phone],
    )
  ).rows[0];

  const eventDetail =
    [courseName ? `Course: ${courseName}` : '', cleanNote ? `Note: ${cleanNote}` : '', cleanMessage]
      .filter(Boolean)
      .join(' · ')
      .slice(0, 1000) || 'WhatsApp message received';

  if (existing) {
    const shouldUpgradeName =
      cleanName.length >= 2 &&
      (existing.name.startsWith('WhatsApp ') || Boolean(input.fromAi && cleanName !== existing.name));
    const mergedNote =
      cleanNote && !String(existing.note ?? '').includes(cleanNote)
        ? [existing.note, cleanNote].filter(Boolean).join('\n').slice(0, 1000)
        : existing.note;

    await query(
      `UPDATE enquiries SET
         desk_chat_id = COALESCE(desk_chat_id, $2),
         name = CASE WHEN $3::boolean THEN $4 ELSE name END,
         course_id = COALESCE(course_id, $5),
         course = CASE WHEN course = '' AND $6 <> '' THEN $6 ELSE course END,
         message = CASE WHEN message = '' AND $7 <> '' THEN $7 ELSE message END,
         note = $8,
         updated_at = NOW()
       WHERE id = $1`,
      [
        existing.id,
        input.chatId,
        shouldUpgradeName,
        cleanName,
        matchedCourse?.id ?? null,
        courseName,
        cleanMessage,
        mergedNote ?? '',
      ],
    );

    await query(
      `INSERT INTO lead_events (enquiry_id, kind, detail, actor) VALUES ($1, 'whatsapp_in', $2, 'whatsapp')`,
      [existing.id, eventDetail],
    );
    return { id: existing.id, isNew: false };
  }

  const displayName = cleanName.length >= 2 ? cleanName : `WhatsApp ${phone.slice(-4)}`;
  const insertedId: number = (
    await query(
      `INSERT INTO enquiries (name, phone, course_id, course, message, note, source, desk_chat_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'whatsapp', $7)
       RETURNING id`,
      [displayName, phone, matchedCourse?.id ?? null, courseName, cleanMessage, cleanNote, input.chatId],
    )
  ).rows[0].id;

  await query(
    `INSERT INTO lead_events (enquiry_id, kind, detail, actor) VALUES ($1, 'whatsapp_in', $2, 'whatsapp')`,
    [insertedId, eventDetail],
  );
  return { id: insertedId, isNew: true };
}

/* ── One-click Admit ──────────────────────────────────────────────────── */

export function addMonthsIso(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const maxDay = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const nd = Math.min(d, maxDay);
  return `${ny}-${String(nm).padStart(2, '0')}-${String(nd).padStart(2, '0')}`;
}

/** Split an agreed fee evenly across `instalments` monthly due dates starting `startDay`. */
export function buildDefaultPlan(fee: number, instalments: number, startDay = today()): Instalment[] {
  if (fee <= 0) return [];
  const count = Math.max(1, Math.min(24, Math.min(instalments, fee)));
  const base = Math.floor(fee / count);
  const rem = fee - base * count;
  return Array.from({ length: count }, (_, idx) => ({
    due: idx === 0 ? startDay : addMonthsIso(startDay, idx),
    amount: idx === 0 ? base + rem : base,
  }));
}

export interface AdmitLeadResult {
  userid: string;
  student: RosterStudent;
  enrolmentId: number | null;
}

export async function admitLead(
  enquiryId: number,
  input: unknown,
  caller: { actor: string; canCustomTerms: boolean },
  nowDay = today(),
): Promise<AdmitLeadResult | { error: string; status?: number }> {
  const raw = asRecord(input);
  const enquiry = (
    await query('SELECT * FROM enquiries WHERE id = $1 AND archived_at IS NULL', [enquiryId])
  ).rows[0];
  if (!enquiry) return { error: 'That lead wasn’t found.', status: 404 };
  if (enquiry.converted_userid) {
    return { error: `This lead was already admitted as ${enquiry.converted_userid}.`, status: 409 };
  }

  const username = String(raw?.username ?? '').trim().toLowerCase();
  const cohort = String(raw?.cohort ?? '').trim();
  if (!COHORT_RE.test(cohort)) {
    return { error: 'Pick a valid batch (lowercase letters, digits, - and _, up to 40 characters).' };
  }

  const nameParts = String(enquiry.name ?? '').trim().split(/\s+/).filter(Boolean);
  const firstname = raw?.firstname !== undefined ? String(raw.firstname).trim() : (nameParts[0] ?? '');
  const lastname = raw?.lastname !== undefined ? String(raw.lastname).trim() : nameParts.slice(1).join(' ');
  const email = raw?.email !== undefined ? String(raw.email).trim() : String(enquiry.email ?? '').trim();

  // Validate optional course and terms before creating the student record so a validation error leaves no partial writes.
  let courseRow: { id: number; name: string; fee: number; instalments: number } | null = null;
  let agreedTerms: { fee: number; plan: Instalment[]; note: string } | null = null;
  const rawCouponCode = text(raw?.couponCode ?? raw?.coupon_code, 32).toUpperCase();
  const rawDiscountReason = text(raw?.discountReason ?? raw?.discount_reason, 240);

  if (raw?.courseId !== undefined && raw?.courseId !== null && raw?.courseId !== '') {
    const cid = Number(raw.courseId);
    if (!Number.isInteger(cid) || cid < 1) return { error: 'Pick a valid course from the list.' };
    const found = (
      await query('SELECT id, name, fee, instalments, active FROM courses WHERE id = $1', [cid])
    ).rows[0];
    if (!found || !found.active) return { error: 'That course isn’t active for new admissions.', status: 400 };
    courseRow = found;

    let defaultTargetFee = Number(found.fee);
    if (rawCouponCode) {
      if (!COUPON_CODE_RE.test(rawCouponCode)) {
        return { error: 'Enter a valid coupon code.', status: 400 };
      }
      const coupon = (
        await query(
          `SELECT kind, value, max_uses, used_count, expires_on::text AS expires_on, active
           FROM fee_coupons
           WHERE code = $1`,
          [rawCouponCode],
        )
      ).rows[0];
      if (!coupon || !coupon.active) {
        return { error: `Coupon “${rawCouponCode}” is not active or doesn’t exist.`, status: 400 };
      }
      if (coupon.expires_on && String(coupon.expires_on) < nowDay) {
        return { error: `Coupon “${rawCouponCode}” expired on ${String(coupon.expires_on)}.`, status: 400 };
      }
      if (Number(coupon.max_uses) > 0 && Number(coupon.used_count) >= Number(coupon.max_uses)) {
        return { error: `Coupon “${rawCouponCode}” has reached its usage limit.`, status: 400 };
      }
      defaultTargetFee = computeCouponDiscount(Number(found.fee), {
        kind: coupon.kind as 'flat' | 'percent',
        value: Number(coupon.value),
      }).finalFee;
    }

    const customFeePassed = raw?.fee !== undefined && raw?.fee !== null && raw?.fee !== '';
    const customInstPassed = raw?.instalments !== undefined && raw?.instalments !== null && raw?.instalments !== '';
    const customPlanPassed = Array.isArray(raw?.plan);

    const fee = customFeePassed ? Number(raw.fee) : defaultTargetFee;
    const instalments = customInstPassed ? Number(raw.instalments) : Number(found.instalments);

    const isCustom =
      (customFeePassed && fee !== defaultTargetFee && fee !== Number(found.fee)) ||
      (customInstPassed && instalments !== Number(found.instalments)) ||
      customPlanPassed ||
      (Boolean(rawDiscountReason) && !rawCouponCode);

    if (isCustom && !caller.canCustomTerms) {
      return { error: 'Only an owner or accountant can set custom fee terms during admission.', status: 403 };
    }
    if (!Number.isInteger(fee) || fee < 0 || fee > 10_000_000) {
      return { error: 'The agreed fee must be a whole number of rupees, up to 1 crore.' };
    }
    if (!Number.isInteger(instalments) || instalments < 1 || instalments > 24) {
      return { error: 'Choose 1 to 24 instalments.' };
    }

    const effectiveFee = rawCouponCode && customFeePassed && fee === Number(found.fee) ? defaultTargetFee : fee;
    const plan =
      customPlanPassed && (!rawCouponCode || effectiveFee === fee)
        ? (raw.plan as Instalment[])
        : buildDefaultPlan(effectiveFee, instalments, nowDay);
    const validated = readTerms({ fee: effectiveFee, plan, note: text(raw?.note, 500) });
    if ('error' in validated) return validated;
    agreedTerms = validated;
  }

  // Create walk-in student or link existing person when username matches the same phone.
  let student: RosterStudent;
  const targetUserid = `${username}@pve`;
  const existingPerson = username ? await getPerson(targetUserid) : null;
  if (existingPerson) {
    const existingPhone = existingPerson.phone ? visitorPhone(existingPerson.phone) : null;
    const enquiryPhone = visitorPhone(enquiry.phone);
    if (!existingPhone || !enquiryPhone || existingPhone !== enquiryPhone) {
      return { error: `A student called “${username}” already exists.`, status: 409 };
    }
    await query('INSERT INTO batches (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [cohort]);
    await query('UPDATE people SET cohort = $2, updated_at = NOW() WHERE userid = $1', [existingPerson.userid, cohort]);
    student = (await getPerson(existingPerson.userid))!;
  } else {
    const created = await createWalkInStudent(
      { username, firstname, lastname, email, phone: enquiry.phone, cohort },
      caller.actor,
    );
    if ('error' in created) return created;
    student = created.student;
  }

  let enrolmentId: number | null = null;
  if (courseRow && agreedTerms) {
    const displayName = `${student.firstname} ${student.lastname}`.trim() || student.username;
    try {
      if (rawCouponCode) {
        const out = await enrolWithCoupon(
          { userid: student.userid, student: displayName, batch: student.cohort },
          courseRow.id,
          {
            fee: agreedTerms.fee,
            plan: agreedTerms.plan,
            note: agreedTerms.note,
            couponCode: rawCouponCode,
            discountReason: rawDiscountReason,
          },
          caller.actor,
          nowDay,
        );
        if ('error' in out) return { error: out.error, status: out.status ?? 400 };
        enrolmentId = out.id;
      } else {
        enrolmentId = await enrol(
          { userid: student.userid, student: displayName, batch: student.cohort },
          courseRow.id,
          agreedTerms,
          caller.actor,
          { discountReason: rawDiscountReason },
        );
      }
    } catch (e) {
      if ((e as { code?: string }).code !== '23505') throw e;
      const existingEnrol = (
        await query(
          `SELECT id FROM enrolments WHERE userid = $1 AND course_id = $2 AND status = 'active' LIMIT 1`,
          [student.userid, courseRow.id],
        )
      ).rows[0];
      enrolmentId = existingEnrol?.id ?? null;
    }
  }

  await query(
    `UPDATE enquiries SET
       status = 'joined',
       converted_userid = $2,
       course_id = COALESCE($3, course_id),
       course = CASE WHEN $4 <> '' THEN $4 ELSE course END,
       first_responded_at = COALESCE(first_responded_at, NOW()),
       updated_at = NOW(),
       updated_by = $5
     WHERE id = $1`,
    [enquiryId, student.userid, courseRow?.id ?? null, courseRow?.name ?? '', caller.actor],
  );

  const admitDetail = [
    `Admitted as ${student.userid} (${student.cohort})`,
    courseRow ? `Course: ${courseRow.name}` : '',
    enrolmentId ? `Enrolment #${enrolmentId}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  await query(
    `INSERT INTO lead_events (enquiry_id, kind, detail, actor) VALUES ($1, 'admitted', $2, $3)`,
    [enquiryId, admitDetail, caller.actor],
  );

  const displayName = `${student.firstname} ${student.lastname}`.trim() || student.username;
  const effectiveReferrerCode =
    text(raw?.referrerCode ?? raw?.referrer_code, 64) || String(enquiry.referrer_code ?? '');
  await linkReferralOnAdmit({
    enquiryId,
    referredUserid: student.userid,
    referredName: displayName,
    referrerCode: effectiveReferrerCode,
  }).catch((err) => logger.warn(`Referral admit link for enquiry ${enquiryId} failed: ${(err as Error).message}`));

  return { userid: student.userid, student, enrolmentId };
}

/* ── 2. Batches metadata ──────────────────────────────────────────────── */

export interface BatchMetaInput {
  courseId: number | null;
  startsOn: string | null;
  endsOn: string | null;
  timing: string;
  mode: Mode;
  capacity: number;
  trainer: string;
  listed: boolean;
  comment?: string;
}

export function readBatchMeta(input: unknown): BatchMetaInput | { error: string } {
  const raw = asRecord(input);
  const rawCourse = raw?.courseId ?? raw?.course_id ?? null;
  const courseId = rawCourse === '' || rawCourse === null ? null : Number(rawCourse);
  if (courseId !== null && (!Number.isInteger(courseId) || courseId < 1)) {
    return { error: 'Pick a valid course from the list, or leave it unassigned.' };
  }

  const rawStart = raw?.startsOn ?? raw?.starts_on ?? null;
  const startsOn = rawStart === '' || rawStart === null ? null : rawStart;
  if (startsOn !== null && !isDay(startsOn)) {
    return { error: 'Choose a valid batch start date (YYYY-MM-DD), or leave it empty.' };
  }

  const rawEnd = raw?.endsOn ?? raw?.ends_on ?? null;
  const endsOn = rawEnd === '' || rawEnd === null ? null : rawEnd;
  if (endsOn !== null && !isDay(endsOn)) {
    return { error: 'Choose a valid batch end date (YYYY-MM-DD), or leave it empty.' };
  }
  if (startsOn && endsOn && endsOn < startsOn) {
    return { error: 'The batch end date cannot be before its start date.' };
  }

  const mode: Mode = oneOf(MODES, raw?.mode) ? raw.mode : 'both';
  const capacity = raw?.capacity === undefined || raw?.capacity === '' ? 0 : Number(raw.capacity);
  if (!Number.isInteger(capacity) || capacity < 0 || capacity > 500) {
    return { error: 'Batch capacity must be a whole number from 0 (no cap) to 500.' };
  }

  const out: BatchMetaInput = {
    courseId,
    startsOn,
    endsOn,
    timing: text(raw?.timing, 120),
    mode,
    capacity,
    trainer: text(raw?.trainer, 120),
    listed: raw?.listed === true,
  };
  if (typeof raw?.comment === 'string') out.comment = text(raw.comment, 200);
  return out;
}

export async function listAdminBatches(pveApiOrNull?: Pve | null) {
  const [, students] = await Promise.all([
    listRosterCohorts(pveApiOrNull),
    listRosterStudents(pveApiOrNull),
  ]);
  const counts = new Map<string, number>();
  for (const s of students) {
    if (s.cohort) counts.set(s.cohort, (counts.get(s.cohort) ?? 0) + 1);
  }

  const rows = (
    await query(
      `SELECT b.id, b.comment, b.course_id,
              COALESCE(c.name, '') AS course_name, COALESCE(c.slug, '') AS course_slug,
              b.starts_on::text AS starts_on, b.ends_on::text AS ends_on,
              b.timing, b.mode, b.capacity, b.trainer, b.listed, b.updated_at
       FROM batches b
       LEFT JOIN courses c ON c.id = b.course_id
       ORDER BY b.starts_on ASC NULLS LAST, b.id ASC`,
    )
  ).rows;

  return rows.map((b) => {
    const enrolledCount = counts.get(b.id) ?? 0;
    const seatsLeft = b.capacity > 0 ? Math.max(0, b.capacity - enrolledCount) : null;
    return {
      ...b,
      enrolledCount,
      seatsLeft,
    };
  });
}

export async function saveBatchMeta(
  id: string,
  meta: BatchMetaInput,
  pveApiOrNull?: Pve | null,
): Promise<{ batch: Record<string, unknown> } | { error: string; status: number }> {
  if (meta.courseId !== null) {
    const exists = await query('SELECT 1 FROM courses WHERE id = $1', [meta.courseId]);
    if (!exists.rowCount) return { error: 'That course doesn’t exist.', status: 404 as const };
  }

  await query(
    `INSERT INTO batches (id, comment, course_id, starts_on, ends_on, timing, mode, capacity, trainer, listed, updated_at)
     VALUES ($1, COALESCE($2, ''), $3, $4, $5, $6, $7, $8, $9, $10, NOW())
     ON CONFLICT (id) DO UPDATE SET
       comment = COALESCE($2, batches.comment),
       course_id = $3,
       starts_on = $4,
       ends_on = $5,
       timing = $6,
       mode = $7,
       capacity = $8,
       trainer = $9,
       listed = $10,
       updated_at = NOW()`,
    [
      id,
      meta.comment ?? null,
      meta.courseId,
      meta.startsOn,
      meta.endsOn,
      meta.timing,
      meta.mode,
      meta.capacity,
      meta.trainer,
      meta.listed,
    ],
  );

  const all = await listAdminBatches(pveApiOrNull);
  return { batch: all.find((b) => b.id === id)! };
}

export async function listPublicUpcomingBatches(courseId?: number) {
  const rows = (
    await query(
      `SELECT b.id, b.comment, b.course_id,
              COALESCE(c.name, '') AS course_name, COALESCE(c.slug, '') AS course_slug,
              b.starts_on::text AS starts_on, b.ends_on::text AS ends_on,
              b.timing, b.mode, b.capacity, b.trainer,
              COALESCE(p.cnt, 0)::int AS enrolled_count
       FROM batches b
       LEFT JOIN courses c ON c.id = b.course_id
       LEFT JOIN (SELECT cohort, COUNT(*)::int AS cnt FROM people WHERE cohort <> '' GROUP BY cohort) p ON p.cohort = b.id
       WHERE b.listed = TRUE
         AND (b.ends_on IS NULL OR b.ends_on >= CURRENT_DATE)
         AND (c.id IS NULL OR (c.active AND c.listed))
         AND ($1::int IS NULL OR b.course_id = $1)
       ORDER BY b.starts_on ASC NULLS LAST, b.id ASC`,
      [courseId ?? null],
    )
  ).rows;

  return rows.map((b) => {
    const seatsLeft = b.capacity > 0 ? Math.max(0, b.capacity - b.enrolled_count) : null;
    return {
      id: b.id,
      comment: b.comment,
      course_id: b.course_id,
      course_name: b.course_name,
      course_slug: b.course_slug,
      starts_on: b.starts_on,
      ends_on: b.ends_on,
      timing: b.timing,
      mode: b.mode,
      capacity: b.capacity,
      trainer: b.trainer,
      enrolledCount: b.enrolled_count,
      seatsLeft,
      seats_left: seatsLeft,
    };
  });
}

/* ── 3. Demo Slots & Bookings ─────────────────────────────────────────── */

export const DEMO_BOOKING_STATUSES = ['booked', 'attended', 'no_show', 'cancelled'] as const;
export type DemoBookingStatus = (typeof DEMO_BOOKING_STATUSES)[number];

export interface DemoSlotInput {
  courseId: number | null;
  title: string;
  startsAt: Date;
  durationMinutes: number;
  mode: Mode;
  meetingLink: string;
  trainer: string;
  seats: number;
  active: boolean;
}

export function readDemoSlot(input: unknown): DemoSlotInput | { error: string } {
  const raw = asRecord(input);
  const title = text(raw?.title, 160);
  if (title.length < 2) return { error: 'Give the demo session a title, for example “Free RHCSA Live Demo”.' };

  const rawCourse = raw?.courseId ?? raw?.course_id ?? null;
  const courseId = rawCourse === '' || rawCourse === null ? null : Number(rawCourse);
  if (courseId !== null && (!Number.isInteger(courseId) || courseId < 1)) {
    return { error: 'Pick a valid course from the list, or leave it general.' };
  }

  const rawStarts = raw?.startsAt ?? raw?.starts_at;
  const startsAt = new Date(typeof rawStarts === 'string' ? rawStarts : NaN);
  if (Number.isNaN(startsAt.getTime()) || startsAt.getUTCFullYear() < 2020 || startsAt.getUTCFullYear() > 2100) {
    return { error: 'Choose the date and time the demo starts.' };
  }

  const durationMinutes = Number(raw?.durationMinutes ?? raw?.duration_minutes ?? 60);
  if (!Number.isInteger(durationMinutes) || durationMinutes < 15 || durationMinutes > 360) {
    return { error: 'Demo duration must be between 15 and 360 minutes.' };
  }

  const mode: Mode = oneOf(MODES, raw?.mode) ? raw.mode : 'both';
  const meetingLink = text(raw?.meetingLink ?? raw?.meeting_link, 300);
  if (meetingLink && !LINK_RE.test(meetingLink)) {
    return { error: 'The meeting link must start with https://' };
  }

  const seats = Number(raw?.seats ?? 25);
  if (!Number.isInteger(seats) || seats < 1 || seats > 500) {
    return { error: 'Seats must be a whole number from 1 to 500.' };
  }

  return {
    courseId,
    title,
    startsAt,
    durationMinutes,
    mode,
    meetingLink,
    trainer: text(raw?.trainer, 120),
    seats,
    active: raw?.active !== false,
  };
}

export async function listAdminDemos() {
  const [slots, bookings] = await Promise.all([
    query(
      `SELECT s.id, s.course_id, COALESCE(c.name, '') AS course_name, COALESCE(c.slug, '') AS course_slug,
              s.title, s.starts_at, s.duration_minutes, s.mode, s.meeting_link, s.trainer,
              s.seats, s.active, s.created_by, s.created_at,
              COUNT(b.*) FILTER (WHERE b.status IN ('booked', 'attended'))::int AS booked,
              GREATEST(0, s.seats - COUNT(b.*) FILTER (WHERE b.status IN ('booked', 'attended'))::int)::int AS seats_left
       FROM demo_slots s
       LEFT JOIN courses c ON c.id = s.course_id
       LEFT JOIN demo_bookings b ON b.slot_id = s.id
       GROUP BY s.id, c.name, c.slug
       ORDER BY s.starts_at DESC, s.id DESC`,
    ),
    query(
      `SELECT b.id, b.slot_id, b.enquiry_id, s.title AS slot_title, s.starts_at,
              b.name, b.phone, b.email, b.status, b.reminded_at, b.created_at
       FROM demo_bookings b
       JOIN demo_slots s ON s.id = b.slot_id
       ORDER BY s.starts_at DESC, b.id DESC`,
    ),
  ]);
  return { slots: slots.rows, bookings: bookings.rows };
}

export async function listPublicDemoSlots(courseId?: number) {
  const rows = (
    await query(
      `SELECT s.id, s.course_id, COALESCE(c.name, '') AS course_name, COALESCE(c.slug, '') AS course_slug,
              s.title, s.starts_at, s.duration_minutes, s.mode, s.trainer, s.seats,
              COUNT(b.*) FILTER (WHERE b.status IN ('booked', 'attended'))::int AS booked,
              GREATEST(0, s.seats - COUNT(b.*) FILTER (WHERE b.status IN ('booked', 'attended'))::int)::int AS seats_left
       FROM demo_slots s
       LEFT JOIN courses c ON c.id = s.course_id
       LEFT JOIN demo_bookings b ON b.slot_id = s.id
       WHERE s.active = TRUE
         AND s.starts_at > NOW()
         AND ($1::int IS NULL OR s.course_id = $1 OR s.course_id IS NULL)
       GROUP BY s.id, c.name, c.slug
       ORDER BY s.starts_at ASC, s.id ASC
       LIMIT 30`,
      [courseId ?? null],
    )
  ).rows;
  return rows.map((s) => ({
    ...s,
    seatsLeft: s.seats_left,
  }));
}

export async function saveDemoSlot(id: number | null, s: DemoSlotInput, actor: string): Promise<number | null> {
  if (s.courseId !== null) {
    const exists = await query('SELECT 1 FROM courses WHERE id = $1', [s.courseId]);
    if (!exists.rowCount) throw Object.assign(new Error('Course not found'), { code: '23503' });
  }
  if (id === null) {
    const r = await query(
      `INSERT INTO demo_slots (course_id, title, starts_at, duration_minutes, mode, meeting_link, trainer, seats, active, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id`,
      [
        s.courseId,
        s.title,
        s.startsAt.toISOString(),
        s.durationMinutes,
        s.mode,
        s.meetingLink,
        s.trainer,
        s.seats,
        s.active,
        actor,
      ],
    );
    return r.rows[0].id as number;
  }
  const r = await query(
    `UPDATE demo_slots
     SET course_id = $1, title = $2, starts_at = $3, duration_minutes = $4, mode = $5,
         meeting_link = $6, trainer = $7, seats = $8, active = $9
     WHERE id = $10
     RETURNING id`,
    [
      s.courseId,
      s.title,
      s.startsAt.toISOString(),
      s.durationMinutes,
      s.mode,
      s.meetingLink,
      s.trainer,
      s.seats,
      s.active,
      id,
    ],
  );
  return r.rows[0]?.id ?? null;
}

export const deleteDemoSlot = async (id: number): Promise<string | undefined> =>
  (await query('DELETE FROM demo_slots WHERE id = $1 RETURNING title', [id])).rows[0]?.title;

export async function updateDemoBookingStatus(
  id: number,
  rawStatus: unknown,
  actor: string,
): Promise<{ name: string; status: DemoBookingStatus } | { error: string; status?: number }> {
  if (!oneOf(DEMO_BOOKING_STATUSES, rawStatus)) {
    return { error: 'Choose booked, attended, no_show or cancelled.' };
  }
  const r = await query(
    'UPDATE demo_bookings SET status = $2 WHERE id = $1 RETURNING name, enquiry_id',
    [id, rawStatus],
  );
  if (!r.rows[0]) return { error: 'That demo booking wasn’t found.', status: 404 };

  const enquiryId = r.rows[0].enquiry_id as number | null;
  if (enquiryId && (rawStatus === 'attended' || rawStatus === 'no_show' || rawStatus === 'cancelled')) {
    await query(
      `INSERT INTO lead_events (enquiry_id, kind, detail, actor) VALUES ($1, $2, $3, $4)`,
      [enquiryId, `demo_${rawStatus}`, `Demo booking marked ${rawStatus}`, actor],
    );
    if (rawStatus === 'attended') {
      await query(
        'UPDATE enquiries SET first_responded_at = COALESCE(first_responded_at, NOW()), updated_at = NOW() WHERE id = $1',
        [enquiryId],
      );
    }
  }
  return { name: r.rows[0].name as string, status: rawStatus };
}

export interface DemoBookingInput {
  name: string;
  phone: string;
  email: string;
  source: LeadSource;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  referrerCode: string;
}

export function readDemoBookingInput(raw: unknown): DemoBookingInput | { error: string } {
  const lead = readLeadSubmission(raw, { requireConsent: true });
  if ('error' in lead) return lead;
  return {
    name: lead.name,
    phone: lead.phone,
    email: lead.email,
    source: lead.source ?? 'web',
    utmSource: lead.utmSource ?? '',
    utmMedium: lead.utmMedium ?? '',
    utmCampaign: lead.utmCampaign ?? '',
    referrerCode: lead.referrerCode ?? '',
  };
}

export interface BookedDemoInfo {
  bookingId: number;
  enquiryId: number;
  name: string;
  phone: string;
  title: string;
  startsAt: string;
  mode: string;
  meetingLink: string;
}

const IST_DATE_TIME = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
});

export async function bookDemoSlot(
  slotId: number,
  input: DemoBookingInput,
): Promise<BookedDemoInfo | { error: string; status?: number }> {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const slot = (
      await client.query(
        `SELECT id, course_id, title, starts_at, mode, meeting_link, seats, active,
                (starts_at > NOW()) AS upcoming
         FROM demo_slots
         WHERE id = $1
         FOR UPDATE`,
        [slotId],
      )
    ).rows[0];

    if (!slot || !slot.active || !slot.upcoming) {
      await client.query('ROLLBACK');
      return { error: 'This demo session is no longer open for booking.', status: 409 };
    }

    const existingBooking = (
      await client.query(
        'SELECT id, status FROM demo_bookings WHERE slot_id = $1 AND phone = $2 FOR UPDATE',
        [slotId, input.phone],
      )
    ).rows[0];
    if (existingBooking && existingBooking.status !== 'cancelled') {
      await client.query('ROLLBACK');
      return { error: 'You already have a seat reserved for this demo session.', status: 409 };
    }

    const taken = (
      await client.query(
        `SELECT COUNT(*)::int AS n FROM demo_bookings
         WHERE slot_id = $1 AND status IN ('booked', 'attended')`,
        [slotId],
      )
    ).rows[0].n;
    if (taken >= slot.seats) {
      await client.query('ROLLBACK');
      return { error: 'All seats in this demo session are taken. Pick another slot or send an enquiry.', status: 409 };
    }

    const courseRow = slot.course_id
      ? (await client.query('SELECT id, name FROM courses WHERE id = $1', [slot.course_id])).rows[0]
      : null;

    const openLead = (
      await client.query(
        `SELECT id FROM enquiries
         WHERE phone = $1 AND archived_at IS NULL AND status NOT IN ('joined', 'lost')
         ORDER BY id DESC LIMIT 1
         FOR UPDATE`,
        [input.phone],
      )
    ).rows[0];

    let enquiryId: number;
    if (openLead) {
      enquiryId = openLead.id;
      await client.query(
        `UPDATE enquiries SET
           status = 'demo',
           name = COALESCE(NULLIF($2, ''), name),
           email = COALESCE(NULLIF($3, ''), email),
           course_id = COALESCE(course_id, $4),
           course = CASE WHEN course = '' AND $5 <> '' THEN $5 ELSE course END,
           utm_source = COALESCE(NULLIF($6, ''), utm_source),
           utm_medium = COALESCE(NULLIF($7, ''), utm_medium),
           utm_campaign = COALESCE(NULLIF($8, ''), utm_campaign),
           referrer_code = COALESCE(NULLIF($9, ''), referrer_code),
           consent_at = COALESCE(consent_at, NOW()),
           consent_version = CASE WHEN consent_version = '' THEN $10 ELSE consent_version END,
           updated_at = NOW()
         WHERE id = $1`,
        [
          enquiryId,
          input.name,
          input.email,
          courseRow?.id ?? null,
          courseRow?.name ?? '',
          input.utmSource,
          input.utmMedium,
          input.utmCampaign,
          input.referrerCode,
          CONSENT_VERSION,
        ],
      );
    } else {
      enquiryId = (
        await client.query(
          `INSERT INTO enquiries (
             name, phone, email, course_id, course, status, source,
             utm_source, utm_medium, utm_campaign, referrer_code,
             consent_at, consent_version
           )
           VALUES ($1, $2, $3, $4, $5, 'demo', $6, $7, $8, $9, $10, NOW(), $11)
           RETURNING id`,
          [
            input.name,
            input.phone,
            input.email,
            courseRow?.id ?? null,
            courseRow?.name ?? '',
            input.source,
            input.utmSource,
            input.utmMedium,
            input.utmCampaign,
            input.referrerCode,
            CONSENT_VERSION,
          ],
        )
      ).rows[0].id;
    }

    await client.query(
      `INSERT INTO lead_events (enquiry_id, kind, detail, actor)
       VALUES ($1, 'demo_booked', $2, 'visitor')`,
      [enquiryId, `Booked demo: ${slot.title} (${IST_DATE_TIME.format(new Date(slot.starts_at))} IST)`],
    );

    const bookingId: number = existingBooking
      ? (
          await client.query(
            `UPDATE demo_bookings
             SET enquiry_id = $2, name = $3, email = $4, status = 'booked', reminded_at = NULL
             WHERE id = $1
             RETURNING id`,
            [existingBooking.id, enquiryId, input.name, input.email],
          )
        ).rows[0].id
      : (
          await client.query(
            `INSERT INTO demo_bookings (slot_id, enquiry_id, name, phone, email, status)
             VALUES ($1, $2, $3, $4, $5, 'booked')
             RETURNING id`,
            [slotId, enquiryId, input.name, input.phone, input.email],
          )
        ).rows[0].id;

    await client.query('COMMIT');
    return {
      bookingId,
      enquiryId,
      name: input.name,
      phone: input.phone,
      title: String(slot.title),
      startsAt: new Date(slot.starts_at).toISOString(),
      mode: String(slot.mode),
      meetingLink: String(slot.meeting_link ?? ''),
    };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function queueDemoBookingAlerts(
  info: BookedDemoInfo,
  cfg = settings().institute,
  resolveSender: (id?: string) => Promise<WaNumber | { error: string }> = (id) =>
    id ? readySender(id) : defaultReadySender(),
): Promise<number> {
  const sender = await resolveSender(cfg.enquiryNumberId || undefined);
  if ('error' in sender) return 0;

  const whenIst = `${IST_DATE_TIME.format(new Date(info.startsAt))} IST`;
  const instName = cfg.name || 'our institute';
  const linkPart = info.meetingLink ? `\nJoin link: ${info.meetingLink}` : '';
  const visitorBody = `Hi ${info.name}, your seat is booked for “${info.title}” at ${instName} on ${whenIst}.${linkPart}`;
  const staffBody = `Demo booked: ${info.name} (+${info.phone}) for “${info.title}” on ${whenIst}.`;

  const optedOut = (await query('SELECT 1 FROM student_contacts WHERE phone = $1 AND opted_out', [info.phone])).rowCount;
  const recipients: Recipient[] = [];
  if (!optedOut) {
    recipients.push({ userid: `demo:${info.bookingId}`, name: info.name, phone: info.phone, body: visitorBody });
  }
  for (const p of cfg.staffPhones) {
    recipients.push({ userid: `staff:${p}`, name: 'Staff', phone: p, body: staffBody });
  }
  if (!recipients.length) return 0;

  await createBroadcast(sender, visitorBody, recipients, 'Exam Lab (demo booking)');
  return recipients.length;
}

/* ── 4. Scheduler tick: 15-min lead escalation & 1-hr demo reminders ─── */

export async function runLeadsTick(opts?: {
  now?: Date;
  resolveSender?: (id?: string) => Promise<WaNumber | { error: string }>;
}): Promise<{ escalated: number; demoReminders: number }> {
  const now = opts?.now ?? new Date();
  const nowIso = now.toISOString();
  const cfg = settings().institute;
  const pickSender =
    opts?.resolveSender ??
    ((id?: string) => (id ? readySender(id) : defaultReadySender()));

  let escalatedCount = 0;
  // 09:00..20:00 IST (UTC + 5h30m)
  const istDate = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const istHour = istDate.getUTCHours();
  if (istHour >= 9 && istHour < 20) {
    const overdueLeads = (
      await query(
        `UPDATE enquiries
         SET escalated_at = $1::timestamptz
         WHERE status = 'new'
           AND archived_at IS NULL
           AND first_responded_at IS NULL
           AND escalated_at IS NULL
           AND created_at <= $1::timestamptz - interval '15 minutes'
         RETURNING id, name, phone, course, source`,
        [nowIso],
      )
    ).rows;

    for (const lead of overdueLeads) {
      escalatedCount++;
      await query(
        `INSERT INTO lead_events (enquiry_id, kind, detail, actor)
         VALUES ($1, 'escalated', 'Unanswered for 15 minutes during working hours', 'system')`,
        [lead.id],
      );

      for (const owner of settings().owners) {
        await recordInAppNotification({
          event: 'enquiry.staff_alert',
          userid: owner,
          title: `Unanswered lead: ${lead.name}`,
          body: `${lead.name} (+${lead.phone}) asked about ${lead.course || 'courses'} 15+ minutes ago and has not had a response yet.`,
          link: '/admin/enquiries',
          dedupeKey: `lead.escalate:${lead.id}:${owner}`,
        }).catch(() => {});
      }

      if (cfg.staffPhones.length) {
        const sender = await pickSender(cfg.enquiryNumberId || undefined);
        if (!('error' in sender)) {
          const alertText = `Escalation (15m unanswered): ${lead.name}, +${lead.phone}, ${lead.course || 'general enquiry'} (${lead.source}).`;
          const recipients: Recipient[] = cfg.staffPhones.map((p) => ({
            userid: `escalate:${lead.id}:${p}`,
            name: 'Staff',
            phone: p,
            body: alertText,
          }));
          await createBroadcast(sender, alertText, recipients, 'Exam Lab (lead escalation)').catch((e) =>
            logger.warn(`Lead ${lead.id} escalation WhatsApp failed: ${(e as Error).message}`),
          );
        }
      }
    }
  }

  // 1-hour demo reminders for booked upcoming demo slots
  let demoReminders = 0;
  const dueDemos = (
    await query(
      `UPDATE demo_bookings b
       SET reminded_at = $1::timestamptz
       FROM demo_slots s
       WHERE b.slot_id = s.id
         AND b.status = 'booked'
         AND b.reminded_at IS NULL
         AND s.active = TRUE
         AND s.starts_at > $1::timestamptz
         AND s.starts_at <= $1::timestamptz + interval '60 minutes'
       RETURNING b.id, b.enquiry_id, b.name, b.phone, s.title, s.starts_at, s.meeting_link`,
      [nowIso],
    )
  ).rows;

  if (dueDemos.length) {
    const sender = await pickSender(cfg.enquiryNumberId || undefined);
    const canSendWa = !('error' in sender);
    for (const d of dueDemos) {
      demoReminders++;
      const whenIst = `${IST_DATE_TIME.format(new Date(d.starts_at))} IST`;
      if (d.enquiry_id) {
        await query(
          `INSERT INTO lead_events (enquiry_id, kind, detail, actor)
           VALUES ($1, 'demo_reminded', $2, 'system')`,
          [d.enquiry_id, `1-hour reminder queued for ${d.title}`],
        );
      }
      if (canSendWa) {
        const optedOut = (await query('SELECT 1 FROM student_contacts WHERE phone = $1 AND opted_out', [d.phone])).rowCount;
        if (!optedOut) {
          const linkLine = d.meeting_link ? ` Join: ${d.meeting_link}` : '';
          const body = `Reminder: Your demo “${d.title}” starts soon at ${whenIst}.${linkLine}`;
          await createBroadcast(
            sender as WaNumber,
            body,
            [{ userid: `demo-remind:${d.id}`, name: d.name, phone: d.phone, body }],
            'Exam Lab (demo reminder)',
          ).catch((e) => logger.warn(`Demo booking ${d.id} reminder failed: ${(e as Error).message}`));
        }
      }
    }
  }

  return { escalated: escalatedCount, demoReminders };
}

/* ── 5. Public Trust Signals: live stats, trainers & testimonials ────── */

export interface PublicStats {
  verifiedCertificates: number;
  redhatPassRatePct: number | null;
  placementsCount: number;
}

export async function computePublicStats(force = false): Promise<PublicStats | null> {
  if (!force && settings().institute.showLiveStats === false) return null;
  const [certsRes, examsRes, placementsRes] = await Promise.all([
    query('SELECT COUNT(*)::int AS n FROM certificates WHERE revoked_at IS NULL'),
    query(
      `SELECT COUNT(*) FILTER (WHERE result = 'pass')::int AS passed,
              COUNT(*) FILTER (WHERE result IN ('pass', 'fail'))::int AS decided
       FROM exam_bookings
       WHERE status <> 'cancelled'`,
    ),
    query(`SELECT COUNT(*)::int AS n FROM placement_applications WHERE status IN ('offered', 'placed')`),
  ]);
  const passed = Number(examsRes.rows[0]?.passed ?? 0);
  const decided = Number(examsRes.rows[0]?.decided ?? 0);
  return {
    verifiedCertificates: Number(certsRes.rows[0]?.n ?? 0),
    redhatPassRatePct: decided >= 1 ? Math.round((passed / decided) * 100) : null,
    placementsCount: Number(placementsRes.rows[0]?.n ?? 0),
  };
}

export interface PublicTrainerInput {
  name: string;
  title: string;
  certifications: string;
  experienceYears: number;
  bio: string;
  photoUrl: string;
  sortOrder: number;
  listed: boolean;
}

export function readPublicTrainer(input: unknown): PublicTrainerInput | { error: string } {
  const raw = asRecord(input);
  const name = text(raw?.name, 120);
  if (name.length < 2) return { error: 'Enter the trainer’s name.' };
  const experienceYears = Number(raw?.experienceYears ?? raw?.experience_years ?? 0);
  if (!Number.isInteger(experienceYears) || experienceYears < 0 || experienceYears > 60) {
    return { error: 'Experience years must be a whole number from 0 to 60.' };
  }
  const photoUrl = text(raw?.photoUrl ?? raw?.photo_url, 400);
  if (photoUrl && !ASSET_URL_RE.test(photoUrl)) {
    return { error: 'Trainer photo URL must start with https:// or /.' };
  }
  const sortOrder = Number(raw?.sortOrder ?? raw?.sort_order ?? 0);
  if (!Number.isInteger(sortOrder) || sortOrder < -100 || sortOrder > 1000) {
    return { error: 'Sort order must be a whole number between -100 and 1000.' };
  }
  return {
    name,
    title: text(raw?.title, 160),
    certifications: text(raw?.certifications, 300),
    experienceYears,
    bio: text(raw?.bio, 1500),
    photoUrl,
    sortOrder,
    listed: raw?.listed !== false,
  };
}

export const listAdminTrainers = async () =>
  (await query('SELECT * FROM public_trainers ORDER BY sort_order ASC, id ASC')).rows;

export const listPublicTrainers = async () =>
  (
    await query(
      `SELECT id, name, title, certifications, experience_years, bio, photo_url, sort_order
       FROM public_trainers
       WHERE listed = TRUE
       ORDER BY sort_order ASC, id ASC`,
    )
  ).rows;

export async function savePublicTrainer(id: number | null, t: PublicTrainerInput): Promise<number | null> {
  const vals = [t.name, t.title, t.certifications, t.experienceYears, t.bio, t.photoUrl, t.sortOrder, t.listed];
  if (id === null) {
    return (
      await query(
        `INSERT INTO public_trainers (name, title, certifications, experience_years, bio, photo_url, sort_order, listed)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        vals,
      )
    ).rows[0].id as number;
  }
  return (
    (
      await query(
        `UPDATE public_trainers
         SET name = $1, title = $2, certifications = $3, experience_years = $4,
             bio = $5, photo_url = $6, sort_order = $7, listed = $8
         WHERE id = $9 RETURNING id`,
        [...vals, id],
      )
    ).rows[0]?.id ?? null
  );
}

export const deletePublicTrainer = async (id: number): Promise<string | undefined> =>
  (await query('DELETE FROM public_trainers WHERE id = $1 RETURNING name', [id])).rows[0]?.name;

export interface PublicTestimonialInput {
  studentName: string;
  roleCompany: string;
  course: string;
  quote: string;
  rating: number;
  verifiedCode: string;
  listed: boolean;
}

export function readPublicTestimonial(input: unknown): PublicTestimonialInput | { error: string } {
  const raw = asRecord(input);
  const studentName = text(raw?.studentName ?? raw?.student_name, 120);
  if (studentName.length < 2) return { error: 'Enter the student’s name.' };
  const quote = text(raw?.quote, 1200);
  if (quote.length < 10) return { error: 'Write a quote of at least 10 characters.' };
  const rating = Number(raw?.rating ?? 5);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return { error: 'Rating must be 1 to 5 stars.' };
  }
  const verifiedCode = text(raw?.verifiedCode ?? raw?.verified_code, 30).toUpperCase();
  if (verifiedCode && !CODE_RE.test(verifiedCode)) {
    return { error: 'Verified certificate code must match XXXX-XXXX-XXXX, or be left empty.' };
  }
  return {
    studentName,
    roleCompany: text(raw?.roleCompany ?? raw?.role_company, 160),
    course: text(raw?.course, 120),
    quote,
    rating,
    verifiedCode,
    listed: raw?.listed !== false,
  };
}

export const listAdminTestimonials = async () =>
  (await query('SELECT * FROM public_testimonials ORDER BY id DESC')).rows;

export const listPublicTestimonials = async () =>
  (
    await query(
      `SELECT id, student_name, role_company, course, quote, rating, verified_code, created_at
       FROM public_testimonials
       WHERE listed = TRUE
       ORDER BY id DESC
       LIMIT 50`,
    )
  ).rows;

export async function savePublicTestimonial(id: number | null, t: PublicTestimonialInput): Promise<number | null> {
  const vals = [t.studentName, t.roleCompany, t.course, t.quote, t.rating, t.verifiedCode, t.listed];
  if (id === null) {
    return (
      await query(
        `INSERT INTO public_testimonials (student_name, role_company, course, quote, rating, verified_code, listed)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        vals,
      )
    ).rows[0].id as number;
  }
  return (
    (
      await query(
        `UPDATE public_testimonials
         SET student_name = $1, role_company = $2, course = $3, quote = $4,
             rating = $5, verified_code = $6, listed = $7
         WHERE id = $8 RETURNING id`,
        [...vals, id],
      )
    ).rows[0]?.id ?? null
  );
}

export const deletePublicTestimonial = async (id: number): Promise<string | undefined> =>
  (await query('DELETE FROM public_testimonials WHERE id = $1 RETURNING student_name', [id])).rows[0]?.student_name;

/* ── 6. Public Home, Course Detail & SEO (sitemap.xml / robots.txt) ──── */

export async function getPublicHome() {
  const [courses, upcomingBatches, demoSlots, stats, trainers, testimonials] = await Promise.all([
    catalogue(),
    listPublicUpcomingBatches(),
    listPublicDemoSlots(),
    computePublicStats(false),
    listPublicTrainers(),
    listPublicTestimonials(),
  ]);
  return {
    institute: publicInstitute(settings().institute),
    courses,
    upcomingBatches,
    demoSlots,
    stats,
    trainers,
    testimonials,
  };
}

export async function getPublicCourseBySlug(slugOrId: string) {
  const clean = String(slugOrId ?? '').trim().toLowerCase();
  if (!clean) return null;
  const numericId = /^[1-9]\d{0,8}$/.test(clean) ? Number(clean) : null;
  if (numericId === null && !COURSE_SLUG_RE.test(clean)) return null;

  const row = (
    await query(
      `SELECT id, slug, name, duration, summary, syllabus, modes, faq, trainer_name, brochure_url,
              CASE WHEN show_fee THEN fee END AS fee,
              CASE WHEN show_fee THEN instalments END AS instalments
       FROM courses
       WHERE active AND listed AND (slug = $1 OR ($2::int IS NOT NULL AND id = $2))
       ORDER BY (slug = $1) DESC
       LIMIT 1`,
      [clean, numericId],
    )
  ).rows[0];
  if (!row) return null;

  const [upcomingBatches, demoSlots, trainers, testimonials] = await Promise.all([
    listPublicUpcomingBatches(row.id),
    listPublicDemoSlots(row.id),
    listPublicTrainers(),
    listPublicTestimonials(),
  ]);

  return {
    institute: publicInstitute(settings().institute),
    course: { ...row, upcomingBatches },
    upcomingBatches,
    demoSlots,
    trainers,
    testimonials,
  };
}

export function resolvePublicOrigin(
  req?: { protocol?: string; get?: (name: string) => string | undefined },
  envDomain = process.env.PUBLIC_DOMAIN_NAME,
): string {
  const configured = String(envDomain ?? '').trim().replace(/\/+$/, '');
  if (configured) {
    if (/^https?:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(configured)) return configured;
    const hostOnly = configured.replace(/[^a-zA-Z0-9.:-]/g, '');
    if (hostOnly) return `https://${hostOnly}`;
  }
  const proto = req?.protocol === 'http' ? 'http' : 'https';
  const host = (req?.get?.('host') ?? 'localhost').replace(/[^a-zA-Z0-9.:-]/g, '') || 'localhost';
  return `${proto}://${host}`;
}

const escapeXml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

export function buildSitemapXml(origin: string, courseSlugs: string[]): string {
  const base = origin.replace(/\/+$/, '');
  const paths = [
    '/',
    '/courses',
    ...courseSlugs.filter(Boolean).map((s) => `/courses/${encodeURIComponent(s)}`),
    '/corporate',
    '/verify',
    '/privacy',
  ];
  const urls = paths.map((p) => `  <url><loc>${escapeXml(`${base}${p}`)}</loc></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

export async function generateSitemapXml(origin: string): Promise<string> {
  const slugs = (
    await query('SELECT slug FROM courses WHERE active AND listed AND slug IS NOT NULL AND slug <> \'\' ORDER BY slug')
  ).rows.map((r) => String(r.slug));
  return buildSitemapXml(origin, slugs);
}

export function buildRobotsTxt(origin: string): string {
  const base = origin.replace(/\/+$/, '');
  return [
    'User-agent: *',
    'Allow: /',
    'Allow: /courses',
    'Allow: /corporate',
    'Allow: /verify',
    'Allow: /privacy',
    'Disallow: /admin',
    'Disallow: /dashboard',
    'Disallow: /exam',
    'Disallow: /course',
    'Disallow: /updates',
    'Disallow: /corporate/',
    'Disallow: /api/',
    '',
    `Sitemap: ${base}/sitemap.xml`,
    '',
  ].join('\n');
}
