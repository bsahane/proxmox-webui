import { Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Award,
  BadgeCheck,
  CalendarDays,
  CheckCircle2,
  Clock,
  IndianRupee,
  Loader2,
  Mail,
  MapPin,
  MessageCircle,
  MonitorPlay,
  Phone,
  Star,
  UserCheck,
} from 'lucide-react';
import { BrandMark } from '@/components/brand-mark';
import { MarkdownBody } from '@/components/notes';
import { ThemeMenu } from '@/components/theme-menu';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import {
  MODE_LABEL,
  captureUtmFromSearch,
  classDay,
  classSpan,
  currentAttribution,
  dialDigits,
  plainDay,
  waLink,
} from '@/lib/academy';
import { rupees } from '@/lib/fees';
import { usePublicCourses, usePublicHome } from '@/lib/lab';
import { buildOrganizationJsonLd, useSeoMeta } from '@/lib/seo';
import { APP_NAME, cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type {
  EnquiryInput,
  Institute,
  PublicBatch,
  PublicCourse,
  PublicDemoSlot,
  PublicStats,
  PublicTestimonial,
  PublicTrainer,
} from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';

/** The bar on pages anyone can open: the institute's name, public navigation, and sign-in. */
export function PublicHeader({ institute: given }: { institute?: Institute }) {
  const { search } = useLocation();
  const signedIn = useAuthStore((s) => s.username !== null);
  const appOnlyStaff = useAuthStore((s) => s.isStaff && !s.isStudent && !s.hasPveAdmin);
  const page = usePublicCourses(!given);
  const institute = given ?? page.data?.institute;

  useEffect(() => {
    captureUtmFromSearch(search);
  }, [search]);

  const authHref = signedIn ? (appOnlyStaff ? '/admin' : '/dashboard') : '/login';
  const authLabel = signedIn ? (appOnlyStaff ? 'Admin' : 'My lab') : null;

  return (
    <header className="border-b border-line bg-surface print:hidden">
      <div className="mx-auto flex min-h-14 max-w-6xl flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-4 py-2 sm:h-14 sm:flex-nowrap sm:px-6 sm:py-0">
        <Link to="/courses" className="flex min-w-0 items-center gap-2 font-display font-extrabold tracking-tight">
          <BrandMark size="md" />
          <span className="truncate">{institute?.name || APP_NAME}</span>
        </Link>
        <nav className="ml-auto flex flex-wrap items-center gap-1 text-xs sm:text-sm" aria-label="Site">
          <Link to="/courses" className="rounded-control px-2 py-1.5 text-ink-2 hover:bg-surface-2 hover:text-ink sm:px-2.5">
            Courses
          </Link>
          <Link to="/corporate" className="rounded-control px-2 py-1.5 text-ink-2 hover:bg-surface-2 hover:text-ink sm:px-2.5">
            Corporate
          </Link>
          <Link to="/verify" className="whitespace-nowrap rounded-control px-2 py-1.5 text-ink-2 hover:bg-surface-2 hover:text-ink sm:px-2.5">
            Verify
          </Link>
          <Link
            to={authHref}
            className="ml-0.5 whitespace-nowrap rounded-control bg-accent px-2.5 py-1.5 font-medium text-on-accent hover:bg-accent-hover sm:ml-1 sm:px-3"
          >
            {authLabel ?? (
              <>
                <span className="max-sm:hidden">Student sign-in</span>
                <span className="sm:hidden">Sign in</span>
              </>
            )}
          </Link>
          <ThemeMenu tone="day" />
        </nav>
      </div>
    </header>
  );
}

/** Shared footer across all public pages. */
export function PublicFooter({ institute: given }: { institute?: Institute }) {
  const signedIn = useAuthStore((s) => s.username !== null);
  const appOnlyStaff = useAuthStore((s) => s.isStaff && !s.isStudent && !s.hasPveAdmin);
  const page = usePublicCourses(!given);
  const institute = given ?? page.data?.institute;
  const tel = institute?.phone ? `tel:${institute.phone.replace(/[^\d+]/g, '')}` : '';
  const signInHref = signedIn ? (appOnlyStaff ? '/admin' : '/dashboard') : '/login';

  return (
    <footer className="border-t border-line bg-surface print:hidden">
      <div className="mx-auto flex max-w-6xl flex-wrap items-start justify-between gap-x-8 gap-y-4 px-4 py-6 text-sm text-ink-2 sm:px-6">
        <div className="min-w-0 space-y-1">
          <p className="font-medium text-ink">{institute?.name || APP_NAME}</p>
          {institute?.address && <p>{institute.address}</p>}
          {(institute?.phone || institute?.email) && (
            <p className="flex flex-wrap gap-x-4 gap-y-1">
              {institute.phone && (
                <a href={tel} className="hover:text-ink">
                  {institute.phone}
                </a>
              )}
              {institute.email && (
                <a href={`mailto:${institute.email}`} className="hover:text-ink">
                  {institute.email}
                </a>
              )}
            </p>
          )}
        </div>
        <nav className="flex flex-wrap gap-x-4 gap-y-1.5" aria-label="Footer">
          <Link to="/courses" className="text-accent-ink underline underline-offset-2">
            Courses
          </Link>
          <Link to="/corporate" className="text-accent-ink underline underline-offset-2">
            Corporate training
          </Link>
          <Link to="/verify" className="text-accent-ink underline underline-offset-2">
            Verify a certificate
          </Link>
          <Link to="/privacy" className="text-accent-ink underline underline-offset-2">
            Privacy &amp; DPDP notice
          </Link>
          <Link to={signInHref} className="text-accent-ink underline underline-offset-2">
            {signedIn ? 'My account' : 'Sign in'}
          </Link>
        </nav>
      </div>
    </footer>
  );
}

export function MobileContactBar({ phone, tel, text }: { phone: string; tel: string; text: string }) {
  if (!phone) return null;
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-2 gap-2 border-t border-line bg-surface p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:hidden print:hidden">
      <Button asChild>
        <a href={tel}>
          <Phone aria-hidden /> Call
        </a>
      </Button>
      <Button asChild variant="primary">
        <a href={waLink(phone, text)} target="_blank" rel="noopener noreferrer">
          <MessageCircle aria-hidden /> WhatsApp
        </a>
      </Button>
    </div>
  );
}

