import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle, Award, Bell, BookOpen, Briefcase, CalendarClock, CalendarDays, CheckCircle2, Circle,
  Clock, CloudOff, Coins, ExternalLink, Flame, GraduationCap, HelpCircle, IndianRupee, Loader2,
  Minus, MonitorPlay, Play, Plus, Power, Search, Server, Target, Timer, Video, X,
} from 'lucide-react';
import { Masthead } from '@/components/masthead';
import { ActionError, ConfirmDialog, CopyBadge, MachineActions, MachineStatus } from '@/components/machine';
import { NoteLinks, NotesPanel } from '@/components/notes';
import { PointsHistoryButton } from '@/components/points-history';
import { classDay, classSpan, plainDay } from '@/lib/academy';
import { describeMarks, useExamSession, useMyExams, type ExamSession } from '@/lib/exam';
import { rupees } from '@/lib/fees';
import { notesForPool, useNotes } from '@/lib/notes';
import { usePageTitle } from '@/lib/ui-store';
import { formatDay, plural, useUpdates } from '@/lib/updates';
import { Button } from '@/components/ui/button';
import { Meter } from '@/components/ui/meter';
import { RollingDigits } from '@/components/ui/rolling-value';
import { cn } from '@/lib/utils';
import {
  DEFAULT_AUTOSTOP_MIN,
  MAX_AUTOSTOP_MIN,
  SECONDS_PER_POINT,
  computeLivePoints,
  formatBytes,
  formatDuration,
  formatPoints,
  isUp,
  labDeadline,
  loadTone,
  openConsoleWindow,
  useBulkPower,
  useIsAdmin,
  useLabNetworks,
  useMachineAction,
  useMyFleet,
  useMyToday,
  useNow,
  useSchedules,
} from '@/lib/lab';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { CourseNote, LabNetwork, Machine, StudentLabSummary, StudentTodayView } from '@/types/proxmox';

