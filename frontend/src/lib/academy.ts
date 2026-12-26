import { tPublic, type PublicLocale } from './i18n.ts';
import type {
  ApplicationStatus, AttendanceMark, BookingResult, BookingStatus, CourseMode, DemoBookingStatus, DoubtStatus,
  EnquiryStatus, JobKind, JobMode, LeadAttribution, LeadSource, SurveyPace,
} from '@/types/proxmox';

/** Shared words and formats for the course page, enquiries, timetable, attendance, doubts, placements, exam centre and certificates. */

export const MODE_LABEL: Record<CourseMode, string> = { both: 'Online and classroom', offline: 'Classroom', online: 'Online' };

export function courseModeLabel(locale: PublicLocale, mode: CourseMode): string {
  if (mode === 'online') return tPublic(locale, 'modeOnlineOnly');
  if (mode === 'offline') return tPublic(locale, 'modeOfflineOnly');
  return tPublic(locale, 'modeBoth');
}

export const ENQUIRY_LABEL: Record<EnquiryStatus, string> = { new: 'New', contacted: 'Contacted', demo: 'Demo booked', joined: 'Joined', lost: 'Not joining' };
export const ENQUIRY_ORDER: EnquiryStatus[] = ['new', 'contacted', 'demo', 'joined', 'lost'];

export const LEAD_SOURCE_LABEL: Record<LeadSource, string> = {
  web: 'Web',
  whatsapp: 'WhatsApp Desk',
  walk_in: 'Walk-in',
  phone: 'Phone',
  referral: 'Referral',
  google: 'Google',
  instagram: 'Instagram',
  corporate: 'Corporate',
};

export const DEMO_BOOKING_LABEL: Record<DemoBookingStatus, string> = {
  booked: 'Booked',
  attended: 'Attended',
  no_show: 'No-show',
  cancelled: 'Cancelled',
};

export const MARK_LABEL: Record<AttendanceMark, string> = { present: 'Present', late: 'Late', absent: 'Absent' };

export const DOUBT_LABEL: Record<DoubtStatus, string> = { open: 'Needs reply', answered: 'Answered', resolved: 'Resolved' };
export const PACE_LABEL: Record<SurveyPace, string> = { slow: 'Too slow', right: 'Just right', fast: 'Too fast' };

export const JOB_KIND_LABEL: Record<JobKind, string> = { job: 'Full-time job', internship: 'Internship' };
export const JOB_MODE_LABEL: Record<JobMode, string> = { onsite: 'Onsite', hybrid: 'Hybrid', remote: 'Remote' };
export const APP_STATUS_LABEL: Record<ApplicationStatus, string> = {
  applied: 'Applied',
  shortlisted: 'Shortlisted',
  interview: 'Interview',
  offered: 'Offered',
  placed: 'Placed',
  rejected: 'Not selected',
};
export const APP_STATUS_ORDER: ApplicationStatus[] = ['applied', 'shortlisted', 'interview', 'offered', 'placed', 'rejected'];

export const BOOKING_STATUS_LABEL: Record<BookingStatus, string> = {
  requested: 'Requested',
  confirmed: 'Confirmed',
  completed: 'Completed',
  cancelled: 'Cancelled',
};
export const BOOKING_RESULT_LABEL: Record<BookingResult, string> = {
  pending: 'Pending',
  pass: 'Passed',
  fail: 'Did not pass',
  noshow: 'No-show',
};

// Classes happen in India; show their times there, whatever the viewer's computer is set to.
const ZONE = 'Asia/Kolkata';
export const classDay = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: ZONE });
export const classTime = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: ZONE });
export const classSpan = (iso: string, minutes: number) => `${classTime(iso)} – ${classTime(new Date(Date.parse(iso) + minutes * 60_000).toISOString())}`;
export const plainDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** `YYYY-MM-DDTHH:mm` for an <input type="datetime-local">, in India time. */
export function toLocalInput(iso: string): string {
  const d = new Date(Date.parse(iso) + 5.5 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 16);
}
/** The reverse: a datetime-local value read as India time. */
export const fromLocalInput = (v: string) => new Date(Date.parse(`${v}:00+05:30`)).toISOString();

