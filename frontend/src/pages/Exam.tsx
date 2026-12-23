import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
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
  Timer,
} from 'lucide-react';
import { BrandMark } from '@/components/brand-mark';
import { ConsoleViewport, ConsoleZoomControls } from '@/components/console-viewport';
import { Masthead } from '@/components/masthead';
import { ActionError, ConfirmDialog, CopyBadge, MachineActions, MachineStatus, StatusDot } from '@/components/machine';
import { DockedNotes, NotesToggle } from '@/components/notes';
import { useNotes } from '@/lib/notes';
import { ThemeMenu } from '@/components/theme-menu';
import { Button } from '@/components/ui/button';
import { RollingDigits } from '@/components/ui/rolling-value';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { EXAM_SELECT_MACHINE_EVENT, openCommandPalette } from '@/lib/ui-store';
import { ProvisioningSteps } from '@/pages/Dashboard';
import { toggleConsoleKeyboard, useConsoleZoom, useVisualViewportHeight } from '@/lib/console-zoom';
import {
  computeLivePoints,
  formatClock,
  formatPoints,
  openConsoleWindow,
  statusOf,
  useLabNetworks,
  useMachineAction,
  useMyFleet,
  useNow,
} from '@/lib/lab';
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
const shortEndDate = (iso: string) =>
  new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });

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
  const [launchErr, setLaunchErr] = useState<string | null>(null);
  const [startErr, setStartErr] = useState<string | null>(null);

  const all = fleet.data?.machines ?? [];
  const studentLabs = fleet.data?.labs ?? [];
  // Include both materialized machine pools and unlaunched on-demand lab pools.
  const pools = [...new Set([...studentLabs.map((l) => l.pool), ...all.map(poolOf)])];
  const [picked, setPicked] = useState<string | null>(null);
  const pool = picked !== null && pools.includes(picked) ? picked : (pools[0] ?? '');
  const list = all.filter((m) => poolOf(m) === pool);
  const networks = useLabNetworks(list.length ? list : undefined);
  const net = pool ? networks.data?.[pool] : undefined;

  const selectedLab = studentLabs.find((l) => l.pool === pool);
  const runningCount = all.filter((m) => m.status === 'running' || m.status === 'paused').length;
  const now = useNow(runningCount > 0 ? 1000 : 15_000);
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
    setStarting(true);
    setStartErr(null);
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
      setStartErr(explain(err));
    } finally {
      setStarting(false);
    }
  };

  const chip = (active: boolean) =>
    cn(
      'data flex h-10 items-center justify-center rounded-md border px-3 text-sm font-medium transition-colors',
      active
        ? 'border-night-accent bg-night-3 text-night-ink'
        : 'border-night-line bg-night text-night-ink-2 hover:bg-night-3/60 hover:text-night-ink',
    );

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

        {/* 1. Session configuration: Time limit + Lab picker grouped in one clean panel */}
        <section className="mt-6 rounded-lg border border-night-line bg-night-2 p-4 sm:p-5" aria-label="Exam configuration">
          <div>
            <h2 id="dur" className="text-xs font-medium uppercase tracking-wider text-night-ink-2">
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
              <h2 id="lab" className="text-xs font-medium uppercase tracking-wider text-night-ink-2">
                Lab environment
              </h2>
              <div className="mt-2.5 flex flex-wrap gap-2" role="radiogroup" aria-labelledby="lab">
                {pools.map((p) => (
                  <button
                    key={p}
                    type="button"
                    role="radio"
                    aria-checked={pool === p}
                    className={cn(chip(pool === p), 'px-3.5')}
                    onClick={() => {
                      setPicked(p);
                      setLaunchErr(null);
                      setStartErr(null);
                    }}
                  >
                    {p || 'Machines outside a lab'}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* 2. Target machines, readiness / on-demand launch, and boot preference */}
        <section className="mt-4 overflow-hidden rounded-lg border border-night-line bg-night-2" aria-label="Machines">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-night-line px-4 py-3 sm:px-5">
            <h2 className="text-xs font-medium uppercase tracking-wider text-night-ink-2">Machines</h2>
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
          ) : fleet.isError ? (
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
                      This on-demand lab ({selectedLab.planned_machines.length} machines) isn’t materialized on a node yet. Launch it first, then begin your timed exam.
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
                      ? 'Waking server…'
                      : selectedLab.status === 'provisioning' || launching
                        ? 'Launching…'
                        : selectedLab.status === 'failed'
                          ? 'Retry launch'
                          : 'Launch lab machines'}
                  </Button>
                </>
              )}
            </div>
          ) : list.length === 0 ? (
            <div className="flex items-start gap-3 px-4 py-6 text-sm text-night-ink-2 sm:px-5">
              <Server className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
              <p>You don’t have any lab machines yet. Ask your instructor to assign a lab blueprint to your account.</p>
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
            className="w-full sm:w-auto"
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
      </main>
    </div>
  );
}

/* ── Running ────────────────────────────────────────────────────────────── */

function ExamRunning({ exam, onEnd }: { exam: ExamSession; onEnd: () => void }) {
  const fleet = useMyFleet();
  const all = fleet.data?.machines ?? [];
  const list = all.filter(inExam(exam));
  const networks = useLabNetworks(list.length ? list : undefined);
  const now = useNow(1000);
  const runningCount = all.filter((m) => m.status === 'running' || m.status === 'paused').length;
  const livePoints = computeLivePoints(fleet.data?.points, runningCount, fleet.dataUpdatedAt, now);
  const left = Math.max(0, Math.round((exam.endsAt - now) / 1000));
  const [activeId, setActiveId] = useState<string | null>(null);
  const [visited, setVisited] = useState<string[]>([]);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [full, setFull] = useState(false);
  const allNotes = useNotes();
  const notes = allNotes.filter((n) => (exam.pool === undefined ? list.some((m) => n.pools.includes(poolOf(m))) : n.pools.includes(exam.pool)));
  // Until the student chooses: a question paper starts open where it fits beside the console.
  const [notesChoice, setNotesChoice] = useState<boolean | null>(null);
  const notesOpen = notesChoice ?? (notes.some((n) => n.kind === 'paper') && window.matchMedia('(min-width: 1024px)').matches);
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

        {notes.length > 0 && <NotesToggle open={notesOpen} onToggle={() => setNotesChoice(!notesOpen)} />}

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
            'data flex shrink-0 items-center whitespace-nowrap rounded-md px-2 py-1 text-base font-medium transition-colors sm:px-2.5 sm:text-lg',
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
        <Button size="sm" variant="night" className="shrink-0 gap-1" onClick={() => (left === 0 ? onEnd() : setConfirmEnd(true))}>
          End <span className="hidden sm:inline">exam</span>
        </Button>
      </header>

      <div className="relative flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1">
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
                />
              );
            })}
        </div>
        <DockedNotes notes={notes} open={notesOpen} onClose={() => setNotesChoice(false)} />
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
  ip,
  prefix,
  domain,
  hidden,
  full,
  onFullscreen,
  pointsExhausted,
  notesOpen,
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
            <MachineActions
              m={m}
              act={act}
              tone="night"
              compact={notesOpen || 'sm'}
              startDisabled={pointsExhausted}
              startDisabledReason="0 points remaining — ask your instructor to add points"
            />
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
            <Button variant="night" disabled={act.pending !== null || pointsExhausted} onClick={() => act.run('start')}>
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
