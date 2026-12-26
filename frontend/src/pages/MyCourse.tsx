import { Suspense, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, Award, BookCheck, BookOpen, Briefcase, CalendarDays, CheckCircle2, Circle, Copy, CreditCard, Download, ExternalLink, FileText,
  FlaskConical, Gift, HelpCircle, IndianRupee, Loader2, MessageCircle, Plus, Printer, QrCode, RotateCcw, Send, ShieldCheck, Star, Target, Trophy, UserCheck, Video, X,
} from 'lucide-react';
import { DoubtAttachmentPicker, DoubtMessageAttachment } from '@/components/doubt-attachment';
import { CreditNoteModal, InvoiceModal } from '@/components/invoice-sheet';
import { ConfirmDialog } from '@/components/machine';
import { Masthead } from '@/components/masthead';
import { MarkdownBody } from '@/components/notes';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { Meter } from '@/components/ui/meter';
import { SegmentedControl } from '@/components/ui/segmented-control';
import {
  APP_STATUS_LABEL, BOOKING_RESULT_LABEL, BOOKING_STATUS_LABEL, DOUBT_LABEL, JOB_KIND_LABEL, JOB_MODE_LABEL,
  MARK_LABEL, PACE_LABEL, attendanceTone, classDay, classSpan, handleDoubtPaste, plainDay,
} from '@/lib/academy';
import { buildClientUpiUri, METHOD_LABEL, rupees, typedAmount } from '@/lib/fees';
import { useMyFleet, useMyToday } from '@/lib/lab';
import { useNotes } from '@/lib/notes';
import { encodeQrMatrix, qrSvgPath } from '@/lib/qr';
import { pushToast, usePageTitle } from '@/lib/ui-store';
import { formatDay, plural } from '@/lib/updates';
import { APP_NAME, cn, copyText } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type {
  BatchSyllabus, ExamSlot, FeeAdjustment, InterviewBooking, InterviewTrackId, MyCourse as Data, MyCourseFeeEnrolment, Payment, PlacementJob, ReferralStatus, StudentExamBooking, StudentLessonView, StudentProfile, StudentSurvey, SurveyPace,
} from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
type CourseTab = 'overview' | 'doubts' | 'placements' | 'exams';

/** A student's complete course hub: classes, syllabus, feedback, doubts, placements, exam centre, fees and certificates. */
export default function MyCourse() {
  usePageTitle('My course');
  const [params, setParams] = useSearchParams();
  const rawTab = params.get('tab');
  const tab: CourseTab =
    rawTab === 'doubts' || rawTab === 'placements' || rawTab === 'exams' ? rawTab : 'overview';

  const page = useQuery({ queryKey: ['my-course'], queryFn: () => proxmoxApi.myCourse(), refetchInterval: 2 * 60_000 });

  const openSurveys = page.data?.surveys.filter((s) => s.rating === null).length ?? 0;
  const answeredDoubts = page.data?.doubts.filter((d) => d.status === 'answered').length ?? 0;

  return (
    <div className="min-h-screen">
      <Masthead />
      <main className="mx-auto max-w-7xl px-4 pb-16 pt-6 sm:px-6 sm:pt-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">My course</h1>
            <p className="mt-1 text-ink-2">
              {page.data?.cohorts.length
                ? `Batch ${page.data.cohorts.join(', ')}`
                : 'Your classes, syllabus, doubts, placements, exam centre, fees and certificates.'}
            </p>
          </div>
          <SegmentedControl
            size="sm"
            ariaLabel="Course section"
            value={tab}
            onChange={(next) => setParams(next === 'overview' ? {} : { tab: next }, { replace: true })}
            options={[
              { value: 'overview', label: `Classes & progress${openSurveys ? ` (${openSurveys})` : ''}` },
              { value: 'doubts', label: `Doubts${answeredDoubts ? ` (${answeredDoubts})` : ''}` },
              { value: 'placements', label: 'Placements' },
              { value: 'exams', label: 'Exam centre' },
            ]}
          />
        </div>

        {page.isLoadingError ? (
          <Alert>{explain(page.error)}</Alert>
        ) : !page.data ? (
          <Loading>Loading your course…</Loading>
        ) : tab === 'overview' ? (
          <OverviewTab d={page.data} />
        ) : tab === 'doubts' ? (
          <DoubtsTab d={page.data} initialPool={params.get('pool') ?? ''} initialNote={params.get('note')} />
        ) : tab === 'placements' ? (
          <PlacementsTab d={page.data} />
        ) : (
          <ExamCentreTab d={page.data} />
        )}
      </main>
    </div>
  );
}

function Heading({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <h2 className="flex items-center gap-2 border-b border-line px-5 py-3 font-semibold [&_svg]:h-4 [&_svg]:w-4 [&_svg]:text-ink-2">
      {icon}
      {children}
    </h2>
  );
}

/* ── 1. Classes, syllabus, module feedback, attendance, fees & certs ──── */

function OverviewTab({ d }: { d: Data }) {
  const isStudent = useAuthStore((s) => s.isStudent);
  const pendingSurveys = (d.surveys ?? []).filter((s) => s.rating === null);
  const lessons = d.lessons ?? [];
  return (
    <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
      <div className="space-y-6">
        {pendingSurveys.map((s) => (
          <SurveyCard key={s.id} survey={s} />
        ))}
        <Upcoming d={d} />
        {lessons.length > 0 && <LearningPathCard lessons={lessons} />}
        {(d.syllabi ?? []).map((syl) => (
          <SyllabusCard key={syl.cohort} syl={syl} />
        ))}
        {isStudent && <AchievementsAndLeaderboardCard />}
        <History d={d} />
      </div>
      <div className="space-y-6">
        <AttendanceCard d={d} />
        <Fees d={d} />
        <Certificates d={d} />
        {isStudent && <ReferAFriendCard instituteName={d.institute?.name || APP_NAME} />}
        {isStudent && <PrivacyDpdpCard />}
      </div>
    </div>
  );
}

const REF_STATUS_LABEL: Record<ReferralStatus, string> = {
  lead: 'Enquired',
  admitted: 'Admitted',
  rewarded: 'Rewarded',
  cancelled: 'Cancelled',
};

