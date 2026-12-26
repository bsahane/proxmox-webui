import type {
  ApplicationStatus, AttendanceMark, BookingResult, BookingStatus, CourseMode, DoubtStatus, EnquiryStatus,
  JobKind, JobMode, SurveyPace,
} from '@/types/proxmox';

/** Shared words and formats for the course page, enquiries, timetable, attendance, doubts, placements, exam centre and certificates. */

export const MODE_LABEL: Record<CourseMode, string> = { both: 'Online and classroom', offline: 'Classroom', online: 'Online' };

export const ENQUIRY_LABEL: Record<EnquiryStatus, string> = { new: 'New', contacted: 'Contacted', demo: 'Demo booked', joined: 'Joined', lost: 'Not joining' };
export const ENQUIRY_ORDER: EnquiryStatus[] = ['new', 'contacted', 'demo', 'joined', 'lost'];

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
