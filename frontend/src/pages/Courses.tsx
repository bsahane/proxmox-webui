import { Suspense, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, Clock, IndianRupee, Loader2, MapPin, MessageCircle, MonitorPlay, Phone } from 'lucide-react';
import { BrandMark } from '@/components/brand-mark';
import { MarkdownBody } from '@/components/notes';
import { ThemeMenu } from '@/components/theme-menu';
import { Button } from '@/components/ui/button';
import { Alert, Loading } from '@/components/ui/feedback';
import { MODE_LABEL, waLink } from '@/lib/academy';
import { rupees } from '@/lib/fees';
import { usePublicCourses } from '@/lib/lab';
import { usePageTitle } from '@/lib/ui-store';
import { APP_NAME, cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { EnquiryInput, Institute, PublicCourse } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';

/** The institute's phone as wa.me wants it; a plain 10-digit Indian mobile gets 91. */
const dialDigits = (phone: string) => {
  const d = phone.replace(/\D/g, '').replace(/^00/, '');
  return /^[6-9]\d{9}$/.test(d) ? `91${d}` : d;
};

/** The bar on pages anyone can open: the institute's name, and the way in for students. */
export function PublicHeader({ institute: given }: { institute?: Institute }) {
  const signedIn = useAuthStore((s) => s.username !== null);
  const page = usePublicCourses();
  const institute = given ?? page.data?.institute;
  return (
    <header className="border-b border-line bg-surface print:hidden">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4 sm:px-6">
        <Link to="/courses" className="flex min-w-0 items-center gap-2 font-display font-extrabold tracking-tight">
          <BrandMark size="md" />
          <span className="truncate">{institute?.name || APP_NAME}</span>
        </Link>
        <nav className="ml-auto flex shrink-0 items-center gap-1 text-sm" aria-label="Site">
          <Link to="/courses" className="rounded-control px-2.5 py-1.5 text-ink-2 hover:bg-surface-2 hover:text-ink max-sm:hidden">
            Courses
          </Link>
          <Link to="/verify" className="whitespace-nowrap rounded-control px-2 py-1.5 text-ink-2 hover:bg-surface-2 hover:text-ink sm:px-2.5">
            <span className="sm:hidden">Verify</span>
            <span className="max-sm:hidden">Verify a certificate</span>
          </Link>
          <Link to={signedIn ? '/dashboard' : '/login'} className="ml-1 whitespace-nowrap rounded-control bg-accent px-2.5 py-1.5 font-medium text-on-accent hover:bg-accent-hover sm:px-3">
            {signedIn ? 'My lab' : (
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

export default function Courses() {
  const page = usePublicCourses();
  const [picked, setPicked] = useState<number | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const institute = page.data?.institute;
  usePageTitle('Courses', institute?.name);
  const phone = institute?.phone ? dialDigits(institute.phone) : ''; // for wa.me
  const tel = institute?.phone ? `tel:${institute.phone.replace(/[^\d+]/g, '')}` : '';

  const enquire = (id: number) => {
    setPicked(id);
    formRef.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    formRef.current?.querySelector<HTMLInputElement>('input[name="name"]')?.focus({ preventScroll: true });
  };

  return (
    <div className={cn('min-h-screen', phone && 'max-sm:pb-16')}>
      <PublicHeader institute={institute} />
      <main className="mx-auto max-w-6xl px-4 pb-20 pt-8 sm:px-6 sm:pt-12">
        <div className="max-w-2xl">
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Courses</h1>
          <p className="mt-2 text-lg text-ink-2">
            {institute?.tagline || 'Hands-on training on real lab machines, from your first Linux command to the certification exam.'}
          </p>
          {(institute?.address || institute?.phone) && (
            <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-ink-2">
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
            </p>
          )}
        </div>

        <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
          <section aria-label="Course list" className="space-y-4">
            {page.isError ? (
              <Alert>{explain(page.error)}</Alert>
            ) : !page.data ? (
              <Loading>Loading courses…</Loading>
            ) : page.data.courses.length === 0 ? (
              <p className={cn(panel, 'px-5 py-12 text-center text-ink-2')}>Our course list is being updated. Send us an enquiry and we’ll tell you what’s starting next.</p>
            ) : (
              page.data.courses.map((c) => <CourseCard key={c.id} course={c} onEnquire={() => enquire(c.id)} />)
            )}
          </section>
          <div ref={formRef} className="scroll-mt-6 lg:sticky lg:top-6">
            <EnquiryForm courses={page.data?.courses ?? []} picked={picked} onPick={setPicked} />
          </div>
        </div>
      </main>
      <footer className="border-t border-line bg-surface print:hidden">
        <div className="mx-auto flex max-w-6xl flex-wrap items-start justify-between gap-x-8 gap-y-3 px-4 py-6 text-sm text-ink-2 sm:px-6">
          <div className="min-w-0 space-y-1">
            <p className="font-medium text-ink">{institute?.name || APP_NAME}</p>
            {institute?.address && <p>{institute.address}</p>}
            {phone && (
              <p>
                <a href={tel} className="hover:text-ink">
                  {institute!.phone}
                </a>
              </p>
            )}
          </div>
          <nav className="flex flex-wrap gap-x-4 gap-y-1" aria-label="More">
            <Link to="/verify" className="text-accent-ink underline underline-offset-2">
              Verify a certificate
            </Link>
            <Link to="/login" className="text-accent-ink underline underline-offset-2">
              Student sign-in
            </Link>
          </nav>
        </div>
      </footer>
      {phone && (
        // Thumb-reach contact on phones; the header and footer cover larger screens.
        <div className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-2 gap-2 border-t border-line bg-surface p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:hidden print:hidden">
          <Button asChild>
            <a href={tel}>
              <Phone aria-hidden /> Call
            </a>
          </Button>
          <Button asChild variant="primary">
            <a href={waLink(phone, `Hi, I'd like to know about your courses.`)} target="_blank" rel="noopener noreferrer">
              <MessageCircle aria-hidden /> WhatsApp
            </a>
          </Button>
        </div>
      )}
    </div>
  );
}

function CourseCard({ course: c, onEnquire }: { course: PublicCourse; onEnquire: () => void }) {
  return (
    <article className={cn(panel, 'p-5 sm:p-6')} aria-labelledby={`course-${c.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 id={`course-${c.id}`} className="text-xl font-semibold tracking-tight">
            {c.name}
          </h2>
          <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-2">
            {c.duration && (
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-4 w-4" aria-hidden /> {c.duration}
              </span>
            )}
            <span className="inline-flex items-center gap-1.5">
              <MonitorPlay className="h-4 w-4" aria-hidden /> {MODE_LABEL[c.modes]}
            </span>
            {c.fee !== null && (
              <span className="inline-flex items-center gap-1.5 text-ink">
                <IndianRupee className="h-4 w-4" aria-hidden />
                {rupees(c.fee).replace('₹', '')}
                {c.instalments && c.instalments > 1 && <span className="text-ink-2">in up to {c.instalments} instalments</span>}
              </span>
            )}
          </p>
        </div>
        <Button variant="primary" size="sm" onClick={onEnquire}>
          Enquire
        </Button>
      </div>
      {c.summary && <p className="mt-3 max-w-prose">{c.summary}</p>}
      {c.syllabus && (
        <details className="group mt-4 rounded-md border border-line">
          <summary className="cursor-pointer select-none px-4 py-2.5 text-sm font-medium hover:bg-surface-2">What you’ll learn</summary>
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

const EMPTY: EnquiryInput = { name: '', phone: '', email: '', courseId: null, mode: '', message: '', website: '' };

function EnquiryForm({ courses, picked, onPick }: { courses: PublicCourse[]; picked: number | null; onPick: (id: number | null) => void }) {
  const [f, setF] = useState(EMPTY);
  const send = useMutation({ mutationFn: (e: EnquiryInput) => proxmoxApi.sendEnquiry(e) });
  const course = courses.find((c) => c.id === picked);

  if (send.isSuccess)
    return (
      <div className={cn(panel, 'p-6')} role="status">
        <CheckCircle2 className="h-6 w-6 text-ok" aria-hidden />
        <h2 className="mt-3 text-lg font-semibold">Thank you, {f.name.split(' ')[0]}</h2>
        <p className="mt-1.5 text-ink-2">We’ve got your enquiry{course ? ` about ${course.name}` : ''} and will call you on {f.phone} soon, usually the same working day.</p>
        <Button
          className="mt-5"
          onClick={() => {
            setF(EMPTY);
            onPick(null);
            send.reset();
          }}
        >
          Send another
        </Button>
      </div>
    );

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    send.mutate({ ...f, courseId: picked });
  };

  return (
    <form onSubmit={submit} className={cn(panel, 'space-y-4 p-5 sm:p-6')} aria-labelledby="enquiry-title">
      <div>
        <h2 id="enquiry-title" className="text-lg font-semibold">
          Ask about a course
        </h2>
        <p className="mt-1 text-sm text-ink-2">Batch timings, fees, a free demo class: leave your number and we’ll call you.</p>
      </div>
      <Field id="enq-name" label="Your name">
        <input id="enq-name" name="name" className="field" autoComplete="name" maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
      </Field>
      <Field id="enq-phone" label="Mobile number">
        <input id="enq-phone" type="tel" className="field" autoComplete="tel" inputMode="tel" placeholder="98000 00000" maxLength={20} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} required />
      </Field>
      <Field id="enq-email" label="Email (optional)">
        <input id="enq-email" type="email" className="field" autoComplete="email" maxLength={200} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
      </Field>
      <Field id="enq-course" label="Course">
        <select id="enq-course" className="field" value={picked ?? ''} onChange={(e) => onPick(e.target.value ? Number(e.target.value) : null)}>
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
        <textarea id="enq-message" className="field min-h-20" maxLength={1000} placeholder="Weekend batch? Already working in IT?" value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} />
      </Field>
      {/* People never see this; form-filling bots do, and fill it in. */}
      <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor="enq-website">Website</label>
        <input id="enq-website" tabIndex={-1} autoComplete="off" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} />
      </div>
      {send.isError && <Alert>{explain(send.error)}</Alert>}
      <Button type="submit" variant="primary" className="w-full" disabled={send.isPending}>
        {send.isPending && <Loader2 className="animate-spin" />}
        Send enquiry
      </Button>
      <p className="text-xs text-ink-2">We only use your number to reply to this enquiry.</p>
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