/** The institute's phone as wa.me wants it; a plain 10-digit Indian mobile gets 91. */
export function dialDigits(phone: string): string {
  const d = phone.replace(/\D/g, '').replace(/^00/, '');
  return /^[6-9]\d{9}$/.test(d) ? `91${d}` : d;
}

/** 919881699810 → +91 98816 99810. Other countries just get a plus. */
export function showPhone(digits: string): string {
  if (/^91\d{10}$/.test(digits)) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  return `+${digits}`;
}
export const waLink = (digits: string, text = '') => `https://wa.me/${digits}${text ? `?text=${encodeURIComponent(text)}` : ''}`;

/** How well a student is attending: below 75% is worth a word, below 50% needs one. */
export const attendanceTone = (percent: number | null) => (percent === null ? 'calm' : percent < 50 ? 'danger' : percent < 75 ? 'warn' : 'ok');

/** A certificate code as people type it: upper case, dashes where they belong. */
export function typedCode(raw: string): string {
  const c = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  return c.match(/.{1,4}/g)?.join('-') ?? '';
}

/* ── Visitor UTM & Referrer attribution ───────────────────────────────── */

const ATTRIBUTION_KEY = 'skynet_utm_attribution';

interface AttributionStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultAttributionStore(): AttributionStore | null {
  try {
    if (typeof sessionStorage !== 'undefined') return sessionStorage;
  } catch {
    /* private mode or disabled storage */
  }
  return null;
}

const trimMax = (v: string | null | undefined, max: number) => (v ?? '').trim().slice(0, max);

/** Read stored visitor campaign attribution (`utm_*` + referral code) for enquiry and demo forms. */
export function currentAttribution(store: AttributionStore | null = defaultAttributionStore()): Required<LeadAttribution> {
  const empty: Required<LeadAttribution> = { utmSource: '', utmMedium: '', utmCampaign: '', referrerCode: '' };
  if (!store) return empty;
  try {
    const raw = store.getItem(ATTRIBUTION_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<LeadAttribution>;
    return {
      utmSource: trimMax(parsed.utmSource, 100),
      utmMedium: trimMax(parsed.utmMedium, 100),
      utmCampaign: trimMax(parsed.utmCampaign, 120),
      referrerCode: trimMax(parsed.referrerCode, 64),
    };
  } catch {
    return empty;
  }
}

/**
 * Capture `utm_source`, `utm_medium`, `utm_campaign` and `ref` / `referrer_code` from URL search params
 * into `sessionStorage` on visitor landing without wiping attribution on subsequent internal navigation.
 */
export function captureUtmFromSearch(
  search: string,
  store: AttributionStore | null = defaultAttributionStore(),
): Required<LeadAttribution> {
  const prev = currentAttribution(store);
  const q = String(search ?? '').replace(/^\?/, '');
  if (!q) return prev;

  const params = new URLSearchParams(q);
  const utmSource = trimMax(params.get('utm_source') ?? params.get('utmSource'), 100);
  const utmMedium = trimMax(params.get('utm_medium') ?? params.get('utmMedium'), 100);
  const utmCampaign = trimMax(params.get('utm_campaign') ?? params.get('utmCampaign'), 120);
  const referrerCode = trimMax(
    params.get('ref') ?? params.get('referrer_code') ?? params.get('referrerCode') ?? params.get('referrer'),
    64,
  );

  if (!utmSource && !utmMedium && !utmCampaign && !referrerCode) {
    return prev;
  }

  // A new UTM landing replaces stale UTM campaign values; a standalone ?ref= preserves existing UTM or vice versa.
  const hasNewUtm = Boolean(utmSource || utmMedium || utmCampaign);
  const next: Required<LeadAttribution> = {
    utmSource: hasNewUtm ? utmSource : prev.utmSource,
    utmMedium: hasNewUtm ? utmMedium : prev.utmMedium,
    utmCampaign: hasNewUtm ? utmCampaign : prev.utmCampaign,
    referrerCode: referrerCode || prev.referrerCode,
  };

  if (store) {
    try {
      store.setItem(ATTRIBUTION_KEY, JSON.stringify(next));
    } catch {
      /* ignore quota errors */
    }
  }
  return next;
}

/** Suggest a clean Proxmox-compatible lowercase student username slug from a lead's name and phone. */
export function suggestStudentUsername(name: string, phone = ''): string {
  const cleaned = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .replace(/\.{2,}/g, '.');
  const tail = phone.replace(/\D/g, '').slice(-4);
  if (!cleaned) return `student${tail || '1'}`;
  const validStart = /^[a-z]/.test(cleaned) ? cleaned : `s.${cleaned}`;
  const trimmed = validStart.slice(0, 28).replace(/\.+$/g, '');
  return trimmed.length >= 2 ? trimmed : `${trimmed}${tail || '01'}`;
}

/* ── Doubt screenshot compression & clipboard paste ─────────────────── */

const MAX_DOUBT_IMG_DIM = 1280;
const MAX_DOUBT_DATA_URL_CHARS = 495_000;
const DOUBT_ACCEPTED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const VALID_DOUBT_DATA_URL_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

function loadBrowserImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read that image file. Use a PNG, JPEG, or WebP screenshot.'));
    };
    img.src = url;
  });
}

