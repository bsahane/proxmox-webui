import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Coins, ExternalLink, Loader2, Maximize2, Minimize2, Play, RefreshCw, SquareTerminal, Timer } from 'lucide-react';
import { Masthead } from '@/components/masthead';
import { ActionError, ConfirmDialog, MachineActions, MachineStatus, StatusDot } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { computeLivePoints, formatClock, formatPoints, openConsoleWindow, statusOf, useMachineAction, useMyFleet, useNow } from '@/lib/lab';
import { APP_NAME, cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { Machine } from '@/types/proxmox';

const EXAM_KEY = 'exam_session';
const PRESETS = [120, 150, 180, 240];

interface ExamSession {
  endsAt: number;
  minutes: number;
  /** The lab (Proxmox pool) this exam uses; '' = machines outside any pool. Missing in sessions saved before labs. */
  pool?: string;
}

const poolOf = (m: Machine) => m.pool ?? '';
const inExam = (exam: ExamSession) => (m: Machine) => exam.pool === undefined || poolOf(m) === exam.pool;

function loadExam(): ExamSession | null {
  try {
    return JSON.parse(localStorage.getItem(EXAM_KEY) ?? 'null');
  } catch {
    return null;
  }
}

const hm = (minutes: number) => formatClock(minutes * 60).slice(0, -3); // "3:00"

export default function Exam() {
  const [exam, setExam] = useState<ExamSession | null>(loadExam);

  const start = (minutes: number, pool: string) => {
    const s = { endsAt: Date.now() + minutes * 60_000, minutes, pool };
    localStorage.setItem(EXAM_KEY, JSON.stringify(s));
    setExam(s);
  };
  const end = () => {
    localStorage.removeItem(EXAM_KEY);
    setExam(null);
  };

  return exam ? <ExamRunning exam={exam} onEnd={end} /> : <ExamSetup onStart={start} />;
}

/* ── Setup ──────────────────────────────────────────────────────────────── */

function ExamSetup({ onStart }: { onStart: (minutes: number, pool: string) => void }) {
  const qc = useQueryClient();
  const fleet = useMyFleet();
  const [minutes, setMinutes] = useState(180);
  const [bootAll, setBootAll] = useState(true);
  const [starting, setStarting] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const all = fleet.data?.machines ?? [];
  const studentLabs = fleet.data?.labs ?? [];
  // Include both materialized machine pools and unlaunched on-demand lab pools.
  const pools = [...new Set([...studentLabs.map((l) => l.pool), ...all.map(poolOf)])];
  const [picked, setPicked] = useState<string | null>(null);
  const pool = picked !== null && pools.includes(picked) ? picked : (pools[0] ?? '');
  const list = all.filter((m) => poolOf(m) === pool);
  const selectedLab = studentLabs.find((l) => l.pool === pool);
  const runningCount = all.filter((m) => m.status === 'running' || m.status === 'paused').length;
  const now = useNow(runningCount > 0 ? 1000 : 15_000);
  const livePoints = computeLivePoints(fleet.data?.points, runningCount, fleet.dataUpdatedAt, now);
  const vmCountForExam = list.length || selectedLab?.planned_machines.length || 1;
  const neededPoints = Math.ceil((minutes / 15) * vmCountForExam);
  const outOfPoints = Boolean(livePoints?.exhausted);

  const launchAssigned = async () => {
    if (!selectedLab) return;
    setLaunching(true);
    setError(null);
    try {
      await proxmoxApi.launchLab(selectedLab.id);
      await qc.invalidateQueries({ queryKey: ['machines'] });
    } catch (err) {
      setError(explain(err));
    } finally {
      setLaunching(false);
    }
  };

  const begin = async () => {
    setStarting(true);
    setError(null);
    try {
      if (bootAll) {
        await Promise.allSettled(list.filter((m) => m.status === 'stopped').map((m) => proxmoxApi.power(m, 'start')));
      }
      // Keep the lab's auto-stop from firing mid-exam: push it past the end with 30 min to spare.
      const sched = await proxmoxApi.schedules(list.map((m) => m.vmid)).catch(() => null);
      if (sched?.enabled) {
        await Promise.allSettled(list.map((m) => proxmoxApi.setAutoStop(m, minutes + 30)));
      }
      qc.invalidateQueries({ queryKey: ['machines'] });
      qc.invalidateQueries({ queryKey: ['schedules'] });
      onStart(minutes, pool);
    } catch (err) {
      setError(explain(err));
    } finally {
      setStarting(false);
    }
  };

  const chip = (active: boolean) =>
    cn(
      'data h-10 rounded-md border px-4 text-sm transition-colors',
      active
        ? 'border-night-accent bg-night-3 text-night-ink'
        : 'border-night-line text-night-ink-2 hover:bg-night-2 hover:text-night-ink',
    );

  return (
    <div className="night min-h-screen bg-night text-night-ink">
      <Masthead />
      <main className="mx-auto max-w-2xl px-4 pb-16 pt-12 sm:px-6">
        <h1 className="text-2xl font-semibold tracking-tight">Exam mode</h1>
        <p className="mt-2 max-w-prose text-night-ink-2">
          Practice the way the exam runs: a fixed time limit, one console at a time, and switching between machines from
          a single screen. The timer runs in this browser and never stops your machines.
        </p>

        <section className="mt-10">
          <h2 id="dur" className="text-sm font-medium">
            Time limit
          </h2>
          <div className="mt-3 flex flex-wrap items-center gap-2" role="radiogroup" aria-labelledby="dur">
            {PRESETS.map((p) => (
              <button
                key={p}
                role="radio"
                aria-checked={minutes === p}
                className={chip(minutes === p)}
                onClick={() => setMinutes(p)}
              >
                {hm(p)}
              </button>
            ))}
            <label className="ml-2 flex items-center gap-2 text-sm text-night-ink-2">
              or
              <input
                type="number"
                min={10}
                max={600}
                step={5}
                value={minutes}
                onChange={(e) => setMinutes(Math.min(600, Math.max(10, Number(e.target.value) || 0)))}
                className="data h-10 w-20 rounded-md border border-night-line bg-night-2 px-2 text-night-ink"
              />
              minutes
            </label>
          </div>
        </section>

        {pools.length > 1 && (
          <section className="mt-10">
            <h2 id="lab" className="text-sm font-medium">
              Lab
            </h2>
            <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-labelledby="lab">
              {pools.map((p) => (
                <button key={p} role="radio" aria-checked={pool === p} className={chip(pool === p)} onClick={() => setPicked(p)}>
                  {p || 'Machines outside a lab'}
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="mt-10">
          <h2 className="text-sm font-medium">Machines</h2>
          {fleet.isLoading ? (
            <p className="mt-3 text-sm text-night-ink-2">Loading…</p>
          ) : list.length === 0 && selectedLab ? (
            <div className="mt-3 space-y-3 rounded-lg border border-night-line bg-night-2 p-4 text-sm">
              <p className="font-medium text-night-ink">{selectedLab.blueprint_name}</p>
              <p className="text-night-ink-2">
                {selectedLab.status === 'waiting_for_node'
                  ? 'Waking an extra Proxmox server — machines will launch automatically once it is online…'
                  : selectedLab.status === 'provisioning'
                    ? 'Preparing your lab machines now (about 15–30 seconds)…'
                    : `This on-demand lab (${selectedLab.planned_machines.length} machines) isn’t running on a node yet. Launch it first, then start your timed exam.`}
              </p>
              <Button
                variant="night"
                disabled={launching || selectedLab.status === 'provisioning' || selectedLab.status === 'waiting_for_node' || outOfPoints}
                title={outOfPoints ? '0 points remaining — ask your instructor to add points' : undefined}
                onClick={launchAssigned}
              >
                {launching || selectedLab.status === 'provisioning' || selectedLab.status === 'waiting_for_node' ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Play />
                )}
                {selectedLab.status === 'waiting_for_node'
                  ? 'Waking server…'
                  : selectedLab.status === 'provisioning' || launching
                    ? 'Launching…'
                    : 'Launch lab machines'}
              </Button>
            </div>
          ) : list.length === 0 ? (
            <p className="mt-3 text-sm text-night-ink-2">
              You don’t have any lab machines yet. Ask your instructor to add you to a lab pool.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-night-line rounded-lg border border-night-line">
              {list.map((m) => (
                <li key={m.id} className="flex items-center justify-between px-4 py-2.5 text-sm">
                  <span className="font-medium">{m.name}</span>
                  <MachineStatus m={m} pending={null} className="text-night-ink-2" />
                </li>
              ))}
            </ul>
          )}
          <label className="mt-4 flex items-center gap-2 text-sm text-night-ink-2">
            <input
              type="checkbox"
              className="h-4 w-4 accent-night-accent"
              checked={bootAll}
              onChange={(e) => setBootAll(e.target.checked)}
            />
            Start any stopped machines when the exam begins
          </label>
        </section>

        {livePoints && (
          <div
            className={cn(
              'mt-6 rounded-lg border px-4 py-3 text-sm',
              outOfPoints
                ? 'border-night-danger bg-night-danger-soft text-night-danger-ink'
                : livePoints.points < neededPoints
                  ? 'border-night-line bg-night-2 text-warn'
                  : 'border-night-line bg-night-2 text-night-ink-2',
            )}
          >
            <span className="inline-flex items-center gap-1.5 font-medium text-night-ink">
              <Coins className="h-4 w-4 text-night-accent" aria-hidden />
              {formatPoints(livePoints.points)} pts available
            </span>
            {' · '}
            {outOfPoints
              ? 'You have 0 points remaining. Ask your instructor to add points before starting an exam.'
              : livePoints.points < neededPoints
                ? `Running ${vmCountForExam} ${vmCountForExam === 1 ? 'machine' : 'machines'} for ${hm(minutes)} uses ~${formatPoints(neededPoints)} pts — your machines will shut down early if points run out.`
                : `Running ${vmCountForExam} ${vmCountForExam === 1 ? 'machine' : 'machines'} for ${hm(minutes)} uses ~${formatPoints(neededPoints)} pts (1 pt = 15 min per running VM).`}
          </div>
        )}

        {error && (
          <p role="alert" className="mt-6 text-sm text-night-danger">
            {error}
          </p>
        )}

        <div className="mt-10 flex items-center gap-4">
          <Button variant="primary" size="lg" disabled={starting || list.length === 0 || outOfPoints} onClick={begin}>
            {starting ? <Loader2 className="animate-spin" /> : <Timer />}
            {starting ? 'Getting machines ready…' : `Start ${hm(minutes)} exam`}
          </Button>
          <Link to="/dashboard" className="text-sm text-night-ink-2 underline-offset-4 hover:text-night-ink hover:underline">
            Back to the lab
          </Link>
        </div>
      </main>
    </div>
  );
}

/* ── Running ────────────────────────────────────────────────────────────── */

function ExamRunning({ exam, onEnd }: { exam: ExamSession; onEnd: () => void }) {
  const fleet = useMyFleet();
  const all = fleet.data?.machines ?? [];
  const list = all.filter(inExam(exam));
  const now = useNow(1000);
  const runningCount = all.filter((m) => m.status === 'running' || m.status === 'paused').length;
  const livePoints = computeLivePoints(fleet.data?.points, runningCount, fleet.dataUpdatedAt, now);
  const left = Math.max(0, Math.round((exam.endsAt - now) / 1000));
  const [activeId, setActiveId] = useState<string | null>(null);
  const [visited, setVisited] = useState<string[]>([]);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [full, setFull] = useState(false);
  const tabsRef = useRef<HTMLDivElement>(null);

  const active = list.find((m) => m.id === activeId) ?? list[0];
  useEffect(() => {
    if (active && !visited.includes(active.id)) setVisited((v) => [...v, active.id]);
  }, [active, visited]);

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
    <div className="night flex h-dvh flex-col bg-night text-night-ink">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-night-line px-3 sm:px-4">
        <span className="flex items-center gap-2 font-display text-sm font-bold">
          <span className="brand-mark h-7 w-7" aria-hidden>
            <SquareTerminal className="h-5 w-5" />
          </span>
          <span className="hidden md:inline">{APP_NAME}</span>
        </span>

        <div
          ref={tabsRef}
          role="tablist"
          aria-label="Machines"
          className="flex min-w-0 flex-1 overflow-x-auto"
          onKeyDown={onTabKey}
        >
          {list.map((m) => {
            const selected = m.id === active?.id;
            const s = statusOf(m, null);
            return (
              <button
                key={m.id}
                data-id={m.id}
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveId(m.id)}
                className={cn(
                  'relative flex h-12 shrink-0 items-center gap-2 px-3 text-sm transition-colors',
                  selected
                    ? 'text-night-ink after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-night-accent'
                    : 'text-night-ink-2 hover:text-night-ink',
                )}
              >
                <StatusDot className={s.dot} />
                {m.name}
              </button>
            );
          })}
        </div>

        {livePoints && (
          <span
            className={cn(
              'data hidden items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium sm:inline-flex',
              livePoints.exhausted
                ? 'border-night-danger bg-night-danger-soft text-night-danger-ink'
                : livePoints.low
                  ? 'border-night-line bg-night-2 text-warn'
                  : 'border-night-line bg-night-2 text-night-ink-2',
            )}
            title="Remaining student points (1 pt = 15 min per running VM)"
          >
            <Coins className="h-3.5 w-3.5 text-night-accent" aria-hidden />
            {formatPoints(livePoints.points)} pts
          </span>
        )}

        <div
          className={cn(
            'data flex items-center rounded-md px-2.5 py-1 text-lg font-medium transition-colors',
            tone === 'warn' && 'text-warn',
            tone === 'danger' && 'bg-night-danger-soft text-night-danger-ink',
            tone === 'over' && 'bg-danger text-on-accent',
          )}
          role="timer"
          aria-label={left === 0 ? 'Time is up' : `${formatClock(left)} left`}
        >
          {left === 0 ? 'Time’s up' : formatClock(left)}
        </div>
        <Button size="sm" variant="night" onClick={() => (left === 0 ? onEnd() : setConfirmEnd(true))}>
          End exam
        </Button>
      </header>

      <div className="relative min-h-0 flex-1">
        {fleet.isLoading && (
          <div className="flex h-full items-center justify-center text-night-ink-2">
            <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading machines…
          </div>
        )}
        {fleet.isError && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-night-ink-2">
            {explain(fleet.error)}
            <Button variant="night" onClick={() => fleet.refetch()}>
              Try again
            </Button>
          </div>
        )}
        {list
          .filter((m) => visited.includes(m.id))
          .map((m) => (
            <MachinePane
              key={m.id}
              m={m}
              hidden={m.id !== active?.id}
              full={full}
              onFullscreen={toggleFull}
              pointsExhausted={Boolean(livePoints?.exhausted)}
            />
          ))}
      </div>

      {confirmEnd && (
        <ConfirmDialog
          tone="night"
          open
          onOpenChange={setConfirmEnd}
          title="End the exam now?"
          body={`${formatClock(left)} is still on the clock. Your machines keep running either way.`}
          confirmLabel="End exam"
          onConfirm={onEnd}
        />
      )}
    </div>
  );
}

/** One machine's toolbar and console. Stays mounted when hidden so the console keeps its connection. */
function MachinePane({
  m,
  hidden,
  full,
  onFullscreen,
  pointsExhausted,
}: {
  m: Machine;
  hidden: boolean;
  full: boolean;
  onFullscreen: () => void;
  pointsExhausted: boolean;
}) {
  const act = useMachineAction(m);
  const up = m.status === 'running' || m.status === 'paused';
  const [reconnects, setReconnects] = useState(0);

  return (
    <section hidden={hidden} className="absolute inset-0 flex flex-col" role="tabpanel" aria-label={m.name}>
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-night-line bg-night-2 px-3 py-2 sm:px-4">
        <div className="flex min-w-0 items-baseline gap-3">
          <span className="truncate font-medium">{m.name}</span>
          <MachineStatus m={m} pending={act.pending} className="text-sm text-night-ink-2" />
        </div>
        <div className="ml-auto flex items-center gap-1">
          <MachineActions
            m={m}
            act={act}
            tone="night"
            startDisabled={pointsExhausted}
            startDisabledReason="0 points remaining — ask your instructor to add points"
          />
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
            onClick={onFullscreen}
            aria-label={full ? 'Exit full screen' : 'Full screen'}
            title={full ? 'Exit full screen' : 'Full screen'}
          >
            {full ? <Minimize2 /> : <Maximize2 />}
          </Button>
        </div>
        {act.error && (
          <div className="w-full">
            <ActionError act={act} tone="night" />
          </div>
        )}
      </div>

      <div className="relative min-h-0 flex-1 bg-black">
        {up ? (
          <iframe
            // Remount when the machine comes up or the student asks to reconnect.
            key={`${m.status}-${reconnects}`}
            src={proxmoxApi.consoleUrl(m)}
            title={`Console: ${m.name}`}
            className="absolute inset-0 h-full w-full border-0"
            allow="fullscreen; clipboard-read; clipboard-write"
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
            <p className="text-night-ink-2">
              <span className="font-medium text-night-ink">{m.name}</span> is {act.pending ? 'starting' : 'powered off'}.
              {pointsExhausted && <span className="mt-1 block text-sm text-night-danger">0 points remaining — ask your instructor to add points.</span>}
            </p>
            <Button variant="night" disabled={act.pending !== null || pointsExhausted} onClick={() => act.run('start')}>
              {act.pending ? <Loader2 className="animate-spin" /> : <Play />}
              {act.pending ? 'Starting…' : `Start ${m.name}`}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