export default function Dashboard() {
  usePageTitle('Lab');
  const fleet = useMyFleet();
  const isStudent = useIsAdmin().data === false;
  const authIsAlumni = useAuthStore((s) => s.isAlumni);
  const displayName = useAuthStore((s) => s.displayName);
  const username = useAuthStore((s) => s.username);
  const today = useMyToday();
  const isAlumni = isStudent && Boolean(authIsAlumni || fleet.data?.alumni || today.data?.isAlumni);

  const list = useMemo(() => fleet.data?.machines ?? [], [fleet.data?.machines]);
  const assignedLabs = useMemo(() => fleet.data?.labs ?? [], [fleet.data?.labs]);
  const pendingLabs = useMemo(
    () => assignedLabs.filter((l) => l.status !== 'ready' || !list.some((m) => m.pool === l.pool)),
    [assignedLabs, list],
  );
  const networks = useLabNetworks(list.length ? list : undefined);
  const notes = useNotes();
  const myExams = useMyExams();
  const [filter, setFilter] = useState('');
  const labByPool = useMemo(() => new Map(assignedLabs.map((l) => [l.pool, l])), [assignedLabs]);

  // An admin's list holds every guest on the servers. Controls that act on many machines are for labs only.
  const isLab = (pool: string) => isStudent || labByPool.has(pool);
  const labMachines = list.filter((m) => isLab(m.pool ?? ''));
  const oneTimer = isStudent || new Set(labMachines.map((m) => m.pool)).size === 1;
  const schedules = useSchedules(list.length ? list : undefined);

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const byPool = new Map<string, Machine[]>();
    for (const m of list) {
      const hay = `${m.name} ${isStudent ? '' : m.vmid} ${m.pool ?? ''} ${labByPool.get(m.pool ?? '')?.blueprint_name ?? ''}`.toLowerCase();
      if (hay.includes(q)) byPool.set(m.pool ?? '', [...(byPool.get(m.pool ?? '') ?? []), m]);
    }
    return [...byPool.entries()].sort(([a], [b]) => Number(!a) - Number(!b)); // guests outside any lab go last
  }, [list, filter, labByPool, isStudent]);
  const showSearch = list.length > 4;

  const running = list.filter(isUp).length;
  const now = useNow(running > 0 ? 1000 : 15_000);
  const gradingPools = useMemo(() => {
    const set = new Set<string>();
    for (const a of myExams.data ?? []) {
      if (
        a.pool &&
        (a.grade_state === 'queued' || a.grade_state === 'running') &&
        now - Date.parse(a.ended_at ?? a.ends_at) <= 60 * 60_000
      ) {
        set.add(a.pool);
      }
    }
    return set;
  }, [myExams.data, now]);

  const livePoints = computeLivePoints(fleet.data?.points, running, fleet.dataUpdatedAt, now);
  const exhausted = Boolean(livePoints?.exhausted);
  const deadline = labDeadline(schedules.data);
  const exam = useExamSession();
  // On a phone the side column goes under the machines, unless something in it can't wait.
  const urgent = Boolean(exam || exhausted || livePoints?.low || (running > 0 && oneTimer && deadline && deadline.getTime() - now < 15 * 60_000));
  const showExam = !isAlumni && (Boolean(exam) || assignedLabs.length > 0 || (isStudent && list.length > 0));
  const showTimer = oneTimer && labMachines.length > 0;

  return (
    <div className="min-h-screen">
      <Masthead />
      <main className="mx-auto max-w-7xl px-4 pb-16 pt-6 sm:px-6 sm:pt-8">
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">
              {isAlumni ? 'Skynet Alumni Hub' : 'Lab environment'}
            </h1>
            <p className="mt-1 text-sm text-ink-2 sm:text-[0.9375rem]">
              {fleet.isLoading
                ? 'Loading your workspace…'
                : isAlumni && list.length === 0 && pendingLabs.length === 0
                  ? 'Your certificates, course notes and placement opportunities stay active.'
                  : list.length === 0 && pendingLabs.length > 0
                    ? `${plural(pendingLabs.length, 'lab')} ready to launch`
                    : `${plural(list.length, 'machine')}, ${running} running`}
            </p>
          </div>
          {showSearch && <MachineFilter value={filter} onChange={setFilter} isStudent={isStudent} />}
        </div>

        {isStudent && !isAlumni && today.data && (
          <TodayAtSkynet
            today={today.data}
            fallbackName={displayName || username || 'Student'}
            now={now}
          />
        )}

        {fleet.isError && fleet.data && (
          <div role="status" className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-warn-soft px-4 py-2.5 text-sm sm:px-5">
            <CloudOff className="h-4 w-4 shrink-0 text-warn-ink" aria-hidden />
            <p className="min-w-0 flex-1 basis-60">
              Can’t reach the lab server right now. This is how things stood at{' '}
              {new Date(fleet.dataUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
            </p>
            <Button size="sm" disabled={fleet.isFetching} onClick={() => fleet.refetch()}>
              {fleet.isFetching && <Loader2 className="animate-spin" />} Try again
            </Button>
          </div>
        )}

        <div className="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="min-w-0 space-y-5">
            {fleet.isLoading ? (
              <section className={panel} aria-label="Machines">
                <SkeletonRows />
              </section>
            ) : fleet.isLoadingError ? (
              <section className={panel} aria-label="Machines">
                <Notice
                  icon={<AlertCircle className="h-5 w-5 text-danger" />}
                  title="Couldn’t load your machines"
                  body={explain(fleet.error)}
                  action={<Button onClick={() => fleet.refetch()}>Try again</Button>}
                />
              </section>
            ) : list.length === 0 && pendingLabs.length === 0 ? (
              isAlumni ? (
                <AlumniHubPanel
                  today={today.data}
                  fallbackName={displayName || username || 'Alumnus'}
                  notes={notes}
                />
              ) : (
                <section className={panel} aria-label="Machines">
                  <Notice
                    icon={<Server className="h-5 w-5 text-ink-2" />}
                    title="No lab machines yet"
                    body="Your account doesn’t have a lab yet. Ask your instructor to give you one; it shows up here by itself."
                  />
                </section>
              )
            ) : filter && groups.length === 0 ? (
              <section className={panel} aria-label="Machines">
                <Notice title="No machines match" body={`Nothing matches “${filter}”.`} action={<Button onClick={() => setFilter('')}>Clear filter</Button>} />
              </section>
            ) : (
              groups.map(([pool, machines]) => (
                <LabPanel
                  key={pool}
                  pool={pool}
                  machines={machines}
                  lab={labByPool.get(pool)}
                  net={pool ? networks.data?.[pool] : undefined}
                  notes={notesForPool(notes, pool)}
                  now={now}
                  pointsExhausted={exhausted}
                  beingGraded={gradingPools.has(pool)}
                  controls={isLab(pool) && !filter && machines.length > 1}
                />
              ))
            )}
            {!filter &&
              pendingLabs.map((lab) => (
                <OnDemandLabCard key={lab.id} lab={lab} notes={notesForPool(notes, lab.pool)} now={now} pointsExhausted={exhausted} />
              ))}
          </div>

          <aside className={cn('min-w-0 lg:sticky lg:top-[4.5rem]', urgent && 'max-lg:order-first')} aria-label="Your lab at a glance">
            <div className={cn(panel, 'divide-y divide-line empty:hidden')}>
              {showExam && <ExamSummary exam={exam} now={now} />}
              {!isAlumni && livePoints && <PointsBanner live={livePoints} granted={fleet.data?.points?.total_granted_seconds ?? 0} />}
              {showTimer && <AutoStop machines={labMachines} schedules={schedules} />}
              <UnreadUpdates />
            </div>
          </aside>
        </div>
      </main>
    </div>
  );
}

const panel = 'overflow-hidden rounded-lg border border-line bg-surface shadow-panel';

function greetingFor(nowMs: number): string {
  const hr = new Date(nowMs).getHours();
  if (hr < 12) return 'Good morning';
  if (hr < 17) return 'Good afternoon';
  return 'Good evening';
}

function firstNameOf(raw: string): string {
  const clean = raw.trim().replace(/@[^@]+$/, '');
  return clean.split(/\s+/)[0] || 'Student';
}

/** Active student daily briefing: greeting, streak, expiry notice, next class, homework, exam readiness & alerts. */
function TodayAtSkynet({
  today,
  fallbackName,
  now,
}: {
  today: StudentTodayView;
  fallbackName: string;
  now: number;
}) {
  const firstName = firstNameOf(today.displayName || fallbackName);
  const expiresMs = today.accessExpiresAt ? Date.parse(today.accessExpiresAt) : NaN;
  const daysToExpiry = Number.isFinite(expiresMs) ? Math.ceil((expiresMs - now) / 86_400_000) : null;
  const expiringSoon = daysToExpiry !== null && daysToExpiry <= 14;

  const nc = today.nextClass;
  const ncLive = Boolean(nc && nc.mode === 'online' && nc.link && Date.parse(nc.starts_at) - 15 * 60_000 <= now);
  const latestRec = today.recentRecordings[0] ?? null;
  const nextLesson = today.pendingLessons[0] ?? null;
  const r = today.readiness;

  return (
    <section className={cn(panel, 'mt-5 p-4 sm:p-5')} aria-label="Today at Skynet">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold">
            {greetingFor(now)}, {firstName}
          </h2>
          {today.streakDays > 0 && (
            <span className="inline-flex items-center gap-1 rounded-control border border-accent bg-accent-soft/45 px-2 py-0.5 text-xs font-medium text-ink">
              <Flame className="h-3.5 w-3.5 text-accent-ink" aria-hidden />
              <span className="data">{today.streakDays}d</span> practice streak
            </span>
          )}
        </div>
        {expiringSoon && today.accessExpiresAt && (
          <Link
            to="/course"
            className={cn(
              'inline-flex items-center gap-1.5 rounded-control border px-2.5 py-1 text-xs font-medium',
              daysToExpiry !== null && daysToExpiry <= 2
                ? 'border-danger/40 bg-danger-soft text-danger'
                : 'border-warn/50 bg-warn-soft text-warn-ink',
            )}
          >
            <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {daysToExpiry !== null && daysToExpiry <= 0
              ? `Lab access ended ${formatDay(today.accessExpiresAt)}`
              : `Lab access ends ${formatDay(today.accessExpiresAt)} (${daysToExpiry}d left)`}
          </Link>
        )}
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {/* 1. Next class or recording */}
        <div className="flex flex-col justify-between rounded-md border border-line bg-surface-2/40 p-3.5 text-sm">
          <div>
            <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-ink-2">
              <CalendarDays className="h-3.5 w-3.5" aria-hidden /> Next class
            </p>
            {nc ? (
              <>
                <p className="mt-1.5 font-medium [overflow-wrap:anywhere]">{nc.topic}</p>
                <p className="mt-0.5 text-xs text-ink-2">
                  {classDay(nc.starts_at)}, {classSpan(nc.starts_at, nc.minutes)} · {nc.mode === 'online' ? 'Online' : 'Classroom'}
                </p>
              </>
            ) : latestRec ? (
              <>
                <p className="mt-1.5 font-medium [overflow-wrap:anywhere]">{latestRec.topic}</p>
                <p className="mt-0.5 text-xs text-ink-2">Latest recorded session · {classDay(latestRec.starts_at)}</p>
              </>
            ) : (
              <p className="mt-1.5 text-ink-2">No upcoming class scheduled yet.</p>
            )}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {nc && nc.mode === 'online' && nc.link && (
              <a
                href={nc.link}
                target="_blank"
                rel="noreferrer"
                className={cn(
                  'inline-flex h-8 items-center gap-1.5 rounded-control px-3 text-xs font-medium',
                  ncLive ? 'bg-accent text-on-accent hover:bg-accent-hover' : 'border border-field-line bg-surface text-ink hover:bg-surface-2',
                )}
              >
                {ncLive ? 'Join now' : 'Class link'} <ExternalLink className="h-3 w-3" aria-hidden />
              </a>
            )}
            {latestRec && (
              <a
                href={latestRec.recording_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-accent-ink underline underline-offset-2"
              >
                <Video className="h-3.5 w-3.5" aria-hidden /> Watch recording
              </a>
            )}
            {!nc && !latestRec && (
              <Link to="/course" className="text-xs font-medium text-accent-ink underline underline-offset-2">
                Open timetable
              </Link>
            )}
          </div>
        </div>

        {/* 2. Up next / Homework */}
        <div className="flex flex-col justify-between rounded-md border border-line bg-surface-2/40 p-3.5 text-sm">
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-ink-2">
                <BookOpen className="h-3.5 w-3.5" aria-hidden /> Up next & homework
              </p>
              {today.lessonsProgress.total > 0 && (
                <span className="data text-xs text-ink-2">
                  {today.lessonsProgress.completed}/{today.lessonsProgress.total}
                </span>
              )}
            </div>
            {nextLesson ? (
              <>
                <p className="mt-1.5 font-medium [overflow-wrap:anywhere]">{nextLesson.title}</p>
                {nextLesson.homework ? (
                  <p className="mt-0.5 line-clamp-2 text-xs text-ink-2">{nextLesson.homework}</p>
                ) : nextLesson.module_title ? (
                  <p className="mt-0.5 text-xs text-ink-2">{nextLesson.module_title}</p>
                ) : null}
                {nextLesson.due_date && (
                  <p className="mt-1 text-xs font-medium text-ink-2">Due {plainDay(nextLesson.due_date)}</p>
                )}
              </>
            ) : today.lessonsProgress.total > 0 ? (
              <p className="mt-1.5 text-ink-2">
                All {today.lessonsProgress.total} course lessons completed. Keep sharpening weak objectives with timed drills.
              </p>
            ) : (
              <p className="mt-1.5 text-ink-2">Follow your syllabus, class notes and module feedback on your Course page.</p>
            )}
          </div>
          <div className="mt-3">
            <Link to="/course" className="text-xs font-medium text-accent-ink underline underline-offset-2">
              {today.lessonsProgress.total > 0 ? 'Open learning path' : 'Go to My course'}
            </Link>
          </div>
        </div>

        {/* 3. Exam readiness */}
        <div className="flex flex-col justify-between rounded-md border border-line bg-surface-2/40 p-3.5 text-sm sm:col-span-2 lg:col-span-1">
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-ink-2">
                <Target className="h-3.5 w-3.5" aria-hidden /> Exam readiness
              </p>
              {r.readinessPct !== null && (
                <span className="data inline-flex items-baseline gap-1.5">
                  <strong className={cn('text-base font-semibold', r.readinessPct >= 70 ? 'text-ok' : 'text-warn-ink')}>
                    {r.readinessPct}%
                  </strong>
                  {r.trendDelta !== null && r.trendDelta !== 0 && (
                    <span className={cn('text-xs font-medium', r.trendDelta > 0 ? 'text-ok' : 'text-warn-ink')}>
                      {r.trendDelta > 0 ? `+${r.trendDelta}%` : `${r.trendDelta}%`}
                    </span>
                  )}
                </span>
              )}
            </div>
            {r.readinessPct !== null ? (
              <>
                <Meter value={r.readinessPct / 100} tone={r.readinessPct >= 70 ? 'ok' : 'warn'} className="mt-2" />
                {r.weakObjectives.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {r.weakObjectives.slice(0, 3).map((w) => (
                      <span
                        key={w.objective}
                        className="data rounded-control border border-line bg-surface px-1.5 py-0.5 text-[11px] text-ink-2"
                      >
                        {w.objective} · {w.masteryPct}%
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="mt-1.5 text-xs text-ink-2">Strong across tested objectives — keep your streak going.</p>
                )}
              </>
            ) : (
              <p className="mt-1.5 text-ink-2">Run an auto-graded paper or 15-minute mini-drill to measure your readiness.</p>
            )}
          </div>
          <div className="mt-3">
            <Link to="/exam?drill=1" className="text-xs font-medium text-accent-ink underline underline-offset-2">
              Practice drill
            </Link>
          </div>
        </div>
      </div>

      {(today.answeredDoubtsCount > 0 || today.nextInstalment) && (
        <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3 text-xs">
          {today.answeredDoubtsCount > 0 && (
            <Link
              to="/course?tab=doubts"
              className="inline-flex items-center gap-1.5 rounded-control border border-accent bg-accent-soft/35 px-2.5 py-1 font-medium text-ink hover:bg-accent-soft/55"
            >
              <HelpCircle className="h-3.5 w-3.5 text-accent-ink" aria-hidden />
              {plural(today.answeredDoubtsCount, 'doubt')} answered by your instructor
            </Link>
          )}
          {today.nextInstalment && (
            <Link
              to="/course"
              className={cn(
                'inline-flex items-center gap-1.5 rounded-control border px-2.5 py-1 font-medium',
                today.nextInstalment.overdue > 0
                  ? 'border-danger/40 bg-danger-soft text-danger'
                  : 'border-line bg-surface-2 text-ink-2 hover:text-ink',
              )}
            >
              <IndianRupee className="h-3.5 w-3.5 shrink-0" aria-hidden />
              {today.nextInstalment.overdue > 0
                ? `${rupees(today.nextInstalment.overdue)} fee instalment overdue (${today.nextInstalment.course})`
                : `Next instalment: ${rupees(today.nextInstalment.amount)} due ${plainDay(today.nextInstalment.due)}`}
            </Link>
          )}
        </div>
      )}
    </section>
  );
}

/** Warm post-graduation workspace for alumni whose Proxmox lab term has concluded. */
function AlumniHubPanel({
  today,
  fallbackName,
  notes,
}: {
  today: StudentTodayView | undefined;
  fallbackName: string;
  notes: CourseNote[];
}) {
  const [notesOpen, setNotesOpen] = useState(false);
  const firstName = firstNameOf(today?.displayName || fallbackName);
  const certs = today?.certificatesCount ?? 0;
  const jobs = today?.openPlacementsCount ?? 0;

  return (
    <section className={cn(panel, 'p-5 sm:p-6')} aria-label="Skynet Alumni Hub">
      <div className="flex items-start gap-3.5">
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent-ink">
          <GraduationCap className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">Welcome back, {firstName}</h2>
          <p className="mt-1 max-w-prose text-sm text-ink-2">
            Your hands-on lab term has ended, and your Skynet alumni account stays open for verified certificates, placement drives, and your course study notes.
          </p>
        </div>
      </div>

      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        <div className="rounded-md border border-line bg-surface-2/40 px-4 py-3">
          <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-ink-2">
            <Award className="h-3.5 w-3.5" aria-hidden /> Verified certificates
          </p>
          <p className="data mt-1 text-2xl font-semibold">{certs}</p>
          <p className="mt-0.5 text-xs text-ink-2">QR-verifiable completion credentials</p>
        </div>
        <div className="rounded-md border border-line bg-surface-2/40 px-4 py-3">
          <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-ink-2">
            <Briefcase className="h-3.5 w-3.5" aria-hidden /> Open placement roles
          </p>
          <p className="data mt-1 text-2xl font-semibold">{jobs}</p>
          <p className="mt-0.5 text-xs text-ink-2">Active jobs & internships accepting applications</p>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap gap-2.5">
        <Button variant="primary" asChild>
          <Link to={jobs > 0 && certs === 0 ? '/course?tab=placements' : '/course'}>
            Certificates & Placements
          </Link>
        </Button>
        {notes.length > 0 ? (
          <Button variant="secondary" onClick={() => setNotesOpen(true)}>
            <BookOpen aria-hidden /> Course Notes ({notes.length})
          </Button>
        ) : (
          <Button variant="secondary" asChild>
            <Link to="/course">
              <BookOpen aria-hidden /> Course Notes
            </Link>
          </Button>
        )}
        <Button variant="secondary" asChild>
          <Link to="/courses">Explore Next Courses</Link>
        </Button>
      </div>

      {notes.length > 0 && <NoteLinks notes={notes} className="mt-4 border-t border-line pt-4" />}

      <Dialog.Root open={notesOpen} onOpenChange={setNotesOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim animate-fade" />
          <Dialog.Content
            aria-describedby={undefined}
            className="fixed inset-y-0 right-0 z-50 w-[min(46rem,100vw)] border-l border-line bg-surface text-ink shadow-pop animate-slide-in focus:outline-none"
          >
            <Dialog.Title className="sr-only">Course Notes</Dialog.Title>
            {notesOpen && notes[0] && (
              <NotesPanel notes={notes} initialId={notes[0].id} onClose={() => setNotesOpen(false)} />
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}

function MachineFilter({
  value,
  onChange,
  isStudent,
}: {
  value: string;
  onChange: (v: string) => void;
  isStudent?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const at = e.target as HTMLElement | null;
      if (at?.closest('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="relative w-full sm:w-72">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
      <input
        ref={input}
        type="search"
        className="field h-9 py-0 pl-9 pr-10 [&::-webkit-search-cancel-button]:hidden"
        placeholder={isStudent ? 'Filter by name or lab' : 'Filter by name, ID or lab'}
        aria-label="Filter machines"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {value ? (
        <button
          type="button"
          onClick={() => {
            onChange('');
            input.current?.focus();
          }}
          aria-label="Clear machine filter"
          className="absolute right-2 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      ) : (
        <span className="kbd pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 sm:inline-flex" aria-hidden>
          /
        </span>
      )}
    </div>
  );
}

/** One lab: its course, network and papers on top, its machines below. */
function LabPanel({
  pool,
  machines,
  lab,
  net,
  notes,
  now,
  pointsExhausted,
  beingGraded,
  controls,
}: {
  pool: string;
  machines: Machine[];
  lab: StudentLabSummary | undefined;
  net: LabNetwork | undefined;
  notes: CourseNote[];
  now: number;
  pointsExhausted: boolean;
  beingGraded?: boolean;
  controls: boolean;
}) {
  const title = lab?.blueprint_name ?? (pool || 'Not in a lab');
  const prefix = net?.cidr.split('/')[1] ?? null;
  const quotaUsedUp = lab?.quota_seconds != null && (lab.used_seconds ?? 0) >= lab.quota_seconds;
  const ended = Boolean(lab?.ends_at && Date.parse(lab.ends_at) <= now);
  const blockReason = beingGraded
    ? 'Your practice exam is being checked on these machines right now.'
    : pointsExhausted
      ? '0 points remaining — ask your instructor to add points.'
      : quotaUsedUp
        ? 'This lab has used all the points set aside for it.'
        : undefined;
  const rebuildBlockReason = beingGraded
    ? 'Wait for exam grading checks to finish before rebuilding.'
    : undefined;
  return (
    <section className={panel} aria-label={title}>
      <header className="flex flex-col gap-3 border-b border-line px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between sm:gap-6 sm:px-5">
        <div className="min-w-0">
          <h2 className="text-base font-semibold [overflow-wrap:anywhere]">
            {title}
            {lab && <span className="data ml-2 text-xs font-normal text-ink-2">{pool}</span>}
          </h2>
          {net && (
            <p className="data mt-1 text-xs text-ink-2 [overflow-wrap:anywhere]">
              {net.cidr} · {net.domain}
              {net.gateway && ` · gw ${net.gateway}`}
            </p>
          )}
          {(lab?.ends_at || lab?.quota_points != null) && (
            <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-2">
              {lab.ends_at && (
                <span className={cn('inline-flex items-center gap-1.5', ended && 'font-medium text-danger')}>
                  <CalendarClock className="h-3.5 w-3.5" aria-hidden />
                  {ended ? 'Ended' : 'Ends'} {formatDay(lab.ends_at)}
                </span>
              )}
              {lab.quota_points != null && (
                <span className={cn(quotaUsedUp && 'font-medium text-danger')}>
                  {formatPoints(lab.used_points ?? 0)} of {formatPoints(lab.quota_points)} points for this lab used
                </span>
              )}
            </p>
          )}
          <NoteLinks notes={notes} className="mt-3" />
        </div>
        {controls && <LabControls machines={machines} blockReason={blockReason} />}
      </header>
      <table className="w-full text-left text-sm">
        <thead className="sr-only">
          <tr>
            <th scope="col">Machine</th>
            <th scope="col" className="hidden sm:table-cell">Status</th>
            <th scope="col" className="hidden xl:table-cell">Usage</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {machines.map((m) => (
            <MachineRow
              key={m.id}
              m={m}
              ip={net?.machines[m.name] ?? null}
              prefix={prefix}
              domain={net?.domain ?? null}
              startDisabled={Boolean(blockReason)}
              startDisabledReason={blockReason}
              rebuildDisabled={Boolean(rebuildBlockReason)}
              rebuildDisabledReason={rebuildBlockReason}
              showInlineReason={!controls}
            />
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Back to a running exam, or on to the next one. */
function ExamSummary({ exam, now }: { exam: ExamSession | null; now: number }) {
  const last = useMyExams().data?.[0];
  const left = exam ? Math.ceil((exam.endsAt - now) / 60_000) : 0;
  return (
    <section className="px-4 py-3.5 text-sm sm:px-5" aria-label="Exam">
      <h2 className="flex items-center gap-2 font-medium">
        <Timer className="h-4 w-4 text-ink-2" aria-hidden /> {exam ? 'Exam in progress' : 'Practice exam'}
      </h2>
      <p className="mt-1 text-ink-2">
        {exam
          ? left > 0
            ? `${formatDuration(left * 60)} left on the clock.`
            : 'Time is up. Open it to see how you did.'
          : last
            ? `Last time, ${formatDay(last.started_at)}: ${describeMarks(last).toLowerCase()}.`
            : 'Work through a paper against the clock, the way the real exam runs.'}
      </p>
      <Button className="mt-3 w-full" variant={exam ? 'primary' : 'secondary'} asChild>
        <Link to="/exam">{exam ? 'Return to the exam' : last ? 'Start another' : 'Set up an exam'}</Link>
      </Button>
    </section>
  );
}

/** Updates this account hasn't opened; gone once read. */
function UnreadUpdates() {
  const unread = (useUpdates().data ?? []).filter((u) => !u.read);
  if (!unread.length) return null;
  return (
    <section className="px-4 py-3.5 text-sm sm:px-5" aria-label="Unread updates">
      <h2 className="flex items-center gap-2 font-medium">
        <Bell className="h-4 w-4 text-ink-2" aria-hidden /> New from your instructor
      </h2>
      <ul className="mt-2 space-y-2">
        {unread.slice(0, 3).map((u) => (
          <li key={u.id}>
            <Link to={`/updates/${u.id}`} className="underline decoration-line underline-offset-4 transition-colors [overflow-wrap:anywhere] hover:decoration-current">
              {u.title}
            </Link>
          </li>
        ))}
      </ul>
      {unread.length > 3 && (
        <Link to="/updates" className="mt-2 inline-block text-accent-ink underline-offset-4 hover:underline">
          {plural(unread.length - 3, 'more update')}
        </Link>
      )}
    </section>
  );
}

function PointsBanner({ live, granted }: { live: NonNullable<ReturnType<typeof computeLivePoints>>; granted: number }) {
  const tone = live.exhausted ? 'danger' : live.low ? 'warn' : 'calm';
  const soft = live.exhausted ? 'text-danger' : live.low ? 'text-warn-ink' : 'text-ink-2';
  return (
    <section className={cn('px-4 py-3.5 text-sm sm:px-5', live.exhausted ? 'bg-danger-soft' : live.low && 'bg-warn-soft')} aria-label="Points">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-medium">
          <Coins className={cn('h-4 w-4', soft)} aria-hidden /> Points
        </h2>
        <PointsHistoryButton />
      </div>
      <p className="mt-1">
        <strong className="text-lg font-semibold tabular-nums">
          <RollingDigits value={formatPoints(live.points)} numericKey={live.points} />
        </strong>{' '}
        <span className={soft}>
          {granted > 0 && `of ${formatPoints(granted / SECONDS_PER_POINT)} `}left
        </span>
      </p>
      {granted > 0 && <Meter value={live.balanceSeconds / granted} tone={tone} className="mt-2" />}
      <p className={cn('mt-2.5', soft)}>
        {live.exhausted
          ? 'Running machines shut down by themselves. Ask your instructor to add points.'
          : live.runningVms > 0
            ? `${plural(live.runningVms, 'machine')} running: ${formatDuration(live.wallSeconds ?? 0)} left at ${live.burnPointsPerHour} points an hour. Shut down what you aren’t using.`
            : `Nothing is running, so your ${formatDuration(live.balanceSeconds)} of machine time is safe. One point is 15 minutes of one machine.`}
      </p>
    </section>
  );
}

function OnDemandLabCard({
  lab,
  notes,
  now,
  pointsExhausted,
}: {
  lab: StudentLabSummary;
  notes: CourseNote[];
  now: number;
  pointsExhausted: boolean;
}) {
  const qc = useQueryClient();
  const launch = useMutation({
    mutationFn: () => proxmoxApi.launchLab(lab.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['machines'] }),
  });

  const labEnded = Boolean(lab.ends_at && Date.parse(lab.ends_at) <= now);
  const endDateLabel = lab.ends_at
    ? new Date(lab.ends_at).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })
    : null;
  const labCapExhausted = lab.quota_seconds != null && (lab.used_seconds ?? 0) >= lab.quota_seconds;
  const blockedByPoints = pointsExhausted || labCapExhausted || labEnded;
  const busy = launch.isPending || lab.status === 'provisioning' || lab.status === 'waiting_for_node' || lab.status === 'reclaiming';
  const statusMsg =
    lab.status === 'waiting_for_node'
      ? 'Starting lab server — your machines will open automatically once it is ready (usually 2–3 minutes).'
      : lab.status === 'provisioning'
        ? `Setting up your private network and ${lab.planned_machines.length} lab ${lab.planned_machines.length === 1 ? 'machine' : 'machines'} (about 15–30 seconds)…`
        : lab.status === 'reclaiming'
          ? 'Cleaning up previous session…'
          : null;
  const launchDisabledReason = labEnded
    ? `This lab ended on ${endDateLabel}. Ask your instructor to extend it.`
    : pointsExhausted
      ? '0 points remaining — ask your instructor to add points.'
      : labCapExhausted
        ? 'This lab has used all the points set aside for it.'
        : busy
          ? 'Setup is already in progress.'
          : null;

  return (
    <div className="rounded-lg border border-line bg-surface p-4 shadow-panel sm:px-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">{lab.blueprint_name}</h2>
            <span className="data text-xs text-ink-2">{lab.pool}</span>
            {endDateLabel && (
              <span
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium ${
                  labEnded ? 'bg-danger-soft text-danger' : 'bg-surface-2 text-ink-2'
                }`}
              >
                <CalendarClock className="h-3 w-3" aria-hidden />
                {labEnded ? `Ended ${endDateLabel}` : `Ends ${endDateLabel}`}
              </span>
            )}
          </div>
          <p className="data text-xs text-ink-2">
            {lab.network.cidr} · {lab.network.domain}
            {lab.network.gateway ? ` · gw ${lab.network.gateway}` : ''}
          </p>
          <div className="flex flex-wrap gap-1.5 pt-1.5">
            {lab.planned_machines.map((pm) => (
              <span key={pm.name} className="data rounded border border-line bg-surface-2 px-2 py-0.5 text-xs text-ink-2">
                <span className="font-medium text-ink">{pm.name}</span>
                {pm.ip ? ` · ${pm.ip}` : ' · unconfigured'}
                {` · ${Math.round((pm.memory / 1024) * 10) / 10} GiB`}
              </span>
            ))}
          </div>
        </div>

        <div className="flex w-full flex-col items-stretch gap-1.5 sm:w-auto sm:items-end">
          <Button
            variant="primary"
            className="w-full sm:w-auto"
            disabled={busy || blockedByPoints}
            title={launchDisabledReason ?? undefined}
            onClick={() => launch.mutate()}
          >
            {busy ? <Loader2 className="animate-spin" /> : <Play />}
            {lab.status === 'waiting_for_node'
              ? 'Starting server…'
              : lab.status === 'provisioning' || launch.isPending
                ? 'Launching…'
                : lab.status === 'failed'
                  ? 'Retry launch'
                  : 'Launch lab'}
          </Button>
          {launchDisabledReason && !labEnded && !busy && (
            <p className="text-xs text-warn-ink sm:text-right">{launchDisabledReason}</p>
          )}
        </div>
      </div>

      <NoteLinks notes={notes} className="mt-3 border-t border-line pt-3" />

      {labEnded && (
        <div role="alert" className="mt-3 flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>This lab assignment ended on <strong>{endDateLabel}</strong>. Ask your instructor to extend or clear its end date.</span>
        </div>
      )}
      {(lab.status === 'waiting_for_node' || lab.status === 'provisioning' || launch.isPending) ? (
        <ProvisioningSteps
          status={lab.status === 'waiting_for_node' ? 'waiting_for_node' : 'provisioning'}
          machineCount={lab.planned_machines.length}
          nodeName={lab.node_name}
        />
      ) : (
        statusMsg && (
          <p className="mt-3 flex items-center gap-2 text-sm text-ink-2">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent-ink" aria-hidden />
            {statusMsg}
          </p>
        )
      )}
      {(launch.isError || (lab.status === 'failed' && lab.launch_error)) && (
        <div role="alert" className="mt-3 flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>{launch.isError ? explain(launch.error) : lab.launch_error}</span>
        </div>
      )}
    </div>
  );
}

/**
 * Progressive 3-stage provisioning checklist (adapted from 21ar/open-ui snippets/128 Finma Generating Checklist).
 */
export function ProvisioningSteps({
  status,
  machineCount,
  nodeName,
  tone = 'day',
}: {
  status: 'waiting_for_node' | 'provisioning';
  machineCount: number;
  nodeName?: string | null;
  tone?: 'day' | 'night';
}) {
  const admin = useIsAdmin().data;
  const night = tone === 'night';
  const activeStep = status === 'waiting_for_node' ? 0 : 1;
  const steps = [
    {
      label:
        status === 'waiting_for_node'
          ? 'Starting lab server (usually 2–3 min)…'
          : `Lab server ready${admin && nodeName ? ` (${nodeName})` : ''}`,
    },
    {
      label:
        activeStep === 1
          ? `Setting up your private network and ${machineCount} lab ${machineCount === 1 ? 'machine' : 'machines'} (15–30s)…`
          : 'Setting up your private network and lab machines',
    },
    { label: 'Checking clean restore point and opening console' },
  ];

  return (
    <ol
      aria-live="polite"
      className={cn(
        'mt-4 space-y-1.5 border-t pt-3.5 text-xs sm:text-sm',
        night ? 'border-night-line text-night-ink-2' : 'border-line text-ink-2',
      )}
    >
      {steps.map((s, idx) => {
        const done = idx < activeStep;
        const current = idx === activeStep;
        return (
          <li key={idx} className="flex items-center gap-2">
            {done ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-ok motion-safe:animate-check-pop" aria-hidden />
            ) : current ? (
              <Loader2 className={cn('h-4 w-4 shrink-0 animate-spin', night ? 'text-night-accent' : 'text-accent-ink')} aria-hidden />
            ) : (
              <Circle className="h-3.5 w-3.5 shrink-0 opacity-45" aria-hidden />
            )}
            <span className={cn(done && (night ? 'text-night-ink' : 'text-ink'), current && cn('font-medium', night ? 'text-night-ink' : 'text-ink'))}>
              {s.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function MachineRow({
  m,
  ip,
  prefix,
  domain,
  startDisabled,
  startDisabledReason,
  rebuildDisabled,
  rebuildDisabledReason,
  showInlineReason,
}: {
  m: Machine;
  ip: string | null;
  prefix: string | null;
  domain: string | null;
  startDisabled?: boolean;
  startDisabledReason?: string;
  rebuildDisabled?: boolean;
  rebuildDisabledReason?: string;
  showInlineReason?: boolean;
}) {
  const act = useMachineAction(m);
  const admin = useIsAdmin().data; // raw VMIDs and server names are hidden from students
  const up = isUp(m);
  const cpuPct = Math.min(100, Math.round((m.cpu ?? 0) * 100));
  const memPct = m.maxmem ? Math.min(100, Math.round(((m.mem ?? 0) / m.maxmem) * 100)) : 0;
  const inlineReason =
    showInlineReason && ((!up && startDisabled && startDisabledReason) || (rebuildDisabled && rebuildDisabledReason))
      ? (!up && startDisabled ? startDisabledReason : rebuildDisabledReason)
      : null;
  return (
    <>
      <tr className="align-middle transition-colors hover:bg-surface-2/40">
        <td className="min-w-0 py-3 pl-3.5 pr-2 sm:px-5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium">{m.name}</span>
            {ip && <CopyBadge value={ip} display={`${ip}${prefix ? `/${prefix}` : ''}`} />}
          </div>
          {(admin || domain) && (
            <div className="data mt-0.5 text-xs text-ink-2">
              {admin && `${m.type === 'qemu' ? 'VM' : 'CT'} ${m.vmid} · ${m.node}`}
              {domain && (
                <span className={admin ? 'hidden sm:inline' : undefined}>
                  {admin ? ` · ${m.name}.${domain}` : `${m.name}.${domain}`}
                </span>
              )}
            </div>
          )}
          <MachineStatus m={m} pending={act.pending} className="mt-1 text-xs text-ink-2 sm:hidden" />
        </td>
        <td className="hidden px-4 py-3 sm:table-cell">
          <MachineStatus m={m} pending={act.pending} />
        </td>
        <td className="hidden px-4 py-3 xl:table-cell">
          {up && (
            <div className="grid w-48 grid-cols-[auto_1fr_4rem] items-center gap-x-2.5 gap-y-1 text-xs text-ink-2" title={`Up ${formatDuration(m.uptime ?? 0)}`}>
              <span>CPU</span>
              <Meter value={m.cpu ?? 0} tone={loadTone(m.cpu ?? 0)} />
              <span className="data text-right">{cpuPct}%</span>
              <span>Memory</span>
              <Meter value={memPct / 100} tone={loadTone(memPct / 100)} />
              <span className="data text-right">{formatBytes(m.mem)}</span>
            </div>
          )}
        </td>
        <td className="whitespace-nowrap py-3 pl-1 pr-3 sm:px-5">
          <div className="flex flex-col items-end gap-1">
            <div className="flex items-center justify-end gap-1.5 [@media(pointer:coarse)]:[&_button]:max-sm:h-9 [@media(pointer:coarse)]:[&_button]:max-sm:min-w-9">
              {up && (
                <Button
                  size="sm"
                  variant="primary"
                  className="max-sm:w-9 max-sm:px-0"
                  aria-label={`Open console for ${m.name}`}
                  title={`Open console for ${m.name}`}
                  onClick={() => openConsoleWindow(m)}
                >
                  <MonitorPlay />
                  <span className="sr-only sm:not-sr-only">Console</span>
                </Button>
              )}
              <MachineActions
                m={m}
                act={act}
                compact={up}
                startDisabled={startDisabled}
                startDisabledReason={startDisabledReason}
                rebuildDisabled={rebuildDisabled}
                rebuildDisabledReason={rebuildDisabledReason}
              />
            </div>
            {inlineReason && <p className="whitespace-normal text-right text-xs text-warn-ink">{inlineReason}</p>}
          </div>
        </td>
      </tr>
      {act.error && (
        <tr>
          <td colSpan={4} className="px-4 pb-3 sm:px-5">
            <ActionError act={act} />
          </td>
        </tr>
      )}
    </>
  );
}

/** Start or shut down the whole lab at once. */
function LabControls({ machines, blockReason }: { machines: Machine[]; blockReason: string | undefined }) {
  const [confirmStop, setConfirmStop] = useState(false);
  const stopped = machines.filter((m) => m.status === 'stopped');
  const up = machines.filter(isUp);

  const bulk = useBulkPower(machines);

  return (
    <div className="flex shrink-0 flex-col gap-2 sm:items-end">
      <div className="grid grid-cols-2 gap-2 sm:flex">
        <Button
          size="sm"
          disabled={bulk.isPending || stopped.length === 0 || Boolean(blockReason)}
          title={blockReason}
          onClick={() => bulk.mutate('start')}
        >
          {bulk.isPending && bulk.variables === 'start' ? <Loader2 className="animate-spin" /> : <Play />}
          Start all
        </Button>
        <Button size="sm" disabled={bulk.isPending || up.length === 0} onClick={() => setConfirmStop(true)}>
          {bulk.isPending && bulk.variables === 'shutdown' ? <Loader2 className="animate-spin" /> : <Power />}
          Shut down all
        </Button>
      </div>
      {blockReason && (
        <p className="text-xs text-warn-ink sm:text-right">{blockReason}</p>
      )}
      {bulk.isError && (
        <p className="text-sm text-danger" role="alert">
          {explain(bulk.error)}
        </p>
      )}
      <ConfirmDialog
        tone="day"
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title={`Shut down ${up.length} running ${up.length === 1 ? 'machine' : 'machines'}?`}
        body="Each machine gets a clean shutdown. Save your work in every console first."
        confirmLabel="Shut down all"
        onConfirm={() => bulk.mutate('shutdown')}
      />
    </div>
  );
}

/** Each press of − / + moves the auto-stop deadline this much. */
const STEP_MIN = 15;

/** Lab-wide auto-stop timer, modelled on the Red Hat Online Learning lab page. */
function AutoStop({ machines, schedules }: { machines: Machine[]; schedules: ReturnType<typeof useSchedules> }) {
  const qc = useQueryClient();
  const now = useNow(15_000);
  const running = machines.filter(isUp);
  const deadline = labDeadline(schedules.data);
  const remainingMin = deadline ? Math.max(0, Math.round((deadline.getTime() - now) / 60_000)) : 0;

  const set = useMutation({
    mutationFn: async (minutes: number) => {
      await Promise.all(running.map((m) => proxmoxApi.setAutoStop(m, minutes)));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['schedules'] }),
  });

  const clamp = (n: number) => Math.min(MAX_AUTOSTOP_MIN, Math.max(STEP_MIN, n));
  const unavailable = schedules.isError || (schedules.data && !schedules.data.enabled);

  let body: ReactNode;
  let control: ReactNode = null;
  if (unavailable) {
    body = <span className="text-ink-2">Off on this server. Machines keep running until you shut them down.</span>;
  } else if (running.length === 0) {
    body = (
      <span className="text-ink-2">
        Starting a machine sets a {DEFAULT_AUTOSTOP_MIN / 60}-hour timer so the lab doesn’t run all night.
      </span>
    );
  } else if (!deadline) {
    body = 'Running machines won’t stop on their own.';
    control = (
      <Button size="sm" disabled={set.isPending} onClick={() => set.mutate(DEFAULT_AUTOSTOP_MIN)}>
        Stop after {DEFAULT_AUTOSTOP_MIN / 60} h
      </Button>
    );
  } else {
    body = (
      <>
        Running machines shut down in{' '}
        <strong className="font-semibold text-ink">
          <RollingDigits value={formatDuration(remainingMin * 60)} numericKey={remainingMin} />
        </strong>
        <span className="text-ink-2"> · at {deadline.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
      </>
    );
    control = (
      <div
        className="inline-flex h-8 shrink-0 items-stretch divide-x divide-line overflow-hidden rounded-control border border-field-line bg-surface shadow-sm"
        role="group"
        aria-label="Adjust auto-stop"
      >
        <button
          type="button"
          disabled={set.isPending || remainingMin <= STEP_MIN}
          onClick={() => set.mutate(clamp(remainingMin - STEP_MIN))}
          aria-label={`Shut down ${STEP_MIN} minutes sooner`}
          title={`−${STEP_MIN} minutes`}
          className="inline-flex items-center gap-1 px-2.5 text-xs font-medium text-ink transition-colors hover:bg-surface-2 motion-safe:active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45"
        >
          <Minus className="h-3.5 w-3.5" aria-hidden /> {STEP_MIN}m
        </button>
        <button
          type="button"
          disabled={set.isPending || remainingMin >= MAX_AUTOSTOP_MIN}
          onClick={() => set.mutate(clamp(remainingMin + STEP_MIN))}
          aria-label={`Keep running ${STEP_MIN} minutes longer`}
          title={`+${STEP_MIN} minutes`}
          className="inline-flex items-center gap-1 px-2.5 text-xs font-medium text-ink transition-colors hover:bg-surface-2 motion-safe:active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden /> {STEP_MIN}m
        </button>
      </div>
    );
  }

  const soon = deadline && running.length > 0 && remainingMin <= 15;
  return (
    <section className={cn('px-4 py-3.5 text-sm sm:px-5', soon && 'bg-warn-soft')} aria-label="Auto-stop">
      <div className="flex min-h-8 items-center justify-between gap-4">
        <h2 className="flex items-center gap-2 font-medium">
          <Clock className={`h-4 w-4 ${soon ? 'text-warn-ink' : 'text-ink-2'}`} aria-hidden />
          Auto-stop
        </h2>
        {control}
      </div>
      <p className="mt-1 text-ink-2">{body}</p>
      {set.isError && (
        <p className="mt-1 text-danger" role="alert">
          {explain(set.error)}
        </p>
      )}
    </section>
  );
}

function SkeletonRows() {
  return (
    <div aria-busy="true" aria-label="Loading machines" className="divide-y divide-line">
      <div className="h-10 bg-surface-2" />
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-6 px-5 py-4">
          <div className="flex-1 space-y-2">
            <div className="h-3.5 w-32 animate-pulse rounded bg-surface-2" />
            <div className="h-3 w-20 animate-pulse rounded bg-surface-2" />
          </div>
          <div className="hidden h-3.5 w-20 animate-pulse rounded bg-surface-2 sm:block" />
          <div className="h-8 w-40 animate-pulse rounded bg-surface-2" />
        </div>
      ))}
    </div>
  );
}

function Notice({ icon, title, body, action }: { icon?: ReactNode; title: string; body: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 px-5 py-10 sm:px-8">
      {icon}
      <div>
        <h2 className="font-semibold">{title}</h2>
        <p className="mt-1 max-w-prose text-ink-2">{body}</p>
      </div>
      {action}
    </div>
  );
}