function drawDoubtImageToDataUrl(
  img: HTMLImageElement,
  maxDim: number,
  mime: 'image/webp' | 'image/jpeg',
  quality: number,
): string {
  const w = img.naturalWidth || img.width || 1;
  const h = img.naturalHeight || img.height || 1;
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const targetW = Math.max(1, Math.round(w * scale));
  const targetH = Math.max(1, Math.round(h * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Browser canvas is unavailable for screenshot compression.');
  if (mime === 'image/jpeg') {
    ctx.fillStyle = '#111827';
    ctx.fillRect(0, 0, targetW, targetH);
  }
  ctx.drawImage(img, 0, 0, targetW, targetH);
  return canvas.toDataURL(mime, quality);
}

/** Downscale and compress a screenshot to WebP/JPEG (< 500,000 data-URL characters). */
export async function compressDoubtScreenshot(file: File): Promise<string> {
  if (file.type && !file.type.startsWith('image/')) {
    throw new Error('Pick a PNG, JPEG, or WebP screenshot.');
  }
  const img = await loadBrowserImage(file);
  const attempts: { maxDim: number; mime: 'image/webp' | 'image/jpeg'; quality: number }[] = [
    { maxDim: MAX_DOUBT_IMG_DIM, mime: 'image/webp', quality: 0.82 },
    { maxDim: MAX_DOUBT_IMG_DIM, mime: 'image/jpeg', quality: 0.82 },
    { maxDim: 1024, mime: 'image/jpeg', quality: 0.72 },
    { maxDim: 800, mime: 'image/jpeg', quality: 0.62 },
  ];

  for (const a of attempts) {
    const out = drawDoubtImageToDataUrl(img, a.maxDim, a.mime, a.quality);
    if (out.length < MAX_DOUBT_DATA_URL_CHARS && VALID_DOUBT_DATA_URL_RE.test(out)) {
      return out;
    }
  }
  throw new Error('That screenshot is still too large after compression. Crop closer to the error and try again.');
}

/** Extract an image from a paste event on a doubt textarea, compressing and attaching it automatically. */
export function handleDoubtPaste(
  e: { clipboardData?: DataTransfer | null; preventDefault: () => void },
  onChange: (dataUrl: string | null) => void,
  onBusy?: (busy: boolean) => void,
  onError?: (msg: string | null) => void,
): void {
  const item = Array.from(e.clipboardData?.items ?? []).find(
    (it) => it.kind === 'file' && (DOUBT_ACCEPTED_MIMES.has(it.type) || it.type.startsWith('image/')),
  );
  const file = item?.getAsFile();
  if (!file) return;
  e.preventDefault();
  onError?.(null);
  onBusy?.(true);
  compressDoubtScreenshot(file)
    .then((dataUrl) => onChange(dataUrl))
    .catch((err) => onError?.((err as Error).message))
    .finally(() => onBusy?.(false));
}