export function BatchSeatsBadge({ capacity, seatsLeft }: { capacity: number; seatsLeft: number | null }) {
  const full = capacity > 0 && seatsLeft === 0;
  const low = capacity > 0 && seatsLeft !== null && seatsLeft > 0 && seatsLeft <= 5;
  const label = capacity > 0 ? (seatsLeft === 0 ? 'Full — waitlist' : `${seatsLeft} seats left`) : 'Open';
  return (
    <span
      className={cn(
        'data inline-flex items-center rounded-control border px-2 py-0.5 text-xs font-medium',
        full
          ? 'border-danger/40 bg-danger-soft text-danger'
          : low
            ? 'border-warn/40 bg-warn-soft text-warn-ink'
            : 'border-line bg-surface-2 text-ink-2',
      )}
    >
      {label}
    </span>
  );
}

export default function Courses() {
  const home = usePublicHome();
  const [picked, setPicked] = useState<number | null>(null);
  const [bookingSlot, setBookingSlot] = useState<PublicDemoSlot | null>(null);
  const formRef = useRef<HTMLDivElement>(null);

  const institute = home.data?.institute;
  const courses = home.data?.courses ?? [];
  const upcomingBatches = home.data?.upcomingBatches ?? [];
  const demoSlots = home.data?.demoSlots ?? [];
  const stats = home.data?.stats ?? null;
  const trainers = home.data?.trainers ?? [];
  const testimonials = home.data?.testimonials ?? [];

  const titleBrand = institute?.name || APP_NAME;
  useSeoMeta({
    title: `Courses & Hands-on Linux Labs · ${titleBrand}`,
    description:
      institute?.tagline ||
      'Hands-on Red Hat, Linux, OpenShift, Ansible, AWS and DevOps training on real virtual lab machines.',
    canonicalPath: '/courses',
    jsonLd: buildOrganizationJsonLd(institute, typeof window !== 'undefined' ? window.location.origin : ''),
  });

  const phone = institute?.phone ? dialDigits(institute.phone) : '';
  const tel = institute?.phone ? `tel:${institute.phone.replace(/[^\d+]/g, '')}` : '';

  const enquire = (id: number | null) => {
    setPicked(id);
    formRef.current?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'start',
    });
    formRef.current?.querySelector<HTMLInputElement>('input[name="name"]')?.focus({ preventScroll: true });
  };

  const showStats =
    stats !== null &&
    (stats.verifiedCertificates > 0 || stats.redhatPassRatePct !== null || stats.placementsCount > 0);

  return (
    <div className={cn('min-h-screen', phone && 'max-sm:pb-16')}>
      <PublicHeader institute={institute} />
      <main className="mx-auto max-w-6xl px-4 pb-20 pt-8 sm:px-6 sm:pt-12">
        <div className="max-w-3xl">
          <p className="inline-flex items-center gap-1.5 rounded-control border border-line bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink">
            <Award className="h-3.5 w-3.5 text-accent-ink" aria-hidden />
            Authorised Red Hat Certification Exam Centre
          </p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">
            {institute?.name || 'Hands-on Linux, Cloud & DevOps Courses'}
          </h1>
          <p className="mt-2 text-lg text-ink-2">
            {institute?.tagline ||
              'Hands-on training on real multi-VM lab machines, from your first Linux command to the official certification exam.'}
          </p>
          {(institute?.address || institute?.phone || institute?.email) && (
            <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-ink-2">
              {institute.address && (
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="h-4 w-4 shrink-0" aria-hidden /> {institute.address}
                </span>
              )}
              {institute.phone && (
                <a href={tel} className="inline-flex items-center gap-1.5 hover:text-ink">
                  <Phone className="h-4 w-4 shrink-0" aria-hidden /> {institute.phone}
                </a>
              )}
              {institute.email && (
                <a href={`mailto:${institute.email}`} className="inline-flex items-center gap-1.5 hover:text-ink">
                  <Mail className="h-4 w-4 shrink-0" aria-hidden /> {institute.email}
                </a>
              )}
            </p>
          )}
          <div className="mt-5 flex flex-wrap gap-2.5">
            <Button variant="primary" asChild>
              <a href="#courses-catalogue">Explore courses</a>
            </Button>
            {demoSlots.length > 0 && (
              <Button variant="secondary" asChild>
                <a href="#demo-classes">Free demo classes</a>
              </Button>
            )}
            <Button variant="secondary" asChild>
              <Link to="/corporate">Corporate training</Link>
            </Button>
          </div>
        </div>

        {showStats && stats && <TrustStatsStrip stats={stats} />}

        <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
          <div className="min-w-0 space-y-10">
            {upcomingBatches.length > 0 && (
              <section aria-labelledby="upcoming-batches-heading" className="space-y-3">
                <div>
                  <h2 id="upcoming-batches-heading" className="text-xl font-semibold tracking-tight">
                    Upcoming batches
                  </h2>
                  <p className="mt-0.5 text-sm text-ink-2">Live batch start dates and available seats.</p>
                </div>
                <UpcomingBatchesList batches={upcomingBatches} onEnquire={enquire} />
              </section>
            )}

            {demoSlots.length > 0 && (
              <section id="demo-classes" aria-labelledby="demo-classes-heading" className="scroll-mt-6 space-y-3">
                <div>
                  <h2 id="demo-classes-heading" className="text-xl font-semibold tracking-tight">
                    Free live demo classes
                  </h2>
                  <p className="mt-0.5 text-sm text-ink-2">
                    Attend a live lab session with our trainer before you enrol. Times are in IST.
                  </p>
                </div>
                <DemoSlotsGrid slots={demoSlots} onBook={setBookingSlot} />
              </section>
            )}

            <section id="courses-catalogue" aria-labelledby="courses-heading" className="scroll-mt-6 space-y-4">
              <h2 id="courses-heading" className="text-xl font-semibold tracking-tight">
                Courses
              </h2>
              {home.isError ? (
                <Alert>{explain(home.error)}</Alert>
              ) : !home.data ? (
                <Loading>Loading courses…</Loading>
              ) : courses.length === 0 ? (
                <p className={cn(panel, 'px-5 py-12 text-center text-ink-2')}>
                  Our course list is being updated. Send us an enquiry and we’ll tell you what’s starting next.
                </p>
              ) : (
                courses.map((c) => <CourseCard key={c.id} course={c} onEnquire={() => enquire(c.id)} />)
              )}
            </section>

            {trainers.length > 0 && (
              <section aria-labelledby="trainers-heading" className="space-y-3">
                <h2 id="trainers-heading" className="text-xl font-semibold tracking-tight">
                  Learn from certified practitioners
                </h2>
                <div className="grid gap-4 sm:grid-cols-2">
                  {trainers.map((t) => (
                    <TrainerCard key={t.id} trainer={t} />
                  ))}
                </div>
              </section>
            )}

            {testimonials.length > 0 && (
              <section aria-labelledby="testimonials-heading" className="space-y-3">
                <h2 id="testimonials-heading" className="text-xl font-semibold tracking-tight">
                  Student outcomes
                </h2>
                <div className="grid gap-4 sm:grid-cols-2">
                  {testimonials.map((t) => (
                    <TestimonialCard key={t.id} item={t} />
                  ))}
                </div>
              </section>
            )}
          </div>

          <div ref={formRef} className="scroll-mt-6 lg:sticky lg:top-6">
            <EnquiryForm courses={courses} picked={picked} onPick={setPicked} />
          </div>
        </div>
      </main>
      <PublicFooter institute={institute} />
      <MobileContactBar phone={phone} tel={tel} text="Hi, I'd like to know about your courses." />
      <DemoBookingModal slot={bookingSlot} onClose={() => setBookingSlot(null)} />
    </div>
  );
}

