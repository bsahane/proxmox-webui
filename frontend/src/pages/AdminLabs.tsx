import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Loader2, Play, Plus, RefreshCw, RotateCcw, Square, Timer, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, StatusDot } from '@/components/machine';
import { cn } from '@/lib/utils';
import { openConsoleWindow } from '@/lib/lab';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { Alert, Loading } from '@/pages/Admin';
import { Modal } from '@/pages/AdminStudents';
import type { Lab, LabAction } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const th = 'px-3 py-2.5 font-medium';
const td = 'px-3 py-2.5 align-top';
const gib = (mib: number) => `${(mib / 1024).toFixed(mib % 1024 ? 1 : 0)} GiB`;

const jobActive = (l: Lab) => l.job_status === 'queued' || l.job_status === 'running';

function labState(l: Lab): { label: string; tone: string; dot: string; busy?: boolean } {
  if (l.status === 'ready') return { label: 'Ready', tone: '', dot: 'bg-ok' };
  if (l.status === 'failed') return { label: 'Failed', tone: 'text-danger', dot: 'bg-danger' };
  const doing = l.status === 'destroying' ? 'Deleting' : 'Provisioning';
  if (jobActive(l)) return { label: `${doing}…`, tone: 'text-warn-ink', dot: 'bg-warn', busy: true };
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
  const [idleOnly, setIdleOnly] = useState(false);
  const idle = useQuery({ queryKey: ['labs-idle', IDLE_DAYS], queryFn: () => proxmoxApi.idleLabs(IDLE_DAYS), enabled: idleOnly, staleTime: 60_000 });
  const idleById = new Map((idle.data ?? []).map((l) => [l.id, l.last_started]));

  if (labs.isError)
    return (
      <div className="mt-6">
        <Alert>{explain(labs.error)}</Alert>
      </div>
    );
  if (!labs.data) return <Loading>Loading labs…</Loading>;

  const cohorts = [...new Set(labs.data.map((l) => l.cohort).filter((c): c is string => Boolean(c)))].sort();
  const shown = labs.data.filter((l) => (!cohort || l.cohort === cohort) && (!idleOnly || (idle.data !== undefined && idleById.has(l.id))));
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
        {idleOnly && idle.isFetching && <Loader2 className="h-4 w-4 animate-spin text-ink-2" aria-label="Checking when labs were last started" />}
        {ids.length > 0 && <BulkBar ids={ids} onDone={() => setSelected(new Set())} />}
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
      ) : (
        <div className={cn(panel, 'overflow-x-auto')}>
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
                <th scope="col" className={th}>Machines</th>
                <th scope="col" className={cn(th, 'whitespace-nowrap')}>Auto-stop</th>
                <th scope="col" className={th}>Ends</th>
                <th scope="col" className={cn(th, 'hidden sm:table-cell')}>Network</th>
                <th scope="col" className={th}>Status</th>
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
                    <td className={cn(td, 'data whitespace-nowrap text-ink-2')}>{l.autostop_at ? clock(l.autostop_at) : '—'}</td>
                    <td className={cn(td, 'data whitespace-nowrap', l.ends_at && Date.parse(l.ends_at) <= Date.now() ? 'text-danger' : 'text-ink-2')}>
                      {l.ends_at ? (
                        <>
                          {shortDate(l.ends_at)}
                          {Date.parse(l.ends_at) <= Date.now() && <span className="block font-sans text-xs">ended</span>}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className={cn(td, 'data hidden text-ink-2 sm:table-cell')}>
                      <span className="text-ink">{l.network.cidr}</span>
                      <span className="block text-xs">{l.network.domain}</span>
                      <span className="block text-xs">
                        {l.vnet} on {l.node}
                      </span>
                    </td>
                    <td className={cn(td, 'whitespace-nowrap', st.tone)}>
                      <span className="inline-flex items-center gap-2">
                        <StatusDot className={st.dot} busy={st.busy} />
                        {st.label}
                      </span>
                      {idleOnly && idleById.has(l.id) && <span className="block text-xs text-ink-2">{lastUsed(idleById.get(l.id)!)}</span>}
                      {l.status !== 'ready' && l.job_id && (
                        <Link to="/admin/jobs" className="block text-xs text-ink-2 underline hover:text-ink">
                          See job
                        </Link>
                      )}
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

type Confirmable = 'destroy' | 'reprovision' | 'rebuild' | 'stop';

/** Exam day: Rebuild → Start → Auto-stop on one selection; class actions keep it so they can be chained. */
function BulkBar({ ids, onDone }: { ids: number[]; onDone: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState<Confirmable | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [stopOpen, setStopOpen] = useState(false);
  const [minutes, setMinutes] = useState(210);
  const [endOpen, setEndOpen] = useState(false);
  const [endDate, setEndDate] = useState('');
  const [noEnd, setNoEnd] = useState(false);
  const run = useMutation({
    mutationFn: ({ action, minutes, endsAt }: { action: LabAction; minutes?: number; endsAt?: string | null }) =>
      proxmoxApi.labAction(ids, action, { minutes, endsAt }),
    onSuccess: (r, { action, endsAt }) => {
      qc.invalidateQueries({ queryKey: ['labs'] });
      qc.invalidateQueries({ queryKey: ['jobs'] });
      if (action === 'destroy' || action === 'reprovision') {
        onDone();
        navigate('/admin/jobs');
        return;
      }
      const skipped = r.skipped ? ` ${r.skipped} lab${r.skipped === 1 ? ' isn’t' : 's aren’t'} ready and ${r.skipped === 1 ? 'was' : 'were'} skipped.` : '';
      setStopOpen(false);
      setEndOpen(false);
      if (action === 'setEnd') {
        setNote(endsAt ? `${n} end on ${shortDate(endsAt)}. Their machines shut down that night.` : `${n} no longer have an end date.`);
        return;
      }
      setNote(
        action === 'autostop'
          ? `${r.machines} machines will shut down at ${clock(r.stopAt!)}.${skipped}`
          : `${action === 'rebuild' ? 'Rebuild' : action === 'start' ? 'Start' : 'Stop'} queued.${skipped}`,
      );
    },
  });
  const act = (action: LabAction, opts: { minutes?: number; endsAt?: string | null } = {}) => {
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
    <div className={cn(panel, 'flex w-full flex-wrap items-center gap-2 px-3 py-2')} role="toolbar" aria-label="Selected labs">
      <span className="mr-1 text-sm font-medium">{ids.length} selected</span>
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
      {run.isError && !stopOpen && !endOpen && <span className="w-full text-sm text-danger">{explain(run.error)}</span>}
      {confirm && (
        <ConfirmDialog
          tone="day"
          open
          onOpenChange={(o) => !o && setConfirm(null)}
          title={dialogs[confirm].title}
          body={dialogs[confirm].body}
          confirmLabel={dialogs[confirm].label}
          onConfirm={() => act(confirm)}
        />
      )}
    </div>
  );
}

/* ── Assign ─────────────────────────────────────────────────────────────── */

function AssignBlueprint({ labs }: { labs: Lab[] }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [blueprintId, setBlueprintId] = useState<number | null>(null);
  const [mode, setMode] = useState<'cohort' | 'students'>('cohort');
  const [cohort, setCohort] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [endDate, setEndDate] = useState('');

  const blueprints = useQuery({ queryKey: ['blueprints'], queryFn: () => proxmoxApi.blueprints(), enabled: open });
  const students = useQuery({ queryKey: ['students'], queryFn: () => proxmoxApi.students(), enabled: open });
  const cohorts = useQuery({ queryKey: ['cohorts'], queryFn: () => proxmoxApi.cohorts(), enabled: open });
  const bp = blueprints.data?.find((b) => b.id === blueprintId) ?? blueprints.data?.[0];
  const check = useQuery({ queryKey: ['blueprint-check', bp?.id, bp?.version], queryFn: () => proxmoxApi.checkBlueprint(bp!.spec), enabled: open && Boolean(bp) });

  const has = new Set(labs.filter((l) => l.blueprint_id === bp?.id).map((l) => l.username));
  const targets = (mode === 'cohort' ? (students.data ?? []).filter((s) => s.cohort === cohort).map((s) => s.userid) : [...picked]).filter((u) => !has.has(u));

  const assign = useMutation({
    mutationFn: () => {
      const endsAt = endDate ? endOfDay(endDate) : null;
      return proxmoxApi.assignLabs(mode === 'cohort' ? { blueprintId: bp!.id, cohort, endsAt } : { blueprintId: bp!.id, users: targets, endsAt });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['labs'] });
      qc.invalidateQueries({ queryKey: ['jobs'] });
      setOpen(false);
      navigate('/admin/jobs');
    },
  });

  const reset = (o: boolean) => {
    setOpen(o);
    if (o) {
      setPicked(new Set());
      setCohort('');
      setEndDate('');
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
            <select id="assign-bp" className="field" value={bp?.id} onChange={(e) => setBlueprintId(Number(e.target.value))}>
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
