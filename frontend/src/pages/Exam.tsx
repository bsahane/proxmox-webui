import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  CalendarClock,
  Coins,
  ExternalLink,
  Hand,
  Keyboard,
  Loader2,
  Maximize2,
  Minimize2,
  MousePointer,
  Play,
  RefreshCw,
  Search,
  Server,
  Target,
  Timer,
  Zap,
} from 'lucide-react';
import { BrandMark } from '@/components/brand-mark';
import { ConsoleViewport, ConsoleZoomControls } from '@/components/console-viewport';
import { ExamDebrief, PastExams, type FinishedExam } from '@/components/exam-debrief';
import { Masthead } from '@/components/masthead';
import { ActionError, ConfirmDialog, CopyBadge, MachineActions, MachineStatus, StatusDot } from '@/components/machine';
import { DockedNotes, NotesToggle } from '@/components/notes';
import { countMarks, examProgress, hm, saveExam, useExamSession, useMyExams, type ExamSession } from '@/lib/exam';
import { applyAttemptParams, localDeadline, parseTasks } from '@/lib/exam-tasks';
import { notesForPool, useNoteBody, useNotes } from '@/lib/notes';
import { ThemeMenu } from '@/components/theme-menu';
import { Button } from '@/components/ui/button';
import { Meter } from '@/components/ui/meter';
import { RollingDigits } from '@/components/ui/rolling-value';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { EXAM_SELECT_MACHINE_EVENT, openCommandPalette, pushToast, usePageTitle } from '@/lib/ui-store';
import { ProvisioningSteps } from '@/pages/Dashboard';
import { toggleConsoleKeyboard, useConsoleZoom, useVisualViewportHeight } from '@/lib/console-zoom';
import {
  computeLivePoints,
  formatClock,
  formatDuration,
  formatPoints,
  isUp,
  openConsoleWindow,
  statusOf,
  useIsAdmin,
  useLabNetworks,
  useMachineAction,
  useMyFleet,
  useMyToday,
  useNow,
} from '@/lib/lab';
import { APP_NAME, cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { Machine } from '@/types/proxmox';

const PRESETS = [120, 150, 180, 240];
/** Seconds left when the student gets a nudge. */
const WARN_AT = [1800, 900, 300, 0];

const poolOf = (m: Machine) => m.pool ?? '';
const inExam = (exam: ExamSession) => (m: Machine) => exam.pool === undefined || poolOf(m) === exam.pool;

const shortEndDate = (iso: string) =>
  new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });

/** Both views name one element `exam-clock`, so the Start button travels into the running countdown (and back on End). */
function withClockTransition(update: () => void) {
  if ('startViewTransition' in document) document.startViewTransition(() => flushSync(update));
  else update();
}

/** Starting another exam closes the one before it, so there is nothing left to save to. */
const isClosed = (err: unknown) => isAxiosError(err) && err.response?.status === 404;

export default function Exam() {
  const qc = useQueryClient();
  const username = useAuthStore((st) => st.username);
  const exam = useExamSession();
  const [result, setResult] = useState<FinishedExam | null>(null);
  const [endedId, setEndedId] = useState<number>(); // its row may still say "running" until the save lands
  const save = useMutation({
    mutationFn: ({ exam: e, tasks }: FinishedExam) =>
      proxmoxApi.saveExamProgress(e.attemptId!, { ...examProgress(e, tasks.length), marks: e.marks, end: true }),
    retry: (n, err) => n < 2 && !isClosed(err),
    onSettled: () => qc.invalidateQueries({ queryKey: ['exams'] }),
  });

  const start = (s: ExamSession) =>
    withClockTransition(() => {
      setResult(null);
      saveExam({ ...s, user: username ?? undefined });
    });
  const end = (r: FinishedExam) => {
    if (r.exam.attemptId) save.mutate(r);
    setEndedId(r.exam.attemptId);
    withClockTransition(() => {
      setResult(r);
      saveExam(null);
    });
  };

  if (exam) return <ExamRunning exam={exam} onEnd={end} />;
  if (result) {
    return (
      <ExamDebrief
        result={result}
        save={!result.exam.attemptId ? 'never' : save.isSuccess ? 'saved' : !save.isError ? 'saving' : isClosed(save.error) ? 'closed' : 'failed'}
        onRetry={() => save.mutate(result)}
        onAgain={() => setResult(null)}
      />
    );
  }
  return <ExamSetup onStart={start} endedId={endedId} />;
}

/* ── Setup ──────────────────────────────────────────────────────────────── */

