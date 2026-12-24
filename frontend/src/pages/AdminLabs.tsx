import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Coins, Copy, Flame, Loader2, Pin, PinOff, Play, Plus, RefreshCw, RotateCcw, Search, Square, Timer, Trash2, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { ConfirmDialog, StatusDot } from '@/components/machine';
import { useWhileOpen } from '@/lib/ui-store';
import { cn } from '@/lib/utils';
import { formatPoints, openConsoleWindow, POINTS_PER_HOUR, usePublicSettings } from '@/lib/lab';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import type { Lab, LabAction } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const th = 'px-2.5 py-2.5 font-medium';
const td = 'px-2.5 py-2.5 align-top';
const gib = (mib: number) => `${(mib / 1024).toFixed(mib % 1024 ? 1 : 0)} GiB`;

const jobActive = (l: Lab) => l.job_status === 'queued' || l.job_status === 'running';

function labState(l: Lab): { label: string; tone: string; dot: string; busy?: boolean } {
  if (l.status === 'assigned') return { label: 'On-demand', tone: 'text-ink-2', dot: 'bg-idle' };
  if (l.status === 'waiting_for_node') return { label: 'Waking node…', tone: 'text-warn-ink', dot: 'bg-warn', busy: true };
  if (l.status === 'reclaiming') return { label: 'Reclaiming…', tone: 'text-warn-ink', dot: 'bg-warn', busy: true };
  if (l.status === 'ready') return { label: 'Ready', tone: '', dot: 'bg-ok' };
  if (l.status === 'failed') return { label: 'Failed', tone: 'text-danger', dot: 'bg-danger' };
  const doing = l.status === 'destroying' ? 'Deleting' : 'Provisioning';
  if (jobActive(l) || !l.job_id) return { label: `${doing}…`, tone: 'text-warn-ink', dot: 'bg-warn', busy: true };
  if (l.job_status === 'waiting_for_admin') return { label: `${doing} paused`, tone: 'text-warn-ink', dot: 'bg-warn' };
  return { label: `${doing} stopped`, tone: 'text-danger', dot: 'bg-danger' };
}

const machineDot = (status: string) => (status === 'running' ? 'bg-ok' : status === 'stopped' ? 'bg-idle' : 'bg-warn');

const CLASS_KINDS = ['start', 'stop', 'rebuild'];
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const DAY = 86_400_000;
const IDLE_DAYS = 14;

/** A lab ends at the end of the chosen day, local time. */
const endOfDay = (date: string) => new Date(`${date}T23:59:00`).toISOString();
const dateInput = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => dateInput(new Date());
function shortDate(iso: string) {
  const d = new Date(iso);
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
}
function lastUsed(iso: string | null) {
  if (!iso) return 'never started';
  const days = Math.floor((Date.now() - Date.parse(iso)) / DAY);
  return `last started ${days} days ago`;
}