function AchievementsAndLeaderboardCard() {
  const qc = useQueryClient();
  const username = useAuthStore((s) => s.username);
  const ach = useQuery({
    queryKey: ['my-achievements', username],
    queryFn: () => proxmoxApi.myAchievements(),
  });

  const toggleOptIn = useMutation({
    mutationFn: (optIn: boolean) => proxmoxApi.setLeaderboardOptIn(optIn),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['my-achievements', username] });
    },
  });

  if (ach.isError || !ach.data) return null;
  const { badges, earnedCount, optIn, cohort, leaderboard } = ach.data;

  return (
    <section className={panel} aria-label="Achievements and batch leaderboard">
      <Heading icon={<Trophy aria-hidden />}>
        Achievements & Batch Leaderboard
        <span className="data ml-auto text-xs font-normal text-ink-2">
          {earnedCount} / {badges.length} earned
        </span>
      </Heading>

      <div className="space-y-5 p-5">
        <ul className="grid gap-2.5 sm:grid-cols-2" aria-label="Practice badges">
          {badges.map((b) => (
            <li
              key={b.id}
              className={cn(
                'flex items-start gap-2.5 rounded-md border p-3 text-sm',
                b.earned ? 'border-ok/40 bg-surface-2/60' : 'border-line text-ink-2',
              )}
            >
              {b.earned ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-ok" aria-hidden />
              ) : (
                <Circle className="mt-0.5 h-4 w-4 shrink-0 text-ink-2/45" aria-hidden />
              )}
              <div className="min-w-0">
                <p className={cn('font-medium', b.earned ? 'text-ink' : 'text-ink-2')}>{b.title}</p>
                <p className="mt-0.5 text-xs text-ink-2">{b.description}</p>
              </div>
            </li>
          ))}
        </ul>

        <div className="space-y-3 border-t border-line pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">
              {cohort ? `Batch ${cohort} practice leaderboard (Top 10)` : 'Batch practice leaderboard'}
            </h3>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink-2">
              <input
                type="checkbox"
                checked={optIn}
                disabled={toggleOptIn.isPending}
                onChange={(e) => toggleOptIn.mutate(e.target.checked)}
              />
              <span>Include my first name on our batch practice leaderboard</span>
            </label>
          </div>

          {toggleOptIn.isError && <Alert>{explain(toggleOptIn.error)}</Alert>}

          {leaderboard.length === 0 ? (
            <p className="rounded-md border border-line bg-surface-2/45 px-3.5 py-3 text-xs text-ink-2">
              No classmates in your batch have opted into the practice leaderboard yet. Tick the box above to share your first name, readiness %, and streak!
            </p>
          ) : (
            <ol className="divide-y divide-line rounded-md border border-line text-sm">
              {leaderboard.map((entry) => (
                <li
                  key={`${entry.rank}-${entry.firstName}`}
                  className={cn(
                    'flex items-center justify-between gap-3 px-3.5 py-2',
                    entry.isMe && 'bg-accent-soft/30',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span className="data w-6 text-xs font-semibold text-ink-2">#{entry.rank}</span>
                    <span className="truncate font-medium text-ink">
                      {entry.firstName}
                      {entry.isMe && <span className="ml-1.5 text-xs text-accent-ink">(You)</span>}
                    </span>
                  </span>
                  <span className="data flex shrink-0 items-center gap-3 text-xs">
                    <span className="text-ink-2">{entry.streakDays}d streak</span>
                    <span className="font-semibold text-ink">
                      {entry.readinessPct !== null ? `${entry.readinessPct}%` : '—'}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </section>
  );
}

function ReferAFriendCard({ instituteName }: { instituteName: string }) {
  const username = useAuthStore((s) => s.username);
  const refs = useQuery({
    queryKey: ['my-referrals', username],
    queryFn: () => proxmoxApi.myReferrals(),
  });

  if (refs.isError || !refs.data || !refs.data.code) return null;
  const { code, defaultRewardInr, items } = refs.data;
  const referralUrl = `${window.location.origin}/courses?ref=${encodeURIComponent(code)}`;
  const shareText = `Hey! Check out hands-on Linux, Cloud & DevOps courses on real virtual lab machines at ${instituteName}. Use my referral link when you enquire: ${referralUrl}`;
  const whatsappShareUrl = `https://wa.me/?text=${encodeURIComponent(shareText)}`;

  return (
    <section className={panel} aria-label="Refer a friend">
      <Heading icon={<Gift aria-hidden />}>Refer a Friend</Heading>
      <div className="space-y-3.5 p-5 text-sm">
        <p className="text-ink-2">
          Share your personal referral link with friends or colleagues.
          {defaultRewardInr > 0 && (
            <>
              {' '}
              Earn <strong className="font-semibold text-ink">{rupees(defaultRewardInr)}</strong> when they admit!
            </>
          )}
        </p>

        <div className="flex items-center justify-between gap-2 rounded-md border border-line bg-surface-2 px-3 py-2">
          <span className="text-xs text-ink-2">Your code</span>
          <span className="data font-semibold tracking-wider text-ink">{code}</span>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            className="flex-1"
            onClick={async () => {
              const ok = await copyText(referralUrl);
              pushToast({ title: ok ? 'Referral link copied' : 'Couldn’t copy link', tone: ok ? 'ok' : undefined });
            }}
          >
            <Copy aria-hidden /> Copy link
          </Button>
          <Button size="sm" variant="primary" className="flex-1" asChild>
            <a href={whatsappShareUrl} target="_blank" rel="noopener noreferrer">
              <MessageCircle aria-hidden /> Share on WhatsApp
            </a>
          </Button>
        </div>

        {items.length > 0 && (
          <div className="border-t border-line pt-3">
            <p className="mb-2 text-xs font-medium text-ink-2">Your referred friends ({items.length})</p>
            <ul className="divide-y divide-line rounded-md border border-line text-xs">
              {items.map((item) => (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <div className="min-w-0">
                    <span className="block truncate font-medium text-ink">
                      {item.referred_name || 'Referred learner'}
                    </span>
                    {item.reward_note && <span className="block text-ink-2">{item.reward_note}</span>}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {item.reward_amount > 0 && (
                      <span className="data font-medium text-ink">{rupees(item.reward_amount)}</span>
                    )}
                    <span
                      className={cn(
                        'rounded-control border px-1.5 py-0.5 font-medium',
                        item.status === 'rewarded'
                          ? 'border-ok/40 text-ok'
                          : item.status === 'admitted'
                            ? 'border-accent text-accent-ink'
                            : 'border-line text-ink-2',
                      )}
                    >
                      {REF_STATUS_LABEL[item.status]}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

function PrivacyDpdpCard() {
  const download = useMutation({
    mutationFn: () => proxmoxApi.downloadMyDataExport(),
    onSuccess: () =>
      pushToast({
        title: 'Personal data export downloaded',
        tone: 'ok',
      }),
  });

  return (
    <section className={cn(panel, 'space-y-3 p-4 text-xs text-ink-2')} aria-label="Privacy and DPDP data export">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-ink">Privacy & DPDP</span>
        <Link to="/privacy" className="text-accent-ink underline underline-offset-2">
          Privacy notice
        </Link>
      </div>
      <p>
        Download a machine-readable copy of your profile, attendance, fee invoices, exam attempts, doubts, and certificates under the DPDP Act 2023.
      </p>
      {download.isError && <Alert>{explain(download.error)}</Alert>}
      <Button
        size="sm"
        variant="secondary"
        className="w-full"
        disabled={download.isPending}
        onClick={() => download.mutate()}
      >
        {download.isPending ? <Loader2 className="animate-spin" /> : <Download aria-hidden />}
        Download my personal data (JSON)
      </Button>
    </section>
  );
}

function LearningPathCard({ lessons }: { lessons: StudentLessonView[] }) {
  const qc = useQueryClient();
  const username = useAuthStore((s) => s.username);
  const [readingNote, setReadingNote] = useState<{ id: number; title: string } | null>(null);

  const toggle = useMutation({
    mutationFn: ({ id, completed }: { id: number; completed: boolean }) => proxmoxApi.setLessonComplete(id, completed),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['my-course'] });
      qc.invalidateQueries({ queryKey: ['my-today', username] });
    },
  });

  const groups = useMemo(() => {
    const out: { module: string; items: StudentLessonView[] }[] = [];
    for (const item of lessons) {
      const mod = item.module_title || item.course_name || 'Course lessons';
      const last = out[out.length - 1];
      if (last && last.module === mod) last.items.push(item);
      else out.push({ module: mod, items: [item] });
    }
    return out;
  }, [lessons]);

  const completedCount = lessons.filter((l) => l.completed).length;
  const pct = lessons.length > 0 ? Math.round((completedCount / lessons.length) * 100) : 0;

  const noteQuery = useQuery({
    queryKey: ['note-body', username, readingNote?.id, null],
    queryFn: () => proxmoxApi.noteBody(readingNote!.id),
    enabled: readingNote !== null,
  });

  return (
    <section className={panel} aria-label="Learning path and homework">
      <Heading icon={<BookOpen aria-hidden />}>Learning path & homework</Heading>
      <div className="px-5 py-4">
        <div className="flex items-baseline justify-between gap-2 text-sm">
          <span className="text-ink-2">
            {completedCount} of {lessons.length} lessons completed
          </span>
          <span className="data font-semibold">{pct}%</span>
        </div>
        <Meter value={lessons.length > 0 ? completedCount / lessons.length : 0} tone="ok" className="mt-2" />
      </div>
      {toggle.isError && (
        <div className="px-5 pb-3">
          <Alert>{explain(toggle.error)}</Alert>
        </div>
      )}
      <div className="divide-y divide-line border-t border-line text-sm">
        {groups.map((g, gi) => (
          <details key={`${g.module}-${gi}`} open={g.items.some((i) => !i.completed) || gi === 0} className="group">
            <summary className="flex cursor-pointer select-none items-center justify-between px-5 py-2.5 font-medium hover:bg-surface-2">
              <span>{g.module}</span>
              <span className="data text-xs text-ink-2">
                {g.items.filter((i) => i.completed).length}/{g.items.length}
              </span>
            </summary>
            <ul className="divide-y divide-line border-t border-line bg-surface-2/25">
              {g.items.map((item) => {
                const pendingThis = toggle.isPending && toggle.variables?.id === item.id;
                return (
                  <li key={item.id} className="px-5 py-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 flex-1 items-start gap-2.5">
                        <button
                          type="button"
                          disabled={pendingThis}
                          onClick={() => toggle.mutate({ id: item.id, completed: !item.completed })}
                          aria-pressed={item.completed}
                          aria-label={item.completed ? `Mark “${item.title}” incomplete` : `Mark “${item.title}” complete`}
                          className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-control text-ink-2 transition-colors hover:text-ink disabled:opacity-50"
                        >
                          {pendingThis ? (
                            <Loader2 className="h-4 w-4 animate-spin text-accent-ink" aria-hidden />
                          ) : item.completed ? (
                            <CheckCircle2 className="h-4 w-4 text-ok" aria-hidden />
                          ) : (
                            <Circle className="h-4 w-4 text-ink-2/60" aria-hidden />
                          )}
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={cn('font-medium [overflow-wrap:anywhere]', item.completed && 'text-ink-2 line-through')}>
                              {item.title}
                            </span>
                            {item.completed && item.source === 'exam' && (
                              <span className="inline-flex items-center rounded-control border border-ok/40 bg-surface px-1.5 py-0.5 text-[11px] font-medium text-ok">
                                Auto-verified in exam
                              </span>
                            )}
                            {item.objective_tag && (
                              <span className="data rounded-control border border-line bg-surface px-1.5 py-0.5 text-[11px] text-ink-2">
                                {item.objective_tag}
                              </span>
                            )}
                          </div>
                          {item.homework && (
                            <p className="mt-1 whitespace-pre-line text-xs text-ink-2">{item.homework}</p>
                          )}
                          {item.due_date && (
                            <p className="mt-1 text-xs font-medium text-ink-2">Due {plainDay(item.due_date)}</p>
                          )}
                        </div>
                      </div>
                      {item.note_id && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => setReadingNote({ id: item.note_id!, title: item.note_title || item.title })}
                        >
                          <FileText aria-hidden /> Read note
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </details>
        ))}
      </div>

      <Modal
        open={readingNote !== null}
        onOpenChange={(o) => !o && setReadingNote(null)}
        title={readingNote?.title ?? 'Lesson note'}
      >
        {readingNote && (
          <div className="space-y-4">
            {noteQuery.isError ? (
              <Alert>{explain(noteQuery.error)}</Alert>
            ) : noteQuery.data === undefined ? (
              <Loading>Opening note…</Loading>
            ) : (
              <div className="max-h-[62vh] overflow-y-auto pr-1 text-sm">
                <Suspense fallback={<Loading>Opening note…</Loading>}>
                  <MarkdownBody text={noteQuery.data} />
                </Suspense>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
              <Link
                to={`/course?tab=doubts&note=${readingNote.id}`}
                onClick={() => setReadingNote(null)}
                className="text-xs font-medium text-accent-ink underline underline-offset-2"
              >
                Ask a doubt on this note
              </Link>
              <Button size="sm" variant="secondary" onClick={() => setReadingNote(null)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}

function SurveyCard({ survey }: { survey: StudentSurvey }) {
  const qc = useQueryClient();
  const [rating, setRating] = useState<number | null>(null);
  const [pace, setPace] = useState<SurveyPace>('right');
  const [liked, setLiked] = useState('');
  const [improve, setImprove] = useState('');

  const send = useMutation({
    mutationFn: () => proxmoxApi.submitSurvey(survey.id, { rating: rating!, pace, liked, improve }),
    onSuccess: () => {
      pushToast({ title: 'Thank you — feedback sent to your instructor', tone: 'ok' });
      qc.invalidateQueries({ queryKey: ['my-course'] });
    },
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (rating === null) return;
    send.mutate();
  };

  return (
    <form onSubmit={submit} className={cn(panel, 'space-y-4 p-5')} aria-labelledby={`survey-${survey.id}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={`survey-${survey.id}`} className="flex items-center gap-2 font-semibold">
          <Star className="h-4 w-4 text-warn-ink" aria-hidden /> Module feedback: {survey.title}
        </h2>
        <span className="text-xs text-ink-2">Batch {survey.cohort}</span>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <fieldset>
          <legend className="field-label">Overall rating (choose 1–5)</legend>
          <div className="flex gap-1.5">
            {[1, 2, 3, 4, 5].map((n) => (
              <label
                key={n}
                className={cn(
                  'data flex h-9 w-10 cursor-pointer items-center justify-center rounded-control border text-sm font-medium transition-colors',
                  rating === n ? 'border-accent bg-accent-soft/45 text-ink' : 'border-line hover:bg-surface-2',
                )}
              >
                <input type="radio" name={`rate-${survey.id}`} className="sr-only" checked={rating === n} onChange={() => setRating(n)} />
                {n}★
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="field-label">Teaching pace</legend>
          <div className="flex flex-wrap gap-3 pt-1.5 text-sm">
            {(['slow', 'right', 'fast'] as const).map((p) => (
              <label key={p} className="inline-flex items-center gap-1.5">
                <input type="radio" name={`pace-${survey.id}`} checked={pace === p} onChange={() => setPace(p)} />
                {PACE_LABEL[p]}
              </label>
            ))}
          </div>
        </fieldset>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={`liked-${survey.id}`} className="field-label">What helped most (optional)</label>
          <input id={`liked-${survey.id}`} className="field" maxLength={1000} placeholder="Live LVM troubleshooting on node2" value={liked} onChange={(e) => setLiked(e.target.value)} />
        </div>
        <div>
          <label htmlFor={`imp-${survey.id}`} className="field-label">Anything still unclear (optional)</label>
          <input id={`imp-${survey.id}`} className="field" maxLength={1000} placeholder="Need one more SELinux context example" value={improve} onChange={(e) => setImprove(e.target.value)} />
        </div>
      </div>

      {send.isError && <Alert>{explain(send.error)}</Alert>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" size="sm" disabled={send.isPending || rating === null}>
          {send.isPending && <Loader2 className="animate-spin" />}
          Send feedback
        </Button>
        {rating === null && <span className="text-xs text-ink-2">Pick a star rating above to submit.</span>}
      </div>
    </form>
  );
}

function SyllabusCard({ syl }: { syl: BatchSyllabus }) {
  if (syl.totalCount === 0) return null;
  const groups: { module: string; items: BatchSyllabus['items'] }[] = [];
  for (const item of syl.items) {
    const last = groups[groups.length - 1];
    if (last && last.module === item.module) last.items.push(item);
    else groups.push({ module: item.module, items: [item] });
  }

  return (
    <section className={panel} aria-label={`Syllabus: ${syl.courseName}`}>
      <Heading icon={<BookCheck aria-hidden />}>Syllabus progress — {syl.courseName}</Heading>
      <div className="px-5 py-4">
        <div className="flex items-baseline justify-between gap-2 text-sm">
          <span className="text-ink-2">
            {syl.coveredCount} of {syl.totalCount} topics covered in batch <span className="data">{syl.cohort}</span>
          </span>
          <span className="data font-semibold">{syl.percent ?? 0}%</span>
        </div>
        <Meter value={(syl.percent ?? 0) / 100} tone="ok" className="mt-2" />
      </div>
      <div className="divide-y divide-line border-t border-line text-sm">
        {groups.map((g, gi) => (
          <details key={`${g.module}-${gi}`} open={g.items.some((i) => !i.covered)} className="group">
            <summary className="flex cursor-pointer select-none items-center justify-between px-5 py-2.5 font-medium hover:bg-surface-2">
              <span>{g.module || 'Course topics'}</span>
              <span className="data text-xs text-ink-2">
                {g.items.filter((i) => i.covered).length}/{g.items.length}
              </span>
            </summary>
            <ul className="divide-y divide-line border-t border-line bg-surface-2/25">
              {g.items.map((item) => (
                <li key={item.key} className="flex items-center justify-between gap-3 px-5 py-2">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <CheckCircle2 className={cn('h-4 w-4 shrink-0', item.covered ? 'text-ok' : 'text-ink-2/35')} aria-hidden />
                    <span className={cn(item.covered ? 'text-ink' : 'text-ink-2')}>{item.title}</span>
                  </span>
                  <span className="shrink-0 text-xs text-ink-2">{item.covered_at ? formatDay(item.covered_at) : 'Upcoming'}</span>
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>
    </section>
  );
}

function Upcoming({ d }: { d: Data }) {
  const now = Date.now();
  return (
    <section className={panel} aria-label="Coming up">
      <Heading icon={<CalendarDays aria-hidden />}>Coming up</Heading>
      {d.upcoming.length === 0 ? (
        <p className="px-5 py-10 text-center text-ink-2">No classes scheduled in the next two months. Your instructor adds them here.</p>
      ) : (
        <ul className="divide-y divide-line">
          {d.upcoming.map((s) => {
            const live = !s.cancelled && Date.parse(s.starts_at) - 15 * 60_000 <= now;
            return (
              <li key={s.id} className={cn('flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3', s.cancelled && 'text-ink-2')}>
                <div className="min-w-0">
                  <p className={cn('font-medium', s.cancelled && 'line-through')}>{s.topic}</p>
                  <p className="text-sm text-ink-2">
                    {classDay(s.starts_at)}, {classSpan(s.starts_at, s.minutes)} · {s.cancelled ? <span className="font-medium text-warn-ink">Cancelled</span> : s.mode === 'online' ? 'Online' : 'Classroom'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {s.mode === 'online' && s.link && !s.cancelled && (
                    <a
                      href={s.link}
                      target="_blank"
                      rel="noreferrer"
                      className={cn(
                        'inline-flex h-8 items-center gap-1.5 rounded-control px-3 text-sm font-medium',
                        live ? 'bg-accent text-on-accent hover:bg-accent-hover' : 'border border-field-line text-ink hover:bg-surface-2',
                      )}
                    >
                      {live ? 'Join now' : 'Class link'} <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                    </a>
                  )}
                  {s.recording_url && (
                    <a
                      href={s.recording_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-8 items-center gap-1.5 rounded-control border border-field-line px-3 text-sm font-medium text-ink hover:bg-surface-2"
                    >
                      <Video className="h-3.5 w-3.5" aria-hidden /> Watch recording <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                    </a>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function History({ d }: { d: Data }) {
  if (d.history.length === 0) return null;
  return (
    <section className={panel} aria-label="Past classes">
      <Heading icon={<UserCheck aria-hidden />}>Past classes</Heading>
      <ul className="divide-y divide-line text-sm">
        {d.history.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5">
            <span className="min-w-0">
              <span className="block truncate">{s.topic}</span>
              <span className="text-xs text-ink-2">{classDay(s.starts_at)}</span>
            </span>
            <span className="flex shrink-0 items-center gap-3">
              {s.recording_url && (
                <a
                  href={s.recording_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-accent-ink underline underline-offset-2"
                >
                  <Video className="h-3.5 w-3.5" aria-hidden /> Watch recording
                </a>
              )}
              <span className={cn('text-xs font-medium', s.status === 'absent' ? 'text-danger' : s.status === 'late' ? 'text-warn-ink' : s.status === 'present' ? 'text-ok' : 'text-ink-2')}>
                {s.status ? MARK_LABEL[s.status] : 'Not marked'}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function AttendanceCard({ d }: { d: Data }) {
  const a = d.attendance;
  const tone = attendanceTone(a.percent);
  return (
    <section className={cn(panel, 'p-5')} aria-label="Attendance">
      <p className="text-sm text-ink-2">Attendance</p>
      {a.percent === null ? (
        <p className="mt-1 text-ink-2">Shows once your instructor takes the first register.</p>
      ) : (
        <>
          <p className={cn('data mt-1 text-3xl font-semibold', tone === 'danger' ? 'text-danger' : tone === 'warn' && 'text-warn-ink')}>{a.percent}%</p>
          <Meter value={a.percent / 100} tone={tone} className="mt-2" />
          <p className="mt-2 text-sm text-ink-2">
            You came to {a.attended} of {plural(a.held, 'class', 'classes')}
            {a.late > 0 && `, ${a.late} late`}.{tone !== 'ok' && ' Catch up with the notes and your lab, and talk to your instructor if something is in the way.'}
          </p>
        </>
      )}
    </section>
  );
}

function Fees({ d }: { d: Data }) {
  const displayName = useAuthStore((s) => s.displayName);
  const username = useAuthStore((s) => s.username);
  const studentName = displayName || username?.replace(/@pve$/, '') || 'Student';

  const [invoiceTarget, setInvoiceTarget] = useState<{ enrolment: MyCourseFeeEnrolment; payment: Payment } | null>(null);
  const [creditTarget, setCreditTarget] = useState<{ enrolment: MyCourseFeeEnrolment; adjustment: FeeAdjustment } | null>(null);
  const [upiModalEnrol, setUpiModalEnrol] = useState<MyCourseFeeEnrolment | null>(null);
  const [payLinks, setPayLinks] = useState<Record<number, string>>({});

  const createLink = useMutation({
    mutationFn: ({ id, amount }: { id: number; amount: number }) => proxmoxApi.createMyPaymentLink(id, amount),
    onSuccess: (res, vars) => {
      setPayLinks((cur) => ({ ...cur, [vars.id]: res.shortUrl }));
      const win = window.open(res.shortUrl, '_blank', 'noopener,noreferrer');
      if (!win) {
        pushToast({ title: 'Payment link ready — tap Open Razorpay link below', tone: 'ok' });
      }
    },
  });

  if (d.fees.length === 0) return null;
  const hasSelfPay = Boolean(d.razorpayEnabled || d.upiPay?.enabled);

  return (
    <section className={panel} aria-label="Fees">
      <Heading icon={<IndianRupee aria-hidden />}>Fees</Heading>
      <ul className="divide-y divide-line">
        {d.fees.map((e) => {
          const suggestedAmount = e.overdue > 0 ? e.overdue : (e.next?.amount ?? e.balance);
          const pendingClaims = (e.orders ?? []).filter((o) => o.provider === 'upi_qr' && o.status === 'submitted');
          const rejectedClaim = (e.orders ?? []).find((o) => o.provider === 'upi_qr' && o.status === 'cancelled' && o.note);
          const refunds = (e.adjustments ?? []).filter((a) => a.kind === 'refund');
          const waivers = (e.adjustments ?? []).filter((a) => a.kind === 'scholarship' || a.kind === 'write_off');
          const linkPendingThis = createLink.isPending && createLink.variables?.id === e.id;

          return (
            <li key={e.id} className="space-y-2.5 px-5 py-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">{e.course}</p>
                {e.coupon_code && (
                  <span className="data rounded-control border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink-2">
                    {e.coupon_code}
                  </span>
                )}
              </div>

              <dl className="grid grid-cols-2 gap-y-1">
                <dt className="text-ink-2">Course fee</dt>
                <dd className="text-right tabular-nums">{rupees(e.fee)}</dd>
                <dt className="text-ink-2">Paid</dt>
                <dd className="text-right tabular-nums">{rupees(e.paid)}</dd>
                {(e.refunded ?? 0) > 0 && (
                  <>
                    <dt className="text-ink-2">Refunded</dt>
                    <dd className="text-right tabular-nums text-ink-2">−{rupees(e.refunded!)}</dd>
                  </>
                )}
                {(e.writeOffs ?? 0) > 0 && (
                  <>
                    <dt className="text-ink-2">Scholarship / waiver</dt>
                    <dd className="text-right tabular-nums text-ok">−{rupees(e.writeOffs!)}</dd>
                  </>
                )}
                <dt className="text-ink-2">Still to pay</dt>
                <dd className={cn('text-right font-medium tabular-nums', e.overdue > 0 && 'text-danger')}>
                  {rupees(e.balance)}
                </dd>
              </dl>

              {pendingClaims.map((o) => (
                <p
                  key={o.id}
                  className="rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-xs text-warn-ink"
                >
                  UPI claim <strong className="font-semibold">{rupees(o.amount)}</strong> (UTR{' '}
                  <span className="data">{o.utr_reference}</span>) submitted — waiting for office verification.
                </p>
              ))}

              {rejectedClaim && pendingClaims.length === 0 && (
                <p className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
                  Previous UTR <span className="data">{rejectedClaim.utr_reference}</span> not verified: {rejectedClaim.note}
                </p>
              )}

              {e.balance > 0 && (
                <>
                  {e.overdue > 0 ? (
                    <p className="rounded-md bg-danger-soft px-3 py-2 text-danger">
                      {hasSelfPay
                        ? `${rupees(e.overdue)} was due earlier.`
                        : `${rupees(e.overdue)} was due earlier. Please pay at the office or ask about it in class.`}
                    </p>
                  ) : (
                    e.next && (
                      <p className="text-ink-2">
                        Next: {rupees(e.next.amount)} by {plainDay(e.next.due)}
                        {!hasSelfPay && ' · Please pay at the office.'}
                      </p>
                    )
                  )}

                  {hasSelfPay && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {d.razorpayEnabled && (
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={linkPendingThis}
                          onClick={() => createLink.mutate({ id: e.id, amount: suggestedAmount })}
                        >
                          {linkPendingThis ? <Loader2 className="animate-spin" /> : <CreditCard aria-hidden />}
                          Pay online ({rupees(suggestedAmount)})
                        </Button>
                      )}
                      {d.upiPay?.enabled && (
                        <Button
                          size="sm"
                          variant={d.razorpayEnabled ? 'secondary' : 'primary'}
                          onClick={() => setUpiModalEnrol(e)}
                        >
                          <QrCode aria-hidden /> Pay via UPI QR
                        </Button>
                      )}
                    </div>
                  )}

                  {payLinks[e.id] && (
                    <p className="text-xs">
                      <a
                        href={payLinks[e.id]}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-accent-ink underline underline-offset-2"
                      >
                        Open Razorpay payment link <ExternalLink className="h-3 w-3" aria-hidden />
                      </a>
                    </p>
                  )}

                  {createLink.isError && createLink.variables?.id === e.id && (
                    <Alert>{explain(createLink.error)}</Alert>
                  )}
                </>
              )}

              {e.payments.length > 0 && (
                <details open={e.payments.length <= 3}>
                  <summary className="cursor-pointer text-xs font-medium text-ink-2 hover:text-ink">
                    {plural(e.payments.length, 'receipt')}
                  </summary>
                  <ul className="mt-2 space-y-1.5">
                    {e.payments.map((p) => (
                      <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface-2/50 px-2.5 py-1.5 text-xs">
                        <div className="min-w-0">
                          <span className="data font-medium text-ink">{p.invoice_no || `No. ${p.id}`}</span>
                          <span className="block text-ink-2">
                            {plainDay(p.paid_on)} · {METHOD_LABEL[p.method]}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-medium tabular-nums">{rupees(p.amount)}</span>
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-7 px-2 text-xs"
                            onClick={() => setInvoiceTarget({ enrolment: e, payment: p })}
                          >
                            <Printer aria-hidden /> Receipt / PDF
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              {(refunds.length > 0 || waivers.length > 0) && (
                <div className="space-y-1.5 border-t border-line pt-2 text-xs">
                  {refunds.map((r) => (
                    <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 text-ink-2">
                      <span>
                        Refund <span className="data font-medium text-ink">{r.credit_note_no || `CN-#${r.id}`}</span> ·{' '}
                        {plainDay(r.adjusted_on)} ({rupees(r.amount)})
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs"
                        onClick={() => setCreditTarget({ enrolment: e, adjustment: r })}
                      >
                        Credit note / PDF
                      </Button>
                    </div>
                  ))}
                  {waivers.map((w) => (
                    <p key={w.id} className="text-ink-2">
                      {w.kind === 'scholarship' ? 'Scholarship' : 'Fee adjustment'}: {rupees(w.amount)} ({plainDay(w.adjusted_on)})
                    </p>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <InvoiceModal
        open={invoiceTarget !== null}
        onOpenChange={(o) => !o && setInvoiceTarget(null)}
        payment={invoiceTarget?.payment ?? null}
        enrolment={
          invoiceTarget
            ? {
                ...invoiceTarget.enrolment,
                student: studentName,
                userid: username ?? undefined,
              }
            : null
        }
        institute={d.institute}
      />

      <CreditNoteModal
        open={creditTarget !== null}
        onOpenChange={(o) => !o && setCreditTarget(null)}
        adjustment={creditTarget?.adjustment ?? null}
        enrolment={
          creditTarget
            ? {
                id: creditTarget.enrolment.id,
                student: studentName,
                userid: username ?? undefined,
                batch: creditTarget.enrolment.batch,
                course: creditTarget.enrolment.course,
                fee: creditTarget.enrolment.fee,
                paid: creditTarget.enrolment.paid,
                refunded: creditTarget.enrolment.refunded,
                netPaid: creditTarget.enrolment.netPaid,
              }
            : null
        }
        institute={d.institute}
      />

      <Modal
        open={upiModalEnrol !== null}
        onOpenChange={(o) => !o && setUpiModalEnrol(null)}
        title={upiModalEnrol ? `Pay via UPI QR — ${upiModalEnrol.course}` : 'Pay via UPI QR'}
      >
        {upiModalEnrol && d.upiPay?.enabled && (
          <StudentUpiPayModal
            enrolment={upiModalEnrol}
            upiPay={d.upiPay}
            onDone={() => setUpiModalEnrol(null)}
          />
        )}
      </Modal>
    </section>
  );
}

function StudentUpiPayModal({
  enrolment: e,
  upiPay,
  onDone,
}: {
  enrolment: MyCourseFeeEnrolment;
  upiPay: { enabled: boolean; vpa: string; payeeName: string };
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const defaultAmt = e.overdue > 0 ? e.overdue : (e.next?.amount ?? e.balance);
  const [amountStr, setAmountStr] = useState(String(defaultAmt));
  const [utr, setUtr] = useState('');
  const [note, setNote] = useState('');

  const amountNum = Number(amountStr);
  const validAmount = Number.isInteger(amountNum) && amountNum > 0 && amountNum <= e.balance;

  const upiUri = useMemo(
    () =>
      validAmount
        ? buildClientUpiUri({
            vpa: upiPay.vpa,
            payeeName: upiPay.payeeName,
            amount: amountNum,
            invoiceRef: `${e.course.slice(0, 14)} #${e.id}`,
          })
        : '',
    [upiPay.vpa, upiPay.payeeName, validAmount, amountNum, e.course, e.id],
  );

  const qr = useMemo(() => {
    if (!upiUri) return null;
    const matrix = encodeQrMatrix(upiUri);
    return matrix.length > 0 ? { size: matrix.length, path: qrSvgPath(matrix) } : null;
  }, [upiUri]);

  const cleanUtr = utr.replace(/\s+/g, '').toUpperCase();
  const validUtr = /^[A-Z0-9]{12}$/.test(cleanUtr);

  const submitClaim = useMutation({
    mutationFn: () =>
      proxmoxApi.submitMyUpiClaim(e.id, {
        amount: amountNum,
        utr: cleanUtr,
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    onSuccess: (res) => {
      pushToast({
        title: 'UTR submitted for verification',
        detail: `${rupees(res.amount)} (UTR ${res.utr}) — your receipt will appear once verified.`,
        tone: 'ok',
      });
      qc.invalidateQueries({ queryKey: ['my-course'] });
      onDone();
    },
  });

  return (
    <div className="space-y-4">
      <div>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <label htmlFor="stu-upi-amt" className="field-label">
            Amount to pay in rupees (max {rupees(e.balance)})
          </label>
          {e.next && e.next.amount < e.balance && (
            <div className="flex gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => setAmountStr(String(e.next!.amount))}
                className="text-accent-ink underline underline-offset-2"
              >
                Next ({rupees(e.next.amount)})
              </button>
              <span className="text-ink-2">·</span>
              <button
                type="button"
                onClick={() => setAmountStr(String(e.balance))}
                className="text-accent-ink underline underline-offset-2"
              >
                Full ({rupees(e.balance)})
              </button>
            </div>
          )}
        </div>
        <input
          id="stu-upi-amt"
          className="field data"
          inputMode="numeric"
          pattern="[0-9]+"
          value={amountStr}
          onChange={(ev) => setAmountStr(typedAmount(ev.target.value))}
          required
        />
        {!validAmount && (
          <p className="mt-1 text-xs text-warn-ink">
            Enter a whole-rupee amount between ₹1 and {rupees(e.balance)}.
          </p>
        )}
      </div>

      {validAmount && (
        <div className="flex flex-col items-center gap-3 rounded-md border border-line bg-surface-2 p-4 text-center">
          {qr && (
            <div className="h-44 w-44 rounded-md border border-neutral-300 bg-white p-2.5 shadow-sm">
              <svg
                viewBox={`0 0 ${qr.size} ${qr.size}`}
                shapeRendering="crispEdges"
                role="img"
                aria-label={`UPI QR code for ${rupees(amountNum)} to ${upiPay.vpa}`}
                className="h-full w-full"
              >
                <rect width={qr.size} height={qr.size} fill="#ffffff" />
                <path d={qr.path} fill="#111827" />
              </svg>
            </div>
          )}
          <div className="space-y-1 text-xs">
            <p className="font-semibold text-ink">
              Scan with GPay, PhonePe, Paytm or BHIM to pay {rupees(amountNum)}
            </p>
            <p className="text-ink-2">
              UPI ID: <span className="data font-medium text-ink">{upiPay.vpa}</span>{' '}
              <button
                type="button"
                onClick={async () => {
                  const ok = await copyText(upiPay.vpa);
                  pushToast({ title: ok ? 'UPI ID copied' : 'Couldn’t copy UPI ID' });
                }}
                className="ml-1 inline-flex items-center gap-1 text-accent-ink underline underline-offset-2"
              >
                <Copy className="h-3 w-3" aria-hidden /> Copy
              </button>
            </p>
          </div>
          {upiUri && (
            <a
              href={upiUri}
              className="inline-flex h-8 items-center gap-1.5 rounded-control border border-field-line bg-surface px-3 text-xs font-medium text-ink hover:bg-surface-2"
            >
              Open UPI app <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            </a>
          )}
        </div>
      )}

      <form
        className="space-y-3 border-t border-line pt-3"
        onSubmit={(ev) => {
          ev.preventDefault();
          if (validAmount && validUtr) submitClaim.mutate();
        }}
      >
        <div>
          <label htmlFor="stu-upi-utr" className="field-label">
            12-character UPI UTR / reference number after paying
          </label>
          <input
            id="stu-upi-utr"
            className="field data uppercase tracking-wider"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={12}
            placeholder="412345678901"
            value={utr}
            onChange={(ev) => setUtr(ev.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12))}
            required
          />
          <p className="mt-1 text-xs text-ink-2">
            Find the 12-digit UPI transaction ID / UTR in your payment app so the office can verify and issue your tax invoice.
          </p>
        </div>

        <div>
          <label htmlFor="stu-upi-note" className="field-label">
            Note (optional)
          </label>
          <input
            id="stu-upi-note"
            className="field"
            maxLength={200}
            placeholder="Paid from parent’s UPI account"
            value={note}
            onChange={(ev) => setNote(ev.target.value)}
          />
        </div>

        {submitClaim.isError && <Alert>{explain(submitClaim.error)}</Alert>}
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={submitClaim.isPending || !validAmount || !validUtr}>
            {submitClaim.isPending && <Loader2 className="animate-spin" />}
            Submit UTR ({cleanUtr.length}/12)
          </Button>
          <Button type="button" variant="ghost" onClick={onDone}>
            Close
          </Button>
        </div>
      </form>
    </div>
  );
}

function Certificates({ d }: { d: Data }) {
  if (d.certificates.length === 0) return null;
  return (
    <section className={panel} aria-label="Certificates">
      <Heading icon={<Award aria-hidden />}>Certificates</Heading>
      <ul className="divide-y divide-line text-sm">
        {d.certificates.map((c) => (
          <li key={c.code} className="flex items-center justify-between gap-3 px-5 py-3">
            <span className="min-w-0">
              <span className="block font-medium">{c.course}</span>
              <span className="text-xs text-ink-2">Issued {plainDay(c.issued_on)}</span>
            </span>
            <Link to={`/verify/${c.code}`} className="shrink-0 font-medium text-accent-ink underline underline-offset-2">
              View and print
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ── 2. Student Doubts / Lab & Note Tickets ───────────────────────────── */

function DoubtsTab({ d, initialPool, initialNote }: { d: Data; initialPool: string; initialNote: string | null }) {
  const fleet = useMyFleet();
  const notes = useNotes();
  const qc = useQueryClient();
  const threadAnchor = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(Boolean(initialPool || initialNote));
  const [selectedId, setSelectedId] = useState<number | null>(d.doubts[0]?.id ?? null);

  useEffect(() => {
    if (d.doubts.length && (selectedId === null || !d.doubts.some((x) => x.id === selectedId))) {
      setSelectedId(d.doubts[0].id);
    }
  }, [d.doubts, selectedId]);

  const [f, setF] = useState({
    subject: '',
    body: '',
    pool: initialPool,
    noteId: initialNote && /^\d+$/.test(initialNote) ? Number(initialNote) : (null as number | null),
    attachment: null as string | null,
  });
  const [pasteBusy, setPasteBusy] = useState(false);
  const [pasteErr, setPasteErr] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      proxmoxApi.createDoubt({
        subject: f.subject,
        body: f.body,
        pool: f.pool,
        noteId: f.noteId,
        ...(f.attachment ? { attachment: f.attachment } : {}),
      }),
    onSuccess: (id) => {
      setF({ subject: '', body: '', pool: '', noteId: null, attachment: null });
      setPasteErr(null);
      setAsking(false);
      setSelectedId(id);
      pushToast({ title: 'Doubt sent to your instructor', tone: 'ok' });
      qc.invalidateQueries({ queryKey: ['my-course'] });
    },
  });

  const labs = fleet.data?.labs ?? [];
  const docs = notes;

  const pickDoubt = (id: number) => {
    setSelectedId(id);
    if (window.innerWidth < 1024) {
      requestAnimationFrame(() => {
        threadAnchor.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  };

  return (
    <div className="mt-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-ink-2">
          Stuck on a command, SELinux denial, or practice task? Attach your lab, document, or a terminal screenshot and paste the exact error output.
        </p>
        <Button variant="primary" onClick={() => setAsking(true)}>
          <Plus aria-hidden /> Ask a doubt
        </Button>
      </div>

      {d.doubts.length === 0 ? (
        <p className={cn(panel, 'px-5 py-12 text-center text-ink-2')}>
          You haven’t asked any doubts yet. Use “Ask a doubt” whenever you get stuck in a lab or note.
        </p>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[20rem_minmax(0,1fr)] lg:items-start">
          <ul className={cn(panel, 'divide-y divide-line')} aria-label="Your doubts">
            {d.doubts.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => pickDoubt(item.id)}
                  aria-current={item.id === selectedId ? 'true' : undefined}
                  className={cn(
                    'w-full px-4 py-3.5 text-left text-sm transition-colors',
                    item.id === selectedId ? 'bg-accent-soft/35' : 'hover:bg-surface-2',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-medium text-ink">{item.subject}</span>
                    <span
                      className={cn(
                        'inline-flex h-6 shrink-0 items-center rounded-control border px-2 text-xs font-medium',
                        item.status === 'answered'
                          ? 'border-accent text-accent-ink'
                          : item.status === 'resolved'
                            ? 'border-ok/40 text-ok'
                            : 'border-line text-ink-2',
                      )}
                    >
                      {DOUBT_LABEL[item.status]}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-ink-2">{formatDay(item.updated_at)}</p>
                  {item.last_body && <p className="mt-1 line-clamp-2 text-xs text-ink-2">{item.last_body}</p>}
                </button>
              </li>
            ))}
          </ul>
          <div ref={threadAnchor} className="min-w-0 scroll-mt-16">
            {selectedId !== null && <StudentDoubtThread key={selectedId} id={selectedId} />}
          </div>
        </div>
      )}

      <Modal open={asking} onOpenChange={setAsking} title="Ask your instructor a doubt">
        <form
          className="space-y-4"
          onSubmit={(ev) => {
            ev.preventDefault();
            create.mutate();
          }}
        >
          <div>
            <label htmlFor="dbt-subj" className="field-label">Short title</label>
            <input
              id="dbt-subj"
              className="field"
              autoFocus
              maxLength={140}
              placeholder="httpd fails to bind to port 82 with Permission denied"
              value={f.subject}
              onChange={(e) => setF({ ...f, subject: e.target.value })}
              required
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="dbt-lab" className="field-label">Lab (optional)</label>
              <select id="dbt-lab" className="field" value={f.pool} onChange={(e) => setF({ ...f, pool: e.target.value })}>
                <option value="">General question</option>
                {labs.map((l) => (
                  <option key={l.pool} value={l.pool}>
                    {l.blueprint_name} ({l.pool})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="dbt-note" className="field-label">Document (optional)</label>
              <select
                id="dbt-note"
                className="field"
                value={f.noteId ?? ''}
                onChange={(e) => setF({ ...f, noteId: e.target.value ? Number(e.target.value) : null })}
              >
                <option value="">None</option>
                {docs.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.title}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label htmlFor="dbt-body" className="field-label">What you ran and what happened (Markdown supported)</label>
            <textarea
              id="dbt-body"
              className="field min-h-32 font-mono text-xs"
              maxLength={8000}
              placeholder={'Paste the command, error output, or screenshot (Ctrl+V / ⌘V):\n```\n$ systemctl status httpd\n```'}
              value={f.body}
              onChange={(e) => setF({ ...f, body: e.target.value })}
              onPaste={(e) =>
                handleDoubtPaste(
                  e,
                  (att) => setF((cur) => ({ ...cur, attachment: att })),
                  setPasteBusy,
                  setPasteErr,
                )
              }
              required
            />
          </div>
          <DoubtAttachmentPicker
            value={f.attachment}
            onChange={(att) => setF((cur) => ({ ...cur, attachment: att }))}
            busy={pasteBusy}
            error={pasteErr}
          />
          {create.isError && <Alert>{explain(create.error)}</Alert>}
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={create.isPending || pasteBusy || f.subject.trim().length < 3 || f.body.trim().length < 3}>
              {create.isPending && <Loader2 className="animate-spin" />}
              Send doubt
            </Button>
            <Button type="button" variant="ghost" onClick={() => setAsking(false)}>
              Back
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

function StudentDoubtThread({ id }: { id: number }) {
  const qc = useQueryClient();
  const thread = useQuery({ queryKey: ['my-doubt', id], queryFn: () => proxmoxApi.myDoubtThread(id) });
  const [reply, setReply] = useState('');
  const [attachment, setAttachment] = useState<string | null>(null);
  const [pasteBusy, setPasteBusy] = useState(false);
  const [pasteErr, setPasteErr] = useState<string | null>(null);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['my-course'] });
    qc.invalidateQueries({ queryKey: ['my-doubt', id] });
  };

  const send = useMutation({
    mutationFn: () => proxmoxApi.replyMyDoubt(id, reply, attachment),
    onSuccess: () => {
      setReply('');
      setAttachment(null);
      setPasteErr(null);
      pushToast({ title: 'Follow-up sent', tone: 'ok' });
      refresh();
    },
  });

  const setStatus = useMutation({
    mutationFn: (st: 'open' | 'resolved') => proxmoxApi.setMyDoubtStatus(id, st),
    onSuccess: (_r, st) => {
      pushToast({ title: st === 'resolved' ? 'Marked solved' : 'Reopened' });
      refresh();
    },
  });

  if (thread.isError) return <Alert>{explain(thread.error)}</Alert>;
  if (!thread.data) return <Loading>Opening doubt…</Loading>;
  const t = thread.data;

  return (
    <section className={cn(panel, 'overflow-hidden')} aria-label={t.subject}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">{t.subject}</h2>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-ink-2">
            {t.pool && (
              <span className="data inline-flex items-center gap-1">
                <FlaskConical className="h-3.5 w-3.5" aria-hidden /> {t.pool}
              </span>
            )}
            {t.note_title && (
              <span className="inline-flex items-center gap-1">
                <FileText className="h-3.5 w-3.5" aria-hidden /> {t.note_title}
              </span>
            )}
          </p>
        </div>
        <Button
          size="sm"
          variant="secondary"
          disabled={setStatus.isPending}
          onClick={() => setStatus.mutate(t.status === 'resolved' ? 'open' : 'resolved')}
        >
          {t.status === 'resolved' ? (
            <>
              <RotateCcw aria-hidden /> Reopen
            </>
          ) : (
            <>
              <CheckCircle2 aria-hidden /> Mark solved
            </>
          )}
        </Button>
      </header>
      <ol className="divide-y divide-line">
        {t.messages.map((m) => (
          <li key={m.id} className={cn('px-5 py-4 text-sm', m.from_staff && 'bg-surface-2/45')}>
            <div className="mb-2 flex items-baseline justify-between gap-2 text-xs text-ink-2">
              <span className="font-medium text-ink">{m.from_staff ? 'Instructor' : 'You'}</span>
              <time dateTime={m.created_at}>
                {new Date(m.created_at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
              </time>
            </div>
            <Suspense fallback={<p className="whitespace-pre-wrap">{m.body}</p>}>
              <MarkdownBody text={m.body} />
            </Suspense>
            {(m.attachment ?? m.attachment_data) && (
              <DoubtMessageAttachment src={(m.attachment ?? m.attachment_data)!} />
            )}
          </li>
        ))}
      </ol>
      {t.status !== 'resolved' && (
        <form
          className="space-y-3 border-t border-line bg-surface-2/30 p-5"
          onSubmit={(ev) => {
            ev.preventDefault();
            if (reply.trim()) send.mutate();
          }}
        >
          <label htmlFor="my-dbt-reply" className="field-label">Add a follow-up</label>
          <textarea
            id="my-dbt-reply"
            className="field min-h-24 font-mono text-xs"
            maxLength={8000}
            placeholder="Share new output, paste a screenshot (Ctrl+V / ⌘V), or let your instructor know if that fixed it…"
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            onPaste={(e) => handleDoubtPaste(e, setAttachment, setPasteBusy, setPasteErr)}
            required
          />
          <DoubtAttachmentPicker value={attachment} onChange={setAttachment} busy={pasteBusy} error={pasteErr} />
          {send.isError && <Alert>{explain(send.error)}</Alert>}
          <Button type="submit" variant="primary" size="sm" disabled={send.isPending || pasteBusy || !reply.trim()}>
            {send.isPending ? <Loader2 className="animate-spin" /> : <Send aria-hidden />}
            Send follow-up
          </Button>
        </form>
      )}
    </section>
  );
}

/* ── 3. Student Placements & Internship Board ─────────────────────────── */

function PlacementsTab({ d }: { d: Data }) {
  const qc = useQueryClient();
  const isStudent = useAuthStore((s) => s.isStudent);
  const [applying, setApplying] = useState<PlacementJob | null>(null);
  const [applyNote, setApplyNote] = useState('');
  const [editingProfile, setEditingProfile] = useState(false);
  const [previewResume, setPreviewResume] = useState(false);

  const appliedIds = new Set(d.placements.applications.map((a) => a.job_id));

  const apply = useMutation({
    mutationFn: () => proxmoxApi.applyToPlacement(applying!.id, applyNote),
    onSuccess: () => {
      pushToast({ title: 'Application submitted', tone: 'ok' });
      setApplying(null);
      setApplyNote('');
      qc.invalidateQueries({ queryKey: ['my-course'] });
    },
  });

  const p = d.placements.profile;

  return (
    <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
      <div className="space-y-6">
        {d.placements.applications.length > 0 && (
          <section className={panel} aria-label="Your applications">
            <Heading icon={<Briefcase aria-hidden />}>Your applications</Heading>
            <ul className="divide-y divide-line text-sm">
              {d.placements.applications.map((a) => (
                <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
                  <div className="min-w-0">
                    <p className="font-medium">{a.title}</p>
                    <p className="text-xs text-ink-2">
                      {[a.company, JOB_KIND_LABEL[a.kind], a.location, a.ctc].filter(Boolean).join(' · ')}
                    </p>
                    {a.admin_note && <p className="mt-1.5 text-sm text-ink">Coordinator note: {a.admin_note}</p>}
                  </div>
                  <span
                    className={cn(
                      'inline-flex h-6 shrink-0 items-center rounded-control border px-2 text-xs font-medium',
                      a.status === 'placed' || a.status === 'offered'
                        ? 'border-ok/40 text-ok'
                        : a.status === 'rejected'
                          ? 'border-line text-ink-2'
                          : 'border-accent text-accent-ink',
                    )}
                  >
                    {APP_STATUS_LABEL[a.status]}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className={panel} aria-label="Open roles and internships">
          <Heading icon={<Briefcase aria-hidden />}>Open jobs & internships</Heading>
          {d.placements.jobs.length === 0 ? (
            <p className="px-5 py-10 text-center text-ink-2">
              No active openings right now. Keep your career profile and resume link updated so you’re ready when new roles are posted.
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {d.placements.jobs.map((j) => {
                const already = appliedIds.has(j.id);
                return (
                  <li key={j.id} className="space-y-2 px-5 py-4 text-sm">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="text-base font-semibold">{j.title}</p>
                        <p className="text-ink-2">
                          {[j.company, JOB_KIND_LABEL[j.kind], JOB_MODE_LABEL[j.mode], j.location, j.ctc].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant={already ? 'secondary' : 'primary'}
                        disabled={already}
                        onClick={() => {
                          setApplyNote('');
                          setApplying(j);
                        }}
                      >
                        {already ? 'Applied' : 'Apply'}
                      </Button>
                    </div>
                    {j.skills && <p className="text-xs text-ink-2">Skills: {j.skills}</p>}
                    {j.description && <p className="max-w-prose whitespace-pre-line text-sm">{j.description}</p>}
                    {j.apply_by && <p className="text-xs text-ink-2">Apply by {plainDay(j.apply_by)}</p>}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {isStudent && <MockInterviewsAndPrepSection />}
      </div>

      <section className={cn(panel, 'p-5')} aria-label="Career profile">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="font-semibold">Your career profile</h2>
            <p className="mt-0.5 text-xs text-ink-2">{p?.open_to_work !== false ? 'Open to placement opportunities' : 'Hidden from placement pool'}</p>
          </div>
          <Button size="sm" onClick={() => setEditingProfile(true)}>
            Edit
          </Button>
        </div>
        <dl className="mt-4 space-y-2 text-sm">
          <div>
            <dt className="text-xs text-ink-2">Headline</dt>
            <dd>{p?.headline || 'Not added yet'}</dd>
          </div>
          <div>
            <dt className="text-xs text-ink-2">Skills</dt>
            <dd>{p?.skills || 'Add your Linux, Cloud and DevOps skills'}</dd>
          </div>
          {p?.resume_url && (
            <div>
              <a href={p.resume_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent-ink underline">
                Resume link <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              </a>
            </div>
          )}
        </dl>
        <div className="mt-4 border-t border-line pt-4">
          <Button size="sm" variant="secondary" className="w-full" onClick={() => setPreviewResume(true)}>
            <Printer aria-hidden /> Preview & print resume
          </Button>
        </div>
      </section>

      <ResumePreviewModal open={previewResume} onOpenChange={setPreviewResume} d={d} />

      <Modal open={editingProfile} onOpenChange={setEditingProfile} title="Career profile & resume">
        {editingProfile && <ProfileEditor initial={p} onDone={() => setEditingProfile(false)} />}
      </Modal>

      <Modal open={applying !== null} onOpenChange={(o) => !o && setApplying(null)} title={applying ? `Apply: ${applying.title}` : 'Apply'}>
        {applying && (
          <form
            className="space-y-4"
            onSubmit={(ev) => {
              ev.preventDefault();
              apply.mutate();
            }}
          >
            <p className="text-sm text-ink-2">
              Your career profile and resume link are shared with the placement coordinator for <strong>{applying.company}</strong>.
            </p>
            <div>
              <label htmlFor="app-stu-note" className="field-label">Short note (optional — availability, notice period, certs)</label>
              <textarea
                id="app-stu-note"
                className="field min-h-24"
                maxLength={1000}
                placeholder="Completed RHCSA labs, available immediately for Nashik or Pune."
                value={applyNote}
                onChange={(e) => setApplyNote(e.target.value)}
              />
            </div>
            {apply.isError && <Alert>{explain(apply.error)}</Alert>}
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={apply.isPending}>
                {apply.isPending && <Loader2 className="animate-spin" />}
                Submit application
              </Button>
              <Button type="button" variant="ghost" onClick={() => setApplying(null)}>
                Back
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}

const INTERVIEW_TRACK_SHORT: Record<InterviewTrackId, string> = {
  linux: 'Linux',
  ansible: 'Ansible',
  openshift: 'OpenShift',
  devops: 'DevOps',
};

function MockInterviewsAndPrepSection() {
  const qc = useQueryClient();
  const username = useAuthStore((s) => s.username);
  const interviews = useQuery({
    queryKey: ['my-interviews', username],
    queryFn: () => proxmoxApi.myInterviews(),
  });
  const [selectedTrack, setSelectedTrack] = useState<InterviewTrackId>('linux');
  const [cancelling, setCancelling] = useState<InterviewBooking | null>(null);

  const book = useMutation({
    mutationFn: (slotId: number) => proxmoxApi.bookInterviewSlot(slotId),
    onSuccess: () => {
      pushToast({ title: 'Mock interview slot booked', tone: 'ok' });
      qc.invalidateQueries({ queryKey: ['my-interviews', username] });
    },
  });

  const cancel = useMutation({
    mutationFn: (bookingId: number) => proxmoxApi.cancelInterviewBooking(bookingId),
    onSuccess: () => {
      pushToast({ title: 'Mock interview booking cancelled' });
      qc.invalidateQueries({ queryKey: ['my-interviews', username] });
    },
  });

  if (interviews.isError) return <Alert>{explain(interviews.error)}</Alert>;
  if (!interviews.data) return null;

  const { tracks, slots, bookings } = interviews.data;
  const activeBookedSlotIds = new Set(
    bookings.filter((b) => b.status !== 'cancelled').map((b) => b.slot_id),
  );
  const currentTrack = tracks.find((t) => t.id === selectedTrack) ?? tracks[0];

  return (
    <div className="space-y-6">
      <section className={panel} aria-label="Mock interviews">
        <Heading icon={<UserCheck aria-hidden />}>1:1 Mock Interviews & Feedback</Heading>

        {(book.isError || cancel.isError) && (
          <div className="px-5 pt-4">
            <Alert>{explain(book.error ?? cancel.error)}</Alert>
          </div>
        )}

        {bookings.length > 0 && (
          <div className="border-b border-line">
            <p className="bg-surface-2/50 px-5 py-2 text-xs font-medium uppercase tracking-wide text-ink-2">
              Your mock interviews
            </p>
            <ul className="divide-y divide-line text-sm">
              {bookings.map((b) => {
                const upcoming = b.status === 'booked' && Date.parse(b.starts_at) > Date.now();
                return (
                  <li key={b.id} className="space-y-2 px-5 py-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold text-ink">{b.title || b.slot_title || '1:1 Mock Interview'}</p>
                        <p className="text-xs text-ink-2">
                          {[
                            INTERVIEW_TRACK_SHORT[b.track] ?? b.track,
                            classDay(b.starts_at),
                            b.duration_minutes ? classSpan(b.starts_at, b.duration_minutes) : null,
                            b.interviewer && `Interviewer: ${b.interviewer}`,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {b.rating !== null && (
                          <span
                            className="data inline-flex items-center gap-0.5 text-xs font-semibold text-warn-ink"
                            aria-label={`Rated ${b.rating} out of 5 stars`}
                          >
                            {Array.from({ length: b.rating }, (_, i) => (
                              <Star key={i} className="h-3.5 w-3.5 fill-current" aria-hidden />
                            ))}
                          </span>
                        )}
                        <span
                          className={cn(
                            'inline-flex h-6 items-center rounded-control border px-2 text-xs font-medium',
                            b.status === 'completed'
                              ? 'border-ok/40 text-ok'
                              : b.status === 'cancelled'
                                ? 'border-line text-ink-2'
                                : 'border-accent text-accent-ink',
                          )}
                        >
                          {b.status === 'completed'
                            ? 'Completed'
                            : b.status === 'cancelled'
                              ? 'Cancelled'
                              : 'Booked'}
                        </span>
                        {upcoming && b.meeting_link && (
                          <Button size="sm" variant="primary" asChild>
                            <a href={b.meeting_link} target="_blank" rel="noreferrer">
                              Join <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                            </a>
                          </Button>
                        )}
                        {upcoming && (
                          <Button size="sm" variant="ghost" onClick={() => setCancelling(b)}>
                            Cancel
                          </Button>
                        )}
                      </div>
                    </div>
                    {b.feedback && (
                      <div className="rounded-md border border-line bg-surface-2/50 px-3.5 py-2.5 text-xs">
                        <p className="font-medium text-ink-2">Interviewer feedback:</p>
                        <p className="mt-0.5 whitespace-pre-line text-ink">{b.feedback}</p>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {slots.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-ink-2">
            No upcoming 1:1 mock interview slots are open right now. Practise with the technical Q&A bank below while new slots are scheduled.
          </p>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {slots.map((s) => {
              const booked = activeBookedSlotIds.has(s.id);
              const full = s.seats_left <= 0;
              const pendingThis = book.isPending && book.variables === s.id;
              return (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink">{s.title}</span>
                      <span className="rounded-control border border-line bg-surface-2 px-2 py-0.5 text-xs font-medium text-ink-2">
                        {INTERVIEW_TRACK_SHORT[s.track] ?? s.track}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-ink-2">
                      {classDay(s.starts_at)} · {classSpan(s.starts_at, s.duration_minutes)} IST ·{' '}
                      {s.mode === 'online' ? 'Online' : 'In person'}
                      {s.interviewer && ` · ${s.interviewer}`} ·{' '}
                      <span className="data">{plural(s.seats_left, 'seat')} left</span>
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant={booked || full ? 'secondary' : 'primary'}
                    disabled={booked || full || pendingThis}
                    onClick={() => book.mutate(s.id)}
                  >
                    {pendingThis && <Loader2 className="animate-spin" />}
                    {booked ? 'Booked' : full ? 'Full' : 'Book slot'}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {tracks.length > 0 && currentTrack && (
        <section className={panel} aria-label="Technical interview Q&A bank">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
            <h2 className="flex items-center gap-2 font-semibold">
              <BookOpen className="h-4 w-4 text-ink-2" aria-hidden />
              Technical Interview Q&A Bank
            </h2>
            <div className="max-w-full overflow-x-auto">
              <SegmentedControl
                size="sm"
                ariaLabel="Interview track"
                value={currentTrack.id}
                onChange={setSelectedTrack}
                options={tracks.map((t) => ({
                  value: t.id,
                  label: INTERVIEW_TRACK_SHORT[t.id] ?? t.title,
                }))}
              />
            </div>
          </div>

          <div className="border-b border-line bg-surface-2/40 px-5 py-2.5 text-xs text-ink-2">
            <span className="font-medium text-ink">{currentTrack.title}</span> · Target role: {currentTrack.role}
          </div>

          <div className="divide-y divide-line text-sm">
            {currentTrack.questions.map((q, idx) => (
              <details key={q.id} className="group">
                <summary className="cursor-pointer select-none px-5 py-3.5 font-medium text-ink hover:bg-surface-2">
                  <span className="data mr-2 text-xs text-ink-2">Q{idx + 1}.</span>
                  {q.question}
                </summary>
                <div className="border-t border-line bg-surface-2/25 px-5 py-3.5">
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-2">
                    Model talking points
                  </p>
                  <ul className="list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-ink">
                    {q.talkingPoints.map((pt, pi) => (
                      <li key={pi}>{pt}</li>
                    ))}
                  </ul>
                </div>
              </details>
            ))}
          </div>
        </section>
      )}

      <ConfirmDialog
        tone="day"
        open={cancelling !== null}
        onOpenChange={(o) => !o && setCancelling(null)}
        title="Cancel mock interview booking?"
        body="Your booked 1:1 mock interview slot will be released so another classmate can book it."
        confirmLabel="Cancel booking"
        onConfirm={() => {
          if (cancelling) cancel.mutate(cancelling.id);
          setCancelling(null);
        }}
      />
    </div>
  );
}

function ProfileEditor({ initial, onDone }: { initial: StudentProfile | null; onDone: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({
    headline: initial?.headline ?? '',
    skills: initial?.skills ?? '',
    experience: initial?.experience ?? '',
    resumeUrl: initial?.resume_url ?? '',
    githubUrl: initial?.github_url ?? '',
    linkedinUrl: initial?.linkedin_url ?? '',
    openToWork: initial?.open_to_work !== false,
  });

  const save = useMutation({
    mutationFn: () => proxmoxApi.saveMyProfile(f),
    onSuccess: () => {
      pushToast({ title: 'Career profile saved', tone: 'ok' });
      qc.invalidateQueries({ queryKey: ['my-course'] });
      onDone();
    },
  });

  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate();
      }}
    >
      <div>
        <label htmlFor="pf-head" className="field-label">Headline</label>
        <input id="pf-head" className="field" maxLength={140} placeholder="RHCSA & AWS Cloud Engineer Trainee" value={f.headline} onChange={(e) => setF({ ...f, headline: e.target.value })} />
      </div>
      <div>
        <label htmlFor="pf-skills" className="field-label">Skills</label>
        <input id="pf-skills" className="field" maxLength={400} placeholder="RHEL 9, LVM, SELinux, Ansible, Docker, AWS" value={f.skills} onChange={(e) => setF({ ...f, skills: e.target.value })} />
      </div>
      <div>
        <label htmlFor="pf-exp" className="field-label">Education / experience summary</label>
        <textarea id="pf-exp" className="field min-h-20" maxLength={1000} placeholder="B.E. Computer (2026), 6-month Linux & DevOps lab training" value={f.experience} onChange={(e) => setF({ ...f, experience: e.target.value })} />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor="pf-cv" className="field-label">Resume link (Drive / PDF)</label>
          <input id="pf-cv" type="url" className="field" placeholder="https://…" value={f.resumeUrl} onChange={(e) => setF({ ...f, resumeUrl: e.target.value })} />
        </div>
        <div>
          <label htmlFor="pf-gh" className="field-label">GitHub link</label>
          <input id="pf-gh" type="url" className="field" placeholder="https://github.com/…" value={f.githubUrl} onChange={(e) => setF({ ...f, githubUrl: e.target.value })} />
        </div>
        <div>
          <label htmlFor="pf-li" className="field-label">LinkedIn link</label>
          <input id="pf-li" type="url" className="field" placeholder="https://linkedin.com/in/…" value={f.linkedinUrl} onChange={(e) => setF({ ...f, linkedinUrl: e.target.value })} />
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={f.openToWork} onChange={(e) => setF({ ...f, openToWork: e.target.checked })} />
        Show my profile in the institute’s open-to-work placement pool
      </label>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save profile
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}

function ResumePreviewModal({
  open,
  onOpenChange,
  d,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  d: Data;
}) {
  const displayName = useAuthStore((s) => s.displayName);
  const username = useAuthStore((s) => s.username);
  const fleet = useMyFleet();
  const today = useMyToday();

  const p = d.placements.profile;
  const studentName = today.data?.displayName || displayName || (username ? username.replace(/@[^@]+$/, '') : 'Candidate');
  const instituteName = d.institute?.name || APP_NAME;
  const usedSec = fleet.data?.points?.total_used_seconds ?? 0;
  const labHours = usedSec > 0 ? Math.round((usedSec / 3600) * 10) / 10 : 0;
  const skills = (p?.skills ?? '')
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay data-resume-hide-print className="fixed inset-0 z-50 bg-scrim animate-fade" />
        <Dialog.Content
          data-resume-dialog
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100vh-2rem)] w-[min(52rem,calc(100vw-1.5rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-line bg-surface p-4 text-ink shadow-pop animate-rise sm:p-6"
        >
          {open && (
            <style>{`
              @media print {
                @page { size: A4 portrait; margin: 14mm; }
                body { background: #ffffff !important; color: #111827 !important; }
                #root, [data-resume-hide-print] { display: none !important; }
                [data-resume-dialog] {
                  position: static !important;
                  transform: none !important;
                  max-height: none !important;
                  width: 100% !important;
                  max-width: none !important;
                  overflow: visible !important;
                  border: 0 !important;
                  box-shadow: none !important;
                  padding: 0 !important;
                  background: #ffffff !important;
                }
              }
            `}</style>
          )}
          <div data-resume-hide-print className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
            <div>
              <Dialog.Title className="text-lg font-semibold">Printable resume preview</Dialog.Title>
              <p className="text-xs text-ink-2">Formatted for A4 PDF export from your career profile, lab hours & verified certificates.</p>
            </div>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="primary" onClick={() => window.print()}>
                <Printer aria-hidden /> Print / Save PDF
              </Button>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close resume preview"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </Dialog.Close>
            </div>
          </div>

          <article className="mx-auto rounded-md border border-neutral-300 bg-white p-6 text-neutral-900 sm:p-9 print:border-0 print:p-0">
            <header className="border-b-2 border-neutral-900 pb-4">
              <h1 className="font-display text-2xl font-bold tracking-tight text-neutral-950 sm:text-3xl">{studentName}</h1>
              <p className="mt-1 text-base font-medium text-neutral-700">
                {p?.headline || 'Linux & Cloud Systems Engineering Candidate'}
              </p>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-neutral-600">
                {p?.github_url && <span>GitHub: {p.github_url.replace(/^https?:\/\//, '')}</span>}
                {p?.linkedin_url && <span>LinkedIn: {p.linkedin_url.replace(/^https?:\/\//, '')}</span>}
                {d.cohorts.length > 0 && <span>Trained at {instituteName} ({d.cohorts.join(', ')})</span>}
              </div>
            </header>

            {p?.experience && (
              <section className="mt-5">
                <h2 className="text-xs font-bold uppercase tracking-wider text-neutral-500">Summary & Background</h2>
                <p className="mt-1.5 whitespace-pre-line text-sm leading-relaxed text-neutral-800">{p.experience}</p>
              </section>
            )}

            <section className="mt-5">
              <h2 className="text-xs font-bold uppercase tracking-wider text-neutral-500">Technical Skills</h2>
              {skills.length > 0 ? (
                <ul className="mt-2 flex flex-wrap gap-1.5">
                  {skills.map((sk) => (
                    <li
                      key={sk}
                      className="rounded border border-neutral-300 bg-neutral-100 px-2 py-0.5 text-xs font-medium text-neutral-800"
                    >
                      {sk}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1.5 text-sm text-neutral-600">
                  Red Hat Enterprise Linux, System Administration, LVM, SELinux, Networking & Troubleshooting
                </p>
              )}
            </section>

            <section className="mt-5">
              <h2 className="text-xs font-bold uppercase tracking-wider text-neutral-500">Hands-On Lab Training</h2>
              <div className="mt-1.5 text-sm text-neutral-800">
                <p className="font-semibold">{instituteName}</p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-neutral-700">
                  {labHours > 0 ? (
                    <li>
                      Completed <strong>{labHours} VM-hours</strong> of live multi-machine Linux server practice and troubleshooting on isolated lab infrastructure.
                    </li>
                  ) : (
                    <li>
                      Hands-on Linux server administration, storage, networking, and security configuration on live multi-node virtual labs.
                    </li>
                  )}
                  {(today.data?.readiness.attemptsCount ?? 0) > 0 && (
                    <li>
                      Completed {plural(today.data!.readiness.attemptsCount, 'auto-graded timed mock exam')}
                      {today.data!.readiness.readinessPct !== null && ` (${today.data!.readiness.readinessPct}% objective mastery)`}.
                    </li>
                  )}
                  {(d.syllabi ?? []).map((syl) => (
                    <li key={syl.cohort}>
                      Coursework: <strong>{syl.courseName}</strong> ({syl.coveredCount}/{syl.totalCount} syllabus topics completed).
                    </li>
                  ))}
                </ul>
              </div>
            </section>

            {d.certificates.length > 0 && (
              <section className="mt-5">
                <h2 className="text-xs font-bold uppercase tracking-wider text-neutral-500">Verified Certificates</h2>
                <ul className="mt-2 space-y-2 text-sm">
                  {d.certificates.map((c) => (
                    <li key={c.code} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-neutral-200 pb-1.5 last:border-b-0">
                      <div>
                        <span className="font-semibold text-neutral-900">{c.course}</span>
                        <span className="ml-2 text-xs text-neutral-600">Issued {plainDay(c.issued_on)}</span>
                      </div>
                      <span className="font-mono text-xs text-neutral-600">
                        Verify: {window.location.host}/verify/{c.code}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </article>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/* ── 4. Student Red Hat Certification Exam Centre Bookings ────────────── */

function ExamCentreTab({ d }: { d: Data }) {
  const qc = useQueryClient();
  const today = useMyToday();
  const lastRedhatId = d.examCentre.bookings[0]?.redhat_id ?? '';
  const [bookingSlot, setBookingSlot] = useState<ExamSlot | null>(null);
  const [redhatId, setRedhatId] = useState(() => lastRedhatId);
  const [cancelling, setCancelling] = useState<StudentExamBooking | null>(null);

  useEffect(() => {
    if (!redhatId && lastRedhatId) setRedhatId(lastRedhatId);
  }, [lastRedhatId, redhatId]);

  const readinessPct = today.data?.readiness.readinessPct ?? null;

  const bookedSlotIds = new Set(
    d.examCentre.bookings.filter((b) => b.status !== 'cancelled').map((b) => b.slot_id),
  );

  const book = useMutation({
    mutationFn: () => proxmoxApi.bookExamSlot(bookingSlot!.id, redhatId),
    onSuccess: () => {
      pushToast({ title: 'Exam seat requested', detail: 'The exam coordinator will confirm your kiosk seat.', tone: 'ok' });
      setBookingSlot(null);
      qc.invalidateQueries({ queryKey: ['my-course'] });
    },
  });

  const cancel = useMutation({
    mutationFn: (id: number) => proxmoxApi.cancelMyExamBooking(id),
    onSuccess: () => {
      pushToast({ title: 'Seat request cancelled' });
      qc.invalidateQueries({ queryKey: ['my-course'] });
    },
  });

  return (
    <div className="mt-6 space-y-6">
      <p className="max-w-prose text-ink-2">
        Book an official Red Hat certification exam kiosk session (EX200, EX294, EX280) at our centre using your Red Hat login / certification ID.
      </p>

      <section className={cn(panel, 'p-4 sm:px-5')} aria-label="Practice exam readiness">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Target className="h-4 w-4 shrink-0 text-accent-ink" aria-hidden />
            <div>
              <h2 className="text-sm font-semibold">Exam Readiness Score</h2>
              <p className="text-xs text-ink-2">
                {readinessPct !== null
                  ? `Based on your recent auto-graded mock exams (${today.data?.readiness.attemptsCount ?? 0} graded).`
                  : 'Take an auto-graded mock exam under Exam mode to measure your readiness before booking.'}
              </p>
            </div>
          </div>
          {readinessPct !== null ? (
            <span className={cn('data text-2xl font-semibold', readinessPct >= 70 ? 'text-ok' : 'text-warn-ink')}>
              {readinessPct}%
            </span>
          ) : (
            <Button size="sm" variant="secondary" asChild>
              <Link to="/exam">Open Exam mode</Link>
            </Button>
          )}
        </div>
        {readinessPct !== null && (
          <Meter value={readinessPct / 100} tone={readinessPct >= 70 ? 'ok' : 'warn'} className="mt-3" />
        )}
        {readinessPct !== null && readinessPct < 70 && (
          <div role="status" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-xs text-warn-ink">
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
              Your practice exam readiness is currently {readinessPct}% (70%+ recommended before sitting the official Red Hat exam).
            </span>
            <Link to="/exam?drill=1" className="font-semibold underline underline-offset-2">
              Run a practice drill
            </Link>
          </div>
        )}
      </section>

      {cancel.isError && <Alert>{explain(cancel.error)}</Alert>}

      {d.examCentre.bookings.length > 0 && (
        <section className={panel} aria-label="Your exam bookings">
          <Heading icon={<ShieldCheck aria-hidden />}>Your exam bookings & official results</Heading>
          <ul className="divide-y divide-line text-sm">
            {d.examCentre.bookings.map((b) => (
              <li key={b.id} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                <div className="min-w-0">
                  <p className="font-semibold">
                    <span className="data">{b.exam_code}</span> · {b.title}
                  </p>
                  <p className="mt-0.5 text-ink-2">
                    {classDay(b.starts_at)}, {classSpan(b.starts_at, b.minutes)}
                    {b.room && ` · ${b.room}`} · Red Hat ID <span className="data">{b.redhat_id}</span>
                  </p>
                  {b.admin_note && <p className="mt-1.5 text-ink">{b.admin_note}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      'inline-flex h-6 items-center rounded-control border px-2 text-xs font-medium',
                      b.status === 'confirmed'
                        ? 'border-accent text-accent-ink'
                        : b.status === 'completed'
                          ? 'border-ok/40 text-ok'
                          : b.status === 'requested'
                            ? 'border-warn text-warn-ink'
                            : 'border-line text-ink-2',
                    )}
                  >
                    {BOOKING_STATUS_LABEL[b.status]}
                  </span>
                  {(b.result !== 'pending' || b.score !== null) && (
                    <span className={cn('data text-xs font-semibold', b.result === 'pass' ? 'text-ok' : b.result === 'fail' ? 'text-danger' : 'text-ink-2')}>
                      {BOOKING_RESULT_LABEL[b.result]}
                      {b.score !== null && ` (${b.score} / 300)`}
                    </span>
                  )}
                  {b.status === 'requested' && Date.parse(b.starts_at) > Date.now() && (
                    <Button size="sm" variant="ghost" onClick={() => setCancelling(b)}>
                      Cancel
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={panel} aria-label="Upcoming exam slots">
        <Heading icon={<HelpCircle aria-hidden />}>Available centre slots</Heading>
        {d.examCentre.slots.length === 0 ? (
          <p className="px-5 py-10 text-center text-ink-2">
            No upcoming exam centre slots are open right now. Ask the exam coordinator when the next EX200 / EX294 session opens.
          </p>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {d.examCentre.slots.map((s) => {
              const booked = bookedSlotIds.has(s.id);
              const left = s.seats_left ?? 0;
              return (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
                  <div className="min-w-0">
                    <p className="font-semibold">
                      <span className="data">{s.exam_code}</span> · {s.title}
                    </p>
                    <p className="mt-0.5 text-ink-2">
                      {classDay(s.starts_at)}, {classSpan(s.starts_at, s.minutes)}
                      {s.room && ` · ${s.room}`} · <span className="data">{plural(left, 'seat')} left</span>
                    </p>
                    {s.note && <p className="mt-1 text-xs text-ink-2">{s.note}</p>}
                  </div>
                  <Button
                    size="sm"
                    variant={booked || left === 0 ? 'secondary' : 'primary'}
                    disabled={booked || left === 0}
                    onClick={() => {
                      setRedhatId((cur) => cur || lastRedhatId);
                      setBookingSlot(s);
                    }}
                  >
                    {booked ? 'Booked' : left === 0 ? 'Full' : 'Request seat'}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <Modal
        open={bookingSlot !== null}
        onOpenChange={(o) => !o && setBookingSlot(null)}
        title={bookingSlot ? `Book ${bookingSlot.exam_code} kiosk seat` : 'Book exam'}
      >
        {bookingSlot && (
          <form
            className="space-y-4"
            onSubmit={(ev) => {
              ev.preventDefault();
              book.mutate();
            }}
          >
            <p className="text-sm text-ink-2">
              {bookingSlot.title} on <strong>{classDay(bookingSlot.starts_at)}</strong> ({classSpan(bookingSlot.starts_at, bookingSlot.minutes)}).
            </p>
            <div>
              <label htmlFor="rh-id" className="field-label">Your Red Hat login / certification ID</label>
              <input
                id="rh-id"
                className="field data"
                autoFocus
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={40}
                placeholder="rhn-user-id"
                value={redhatId}
                onChange={(e) => setRedhatId(e.target.value)}
                required
              />
              <p className="mt-1 text-xs text-ink-2">Create one at redhat.com if you don’t have an account yet; your official certificate links to this ID.</p>
            </div>
            {book.isError && <Alert>{explain(book.error)}</Alert>}
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={book.isPending || redhatId.trim().length < 2}>
                {book.isPending && <Loader2 className="animate-spin" />}
                Request seat
              </Button>
              <Button type="button" variant="ghost" onClick={() => setBookingSlot(null)}>
                Back
              </Button>
            </div>
          </form>
        )}
      </Modal>

      <ConfirmDialog
        tone="day"
        open={cancelling !== null}
        onOpenChange={(o) => !o && setCancelling(null)}
        title={`Cancel ${cancelling?.exam_code ?? ''} seat request?`}
        body="Your requested seat will be released back to other candidates."
        confirmLabel="Cancel request"
        onConfirm={() => {
          if (cancelling) cancel.mutate(cancelling.id);
          setCancelling(null);
        }}
      />
    </div>
  );
}