function ExamSetup({ onStart, endedId }: { onStart: (s: ExamSession) => void; endedId: number | undefined }) {
  usePageTitle('Exam mode');
  const qc = useQueryClient();
  const [searchParams] = useSearchParams();
  const drillMode = searchParams.get('drill') === '1' || searchParams.get('drill') === 'true';
  const fleet = useMyFleet();
  const today = useMyToday();
  const [minutes, setMinutes] = useState(180);
  const [bootAll, setBootAll] = useState(true);
  const [rebuildFirst, setRebuildFirst] = useState(true);
  const [starting, setStarting] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [launchErr, setLaunchErr] = useState<string | null>(null);
  const [startErr, setStartErr] = useState<string | null>(null);
  const [drillSeeded, setDrillSeeded] = useState(false);

  const all = fleet.data?.machines ?? [];
  const studentLabs = fleet.data?.labs ?? [];
  // An admin sees every guest on the servers, not only labs. They choose the lab themselves, and guests outside any lab
  // are never offered, because starting an exam boots machines and sets their auto-stop.
  const isStudent = useIsAdmin().data === false;
  // Labs with machines first, then ones still to launch.
  const pools = [...new Set([...all.map(poolOf), ...studentLabs.map((l) => l.pool)])].filter((p) => isStudent || studentLabs.some((l) => l.pool === p));
  const [picked, setPicked] = useState<string | null>(null);
  const pool = picked !== null && pools.includes(picked) ? picked : isStudent || pools.length === 1 ? (pools[0] ?? '') : null;
  const labName = (p: string) => studentLabs.find((l) => l.pool === p)?.blueprint_name ?? (p || 'Machines outside a lab');
  const pick = (p: string) => {
    setPicked(p);
    setLaunchErr(null);
    setStartErr(null);
  };
  const list = pool === null ? [] : all.filter((m) => poolOf(m) === pool);
  const notes = useNotes();
  const papers = useMemo(() => {
    const raw = notesForPool(notes, pool ?? undefined).filter((n) => n.kind === 'paper');
    if (!drillMode) return raw;
    return [...raw].sort((a, b) => Number(Boolean(b.is_drill)) - Number(Boolean(a.is_drill)));
  }, [notes, pool, drillMode]);
  const [paperId, setPaperId] = useState<number | null>(null);
  const paper = papers.find((n) => n.id === paperId) ?? papers[0];

  const choosePaper = (id: number) => {
    setPaperId(id);
    const chosen = papers.find((n) => n.id === id);
    if (chosen?.is_drill) {
      setMinutes(chosen.drill_minutes ?? 15);
    }
  };

  useEffect(() => {
    if (drillSeeded || !papers.length) return;
    if (drillMode) {
      const firstDrill = papers.find((n) => n.is_drill);
      if (firstDrill) {
        setPaperId(firstDrill.id);
        setMinutes(firstDrill.drill_minutes ?? 15);
      } else {
        setMinutes(15);
      }
      setDrillSeeded(true);
    } else if (papers[0]?.is_drill && paperId === null) {
      setMinutes(papers[0].drill_minutes ?? 15);
      setDrillSeeded(true);
    }
  }, [drillMode, drillSeeded, papers, paperId]);
  const networks = useLabNetworks(list.length ? list : undefined);
  const net = pool ? networks.data?.[pool] : undefined;

  const selectedLab = studentLabs.find((l) => l.pool === pool);
  const runningCount = all.filter(isUp).length;
  const now = useNow(runningCount > 0 ? 1000 : 15_000);
  const myExams = useMyExams();
  // An attempt's deadline on this device's clock (the server's deadline is the one the grader follows).
  const deadlineOf = (a: { ends_at: string; server_now?: string }) => localDeadline(a.ends_at, a.server_now, myExams.dataUpdatedAt);
  const elsewhere = myExams.data?.find((a) => a.id !== endedId && !a.ended_at && deadlineOf(a) > now);
  const livePoints = computeLivePoints(fleet.data?.points, runningCount, fleet.dataUpdatedAt, now);
  const vmCountForExam = list.length || selectedLab?.planned_machines.length || 1;
  const neededPoints = Math.ceil((minutes / 15) * vmCountForExam);
  const outOfPoints = Boolean(livePoints?.exhausted);
  const labEnded = Boolean(selectedLab?.ends_at && Date.parse(selectedLab.ends_at) <= now);
  const labCapExhausted =
    selectedLab?.quota_seconds != null && (selectedLab.used_seconds ?? 0) >= selectedLab.quota_seconds;

  const launchAssigned = async () => {
    if (!selectedLab) return;
    setLaunching(true);
    setLaunchErr(null);
    try {
      await proxmoxApi.launchLab(selectedLab.id);
      await qc.invalidateQueries({ queryKey: ['machines'] });
    } catch (err) {
      setLaunchErr(explain(err));
    } finally {
      setLaunching(false);
    }
  };

  const begin = async () => {
    if (pool === null) return;
    setStarting(true);
    setStartErr(null);
    const gradable = Boolean(paper?.gradable);
    const shouldRebuild = Boolean(gradable && rebuildFirst && list.length > 0);
    try {
      // Machines first, then the record: the clock (the server's, which the grader follows) starts once they are ready.
      const failed: string[] = [];
      const each = async (ms: Machine[], run: (m: Machine) => Promise<unknown>) => {
        const out = await Promise.allSettled(ms.map(run));
        out.forEach((r, i) => r.status === 'rejected' && failed.push(`${ms[i].name}: ${explain(r.reason)}`));
      };
      // A machine rolled back to a snapshot with memory is already running; that is fine.
      const startUp = (m: Machine) =>
        proxmoxApi.power(m, 'start').catch((err) => {
          if (!/already running/i.test(explain(err))) throw err;
        });
      if (shouldRebuild) {
        await each(list, (m) => proxmoxApi.rebuild(m));
        if (!failed.length) await each(list, startUp);
      } else if (bootAll) {
        await each(list.filter((m) => m.status === 'stopped'), startUp);
      }
      qc.invalidateQueries({ queryKey: ['machines'] });
      if (failed.length) {
        setStartErr(
          `${shouldRebuild ? 'The machines couldn’t be rebuilt and started' : 'Some machines didn’t start'}, so the exam hasn’t started. ${failed.join(' · ')}. ${
            shouldRebuild ? 'Try again, or untick the rebuild option to use the machines as they are.' : 'Try again.'
          }`,
        );
        return;
      }

      // Keep the lab's auto-stop from firing mid-exam: push it past the end with 30 min to spare.
      const sched = await proxmoxApi.schedules(list.map((m) => m.vmid)).catch(() => null);
      if (sched?.enabled) {
        await Promise.allSettled(list.map((m) => proxmoxApi.setAutoStop(m, minutes + 30)));
        qc.invalidateQueries({ queryKey: ['schedules'] });
      }

      const started = await proxmoxApi
        .startExam({ pool, minutes, paper: paper?.title, noteId: paper?.id ?? null, rebuilt: shouldRebuild })
        .catch((err) => {
          if (isAxiosError(err) && err.response && err.response.status < 500) throw err; // the server said why
          // A graded paper is only checked from its record, so it can't run without one.
          if (gradable) throw new Error('The exam couldn’t be recorded on the server, so it couldn’t be graded. Check your connection and start again.');
          return undefined; // ungraded: runs anyway, with a banner offering to save it
        });
      onStart({
        endsAt: started ? localDeadline(started.endsAt, started.now, Date.now()) : Date.now() + minutes * 60_000,
        minutes,
        pool,
        paperId: paper?.id,
        attemptId: started?.id,
        params: started?.params ?? null,
      });
    } catch (err) {
      setStartErr(explain(err));
    } finally {
      setStarting(false);
    }
  };

  const labBusy =
    launching ||
    selectedLab?.status === 'provisioning' ||
    selectedLab?.status === 'waiting_for_node' ||
    selectedLab?.status === 'reclaiming';

  return (
    <div className="night min-h-screen bg-night text-night-ink">
      <Masthead />
      <main className="mx-auto max-w-2xl px-4 pb-14 pt-6 sm:px-6 sm:pt-10">
        <header>
          <h1 className="text-2xl font-semibold tracking-tight">Exam mode</h1>
          <p className="mt-1.5 max-w-prose text-sm leading-relaxed text-night-ink-2 sm:text-[0.9375rem]">
            Practice the way the real exam runs: a fixed countdown, one console at a time, and instant machine switching from
            one desk. The browser timer never shuts down your machines.
          </p>
        </header>

        {elsewhere && (
          <section className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-night-line bg-night-2 p-4 text-sm sm:px-5" aria-label="Exam in progress">
            <p className="min-w-0 flex-1 basis-64">
              <span className="font-medium">You have an exam running on another computer or browser.</span>{' '}
              <span className="text-night-ink-2">
                {formatDuration((deadlineOf(elsewhere) - now) / 1000)} left.
              </span>
            </p>
            <Button
              variant="night"
              onClick={() =>
                onStart({
                  endsAt: deadlineOf(elsewhere),
                  minutes: elsewhere.minutes,
                  pool: elsewhere.pool,
                  attemptId: elsewhere.id,
                  params: elsewhere.params ?? null,
                  paperId: notesForPool(notes, elsewhere.pool).find((n) => n.title === elsewhere.paper)?.id,
                  marks: elsewhere.marks ?? undefined,
                  resumed: { tasksTotal: elsewhere.tasks_total, tasksDone: elsewhere.tasks_done, tasksReview: elsewhere.tasks_review },
                })
              }
            >
              Continue here
            </Button>
          </section>
        )}

        {isStudent && (today.data?.readiness.objectives.length ?? 0) > 0 && (
          <section className="mt-6 rounded-lg border border-night-line bg-night-2 p-4 sm:p-5" aria-label="Exam readiness by objective">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <Target className="h-4 w-4 text-night-accent" aria-hidden /> Exam Readiness by Objective
              </h2>
              {today.data!.readiness.readinessPct !== null && (
                <span className="data inline-flex items-baseline gap-1.5">
                  <strong
                    className={cn(
                      'text-lg font-semibold',
                      today.data!.readiness.readinessPct >= 70 ? 'text-ok' : 'text-warn',
                    )}
                  >
                    {today.data!.readiness.readinessPct}%
                  </strong>
                  {today.data!.readiness.trendDelta !== null && today.data!.readiness.trendDelta !== 0 && (
                    <span
                      className={cn(
                        'text-xs font-medium',
                        today.data!.readiness.trendDelta > 0 ? 'text-ok' : 'text-warn',
                      )}
                    >
                      {today.data!.readiness.trendDelta > 0
                        ? `+${today.data!.readiness.trendDelta}%`
                        : `${today.data!.readiness.trendDelta}%`}
                    </span>
                  )}
                </span>
              )}
            </div>
            <ul className="mt-3 space-y-2 text-xs">
              {today.data!.readiness.objectives.map((o) => (
                <li key={o.objective} className="grid grid-cols-[7.5rem_1fr_auto] items-center gap-2.5 sm:grid-cols-[9.5rem_1fr_auto]">
                  <span className="data truncate font-medium text-night-ink" title={o.objective}>
                    {o.objective}
                  </span>
                  <Meter value={o.masteryPct / 100} tone={o.masteryPct >= 70 ? 'ok' : 'warn'} />
                  <span className="data w-20 text-right text-night-ink-2">
                    {o.masteryPct}% ({o.passed}/{o.total})
                  </span>
                </li>
              ))}
            </ul>
            {today.data!.readiness.weakObjectives.length > 0 && (
              <div className="mt-3.5 border-t border-night-line pt-3 text-xs">
                <p className="font-medium text-warn">
                  Focus areas (&lt; 70%):{' '}
                  <span className="data font-normal text-night-ink">
                    {today.data!.readiness.weakObjectives.map((w) => w.objective).join(', ')}
                  </span>
                </p>
                {papers.some((p) =>
                  today.data!.readiness.weakObjectives.some(
                    (w) => p.objective_tag === w.objective || w.notes.some((wn) => wn.id === p.id),
                  ),
                ) && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {papers
                      .filter((p) =>
                        today.data!.readiness.weakObjectives.some(
                          (w) => p.objective_tag === w.objective || w.notes.some((wn) => wn.id === p.id),
                        ),
                      )
                      .map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => choosePaper(p.id)}
                          className={cn(
                            'inline-flex items-center gap-1 rounded-control border px-2 py-1 text-xs font-medium transition-colors',
                            paper?.id === p.id
                              ? 'border-night-accent bg-night-3 text-night-ink'
                              : 'border-night-line bg-night text-night-ink-2 hover:bg-night-3 hover:text-night-ink',
                          )}
                        >
                          <Zap className="h-3 w-3 text-night-accent" aria-hidden />
                          {p.title}
                          {p.is_drill && ` · ${p.drill_minutes ?? 15}m`}
                        </button>
                      ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* 1. Session configuration: time limit, lab and question paper */}
        <section className="mt-6 rounded-lg border border-night-line bg-night-2 p-4 sm:p-5" aria-label="Exam configuration">
          <div>
            <h2 id="dur" className="text-sm font-semibold">
              Time limit
            </h2>
            <div className="mt-2.5">
              <SegmentedControl
                tone="night"
                mono
                fullWidth
                ariaLabelledBy="dur"
                value={minutes}
                onChange={(v) => setMinutes(v)}
                options={PRESETS.map((p) => ({ value: p, label: hm(p), ariaLabel: `${hm(p)} hours (${p} minutes)` }))}
              />
            </div>
            <div className="mt-3 flex items-center gap-2.5 text-sm text-night-ink-2">
              <label htmlFor="custom-exam-min">Custom duration</label>
              <input
                id="custom-exam-min"
                type="number"
                inputMode="numeric"
                min={10}
                max={600}
                step={5}
                value={minutes}
                onChange={(e) => setMinutes(Math.min(600, Math.max(10, Number(e.target.value) || 0)))}
                className="data h-9 w-20 rounded-md border border-night-line bg-night px-2.5 text-center text-night-ink focus:border-night-accent focus:outline-none"
              />
              <span>minutes</span>
            </div>
          </div>

          {pools.length > 1 && (
            <div className="mt-4 border-t border-night-line pt-4">
              <h2 id="lab" className="text-sm font-semibold">
                Lab
              </h2>
              {pools.length > 4 ? (
                <select
                  aria-labelledby="lab"
                  value={pool ?? ''}
                  onChange={(e) => pick(e.target.value)}
                  className="mt-2.5 h-10 w-full rounded-md border border-night-line bg-night px-3 text-sm text-night-ink focus:border-night-accent focus:outline-none"
                >
                  {pool === null && <option value="">Choose a lab</option>}
                  {pools.map((p) => (
                    <option key={p} value={p}>
                      {labName(p) === p || !p ? labName(p) : `${labName(p)} (${p})`}
                    </option>
                  ))}
                </select>
              ) : (
              <div className="mt-2.5 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-labelledby="lab">
                {pools.map((p) => (
                  <button
                    key={p}
                    type="button"
                    role="radio"
                    aria-checked={pool === p}
                    className={cn(
                      'rounded-md border px-3.5 py-2.5 text-left text-sm transition-colors',
                      pool === p ? 'border-night-accent bg-night-3' : 'border-night-line bg-night hover:bg-night-3/60',
                    )}
                    onClick={() => pick(p)}
                  >
                    <span className="block font-medium [overflow-wrap:anywhere]">{labName(p)}</span>
                    <span className="mt-0.5 block text-xs text-night-ink-2">{all.some((m) => poolOf(m) === p) ? 'Ready' : 'Not launched yet'}</span>
                  </button>
                ))}
              </div>
              )}
            </div>
          )}

          {paper && (
            <div className="mt-4 border-t border-night-line pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="paper" className="text-sm font-semibold">
                  Question paper
                </h2>
                <div className="flex flex-wrap items-center gap-1.5">
                  {paper.is_drill && (
                    <span className="inline-flex items-center gap-1 rounded-control border border-night-accent bg-night-3 px-2 py-0.5 text-xs font-medium text-night-ink">
                      <Zap className="h-3 w-3 text-night-accent" aria-hidden />
                      Mini-drill · {paper.drill_minutes ?? 15}m
                    </span>
                  )}
                  {paper.objective_tag && (
                    <span className="data rounded-control border border-night-line bg-night px-2 py-0.5 text-xs text-night-ink-2">
                      {paper.objective_tag}
                    </span>
                  )}
                </div>
              </div>

              {papers.some((n) => n.is_drill) && (
                <div className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Quick mini-drills">
                  {papers
                    .filter((n) => n.is_drill)
                    .map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => choosePaper(n.id)}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-control border px-2.5 py-1 text-xs font-medium transition-colors',
                          paper.id === n.id
                            ? 'border-night-accent bg-night-3 text-night-ink'
                            : 'border-night-line bg-night text-night-ink-2 hover:bg-night-3 hover:text-night-ink',
                        )}
                      >
                        <Zap className="h-3 w-3 text-night-accent" aria-hidden />
                        <span>{n.title}</span>
                        <span className="data text-night-ink-2">· Mini-drill · {n.drill_minutes ?? 15}m</span>
                      </button>
                    ))}
                </div>
              )}

              {papers.length > 1 ? (
                <select
                  aria-labelledby="paper"
                  value={paper.id}
                  onChange={(e) => choosePaper(Number(e.target.value))}
                  className="mt-2.5 h-10 w-full rounded-md border border-night-line bg-night px-3 text-sm text-night-ink focus:border-night-accent focus:outline-none"
                >
                  {papers.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.title}
                      {n.is_drill ? ` (Mini-drill · ${n.drill_minutes ?? 15}m)` : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="mt-1.5 text-sm">{paper.title}</p>
              )}
              <p className="mt-1.5 text-sm text-night-ink-2">
                {paper.gradable
                  ? 'Auto-graded paper: when you finish, your lab machines reboot and check your work.'
                  : 'It opens beside the console. Mark each task done, or flag it to come back to.'}
              </p>
            </div>
          )}
        </section>

        {/* 2. Target machines, readiness / on-demand launch, and boot preference */}
        <section className="mt-4 overflow-hidden rounded-lg border border-night-line bg-night-2" aria-label="Machines">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-night-line px-4 py-3 sm:px-5">
            <h2 className="text-sm font-semibold">Machines</h2>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {selectedLab && (
                <span className="data text-night-ink-2">
                  {selectedLab.pool}
                  {list.length > 0 && ` · ${list.filter((m) => m.status === 'running').length}/${list.length} running`}
                </span>
              )}
              {selectedLab?.ends_at && (
                <span
                  className={cn(
                    'inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium',
                    labEnded ? 'bg-night-danger-soft text-night-danger-ink' : 'bg-night-3 text-night-ink-2',
                  )}
                >
                  <CalendarClock className="h-3 w-3" aria-hidden />
                  {labEnded ? `Ended ${shortEndDate(selectedLab.ends_at)}` : `Ends ${shortEndDate(selectedLab.ends_at)}`}
                </span>
              )}
            </div>
          </div>

          {fleet.isLoading ? (
            <div className="flex items-center gap-2 px-4 py-6 text-sm text-night-ink-2 sm:px-5">
              <Loader2 className="h-4 w-4 animate-spin text-night-accent" aria-hidden /> Loading your lab machines…
            </div>
          ) : fleet.isLoadingError ? (
            <div className="space-y-3 px-4 py-5 text-sm sm:px-5">
              <div role="alert" className="flex items-start gap-2 text-night-danger-ink">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <span>{explain(fleet.error)}</span>
              </div>
              <Button size="sm" variant="night" onClick={() => fleet.refetch()}>
                Try again
              </Button>
            </div>
          ) : list.length === 0 && selectedLab ? (
            <div className="space-y-3.5 p-4 text-sm sm:p-5">
              <div>
                <p className="text-base font-semibold text-night-ink">{selectedLab.blueprint_name}</p>
                <p className="data mt-0.5 text-xs text-night-ink-2">
                  {selectedLab.network.cidr} · {selectedLab.network.domain}
                </p>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {selectedLab.planned_machines.map((pm) => (
                  <span
                    key={pm.name}
                    className="data rounded border border-night-line bg-night px-2 py-0.5 text-xs text-night-ink-2"
                  >
                    <span className="font-medium text-night-ink">{pm.name}</span>
                    {pm.ip ? ` · ${pm.ip}` : ' · unconfigured'}
                  </span>
                ))}
              </div>

              {labEnded ? (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-md border border-night-danger/45 bg-night-danger-soft px-3 py-2.5 text-sm text-night-danger-ink"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  <span>
                    This lab assignment ended on <strong>{shortEndDate(selectedLab.ends_at!)}</strong>. Ask your instructor to
                    extend or clear its end date before launching machines.
                  </span>
                </div>
              ) : (
                <>
                  {(selectedLab.status === 'waiting_for_node' || selectedLab.status === 'provisioning' || launching) ? (
                    <ProvisioningSteps
                      tone="night"
                      status={selectedLab.status === 'waiting_for_node' ? 'waiting_for_node' : 'provisioning'}
                      machineCount={selectedLab.planned_machines.length}
                      nodeName={selectedLab.node_name}
                    />
                  ) : (
                    <p className="text-night-ink-2">
                      This on-demand lab ({selectedLab.planned_machines.length} machines) isn’t running on a server yet. Launch it first, then start your exam.
                    </p>
                  )}

                  {(launchErr || (selectedLab.status === 'failed' && selectedLab.launch_error)) && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-md border border-night-danger/45 bg-night-danger-soft px-3 py-2.5 text-sm text-night-danger-ink"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                      <span>{launchErr ?? selectedLab.launch_error}</span>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <Button
                      variant="primary"
                      className="w-full sm:w-auto"
                      disabled={labBusy || outOfPoints || labCapExhausted}
                      title={
                        outOfPoints
                          ? '0 points remaining — ask your instructor to add points'
                          : labCapExhausted
                            ? 'This lab has reached its allocated point limit'
                            : undefined
                      }
                      onClick={launchAssigned}
                    >
                      {labBusy ? <Loader2 className="animate-spin" /> : <Play />}
                      {selectedLab.status === 'waiting_for_node'
                        ? 'Starting server…'
                        : selectedLab.status === 'provisioning' || launching
                          ? 'Launching…'
                          : selectedLab.status === 'failed'
                            ? 'Retry launch'
                            : 'Launch lab machines'}
                    </Button>
                    {(outOfPoints || labCapExhausted) && (
                      <p className="text-xs text-warn">
                        {outOfPoints
                          ? '0 points remaining — ask your instructor to add points.'
                          : 'This lab has used all the points set aside for it.'}
                      </p>
                    )}
                  </div>
                </>
              )}
            </div>
          ) : list.length === 0 ? (
            <div className="flex items-start gap-3 px-4 py-6 text-sm text-night-ink-2 sm:px-5">
              <Server className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
              <p>
                {pool === null
                  ? pools.length
                    ? 'Choose a lab above to see its machines.'
                    : 'There are no labs with machines yet.'
                  : 'You don’t have any lab machines yet. Ask your instructor to give you a lab.'}
              </p>
            </div>
          ) : (
            <>
              {labEnded && (
                <div
                  role="alert"
                  className="mx-4 mt-4 flex items-start gap-2 rounded-md border border-night-danger/45 bg-night-danger-soft px-3 py-2.5 text-sm text-night-danger-ink sm:mx-5"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  <span>
                    This lab assignment ended on <strong>{shortEndDate(selectedLab!.ends_at!)}</strong>. Running machines may be
                    shut down automatically until your instructor extends the end date.
                  </span>
                </div>
              )}
              <ul className="divide-y divide-night-line">
                {list.map((m) => {
                  const ip = net?.machines[m.name] ?? null;
                  const prefix = net?.cidr.split('/')[1] ?? null;
                  return (
                    <li key={m.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm sm:px-5">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="truncate font-medium text-night-ink">{m.name}</span>
                        {ip && (
                          <span className="data text-xs text-night-ink-2">
                            {ip}
                            {prefix ? `/${prefix}` : ''}
                          </span>
                        )}
                      </div>
                      <MachineStatus m={m} pending={null} className="shrink-0 text-night-ink-2" />
                    </li>
                  );
                })}
              </ul>
              {paper?.gradable && (
                <label className="flex cursor-pointer items-center gap-2.5 border-t border-night-line bg-night/40 px-4 py-3 text-sm text-night-ink-2 transition-colors hover:text-night-ink sm:px-5">
                  <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 accent-night-accent"
                    checked={rebuildFirst}
                    onChange={(e) => setRebuildFirst(e.target.checked)}
                  />
                  <span>Rebuild the machines to a clean snapshot before starting (recommended for graded exams)</span>
                </label>
              )}
              <label className="flex cursor-pointer items-center gap-2.5 border-t border-night-line bg-night/40 px-4 py-3 text-sm text-night-ink-2 transition-colors hover:text-night-ink sm:px-5">
                <input
                  type="checkbox"
                  className="h-4 w-4 shrink-0 accent-night-accent"
                  checked={bootAll}
                  onChange={(e) => setBootAll(e.target.checked)}
                />
                <span>Start any stopped machines when the exam begins</span>
              </label>
            </>
          )}
        </section>

        {/* 3. Points runtime estimate */}
        {livePoints && (
          <div
            className={cn(
              'mt-4 flex items-start gap-2.5 rounded-lg border px-4 py-3 text-sm sm:px-5',
              outOfPoints
                ? 'border-night-danger bg-night-danger-soft text-night-danger-ink'
                : livePoints.points < neededPoints
                  ? 'border-night-line bg-night-2 text-warn'
                  : 'border-night-line bg-night-2 text-night-ink-2',
            )}
          >
            <Coins className="mt-0.5 h-4 w-4 shrink-0 text-night-accent" aria-hidden />
            <div>
              <span className="font-medium text-night-ink">{formatPoints(livePoints.points)} pts available</span>
              {' · '}
              {outOfPoints
                ? 'You have 0 points remaining. Ask your instructor to add points before starting an exam.'
                : livePoints.points < neededPoints
                  ? `Running ${vmCountForExam} ${vmCountForExam === 1 ? 'machine' : 'machines'} for ${hm(minutes)} uses ~${formatPoints(neededPoints)} pts — machines will shut down early if points run out.`
                  : `${vmCountForExam} ${vmCountForExam === 1 ? 'machine' : 'machines'} for ${hm(minutes)} uses ~${formatPoints(neededPoints)} pts (1 pt = 15 min/VM).`}
            </div>
          </div>
        )}

        {startErr && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-md border border-night-danger/45 bg-night-danger-soft px-3.5 py-2.5 text-sm text-night-danger-ink"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>{startErr}</span>
          </div>
        )}

        {/* 4. Primary action bar: thumb-friendly full-width stack on mobile, inline row on desktop */}
        <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-4">
          <Button
            variant="primary"
            size="lg"
            className="w-full [view-transition-name:exam-clock] sm:w-auto"
            disabled={starting || list.length === 0 || outOfPoints || labCapExhausted}
            onClick={begin}
          >
            {starting ? <Loader2 className="animate-spin" /> : <Timer />}
            {starting ? 'Getting machines ready…' : `Start ${hm(minutes)} exam`}
          </Button>
          <Button variant="night-ghost" size="md" className="w-full sm:w-auto" asChild>
            <Link to="/dashboard">
              <ArrowLeft aria-hidden />
              Back to the lab
            </Link>
          </Button>
        </div>
        <PastExams />
      </main>
    </div>
  );
}

/* ── Running ────────────────────────────────────────────────────────────── */

function ExamRunning({ exam, onEnd }: { exam: ExamSession; onEnd: (r: FinishedExam) => void }) {
  const fleet = useMyFleet();
  const all = fleet.data?.machines ?? [];
  const list = all.filter(inExam(exam));
  const networks = useLabNetworks(list.length ? list : undefined);
  const now = useNow(1000);
  const runningCount = all.filter(isUp).length;
  const livePoints = computeLivePoints(fleet.data?.points, runningCount, fleet.dataUpdatedAt, now);
  const left = Math.max(0, Math.round((exam.endsAt - now) / 1000));
  const [activeId, setActiveId] = useState<string | null>(null);
  const [visited, setVisited] = useState<string[]>([]);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [full, setFull] = useState(false);
  const allNotes = useNotes();
  const notes = allNotes.filter((n) => (exam.pool === undefined ? list.some((m) => n.pools.includes(poolOf(m))) : n.pools.includes(exam.pool)));
  const papers = notes.filter((n) => n.kind === 'paper');
  const paper = papers.find((n) => n.id === exam.paperId) ?? papers[0];

  // The server's deadline is the one that counts: follow it if this device's clock drifts or the session was restored.
  const myExams = useMyExams();
  const saved = exam.attemptId ? myExams.data?.find((a) => a.id === exam.attemptId) : undefined;
  const attemptParams = saved?.params ?? exam.params ?? null;
  const rawBody = useNoteBody(paper, exam.attemptId).data;
  const body = useMemo(
    () => (rawBody !== undefined ? applyAttemptParams(rawBody, attemptParams) : undefined),
    [rawBody, attemptParams],
  );
  const tasks = useMemo(() => (body ? parseTasks(body) : []), [body]);
  const { done } = countMarks(exam.marks, tasks.length);
  const finish = useCallback(() => onEnd({ exam, endedAt: Date.now(), tasks }), [onEnd, exam, tasks]);
  const gradable = Boolean(paper?.gradable);

  const serverEndsAt = saved ? localDeadline(saved.ends_at, saved.server_now, myExams.dataUpdatedAt) : undefined;
  useEffect(() => {
    if (serverEndsAt !== undefined && Math.abs(serverEndsAt - exam.endsAt) > 2000) saveExam({ ...exam, endsAt: serverEndsAt });
  }, [serverEndsAt, exam]);
  // At the deadline the grader restarts the machines; power buttons stay off until it has finished. Like the server
  // (GRADING_LOCK_MAX_MINUTES), a grading still unfinished an hour after the attempt ended no longer locks anything.
  const grading =
    Boolean(exam.pool) &&
    Boolean(
      myExams.data?.some(
        (a) =>
          a.pool === exam.pool &&
          (a.grade_state === 'queued' || a.grade_state === 'running') &&
          now - Date.parse(a.ended_at ?? a.ends_at) <= 60 * 60_000,
      ),
    );

  // An ungraded exam may run without a record (server unreachable at the start); offer to save it.
  const [recording, setRecording] = useState(false);
  const [recordErr, setRecordErr] = useState<string | null>(null);
  const record = async () => {
    setRecording(true);
    setRecordErr(null);
    try {
      const s = await proxmoxApi.startExam({
        pool: exam.pool ?? '',
        minutes: Math.min(600, Math.max(10, Math.ceil(left / 60))),
        paper: paper?.title,
        noteId: gradable ? null : (paper?.id ?? null), // recorded this late, it can't be graded fairly
      });
      saveExam({ ...exam, attemptId: s.id });
    } catch (err) {
      setRecordErr(explain(err));
    } finally {
      setRecording(false);
    }
  };

  useEffect(() => {
    if (tasks.length && exam.tasksTotal !== tasks.length) saveExam({ ...exam, tasksTotal: tasks.length });
  }, [exam, tasks.length]);

  // Keep the saved attempt close to the marks. A failed save is made good by the next one, or at the end.
  const { attemptId } = exam;
  const { tasksTotal, tasksDone, tasksReview } = examProgress(exam, tasks.length);
  const marksJson = exam.marks ? JSON.stringify(exam.marks) : undefined; // stored on the attempt; localStorage is the offline copy
  useEffect(() => {
    if (!attemptId || !tasksTotal) return;
    const id = setTimeout(() => {
      const marks = marksJson ? (JSON.parse(marksJson) as Record<string, 'done' | 'review'>) : undefined;
      proxmoxApi.saveExamProgress(attemptId, { tasksTotal, tasksDone, tasksReview, marks }).catch(() => {});
    }, 1500);
    return () => clearTimeout(id);
  }, [attemptId, tasksTotal, tasksDone, tasksReview, marksJson]);

  usePageTitle(left === 0 ? 'Time’s up' : `${left > 300 ? hm(Math.ceil(left / 60)) : formatClock(left)} left`);
  const lastLeft = useRef(left);
  useEffect(() => {
    const crossed = WARN_AT.filter((s) => lastLeft.current > s && left <= s).pop(); // a laptop waking up crosses several
    lastLeft.current = left;
    if (crossed === undefined) return;
    if (crossed === 0 && gradable) {
      pushToast({ title: 'Time’s up', detail: 'Your machines are restarting so your work can be checked.', tone: 'danger', durationMs: 10_000 });
      finish(); // the debrief shows the checks as they run
    } else if (crossed === 0) pushToast({ title: 'Time’s up', detail: 'Your machines keep running.', tone: 'danger', durationMs: 10_000 });
    else pushToast({ title: `${Math.ceil(left / 60)} minutes left`, tone: 'warn', durationMs: 6000 });
  }, [left, gradable, finish]);

  // Until the student chooses: a question paper starts open where it fits beside the console.
  const [notesChoice, setNotesChoice] = useState<boolean | null>(null);
  const notesOpen = notesChoice ?? (paper !== undefined && window.matchMedia('(min-width: 1024px)').matches);
  const marks = exam.marks;
  const paperNo = paper?.id;
  const tracker = useMemo(
    () =>
      paperNo === undefined
        ? undefined
        : { noteId: paperNo, tasks, marks, attemptId: exam.attemptId, params: attemptParams },
    [paperNo, tasks, marks, exam.attemptId, attemptParams],
  );
  const tabsRef = useRef<HTMLDivElement>(null);
  const vvh = useVisualViewportHeight();

  const active = list.find((m) => m.id === activeId) ?? list[0];
  useEffect(() => {
    if (active && !visited.includes(active.id)) setVisited((v) => [...v, active.id]);
    if (active) {
      tabsRef.current
        ?.querySelector<HTMLElement>(`[data-id="${active.id}"]`)
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [active, visited]);

  // Listen for machine switch events from CommandPalette (⌘K) and Alt+1..Alt+9 shortcuts
  useEffect(() => {
    const onSelectEvent = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (id && list.some((m) => m.id === id)) setActiveId(id);
    };
    const onAltDigit = (e: globalThis.KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const n = Number(e.key);
      if (n >= 1 && n <= 9 && list[n - 1]) {
        e.preventDefault();
        setActiveId(list[n - 1].id);
      }
    };
    window.addEventListener(EXAM_SELECT_MACHINE_EVENT, onSelectEvent);
    window.addEventListener('keydown', onAltDigit);
    return () => {
      window.removeEventListener(EXAM_SELECT_MACHINE_EVENT, onSelectEvent);
      window.removeEventListener('keydown', onAltDigit);
    };
  }, [list]);

  useEffect(() => {
    const h = () => setFull(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', h);
    return () => document.removeEventListener('fullscreenchange', h);
  }, []);

  const tone = left === 0 ? 'over' : left <= 300 ? 'danger' : left <= 1800 ? 'warn' : 'calm';

  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const i = list.findIndex((m) => m.id === active?.id);
    const next = list[(i + (e.key === 'ArrowRight' ? 1 : list.length - 1)) % list.length];
    setActiveId(next.id);
    tabsRef.current?.querySelector<HTMLButtonElement>(`[data-id="${next.id}"]`)?.focus();
  };

  const toggleFull = () =>
    document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();

  return (
    <div
      className="night flex h-dvh flex-col overflow-hidden bg-night text-night-ink"
      style={vvh ? { height: `${vvh}px` } : undefined}
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-night-line px-2.5 sm:gap-3 sm:px-4">
        <span className="flex shrink-0 items-center gap-2 font-display text-sm font-bold">
          <BrandMark />
          <span className="hidden md:inline">{APP_NAME}</span>
        </span>

        <div
          ref={tabsRef}
          role="tablist"
          aria-label="Machines"
          className="tab-rail night-rail scroll-fade-x flex min-w-0 flex-1 overflow-x-auto [--tab-inset:0.5rem] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          onKeyDown={onTabKey}
        >
          {list.map((m) => {
            const selected = m.id === active?.id;
            const s = statusOf(m, null);
            return (
              <button
                key={m.id}
                type="button"
                data-id={m.id}
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveId(m.id)}
                className={cn(
                  'relative flex h-12 shrink-0 items-center gap-2 whitespace-nowrap px-2.5 text-sm transition-colors motion-safe:active:scale-[0.98] sm:px-3',
                  selected ? 'font-medium text-night-ink' : 'text-night-ink-2 hover:text-night-ink',
                )}
              >
                <StatusDot className={s.dot} />
                {m.name}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={openCommandPalette}
          aria-label="Switch machine or run quick action (Command+K)"
          title="Quick switch & copy IPs (⌘K / Alt+1–9)"
          className="hidden h-8 shrink-0 items-center gap-1.5 rounded-control border border-night-line bg-night-2 px-2 text-xs text-night-ink-2 transition-colors hover:bg-night-3 hover:text-night-ink md:inline-flex"
        >
          <Search className="h-3.5 w-3.5" aria-hidden />
          <span className="kbd" aria-hidden>
            ⌘K
          </span>
        </button>

        {notes.length > 0 && <NotesToggle open={notesOpen} progress={tasks.length ? `${done}/${tasks.length}` : undefined} onToggle={() => setNotesChoice(!notesOpen)} />}

        {livePoints && (
          <span
            className={cn(
              'data hidden shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-1 text-xs font-medium sm:inline-flex',
              livePoints.exhausted
                ? 'border-night-danger bg-night-danger-soft text-night-danger-ink'
                : livePoints.low
                  ? 'border-night-line bg-night-2 text-warn'
                  : 'border-night-line bg-night-2 text-night-ink-2',
            )}
            title="Remaining student points (1 pt = 15 min per running VM)"
          >
            <Coins className="h-3.5 w-3.5 text-night-accent" aria-hidden />
            <RollingDigits value={formatPoints(livePoints.points)} numericKey={livePoints.points} /> pts
          </span>
        )}

        <div
          className={cn(
            'data flex shrink-0 items-center whitespace-nowrap rounded-md px-2 py-1 text-base [view-transition-name:exam-clock] font-medium transition-colors sm:px-2.5 sm:text-lg',
            tone === 'warn' && 'text-warn',
            tone === 'danger' && 'bg-night-danger-soft text-night-danger-ink',
            tone === 'over' && 'bg-danger-fill text-on-danger',
          )}
          role="timer"
          aria-label={left === 0 ? 'Time is up' : `${formatClock(left)} left`}
        >
          {left === 0 ? 'Time’s up' : <RollingDigits value={formatClock(left)} numericKey={left} />}
        </div>
        <div className="hidden sm:block">
          <ThemeMenu tone="night" />
        </div>
        <Button size="sm" variant="night" className="shrink-0 gap-1" onClick={() => (left === 0 ? finish() : setConfirmEnd(true))}>
          End <span className="hidden sm:inline">exam</span>
        </Button>
      </header>

      {!attemptId && (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-night-line bg-night-danger-soft px-4 py-2 text-sm text-night-danger-ink"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">
            This attempt isn’t saved: the server couldn’t be reached when it started, so it won’t be in your past exams.
            {recordErr && ` ${recordErr}`}
          </span>
          <Button size="sm" variant="night" disabled={recording} onClick={record}>
            {recording && <Loader2 className="animate-spin" />} Retry
          </Button>
        </div>
      )}
      {grading && (
        <p role="status" className="shrink-0 border-b border-night-line bg-night-2 px-4 py-2 text-sm text-night-ink-2">
          Your machines are restarting so your work can be checked. Power buttons are off until the checks finish.
        </p>
      )}
      <div className="relative flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1">
          {fleet.isLoading && (
            <div className="flex h-full items-center justify-center text-night-ink-2">
              <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading machines…
            </div>
          )}
          {fleet.isLoadingError && (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-night-ink-2">
              {explain(fleet.error)}
              <Button variant="night" onClick={() => fleet.refetch()}>
                Try again
              </Button>
            </div>
          )}
          {list
            .filter((m) => visited.includes(m.id))
            .map((m) => {
              const net = m.pool ? networks.data?.[m.pool] : undefined;
              const prefix = net?.cidr.split('/')[1] ?? null;
              return (
                <MachinePane
                  key={m.id}
                  m={m}
                  ip={net?.machines[m.name] ?? null}
                  prefix={prefix}
                  domain={net?.domain ?? null}
                  hidden={m.id !== active?.id}
                  full={full}
                  onFullscreen={toggleFull}
                  pointsExhausted={Boolean(livePoints?.exhausted)}
                  notesOpen={notesOpen}
                  locked={grading}
                />
              );
            })}
        </div>
        <DockedNotes notes={notes} open={notesOpen} tracker={tracker} onClose={() => setNotesChoice(false)} />
      </div>

      <ConfirmDialog
        tone="night"
        open={confirmEnd}
        onOpenChange={setConfirmEnd}
        title="End the exam now?"
        body={`${formatClock(left)} is still on the clock${
          tasks.length && done < tasks.length ? `, and ${tasks.length - done} of ${tasks.length} tasks aren’t marked done` : ''
        }. ${gradable ? 'When you end it, your machines restart and your work is checked.' : 'Your machines keep running either way.'}`}
        confirmLabel="End exam"
        onConfirm={finish}
      />
    </div>
  );
}

/** One machine's toolbar and console. Stays mounted when hidden so the console keeps its connection. */
function MachinePane({
  m,
  ip,
  prefix,
  domain,
  hidden,
  full,
  onFullscreen,
  pointsExhausted,
  notesOpen,
  locked,
}: {
  m: Machine;
  ip: string | null;
  prefix: string | null;
  domain: string | null;
  hidden: boolean;
  full: boolean;
  onFullscreen: () => void;
  pointsExhausted: boolean;
  notesOpen: boolean;
  /** The grader is restarting and checking this lab: a power change now would score the student 0. */
  locked: boolean;
}) {
  const act = useMachineAction(m);
  const up = m.status === 'running' || m.status === 'paused';
  const [reconnects, setReconnects] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const zoom = useConsoleZoom();

  return (
    <section hidden={hidden} className="absolute inset-0 flex flex-col" role="tabpanel" aria-label={m.name}>
      <div className="flex shrink-0 flex-col gap-2 border-b border-night-line bg-night-2 px-3 py-1.5 sm:px-4 sm:py-2">
        <div className="flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-medium leading-tight">{m.name}</span>
              <MachineStatus m={m} pending={act.pending} className="shrink-0 text-xs text-night-ink-2 sm:hidden" />
            </div>
            {ip && <CopyBadge tone="night" value={ip} display={`${ip}${prefix ? `/${prefix}` : ''}`} className="w-fit max-w-full" />}
            {domain && <span className="data hidden min-w-0 truncate text-xs text-night-ink-2 xl:inline">{m.name}.{domain}</span>}
            <MachineStatus m={m} pending={act.pending} className="hidden shrink-0 text-sm text-night-ink-2 sm:inline-flex" />
          </div>
          <div className="flex shrink-0 items-center gap-0.5 sm:gap-1 [@media(pointer:coarse)]:[&_button]:h-9 [@media(pointer:coarse)]:[&_button]:min-w-9">
            {locked ? (
              <span className="px-1 text-xs text-night-ink-2" title="Power buttons are off while your work is being checked">
                Being checked
              </span>
            ) : (
              <MachineActions
                m={m}
                act={act}
                tone="night"
                compact={notesOpen || 'sm'}
                startDisabled={pointsExhausted}
                startDisabledReason="0 points remaining — ask your instructor to add points"
              />
            )}
            <span className="mx-1 hidden h-5 w-px bg-night-line sm:inline-block" aria-hidden />
            <ConsoleZoomControls controller={zoom} disabled={!up} className="hidden sm:flex" />
            <span className="mx-1 h-5 w-px bg-night-line" aria-hidden />
            <Button
              size="icon"
              variant="night-ghost"
              disabled={!up}
              onClick={() => setReconnects((n) => n + 1)}
              aria-label="Reconnect console"
              title="Reconnect console"
            >
              <RefreshCw />
            </Button>
            <Button
              size="icon"
              variant="night-ghost"
              onClick={() => openConsoleWindow(m)}
              aria-label="Open console in a new window"
              title="Open in a new window"
            >
              <ExternalLink />
            </Button>
            <Button
              size="icon"
              variant="night-ghost"
              className="hidden sm:inline-flex"
              onClick={onFullscreen}
              aria-label={full ? 'Exit full screen' : 'Full screen'}
              title={full ? 'Exit full screen' : 'Full screen'}
            >
              {full ? <Minimize2 /> : <Maximize2 />}
            </Button>
          </div>
        </div>
        {act.error && <ActionError act={act} tone="night" />}
      </div>

      <div className="relative min-h-0 flex-1 bg-black">
        {up ? (
          <ConsoleViewport
            m={m}
            src={proxmoxApi.consoleUrl(m)}
            frameKey={`${m.status}-${reconnects}`}
            frameRef={frame}
            controller={zoom}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
            <p className="text-night-ink-2">
              <span className="font-medium text-night-ink">{m.name}</span> is {act.pending ? 'starting' : 'powered off'}.
              {pointsExhausted && (
                <span className="mt-1 block text-sm text-night-danger">
                  0 points remaining — ask your instructor to add points.
                </span>
              )}
            </p>
            <Button variant="night" disabled={act.pending !== null || pointsExhausted || locked} onClick={() => act.run('start')}>
              {act.pending ? <Loader2 className="animate-spin" /> : <Play />}
              {act.pending ? 'Starting…' : `Start ${m.name}`}
            </Button>
          </div>
        )}
      </div>

      {up && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-night-line bg-night px-3 pb-[max(0.375rem,env(safe-area-inset-bottom))] pt-1.5 sm:hidden">
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="night"
              onClick={() => toggleConsoleKeyboard(frame.current)}
              aria-label="Toggle on-screen keyboard"
              title="Toggle on-screen keyboard"
              className="h-9 gap-1.5 px-2.5"
            >
              <Keyboard className="h-4 w-4" />
              <span className={zoom.isZoomed ? 'max-[380px]:sr-only' : undefined}>Keyboard</span>
            </Button>
            {zoom.isZoomed && (
              <Button
                size="sm"
                variant={zoom.panMode ? 'night-active' : 'night'}
                onClick={zoom.togglePanMode}
                aria-pressed={zoom.panMode}
                className="h-9 gap-1.5 px-2.5"
              >
                {zoom.panMode ? <Hand className="h-4 w-4" /> : <MousePointer className="h-4 w-4" />}
                <span>{zoom.panMode ? 'Pan' : 'Cursor'}</span>
              </Button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <ConsoleZoomControls controller={zoom} showPan={false} />
            <Button
              size="icon"
              variant="night"
              className="h-9 w-9"
              onClick={onFullscreen}
              aria-label={full ? 'Exit full screen' : 'Full screen'}
              title={full ? 'Exit full screen' : 'Full screen'}
            >
              {full ? <Minimize2 /> : <Maximize2 />}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