export default function AdminLabs() {
  const jobs = useQuery({
    queryKey: ['jobs'],
    queryFn: () => proxmoxApi.jobs(),
    refetchInterval: (q) => (q.state.data?.some((j) => j.status === 'queued' || j.status === 'running') ? 3000 : 15_000),
  });
  // Oldest first: that's the order they run in.
  const classJobs = (jobs.data ?? []).filter((j) => CLASS_KINDS.includes(j.kind) && (j.status === 'queued' || j.status === 'running')).reverse();
  // Proxmox's resource list trails a finished task by a few seconds, so keep polling fast for a while after the last class job.
  const lastFinish = Math.max(0, ...(jobs.data ?? []).filter((j) => CLASS_KINDS.includes(j.kind) && j.finished_at).map((j) => Date.parse(j.finished_at!)));
  const labs = useQuery({
    queryKey: ['labs'],
    queryFn: () => proxmoxApi.labs(),
    refetchInterval: (q) => (q.state.data?.some(jobActive) || classJobs.length || Date.now() - lastFinish < 20_000 ? 3000 : 15_000),
  });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [cohort, setCohort] = useState('');
  const [params] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [idleOnly, setIdleOnly] = useState(false);
  const idle = useQuery({ queryKey: ['labs-idle', IDLE_DAYS], queryFn: () => proxmoxApi.idleLabs(IDLE_DAYS), enabled: idleOnly, staleTime: 60_000 });
  const idleById = new Map((idle.data ?? []).map((l) => [l.id, l.last_started]));

  useEffect(() => {
    if (selected.size === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) {
        setSelected(new Set());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected.size]);

  if (labs.isLoadingError)
    return (
      <div className="mt-6">
        <Alert>{explain(labs.error)}</Alert>
      </div>
    );
  if (!labs.data) return <Loading>Loading labs…</Loading>;

  const cohorts = [...new Set(labs.data.map((l) => l.cohort).filter((c): c is string => Boolean(c)))].sort();
  const q = search.trim().toLowerCase();
  const shown = labs.data.filter(
    (l) =>
      (!cohort || l.cohort === cohort) &&
      (!idleOnly || (idle.data !== undefined && idleById.has(l.id))) &&
      (!q ||
        l.username.toLowerCase().includes(q) ||
        l.slug.toLowerCase().includes(q) ||
        l.blueprint_name.toLowerCase().includes(q) ||
        l.pool.toLowerCase().includes(q) ||
        l.vnet.toLowerCase().includes(q) ||
        (l.node_slug ?? l.node ?? '').toLowerCase().includes(q) ||
        l.machines.some((m) => m.name.toLowerCase().includes(q) || (m.ip ?? '').includes(q))),
  );
  const ids = shown.filter((l) => selected.has(l.id)).map((l) => l.id);
  const allOn = shown.length > 0 && shown.every((l) => selected.has(l.id));
  const toggle = (id: number) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  return (
    <div className="mt-6 space-y-4">
      <p className="text-ink-2">Each lab is a blueprint cloned for one student, on its own isolated network. Students see only their own labs.</p>
      <div className="flex flex-wrap items-center gap-2">
        <AssignBlueprint labs={labs.data} />
        {cohorts.length > 0 && (
          <label className="inline-flex items-center gap-2 text-sm">
            <span className="text-ink-2">Cohort</span>
            <select className="field h-9 w-auto" value={cohort} onChange={(e) => setCohort(e.target.value)}>
              <option value="">All ({labs.data.length})</option>
              {cohorts.map((c) => (
                <option key={c} value={c}>
                  {c} ({labs.data.filter((l) => l.cohort === c).length})
                </option>
              ))}
            </select>
          </label>
        )}
        {labs.data.length > 0 && (
          <label className="inline-flex items-center gap-2 text-sm">
            <span className="text-ink-2">Show</span>
            <select className="field h-9 w-auto" value={idleOnly ? 'idle' : 'all'} onChange={(e) => setIdleOnly(e.target.value === 'idle')}>
              <option value="all">All labs</option>
              <option value="idle">Idle for {IDLE_DAYS}+ days</option>
            </select>
          </label>
        )}
        {(labs.data.length > 4 || search) && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
            <input
              type="search"
              className="field h-9 w-52 py-0 pl-8 text-sm sm:w-60"
              placeholder="Filter student, pool, IP…"
              aria-label="Filter labs"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        )}
        {idleOnly && idle.isFetching && <Loader2 className="h-4 w-4 animate-spin text-ink-2" aria-label="Checking when labs were last started" />}
        {ids.length > 0 && <BulkBar ids={ids} only={ids.length === 1 ? labs.data.find((l) => l.id === ids[0]) : undefined} onDone={() => setSelected(new Set())} />}
      </div>

      {classJobs.length > 0 && (
        <ul className={cn(panel, 'divide-y divide-line text-sm')} aria-live="polite">
          {classJobs.map((j) => {
            const total = j.payload.labIds?.length ?? 0;
            const done = j.steps.filter((s) => s.status === 'done').length;
            return (
              <li key={j.id} className="flex items-center gap-3 px-4 py-2">
                <Loader2 className="h-4 w-4 animate-spin text-ink-2" aria-hidden />
                <span className="font-medium">{j.payload.summary}</span>
                <span className="text-ink-2">{j.status === 'queued' ? 'waiting for the job before it' : `${done} of ${total} done`}</span>
                <Link to="/admin/jobs" className="ml-auto text-ink-2 underline hover:text-ink">
                  Details
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      {idleOnly && idle.isError && <Alert>{explain(idle.error)}</Alert>}
      {idleOnly && idle.data && shown.length === 0 && (
        <p className={cn(panel, 'px-5 py-6 text-center text-ink-2')}>Every ready lab{cohort && ` in ${cohort}`} was started in the last {IDLE_DAYS} days.</p>
      )}
      {idleOnly && idle.data && shown.length > 0 && (
        <p className="text-sm text-ink-2">
          {shown.length} lab{shown.length === 1 ? '' : 's'} nobody started in {IDLE_DAYS} days. Select them to delete or re-provision. Starts come from Proxmox’s task log.
        </p>
      )}

      {labs.data.length === 0 ? (
        <p className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>No labs yet. Assign a blueprint to some students to create their labs.</p>
      ) : shown.length === 0 && q ? (
        <div className={cn(panel, 'flex flex-col items-center gap-2 px-5 py-10 text-center text-ink-2')}>
          <p>No labs match “{search}”.</p>
          <Button size="sm" onClick={() => setSearch('')}>
            Clear filter
          </Button>
        </div>
      ) : (
        <div className={cn(panel, 'relative overflow-x-auto')}>
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2">
              <tr>
                <th scope="col" className="w-10 py-2.5 pl-4">
                  <input
                    type="checkbox"
                    aria-label={cohort ? `Select all labs in ${cohort}` : 'Select all labs'}
                    checked={allOn}
                    onChange={() => setSelected(allOn ? new Set() : new Set(shown.map((l) => l.id)))}
                  />
                </th>
                <th scope="col" className={th}>Student</th>
                <th scope="col" className={th}>Blueprint</th>
                <th scope="col" className={th}>Status</th>
                <th scope="col" className={th}>Machines</th>
                <th scope="col" className={cn(th, 'whitespace-nowrap')}>Points</th>
                <th scope="col" className={cn(th, 'whitespace-nowrap')}>Auto-stop</th>
                <th scope="col" className={th}>Ends</th>
                <th scope="col" className={cn(th, 'hidden xl:table-cell')}>Network</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((l) => {
                const st = labState(l);
                return (
                  <tr key={l.id} className={cn(selected.has(l.id) && 'bg-accent-soft/40')}>
                    <td className="py-2.5 pl-4 align-top">
                      <input type="checkbox" aria-label={`Select ${l.pool}`} checked={selected.has(l.id)} onChange={() => toggle(l.id)} />
                    </td>
                    <td className={td}>
                      <span className="data font-medium">{l.username.replace(/@pve$/, '')}</span>
                      {l.cohort && <span className="block text-xs text-ink-2">{l.cohort}</span>}
                    </td>
                    <td className={td}>
                      <span className="data">{l.slug}</span> <span className="text-ink-2">v{l.blueprint_version}</span>
                      {l.status === 'ready' && l.blueprint_version < l.latest_version && (
                        <span className="block text-xs text-warn-ink">v{l.latest_version} available: re-provision to update</span>
                      )}
                    </td>
                    <td className={cn(td, 'whitespace-nowrap', st.tone)}>
                      <span className="inline-flex items-center gap-2">
                        <StatusDot className={st.dot} busy={st.busy} />
                        {st.label}
                        {l.pinned && (
                          <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-ink-2" title="Pinned: exempt from automatic idle reclamation">
                            Pinned
                          </span>
                        )}
                      </span>
                      {l.status === 'failed' && l.launch_error && (
                        <span className="block max-w-xs whitespace-normal text-xs text-danger">{l.launch_error}</span>
                      )}
                      {idleOnly && idleById.has(l.id) && <span className="block text-xs text-ink-2">{lastUsed(idleById.get(l.id)!)}</span>}
                      {l.status !== 'ready' && l.job_id && (
                        <Link to="/admin/jobs" className="block text-xs text-ink-2 underline hover:text-ink">
                          See job
                        </Link>
                      )}
                    </td>
                    <td className={td}>
                      {l.machines.length ? (
                        <ul className="flex flex-wrap gap-x-3 gap-y-1">
                          {l.machines.map((m) => (
                            <li key={m.vmid}>
                              <button
                                type="button"
                                className="inline-flex items-center gap-1.5 rounded hover:underline"
                                title={`${m.vmid} · ${m.status}${m.ip ? ` · ${m.ip}` : ''} · open console`}
                                aria-label={`Open console of ${m.name} (${m.status}) for ${l.username}`}
                                onClick={() => openConsoleWindow(m)}
                              >
                                <StatusDot className={machineDot(m.status)} />
                                <span className="data">{m.name}</span>
                                {m.ip && <span className="data text-xs text-ink-2">{m.ip}</span>}
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="text-ink-2">none yet</span>
                      )}
                    </td>
                    <td className={cn(td, 'data whitespace-nowrap')}>
                      <span className={cn('font-medium', (l.student_balance_seconds ?? 1) <= 0 ? 'text-danger' : 'text-ink')}>
                        {formatPoints(l.student_points ?? 0)} pts
                      </span>
                      <span className="block text-xs text-ink-2">
                        {l.quota_points != null
                          ? `lab ${formatPoints(l.used_points ?? 0)} / ${formatPoints(l.quota_points)} pts`
                          : `used ${formatPoints(l.used_points ?? 0)} pts`}
                      </span>
                    </td>
                    <td className={cn(td, 'whitespace-nowrap text-ink-2')}>{l.autostop_at ? clock(l.autostop_at) : '—'}</td>
                    <td className={cn(td, 'whitespace-nowrap', l.ends_at && Date.parse(l.ends_at) <= Date.now() ? 'text-danger' : 'text-ink-2')}>
                      {l.ends_at ? (
                        <>
                          {shortDate(l.ends_at)}
                          {Date.parse(l.ends_at) <= Date.now() && <span className="block font-sans text-xs">ended</span>}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className={cn(td, 'data hidden text-ink-2 xl:table-cell')}>
                      <span className="text-ink">{l.network.cidr}</span>
                      <span className="block text-xs">{l.network.domain}</span>
                      <span className="block text-xs">
                        {l.vnet} · {l.node_slug || l.node || 'on-demand'}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ── Bulk actions ───────────────────────────────────────────────────────── */

type Confirmable = 'destroy' | 'reprovision' | 'rebuild' | 'stop' | 'reclaim';

/** Exam day: Pre-warm → Rebuild → Start → Auto-stop on one selection; class actions keep it so they can be chained. */
function BulkBar({ ids, only, onDone }: { ids: number[]; only?: Lab; onDone: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState<Confirmable | null>(null);
  const asked = useWhileOpen(confirm !== null, confirm);
  const [note, setNote] = useState<string | null>(null);
  const [stopOpen, setStopOpen] = useState(false);
  const [minutes, setMinutes] = useState(210);
  const [endOpen, setEndOpen] = useState(false);
  const [endDate, setEndDate] = useState('');
  const [noEnd, setNoEnd] = useState(false);
  const [ptsOpen, setPtsOpen] = useState(false);
  const [ptsTab, setPtsTab] = useState<'student' | 'quota'>('student');
  const [ptsMode, setPtsMode] = useState<'add' | 'deduct' | 'set' | 'ensure_course'>('add');
  const [ptsAmount, setPtsAmount] = useState('40');
  const [ptsReason, setPtsReason] = useState('');
  const [quotaAmount, setQuotaAmount] = useState('');
  const [noQuota, setNoQuota] = useState(false);
  const [resetUsed, setResetUsed] = useState(false);
  const run = useMutation({
    mutationFn: ({
      action,
      minutes,
      endsAt,
      pointsMode,
      points,
      reason,
      quotaPoints,
      resetUsed: resetLabUsed,
    }: {
      action: LabAction;
      minutes?: number;
      endsAt?: string | null;
      pointsMode?: 'add' | 'deduct' | 'set' | 'ensure_course';
      points?: number;
      reason?: string;
      quotaPoints?: number | null;
      resetUsed?: boolean;
    }) =>
      proxmoxApi.labAction(ids, action, { minutes, endsAt, pointsMode, points, reason, quotaPoints, resetUsed: resetLabUsed }),
    onSuccess: (r, { action, endsAt }) => {
      qc.invalidateQueries({ queryKey: ['labs'] });
      qc.invalidateQueries({ queryKey: ['students'] });
      qc.invalidateQueries({ queryKey: ['jobs'] });
      qc.invalidateQueries({ queryKey: ['admin-nodes'] });
      if (action === 'destroy' || action === 'reprovision' || action === 'prewarm' || action === 'reclaim') {
        onDone();
        navigate('/admin/jobs');
        return;
      }
      const skipped = r.skipped ? ` ${r.skipped} lab${r.skipped === 1 ? ' isn’t' : 's aren’t'} ready and ${r.skipped === 1 ? 'was' : 'were'} skipped.` : '';
      setStopOpen(false);
      setEndOpen(false);
      setPtsOpen(false);
      if (action === 'grantPoints') {
        setNote(`Updated points for ${r.students ?? ids.length} student${(r.students ?? ids.length) === 1 ? '' : 's'}.`);
        return;
      }
      if (action === 'setQuota') {
        setNote(r.quotaPoints != null ? `Set per-lab point cap to ${formatPoints(r.quotaPoints)} pts on ${n}.` : `Removed per-lab point cap on ${n}.`);
        return;
      }
      if (action === 'setEnd') {
        setNote(endsAt ? `${n} end on ${shortDate(endsAt)}. Their machines shut down that night.` : `${n} no longer have an end date.`);
        return;
      }
      if (action === 'pin' || action === 'unpin') {
        setNote(action === 'pin' ? `${n} pinned against automatic idle reclamation.` : `${n} unpinned (idle labs can reclaim back to on-demand).`);
        return;
      }
      setNote(
        action === 'autostop'
          ? `${r.machines} machines will shut down at ${clock(r.stopAt!)}.${skipped}`
          : `${action === 'rebuild' ? 'Rebuild' : action === 'start' ? 'Start' : 'Stop'} queued.${skipped}`,
      );
    },
  });
  const act = (
    action: LabAction,
    opts: {
      minutes?: number;
      endsAt?: string | null;
      pointsMode?: 'add' | 'deduct' | 'set' | 'ensure_course';
      points?: number;
      reason?: string;
      quotaPoints?: number | null;
      resetUsed?: boolean;
    } = {},
  ) => {
    setNote(null);
    run.mutate({ action, ...opts });
  };
  const n = `${ids.length} lab${ids.length === 1 ? '' : 's'}`;
  const dialogs: Record<Confirmable, { title: string; body: string; label: string }> = {
    rebuild: {
      title: `Rebuild ${n}?`,
      body: 'Every machine is powered off and rolled back to its starting snapshot. Anything students changed inside them is lost. Machines stay off until you start them.',
      label: 'Rebuild',
    },
    stop: {
      title: `Stop ${n}?`,
      body: 'Every machine is powered off at once, like pulling the plug. Unsaved work inside them is lost.',
      label: 'Stop machines',
    },
    reclaim: {
      title: `Reclaim ${n} back to on-demand?`,
      body: 'Cloned machines, pools and networks on the Proxmox node are deleted to free memory and allow extra nodes to shut off. Students keep their lab assignment and IP layout and can click Launch Lab again anytime.',
      label: 'Reclaim to on-demand',
    },
    reprovision: {
      title: `Re-provision ${n}?`,
      body: 'Every machine in these labs is deleted and cloned again from the current blueprint. Anything students saved inside them is lost. Their accounts and access stay.',
      label: 'Re-provision',
    },
    destroy: {
      title: `Delete ${n}?`,
      body: 'Students lose access, and the machines, their disks, the pool and the lab network are deleted in Proxmox. This can’t be undone. Student accounts stay.',
      label: 'Delete labs',
    },
  };

  return (
    <div className={cn(panel, 'flex w-full flex-wrap items-center gap-2 px-3 py-2 animate-fade')} role="toolbar" aria-label="Selected labs">
      <span className="mr-1 inline-flex items-center gap-1.5 text-sm font-medium">
        <span className="data rounded-control bg-accent px-1.5 py-0.5 text-xs font-semibold text-on-accent">
          {ids.length}
        </span>
        selected
      </span>
      <Button size="sm" disabled={run.isPending} onClick={() => act('prewarm')} title="Materialize on-demand labs onto online nodes ahead of an exam">
        <Flame aria-hidden /> Pre-warm
      </Button>
      <Button size="sm" disabled={run.isPending} onClick={() => setConfirm('rebuild')}>
        <RotateCcw aria-hidden /> Rebuild
      </Button>
      <Button size="sm" disabled={run.isPending} onClick={() => act('start')}>
        <Play aria-hidden /> Start
      </Button>
      <Modal
        open={stopOpen}
        onOpenChange={setStopOpen}
        title={`Auto-stop ${n}`}
        trigger={
          <Button size="sm" disabled={run.isPending}>
            <Timer aria-hidden /> Auto-stop
          </Button>
        }
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            act('autostop', { minutes });
          }}
        >
          <div>
            <label htmlFor="autostop-min" className="field-label">
              Shut every machine down in
            </label>
            <div className="flex items-center gap-2">
              <input
                id="autostop-min"
                type="number"
                className="field w-28"
                min={1}
                max={1440}
                required
                value={minutes}
                onChange={(e) => setMinutes(Number(e.target.value))}
              />
              <span className="text-sm text-ink-2">minutes (at {clock(new Date(Date.now() + (minutes || 0) * 60_000).toISOString())})</span>
            </div>
            <p className="mt-1 text-xs text-ink-2">For an exam, use its length plus 30 minutes. This replaces any earlier auto-stop on these machines.</p>
          </div>
          {run.isError && <Alert>{explain(run.error)}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setStopOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={run.isPending}>
              Set auto-stop
            </Button>
          </div>
        </form>
      </Modal>
      <Button size="sm" disabled={run.isPending} onClick={() => setConfirm('stop')}>
        <Square aria-hidden /> Stop
      </Button>
      <Modal
        open={ptsOpen}
        onOpenChange={(o) => {
          setPtsOpen(o);
          if (o) {
            setPtsTab('student');
            setPtsMode('add');
            setPtsAmount('40');
            setPtsReason('');
            setQuotaAmount('');
            setNoQuota(false);
            setResetUsed(false);
            run.reset();
          }
        }}
        title={`Points & quota for ${n}`}
        trigger={
          <Button size="sm" disabled={run.isPending}>
            <Coins aria-hidden /> Points…
          </Button>
        }
      >
        <div className="space-y-4">
          <SegmentedControl
            ariaLabel="Points or quota"
            value={ptsTab}
            onChange={setPtsTab}
            fullWidth
            size="sm"
            options={[
              { value: 'student', label: 'Student points' },
              { value: 'quota', label: 'Per-lab point cap' },
            ]}
          />

          {ptsTab === 'student' ? (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                act('grantPoints', {
                  pointsMode: ptsMode,
                  ...(ptsMode !== 'ensure_course' && { points: Number(ptsAmount) }),
                  reason: ptsReason.trim() || undefined,
                });
              }}
            >
              <div>
                <label htmlFor="lab-pts-mode" className="field-label">
                  Action on lab owner(s)
                </label>
                <select
                  id="lab-pts-mode"
                  className="field"
                  value={ptsMode}
                  onChange={(e) => setPtsMode(e.target.value as typeof ptsMode)}
                >
                  <option value="add">Add points (+)</option>
                  <option value="ensure_course">Ensure at least course budget (hours/VM × machines)</option>
                  <option value="set">Set exact point balance (=)</option>
                  <option value="deduct">Deduct points (−)</option>
                </select>
              </div>
              {ptsMode !== 'ensure_course' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="lab-pts-val" className="field-label">
                      Points (1 pt = 15 min)
                    </label>
                    <input
                      id="lab-pts-val"
                      type="number"
                      min={ptsMode === 'set' ? 0 : 0.25}
                      max={1000000}
                      step="any"
                      className="field data"
                      value={ptsAmount}
                      onChange={(e) => setPtsAmount(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="lab-hrs-val" className="field-label">
                      VM-hours (1 h = 4 pts)
                    </label>
                    <input
                      id="lab-hrs-val"
                      type="number"
                      min={0}
                      max={250000}
                      step="any"
                      className="field data"
                      value={ptsAmount === '' ? '' : String(Math.round(((Number(ptsAmount) || 0) / POINTS_PER_HOUR) * 100) / 100)}
                      onChange={(e) => {
                        const v = e.target.value;
                        setPtsAmount(v === '' ? '' : String(Math.round((Number(v) || 0) * POINTS_PER_HOUR * 100) / 100));
                      }}
                    />
                  </div>
                </div>
              )}
              <div>
                <label htmlFor="lab-pts-note" className="field-label">
                  Note <span className="font-normal text-ink-2">(optional)</span>
                </label>
                <input
                  id="lab-pts-note"
                  className="field"
                  placeholder="Course lab adjustment"
                  value={ptsReason}
                  onChange={(e) => setPtsReason(e.target.value)}
                />
              </div>
              {run.isError && <Alert>{explain(run.error)}</Alert>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setPtsOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={run.isPending || (ptsMode !== 'ensure_course' && ptsAmount === '')}>
                  {run.isPending && <Loader2 className="animate-spin" />}
                  Apply points
                </Button>
              </div>
            </form>
          ) : (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                act('setQuota', {
                  quotaPoints: noQuota || quotaAmount === '' ? null : Number(quotaAmount),
                  resetUsed,
                });
              }}
            >
              <div>
                <label htmlFor="lab-quota-pts" className="field-label">
                  Max points allowed on {ids.length === 1 ? 'this lab' : 'each selected lab'}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="lab-quota-pts"
                    type="number"
                    min={1}
                    max={1000000}
                    step="any"
                    className="field data w-36"
                    disabled={noQuota}
                    required={!noQuota}
                    placeholder="e.g. 400"
                    value={quotaAmount}
                    onChange={(e) => setQuotaAmount(e.target.value)}
                  />
                  <span className="text-sm text-ink-2">
                    points ({Math.round(((Number(quotaAmount) || 0) / POINTS_PER_HOUR) * 10) / 10} VM-hours)
                  </span>
                </div>
                <p className="mt-1 text-xs text-ink-2">
                  Useful when a student has multiple courses and you want to cap how many points this specific lab can spend.
                </p>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={noQuota} onChange={(e) => setNoQuota(e.target.checked)} />
                No separate lab cap (use student’s full point balance)
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={resetUsed} onChange={(e) => setResetUsed(e.target.checked)} />
                Reset lab’s “used points” counter to 0
              </label>
              {run.isError && <Alert>{explain(run.error)}</Alert>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setPtsOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={run.isPending}>
                  {run.isPending && <Loader2 className="animate-spin" />}
                  {noQuota ? 'Remove lab cap' : 'Save lab cap'}
                </Button>
              </div>
            </form>
          )}
        </div>
      </Modal>
      <Modal
        open={endOpen}
        onOpenChange={(o) => {
          setEndOpen(o);
          if (o) {
            setEndDate('');
            setNoEnd(false);
            run.reset();
          }
        }}
        title={`End date for ${n}`}
        trigger={
          <Button size="sm" disabled={run.isPending}>
            <CalendarClock aria-hidden /> End date…
          </Button>
        }
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            act('setEnd', { endsAt: noEnd ? null : endOfDay(endDate) });
          }}
        >
          <div>
            <label htmlFor="end-date" className="field-label">
              Ends on
            </label>
            <input
              id="end-date"
              type="date"
              className="field w-48"
              min={today()}
              required={!noEnd}
              disabled={noEnd}
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
            <p className="mt-1 text-xs text-ink-2">
              At the end of that day every machine shuts down. A week later, a job to delete these labs appears under Jobs, and nothing is deleted until you press Resume there.
            </p>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={noEnd} onChange={(e) => setNoEnd(e.target.checked)} /> No end date (labs stay until you delete them)
          </label>
          {run.isError && <Alert>{explain(run.error)}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setEndOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={run.isPending}>
              {noEnd ? 'Remove end date' : 'Set end date'}
            </Button>
          </div>
        </form>
      </Modal>
      <span className="mx-1 h-5 w-px bg-line" aria-hidden />
      <Button size="sm" variant="ghost" disabled={run.isPending} onClick={() => act('pin')} title="Exempt from automatic idle reclamation">
        <Pin aria-hidden /> Pin
      </Button>
      <Button size="sm" variant="ghost" disabled={run.isPending} onClick={() => act('unpin')}>
        <PinOff aria-hidden /> Unpin
      </Button>
      {only?.status === 'ready' && <SaveAsBlueprint key={only.id} lab={only} />}
      <Button size="sm" variant="ghost" disabled={run.isPending} onClick={() => setConfirm('reclaim')} title="Free node VMs and return to on-demand">
        <Undo2 aria-hidden /> Reclaim
      </Button>
      <Button size="sm" variant="ghost" disabled={run.isPending} onClick={() => setConfirm('reprovision')}>
        <RefreshCw aria-hidden /> Re-provision
      </Button>
      <Button size="sm" variant="ghost" className="text-danger" disabled={run.isPending} onClick={() => setConfirm('destroy')}>
        <Trash2 aria-hidden /> Delete
      </Button>
      <button type="button" className="ml-auto text-sm text-ink-2 underline hover:text-ink" onClick={onDone}>
        Clear selection
      </button>
      {run.isPending && <Loader2 className="h-4 w-4 animate-spin text-ink-2" aria-label="Starting" />}
      {note && (
        <span className="w-full text-sm text-ink-2" role="status">
          {note}
        </span>
      )}
      {run.isError && !stopOpen && !endOpen && !ptsOpen && <span className="w-full text-sm text-danger">{explain(run.error)}</span>}
      {asked && (
        <ConfirmDialog
          tone="day"
          open={confirm !== null}
          onOpenChange={(o) => !o && setConfirm(null)}
          title={dialogs[asked].title}
          body={dialogs[asked].body}
          confirmLabel={dialogs[asked].label}
          holdToConfirm={asked === 'destroy' || asked === 'rebuild'}
          onConfirm={() => act(asked)}
        />
      )}
    </div>
  );
}

/** Prepare one lab by hand, then reuse it for the class: every machine becomes a template of a new blueprint. */
function SaveAsBlueprint({ lab }: { lab: Lab }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const on = lab.machines.filter((m) => m.status !== 'stopped').map((m) => m.name);
  const save = useMutation({
    mutationFn: () => proxmoxApi.saveLabAsBlueprint(lab.id, { name, slug }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['jobs'] });
      navigate('/admin/jobs');
    },
  });
  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        save.reset();
      }}
      title={`Save ${lab.pool} as a blueprint`}
      trigger={
        <Button size="sm" variant="ghost" title="Turn this lab’s machines into templates for a new blueprint">
          <Copy aria-hidden /> Save as blueprint
        </Button>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <p className="text-sm text-ink-2">
          Copies every machine as it is now into a template, then saves a new blueprint with the same layout. This lab isn’t changed. Anything on the disks, including the
          student’s work, reaches everyone who gets the new blueprint.
        </p>
        <div>
          <label htmlFor="save-bp-name" className="field-label">
            Name
          </label>
          <input id="save-bp-name" className="field" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label htmlFor="save-bp-slug" className="field-label">
            Short name
          </label>
          <input
            id="save-bp-slug"
            className="field data"
            required
            pattern="[a-z][a-z0-9\-]{1,23}"
            title="2–24 lowercase letters, digits or -, starting with a letter"
            spellCheck={false}
            value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase())}
          />
          <p className="mt-1 text-xs text-ink-2">Becomes part of each student’s pool name.</p>
        </div>
        {on.length > 0 && <p className="text-sm text-warn-ink">Shut down {on.join(', ')} first, so the copied disks are consistent.</p>}
        {save.isError && <Alert>{explain(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={on.length > 0 || save.isPending}>
            {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
            Save as blueprint
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ── Assign ─────────────────────────────────────────────────────────────── */

function AssignBlueprint({ labs }: { labs: Lab[] }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const pub = usePublicSettings();
  const defaultHoursPerVm = pub.data?.defaultHoursPerVm ?? 300;
  const [open, setOpen] = useState(false);
  const [blueprintId, setBlueprintId] = useState<number | null>(null);
  const [mode, setMode] = useState<'cohort' | 'students'>('cohort');
  const [cohort, setCohort] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [endDate, setEndDate] = useState('');
  const [onDemand, setOnDemand] = useState(true);
  const [pinned, setPinned] = useState(false);
  const [pointsMode, setPointsMode] = useState<'ensure_course' | 'add' | 'set' | 'none'>('ensure_course');
  const [customPoints, setCustomPoints] = useState<string | null>(null);
  const [labQuotaPts, setLabQuotaPts] = useState('');

  const blueprints = useQuery({ queryKey: ['blueprints'], queryFn: () => proxmoxApi.blueprints(), enabled: open });
  const students = useQuery({ queryKey: ['students'], queryFn: () => proxmoxApi.students(), enabled: open });
  const cohorts = useQuery({ queryKey: ['cohorts'], queryFn: () => proxmoxApi.cohorts(), enabled: open });
  const bp = blueprints.data?.find((b) => b.id === blueprintId) ?? blueprints.data?.[0];
  const bpHoursPerVm = bp?.spec.hours_per_vm ?? defaultHoursPerVm;
  const bpVmCount = Math.max(1, bp?.spec.machines.length ?? 1);
  const defaultCoursePts = bpHoursPerVm * bpVmCount * POINTS_PER_HOUR;
  const effectivePtsStr = customPoints ?? String(defaultCoursePts);
  const check = useQuery({ queryKey: ['blueprint-check', bp?.id, bp?.version], queryFn: () => proxmoxApi.checkBlueprint(bp!.spec), enabled: open && Boolean(bp) });

  const has = new Set(labs.filter((l) => l.blueprint_id === bp?.id).map((l) => l.username));
  const targets = (mode === 'cohort' ? (students.data ?? []).filter((s) => s.cohort === cohort).map((s) => s.userid) : [...picked]).filter((u) => !has.has(u));

  const assign = useMutation({
    mutationFn: () => {
      const endsAt = endDate ? endOfDay(endDate) : null;
      const ptsPayload = {
        pointsMode,
        ...(pointsMode !== 'none' && { points: Number(effectivePtsStr) }),
        ...(labQuotaPts.trim() !== '' && { labQuotaPoints: Number(labQuotaPts) }),
      };
      return proxmoxApi.assignLabs(
        mode === 'cohort'
          ? { blueprintId: bp!.id, cohort, endsAt, onDemand, pinned, ...ptsPayload }
          : { blueprintId: bp!.id, users: targets, endsAt, onDemand, pinned, ...ptsPayload },
      );
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['labs'] });
      qc.invalidateQueries({ queryKey: ['students'] });
      qc.invalidateQueries({ queryKey: ['jobs'] });
      qc.invalidateQueries({ queryKey: ['admin-nodes'] });
      setOpen(false);
      if (res.jobId) navigate('/admin/jobs');
    },
  });

  const reset = (o: boolean) => {
    setOpen(o);
    if (o) {
      setPicked(new Set());
      setCohort('');
      setEndDate('');
      setOnDemand(true);
      setPinned(false);
      setPointsMode('ensure_course');
      setCustomPoints(null);
      setLabQuotaPts('');
      assign.reset();
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    assign.mutate();
  };
  const togglePick = (u: string) => {
    const next = new Set(picked);
    if (next.has(u)) next.delete(u);
    else next.add(u);
    setPicked(next);
  };

  const loading = !blueprints.data || !students.data || !cohorts.data;
  const failed = blueprints.error ?? students.error ?? cohorts.error;
  const need = (check.data?.memoryMiB ?? 0) * targets.length;

  return (
    <Modal
      open={open}
      onOpenChange={reset}
      trigger={
        <Button variant="primary">
          <Plus aria-hidden /> Assign blueprint
        </Button>
      }
      title="Assign a blueprint"
    >
      {failed ? (
        <Alert>{explain(failed)}</Alert>
      ) : loading ? (
        <Loading>Loading…</Loading>
      ) : !blueprints.data!.length ? (
        <p className="text-ink-2">
          Create a blueprint first, under <Link to="/admin/blueprints" className="underline">Blueprints</Link>.
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label htmlFor="assign-bp" className="field-label">
              Blueprint
            </label>
            <select
              id="assign-bp"
              className="field"
              value={bp?.id}
              onChange={(e) => {
                setBlueprintId(Number(e.target.value));
                setCustomPoints(null);
              }}
            >
              {blueprints.data!.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.slug}, {b.spec.machines.length} machines)
                </option>
              ))}
            </select>
          </div>

          <fieldset>
            <legend className="field-label">Who</legend>
            <div className="flex gap-4 text-sm">
              <label className="inline-flex items-center gap-2">
                <input type="radio" name="assign-mode" checked={mode === 'cohort'} onChange={() => setMode('cohort')} /> A whole cohort
              </label>
              <label className="inline-flex items-center gap-2">
                <input type="radio" name="assign-mode" checked={mode === 'students'} onChange={() => setMode('students')} /> Chosen students
              </label>
            </div>
          </fieldset>

          {mode === 'cohort' ? (
            <div>
              <label htmlFor="assign-cohort" className="sr-only">
                Cohort
              </label>
              <select id="assign-cohort" className="field" value={cohort} onChange={(e) => setCohort(e.target.value)} required>
                <option value="">Pick a cohort…</option>
                {cohorts.data!.map((c) => {
                  const n = students.data!.filter((s) => s.cohort === c.id).length;
                  return (
                    <option key={c.id} value={c.id}>
                      {c.id} ({n} student{n === 1 ? '' : 's'})
                    </option>
                  );
                })}
              </select>
            </div>
          ) : (
            <ul className="max-h-56 divide-y divide-line overflow-y-auto rounded-md border border-line text-sm" aria-label="Students">
              {students.data!.length === 0 && <li className="px-3 py-2 text-ink-2">No students yet.</li>}
              {students.data!.map((s) => (
                <li key={s.userid}>
                  <label className={cn('flex items-center gap-2 px-3 py-1.5', has.has(s.userid) && 'text-ink-2')}>
                    <input type="checkbox" disabled={has.has(s.userid)} checked={picked.has(s.userid)} onChange={() => togglePick(s.userid)} />
                    <span className="data">{s.username}</span>
                    <span className="text-ink-2">{s.cohort}</span>
                    {has.has(s.userid) && <span className="ml-auto text-xs">has this lab</span>}
                  </label>
                </li>
              ))}
            </ul>
          )}

          <div>
            <label htmlFor="assign-end" className="field-label">
              Ends on <span className="font-normal text-ink-2">(optional)</span>
            </label>
            <input id="assign-end" type="date" className="field w-48" min={today()} value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            <p className="mt-1 text-xs text-ink-2">Machines shut down at the end of that day. Leave empty to keep the labs until you delete them.</p>
          </div>

          <fieldset className="space-y-3 rounded-md border border-line p-3 text-sm">
            <legend className="px-1 text-xs font-medium uppercase tracking-wide text-ink-2">Course points & lab limit</legend>
            <div>
              <label htmlFor="assign-pts-mode" className="field-label">
                Student point allocation ({bpVmCount} {bpVmCount === 1 ? 'VM' : 'VMs'} × {bpHoursPerVm}h = {defaultCoursePts.toLocaleString()} pts)
              </label>
              <select
                id="assign-pts-mode"
                className="field"
                value={pointsMode}
                onChange={(e) => setPointsMode(e.target.value as typeof pointsMode)}
              >
                <option value="ensure_course">Ensure at least course budget (top up if lower)</option>
                <option value="add">Add points on top of existing balance (+)</option>
                <option value="set">Set exact student balance (=)</option>
                <option value="none">Do not change student points</option>
              </select>
            </div>
            {pointsMode !== 'none' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="assign-pts-val" className="field-label">
                    Points <span className="font-normal text-ink-2">(1 pt = 15m)</span>
                  </label>
                  <input
                    id="assign-pts-val"
                    type="number"
                    min={0}
                    max={1000000}
                    step="any"
                    className="field data"
                    value={effectivePtsStr}
                    onChange={(e) => setCustomPoints(e.target.value)}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="assign-hrs-val" className="field-label">
                    Total VM-hours
                  </label>
                  <input
                    id="assign-hrs-val"
                    type="number"
                    min={0}
                    max={250000}
                    step="any"
                    className="field data"
                    value={effectivePtsStr === '' ? '' : String(Math.round(((Number(effectivePtsStr) || 0) / POINTS_PER_HOUR) * 100) / 100)}
                    onChange={(e) => {
                      const v = e.target.value;
                      setCustomPoints(v === '' ? '' : String(Math.round((Number(v) || 0) * POINTS_PER_HOUR * 100) / 100));
                    }}
                  />
                </div>
              </div>
            )}
            <div>
              <label htmlFor="assign-lab-cap" className="field-label">
                Per-lab point cap <span className="font-normal text-ink-2">(optional)</span>
              </label>
              <input
                id="assign-lab-cap"
                type="number"
                min={1}
                max={1000000}
                step="any"
                className="field data w-48"
                placeholder="No separate cap"
                value={labQuotaPts}
                onChange={(e) => setLabQuotaPts(e.target.value)}
              />
            </div>
          </fieldset>

          <fieldset className="space-y-2 rounded-md border border-line p-3 text-sm">
            <legend className="px-1 text-xs font-medium uppercase tracking-wide text-ink-2">Placement & scaling</legend>
            <label className="flex items-start gap-2">
              <input type="radio" name="assign-ondemand" className="mt-1" checked={onDemand} onChange={() => setOnDemand(true)} />
              <span>
                <span className="font-medium">On-demand (recommended)</span>
                <span className="block text-xs text-ink-2">
                  Uses 0 RAM and 0 disk now. Each lab clones onto an available online node when the student clicks Launch Lab, and reclaims when idle so extra nodes can shut off.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" name="assign-ondemand" className="mt-1" checked={!onDemand} onChange={() => setOnDemand(false)} />
              <span>
                <span className="font-medium">Pre-provision onto online nodes now</span>
                <span className="block text-xs text-ink-2">Clones every student’s machines immediately in a background job (good right before an exam).</span>
              </span>
            </label>
            <label className="flex items-center gap-2 pt-1 text-xs text-ink-2">
              <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
              Pin labs on their node (do not auto-reclaim stopped VMs)
            </label>
          </fieldset>

          {check.data && (
            <div className="space-y-2 rounded-md bg-surface-2 px-3 py-2 text-sm">
              <p>
                {targets.length} new lab{targets.length === 1 ? '' : 's'} × {gib(check.data.memoryMiB)} = <strong>{gib(need)}</strong> of memory while running.
              </p>
              {check.data.capacity.map((c) => (
                <p key={c.node} className={cn(c.templatesHere && c.fitsEmpty < targets.length && 'text-warn-ink')}>
                  <span className="data">{c.node}</span>: room for {c.fitsNow} running now, {c.fitsEmpty} when empty
                  {!c.templatesHere && ' (templates not here)'}
                </p>
              ))}
              {check.data.warnings.length > 0 && (
                <ul className="list-disc pl-4 text-warn-ink">
                  {check.data.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
              <p className="text-ink-2">Labs are created stopped. Memory is only used while machines run.</p>
            </div>
          )}

          {assign.isError && <Alert>{explain(assign.error)}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!targets.length || assign.isPending}>
              {assign.isPending && <Loader2 className="animate-spin" />}
              Create {targets.length || ''} lab{targets.length === 1 ? '' : 's'}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