function TrustStatsStrip({ stats }: { stats: PublicStats }) {
  const items: { label: string; value: string; detail: string }[] = [
    {
      label: 'Verified certificates issued',
      value: stats.verifiedCertificates.toLocaleString('en-IN'),
      detail: 'Publicly verifiable at /verify',
    },
  ];
  if (stats.redhatPassRatePct !== null) {
    items.push({
      label: 'Official Red Hat pass rate',
      value: `${stats.redhatPassRatePct}%`,
      detail: 'Across centre exam sittings',
    });
  }
  items.push({
    label: 'Placements & offers',
    value: stats.placementsCount.toLocaleString('en-IN'),
    detail: 'Offers recorded on our placement board',
  });

  return (
    <dl
      className={cn(
        panel,
        'mt-7 grid gap-4 p-4 sm:p-5',
        items.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2',
      )}
    >
      {items.map((item) => (
        <div key={item.label}>
          <dt className="text-xs uppercase tracking-wide text-ink-2">{item.label}</dt>
          <dd className="data mt-1 text-2xl font-semibold text-ink">{item.value}</dd>
          <p className="mt-0.5 text-xs text-ink-2">{item.detail}</p>
        </div>
      ))}
    </dl>
  );
}

export function UpcomingBatchesList({
  batches,
  onEnquire,
  hideCourseName = false,
}: {
  batches: PublicBatch[];
  onEnquire: (courseId: number | null) => void;
  hideCourseName?: boolean;
}) {
  return (
    <div className={cn(panel, 'divide-y divide-line')}>
      {batches.map((b) => (
        <div key={b.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {!hideCourseName && b.course_name ? (
                b.course_slug ? (
                  <Link
                    to={`/courses/${encodeURIComponent(b.course_slug)}`}
                    className="font-medium text-ink hover:text-accent-ink hover:underline"
                  >
                    {b.course_name}
                  </Link>
                ) : (
                  <span className="font-medium text-ink">{b.course_name}</span>
                )
              ) : (
                <span className="data text-sm font-medium text-ink">Batch {b.id}</span>
              )}
              <BatchSeatsBadge capacity={b.capacity} seatsLeft={b.seatsLeft} />
            </div>
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2 sm:text-sm">
              <span className="inline-flex items-center gap-1.5">
                <CalendarDays className="h-3.5 w-3.5" aria-hidden />
                {b.starts_on ? `Starts ${plainDay(b.starts_on)}` : 'Dates announcing soon'}
              </span>
              {b.timing && (
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5" aria-hidden /> {b.timing}
                </span>
              )}
              <span>{MODE_LABEL[b.mode]}</span>
              {b.trainer && <span>Trainer: {b.trainer}</span>}
            </p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => onEnquire(b.course_id)}>
            Enquire
          </Button>
        </div>
      ))}
    </div>
  );
}

