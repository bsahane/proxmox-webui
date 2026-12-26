import { Suspense, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Clock, FileText, IndianRupee, MonitorPlay, UserCheck } from 'lucide-react';
import { MarkdownBody } from '@/components/notes';
import { Button } from '@/components/ui/button';
import { Alert, Loading } from '@/components/ui/feedback';
import { courseModeLabel, dialDigits } from '@/lib/academy';
import { rupees } from '@/lib/fees';
import { tPublic, usePublicLocale } from '@/lib/i18n';
import { buildCourseJsonLd, useSeoMeta } from '@/lib/seo';
import { APP_NAME, cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { PublicDemoSlot } from '@/types/proxmox';
import {
  DemoBookingModal,
  DemoSlotsGrid,
  EnquiryForm,
  MobileContactBar,
  PublicFooter,
  PublicHeader,
  TestimonialCard,
  UpcomingBatchesList,
} from './Courses';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';

export default function CourseDetail() {
  const [locale] = usePublicLocale();
  const { slug = '' } = useParams();
  const detail = useQuery({
    queryKey: ['public-course', slug],
    queryFn: () => proxmoxApi.publicCourseBySlug(slug),
    enabled: Boolean(slug),
    retry: false,
  });

  const institute = detail.data?.institute;
  const course = detail.data?.course;
  const [picked, setPicked] = useState<number | null>(null);
  const [bookingSlot, setBookingSlot] = useState<PublicDemoSlot | null>(null);
  const formRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (course?.id) setPicked(course.id);
  }, [course?.id]);

  const canonicalSlug = course ? course.slug || String(course.id) : slug;
  const canonicalPath = `/courses/${encodeURIComponent(canonicalSlug)}`;
  const fullUrl = typeof window !== 'undefined' ? `${window.location.origin}${canonicalPath}` : canonicalPath;
  const brand = institute?.name || APP_NAME;

  useSeoMeta({
    title: course ? `${course.name} · ${brand}` : `Course · ${brand}`,
    description: course?.summary || undefined,
    canonicalPath,
    jsonLd: course ? buildCourseJsonLd(course, institute, fullUrl) : null,
  });

  const phone = institute?.phone ? dialDigits(institute.phone) : '';
  const tel = institute?.phone ? `tel:${institute.phone.replace(/[^\d+]/g, '')}` : '';

  const scrollToEnquiry = (courseId: number | null) => {
    if (courseId !== null) setPicked(courseId);
    formRef.current?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'start',
    });
    formRef.current?.querySelector<HTMLInputElement>('input[name="name"]')?.focus({ preventScroll: true });
  };

  const faqs = (course?.faq ?? []).filter((f) => f?.q?.trim() && f?.a?.trim());
  const trainer = course?.trainer_name || course?.trainerName || '';
  const brochure = course?.brochure_url || course?.brochureUrl || '';

  const allTestimonials = detail.data?.testimonials ?? [];
  const matchingTestimonials = course
    ? allTestimonials.filter((t) => {
        if (!t.course) return false;
        const a = t.course.toLowerCase();
        const b = course.name.toLowerCase();
        return a.includes(b) || b.includes(a);
      })
    : [];
  const shownTestimonials = matchingTestimonials.length > 0 ? matchingTestimonials : allTestimonials.slice(0, 4);

  return (
    <div className={cn('min-h-screen', phone && 'max-sm:pb-16')}>
      <PublicHeader institute={institute} />
      <main className="mx-auto max-w-6xl px-4 pb-20 pt-6 sm:px-6 sm:pt-10">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-sm text-ink-2">
          <Link to="/courses" className="hover:text-ink hover:underline">
            {tPublic(locale, 'courses')}
          </Link>
          <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="truncate text-ink">{course?.name || slug}</span>
        </nav>

        {detail.isError ? (
          <div className="mt-6 space-y-4">
            <Alert>{explain(detail.error)}</Alert>
            <Button asChild>
              <Link to="/courses">{tPublic(locale, 'backToAllCourses')}</Link>
            </Button>
          </div>
        ) : !detail.data || !course ? (
          <Loading>{tPublic(locale, 'loadingSyllabus')}</Loading>
        ) : (
          <div className="mt-5 grid gap-8 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
            <div className="min-w-0 space-y-8">
              <header className={cn(panel, 'p-5 sm:p-6')}>
                <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{course.name}</h1>
                {course.summary && <p className="mt-2 max-w-prose text-base text-ink-2">{course.summary}</p>}
                <dl className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm text-ink-2">
                  {course.duration && (
                    <div className="inline-flex items-center gap-1.5">
                      <Clock className="h-4 w-4 shrink-0" aria-hidden />
                      <dt className="sr-only">Duration</dt>
                      <dd>{course.duration}</dd>
                    </div>
                  )}
                  <div className="inline-flex items-center gap-1.5">
                    <MonitorPlay className="h-4 w-4 shrink-0" aria-hidden />
                    <dt className="sr-only">Mode</dt>
                    <dd>{courseModeLabel(locale, course.modes)}</dd>
                  </div>
                  {trainer && (
                    <div className="inline-flex items-center gap-1.5">
                      <UserCheck className="h-4 w-4 shrink-0" aria-hidden />
                      <dt className="sr-only">Trainer</dt>
                      <dd>{tPublic(locale, 'trainerPrefix', { name: trainer })}</dd>
                    </div>
                  )}
                  {course.fee !== null && course.fee !== undefined && (
                    <div className="inline-flex items-center gap-1.5 font-medium text-ink">
                      <IndianRupee className="h-4 w-4 shrink-0" aria-hidden />
                      <dt className="sr-only">Course fee</dt>
                      <dd>
                        {rupees(course.fee).replace('₹', '')}
                        {course.instalments && course.instalments > 1 && (
                          <span className="ml-1 font-normal text-ink-2">
                            ({tPublic(locale, 'upToInstalments', { n: course.instalments })})
                          </span>
                        )}
                      </dd>
                    </div>
                  )}
                </dl>
                <div className="mt-5 flex flex-wrap gap-2.5">
                  <Button variant="primary" onClick={() => scrollToEnquiry(course.id)}>
                    {tPublic(locale, 'enquireAboutCourse')}
                  </Button>
                  {brochure && (
                    <Button variant="secondary" asChild>
                      <a href={brochure} target="_blank" rel="noopener noreferrer">
                        <FileText aria-hidden /> {tPublic(locale, 'downloadBrochure')}
                      </a>
                    </Button>
                  )}
                </div>
              </header>

              {detail.data.upcomingBatches.length > 0 && (
                <section aria-labelledby="course-batches-heading" className="space-y-3">
                  <h2 id="course-batches-heading" className="text-xl font-semibold tracking-tight">
                    {tPublic(locale, 'upcomingBatches')}
                  </h2>
                  <UpcomingBatchesList
                    batches={detail.data.upcomingBatches}
                    onEnquire={() => scrollToEnquiry(course.id)}
                    hideCourseName
                  />
                </section>
              )}

              {detail.data.demoSlots.length > 0 && (
                <section aria-labelledby="course-demos-heading" className="space-y-3">
                  <h2 id="course-demos-heading" className="text-xl font-semibold tracking-tight">
                    {tPublic(locale, 'freeDemoSessions')}
                  </h2>
                  <DemoSlotsGrid slots={detail.data.demoSlots} onBook={setBookingSlot} />
                </section>
              )}

              {course.syllabus && (
                <section aria-labelledby="course-syllabus-heading" className="space-y-3">
                  <h2 id="course-syllabus-heading" className="text-xl font-semibold tracking-tight">
                    {tPublic(locale, 'courseSyllabus')}
                  </h2>
                  <div className={cn(panel, 'p-5 text-sm sm:p-6')}>
                    <Suspense fallback={<Loading>{tPublic(locale, 'loadingSyllabus')}</Loading>}>
                      <MarkdownBody text={course.syllabus} />
                    </Suspense>
                  </div>
                </section>
              )}

              {faqs.length > 0 && (
                <section aria-labelledby="course-faq-heading" className="space-y-3">
                  <h2 id="course-faq-heading" className="text-xl font-semibold tracking-tight">
                    {tPublic(locale, 'frequentlyAskedQuestions')}
                  </h2>
                  <div className={cn(panel, 'divide-y divide-line')}>
                    {faqs.map((item, idx) => (
                      <details key={idx} className="group">
                        <summary className="cursor-pointer select-none px-5 py-3.5 text-sm font-medium text-ink hover:bg-surface-2">
                          {item.q}
                        </summary>
                        <p className="whitespace-pre-line border-t border-line px-5 py-3.5 text-sm text-ink-2">
                          {item.a}
                        </p>
                      </details>
                    ))}
                  </div>
                </section>
              )}

              {shownTestimonials.length > 0 && (
                <section aria-labelledby="course-testimonials-heading" className="space-y-3">
                  <h2 id="course-testimonials-heading" className="text-xl font-semibold tracking-tight">
                    {tPublic(locale, 'whatStudentsSay')}
                  </h2>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {shownTestimonials.map((t) => (
                      <TestimonialCard key={t.id} item={t} />
                    ))}
                  </div>
                </section>
              )}
            </div>

            <div ref={formRef} className="scroll-mt-6 lg:sticky lg:top-6">
              <EnquiryForm
                courses={[course]}
                picked={picked ?? course.id}
                onPick={setPicked}
                heading={tPublic(locale, 'askAboutNamedCourse', { course: course.name })}
              />
            </div>
          </div>
        )}
      </main>
      <PublicFooter institute={institute} />
      <MobileContactBar
        phone={phone}
        tel={tel}
        text={course ? `Hi, I'd like batch details for ${course.name}.` : "Hi, I'd like to know about your courses."}
      />
      <DemoBookingModal slot={bookingSlot} onClose={() => setBookingSlot(null)} />
    </div>
  );
}