export function DemoSlotsGrid({
  slots,
  onBook,
}: {
  slots: PublicDemoSlot[];
  onBook: (slot: PublicDemoSlot) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {slots.map((s) => {
        const left = s.seatsLeft ?? s.seats_left;
        const full = left <= 0;
        return (
          <article key={s.id} className={cn(panel, 'flex flex-col justify-between gap-3 p-4 sm:p-5')}>
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h3 className="font-semibold text-ink">{s.title}</h3>
                <BatchSeatsBadge capacity={s.seats} seatsLeft={left} />
              </div>
              {s.course_name && <p className="text-xs font-medium text-accent-ink">{s.course_name}</p>}
              <p className="text-sm text-ink-2">
                {classDay(s.starts_at)} · {classSpan(s.starts_at, s.duration_minutes)} IST
              </p>
              <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-2">
                <span>{MODE_LABEL[s.mode]}</span>
                {s.trainer && <span>Trainer: {s.trainer}</span>}
              </p>
            </div>
            <div>
              <Button
                size="sm"
                variant={full ? 'secondary' : 'primary'}
                disabled={full}
                onClick={() => onBook(s)}
              >
                {full ? 'All seats booked' : 'Book free demo'}
              </Button>
            </div>
          </article>
        );
      })}
    </div>
  );
}

function CourseCard({ course: c, onEnquire }: { course: PublicCourse; onEnquire: () => void }) {
  const detailPath = `/courses/${encodeURIComponent(c.slug || String(c.id))}`;
  const trainer = c.trainer_name || c.trainerName || '';
  const nextBatch = c.upcomingBatches?.[0];

  return (
    <article className={cn(panel, 'p-5 sm:p-6')} aria-labelledby={`course-${c.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h3 id={`course-${c.id}`} className="text-xl font-semibold tracking-tight">
            <Link to={detailPath} className="hover:text-accent-ink hover:underline">
              {c.name}
            </Link>
          </h3>
          <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-2">
            {c.duration && (
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-4 w-4" aria-hidden /> {c.duration}
              </span>
            )}
            <span className="inline-flex items-center gap-1.5">
              <MonitorPlay className="h-4 w-4" aria-hidden /> {MODE_LABEL[c.modes]}
            </span>
            {trainer && (
              <span className="inline-flex items-center gap-1.5">
                <UserCheck className="h-4 w-4" aria-hidden /> {trainer}
              </span>
            )}
            {c.fee !== null && c.fee !== undefined && (
              <span className="inline-flex items-center gap-1.5 text-ink">
                <IndianRupee className="h-4 w-4" aria-hidden />
                {rupees(c.fee).replace('₹', '')}
                {c.instalments && c.instalments > 1 && (
                  <span className="text-ink-2">in up to {c.instalments} instalments</span>
                )}
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" asChild>
            <Link to={detailPath}>View syllabus &amp; batches</Link>
          </Button>
          <Button variant="primary" size="sm" onClick={onEnquire}>
            Enquire
          </Button>
        </div>
      </div>
      {c.summary && <p className="mt-3 max-w-prose text-ink-2">{c.summary}</p>}
      {nextBatch && (
        <p className="mt-3 flex flex-wrap items-center gap-2 text-xs text-ink-2">
          <span className="font-medium text-ink">
            Next batch: {nextBatch.starts_on ? plainDay(nextBatch.starts_on) : nextBatch.id}
          </span>
          {nextBatch.timing && <span>· {nextBatch.timing}</span>}
          <BatchSeatsBadge capacity={nextBatch.capacity} seatsLeft={nextBatch.seatsLeft} />
        </p>
      )}
      {c.syllabus && (
        <details className="group mt-4 rounded-md border border-line">
          <summary className="cursor-pointer select-none px-4 py-2.5 text-sm font-medium hover:bg-surface-2">
            What you’ll learn
          </summary>
          <div className="border-t border-line px-4 py-3 text-sm">
            <Suspense fallback={<Loading>Loading syllabus…</Loading>}>
              <MarkdownBody text={c.syllabus} />
            </Suspense>
          </div>
        </details>
      )}
    </article>
  );
}

function TrainerCard({ trainer: t }: { trainer: PublicTrainer }) {
  return (
    <article className={cn(panel, 'p-4 sm:p-5')}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold text-ink">{t.name}</h3>
          {t.title && <p className="text-sm text-ink-2">{t.title}</p>}
        </div>
        {t.experience_years > 0 && (
          <span className="data shrink-0 rounded-control border border-line bg-surface-2 px-2 py-0.5 text-xs text-ink-2">
            {t.experience_years}+ yrs
          </span>
        )}
      </div>
      {t.certifications && (
        <p className="mt-2 text-xs font-medium text-accent-ink">{t.certifications}</p>
      )}
      {t.bio && <p className="mt-2 text-sm text-ink-2">{t.bio}</p>}
    </article>
  );
}

export function TestimonialCard({ item: t }: { item: PublicTestimonial }) {
  return (
    <article className={cn(panel, 'flex flex-col justify-between gap-3 p-4 sm:p-5')}>
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-0.5 text-warn-ink" aria-label={`${t.rating} out of 5 stars`}>
            {Array.from({ length: t.rating }, (_, idx) => (
              <Star key={idx} className="h-3.5 w-3.5 fill-current" aria-hidden />
            ))}
          </span>
          {t.verified_code && (
            <Link
              to={`/verify/${encodeURIComponent(t.verified_code)}`}
              className="inline-flex items-center gap-1 text-xs font-medium text-ok hover:underline"
            >
              <BadgeCheck className="h-3.5 w-3.5" aria-hidden /> Verified certificate
            </Link>
          )}
        </div>
        <p className="text-sm text-ink">“{t.quote}”</p>
      </div>
      <div className="border-t border-line pt-2.5 text-xs text-ink-2">
        <p className="font-medium text-ink">{t.student_name}</p>
        {(t.role_company || t.course) && (
          <p>{[t.role_company, t.course].filter(Boolean).join(' · ')}</p>
        )}
      </div>
    </article>
  );
}

export function DemoBookingModal({
  slot,
  onClose,
}: {
  slot: PublicDemoSlot | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState('');
  const [consent, setConsent] = useState(false);

  const book = useMutation({
    mutationFn: () => {
      if (!slot) throw new Error('Pick a demo slot first.');
      return proxmoxApi.bookDemoSlot(slot.id, {
        name,
        phone,
        email,
        website,
        consent,
        ...currentAttribution(),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['public-home'] });
      qc.invalidateQueries({ queryKey: ['public-course'] });
    },
  });

  useEffect(() => {
    if (!slot) {
      setConsent(false);
      book.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slot?.id]);

  return (
    <Modal
      open={slot !== null}
      onOpenChange={(open) => !open && onClose()}
      title={slot ? `Book free demo: ${slot.title}` : 'Book free demo'}
    >
      {slot &&
        (book.isSuccess ? (
          <div className="space-y-4" role="status">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-ok" aria-hidden />
              <div>
                <p className="font-semibold">Your seat is reserved, {name.split(' ')[0]}</p>
                <p className="mt-1 text-sm text-ink-2">
                  We’ve booked you for <strong className="font-medium text-ink">{slot.title}</strong> on{' '}
                  {classDay(slot.starts_at)} ({classSpan(slot.starts_at, slot.duration_minutes)} IST) and will send joining details to {phone}.
                </p>
              </div>
            </div>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(ev) => {
              ev.preventDefault();
              book.mutate();
            }}
          >
            <div className="rounded-md border border-line bg-surface-2 px-3.5 py-2.5 text-sm text-ink-2">
              <p className="font-medium text-ink">
                {classDay(slot.starts_at)} · {classSpan(slot.starts_at, slot.duration_minutes)} IST
              </p>
              <p className="mt-0.5 text-xs">
                {[slot.course_name, MODE_LABEL[slot.mode], slot.trainer && `Trainer: ${slot.trainer}`]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            <Field id="demo-name" label="Your name">
              <input
                id="demo-name"
                className="field"
                autoComplete="name"
                autoFocus
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </Field>
            <Field id="demo-phone" label="Mobile number (WhatsApp)">
              <input
                id="demo-phone"
                type="tel"
                className="field"
                autoComplete="tel"
                inputMode="tel"
                placeholder="98000 00000"
                maxLength={20}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                required
              />
            </Field>
            <Field id="demo-email" label="Email (optional)">
              <input
                id="demo-email"
                type="email"
                className="field"
                autoComplete="email"
                maxLength={200}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </Field>
            <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
              <label htmlFor="demo-website">Website</label>
              <input
                id="demo-website"
                tabIndex={-1}
                autoComplete="off"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </div>
            <label className="flex items-start gap-2.5 text-xs text-ink-2">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                required
              />
              <span>
                I agree to be contacted by phone or WhatsApp about this demo session (see our{' '}
                <Link to="/privacy" className="text-accent-ink underline underline-offset-2">
                  Privacy &amp; AI Desk notice
                </Link>
                ).
              </span>
            </label>
            {book.isError && <Alert>{explain(book.error)}</Alert>}
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={book.isPending || !consent}>
                {book.isPending && <Loader2 className="animate-spin" />}
                Reserve my seat
              </Button>
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
            </div>
          </form>
        ))}
    </Modal>
  );
}

const EMPTY: EnquiryInput = {
  name: '',
  phone: '',
  email: '',
  courseId: null,
  mode: '',
  message: '',
  website: '',
};

export function EnquiryForm({
  courses,
  picked,
  onPick,
  heading = 'Ask about a course',
}: {
  courses: PublicCourse[];
  picked: number | null;
  onPick: (id: number | null) => void;
  heading?: string;
}) {
  const [f, setF] = useState(EMPTY);
  const [consent, setConsent] = useState(false);
  const send = useMutation({ mutationFn: (e: EnquiryInput) => proxmoxApi.sendEnquiry(e) });
  const course = courses.find((c) => c.id === picked);

  if (send.isSuccess)
    return (
      <div className={cn(panel, 'p-6')} role="status">
        <CheckCircle2 className="h-6 w-6 text-ok" aria-hidden />
        <h2 className="mt-3 text-lg font-semibold">Thank you, {f.name.split(' ')[0]}</h2>
        <p className="mt-1.5 text-ink-2">
          We’ve got your enquiry{course ? ` about ${course.name}` : ''} and will call you on {f.phone} soon, usually the same working day.
        </p>
        <Button
          className="mt-5"
          onClick={() => {
            setF(EMPTY);
            setConsent(false);
            send.reset();
          }}
        >
          Send another
        </Button>
      </div>
    );

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    send.mutate({
      ...f,
      courseId: picked,
      consent,
      ...currentAttribution(),
    });
  };

  return (
    <form onSubmit={submit} className={cn(panel, 'space-y-4 p-5 sm:p-6')} aria-labelledby="enquiry-title">
      <div>
        <h2 id="enquiry-title" className="text-lg font-semibold">
          {heading}
        </h2>
        <p className="mt-1 text-sm text-ink-2">
          Batch timings, fees, a free demo class: leave your number and we’ll call you.
        </p>
      </div>
      <Field id="enq-name" label="Your name">
        <input
          id="enq-name"
          name="name"
          className="field"
          autoComplete="name"
          maxLength={80}
          value={f.name}
          onChange={(e) => setF({ ...f, name: e.target.value })}
          required
        />
      </Field>
      <Field id="enq-phone" label="Mobile number">
        <input
          id="enq-phone"
          type="tel"
          className="field"
          autoComplete="tel"
          inputMode="tel"
          placeholder="98000 00000"
          maxLength={20}
          value={f.phone}
          onChange={(e) => setF({ ...f, phone: e.target.value })}
          required
        />
      </Field>
      <Field id="enq-email" label="Email (optional)">
        <input
          id="enq-email"
          type="email"
          className="field"
          autoComplete="email"
          maxLength={200}
          value={f.email}
          onChange={(e) => setF({ ...f, email: e.target.value })}
        />
      </Field>
      <Field id="enq-course" label="Course">
        <select
          id="enq-course"
          className="field"
          value={picked ?? ''}
          onChange={(e) => onPick(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">Not sure yet</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </Field>
      <fieldset>
        <legend className="field-label">I’d prefer</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
          {(
            [
              ['', 'Either'],
              ['offline', 'Classroom'],
              ['online', 'Online'],
            ] as const
          ).map(([v, label]) => (
            <label key={v} className="inline-flex items-center gap-2">
              <input type="radio" name="mode" checked={f.mode === v} onChange={() => setF({ ...f, mode: v })} /> {label}
            </label>
          ))}
        </div>
      </fieldset>
      <Field id="enq-message" label="Anything else (optional)">
        <textarea
          id="enq-message"
          className="field min-h-20"
          maxLength={1000}
          placeholder="Weekend batch? Already working in IT?"
          value={f.message}
          onChange={(e) => setF({ ...f, message: e.target.value })}
        />
      </Field>
      <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor="enq-website">Website</label>
        <input
          id="enq-website"
          tabIndex={-1}
          autoComplete="off"
          value={f.website}
          onChange={(e) => setF({ ...f, website: e.target.value })}
        />
      </div>
      <label className="flex items-start gap-2.5 text-xs text-ink-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          required
        />
        <span>
          I agree to be contacted by phone or WhatsApp about this enquiry (see our{' '}
          <Link to="/privacy" className="text-accent-ink underline underline-offset-2">
            Privacy &amp; AI Desk notice
          </Link>
          ).
        </span>
      </label>
      {send.isError && <Alert>{explain(send.error)}</Alert>}
      <Button type="submit" variant="primary" className="w-full" disabled={send.isPending || !consent}>
        {send.isPending && <Loader2 className="animate-spin" />}
        Send enquiry
      </Button>
    </form>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      {children}
    </div>
  );
}
