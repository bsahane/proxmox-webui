import { useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Clock, Coins, Loader2, Minus, MonitorPlay, PauseCircle, Play, Plus, Power, Search, Server } from 'lucide-react';
import { Masthead } from '@/components/masthead';
import { ActionError, ConfirmDialog, MachineActions, MachineStatus } from '@/components/machine';
import { Button } from '@/components/ui/button';
import {
  DEFAULT_AUTOSTOP_MIN,
  MAX_AUTOSTOP_MIN,
  computeLivePoints,
  formatBytes,
  formatClock,
  formatDuration,
  formatPoints,
  labDeadline,
  openConsoleWindow,
  useLabNetworks,
  useMachineAction,
  useMyFleet,
  useNow,
  useSchedules,
} from '@/lib/lab';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { Machine, StudentLabSummary } from '@/types/proxmox';

const isUp = (m: Machine) => m.status === 'running' || m.status === 'paused';

export default function Dashboard() {
  const fleet = useMyFleet();
  const list = useMemo(() => fleet.data?.machines ?? [], [fleet.data?.machines]);
  const assignedLabs = useMemo(() => fleet.data?.labs ?? [], [fleet.data?.labs]);
  const pendingLabs = useMemo(
    () => assignedLabs.filter((l) => l.status !== 'ready' || !list.some((m) => m.pool === l.pool)),
    [assignedLabs, list],
  );
  const schedules = useSchedules(list.length ? list : undefined);
  const networks = useLabNetworks(list.length ? list : undefined);
  const [filter, setFilter] = useState('');

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return list;
    return list.filter((m) => m.name.toLowerCase().includes(q) || String(m.vmid).includes(q) || m.pool?.includes(q));
  }, [list, filter]);

  const groups = useMemo(() => {
    const byPool = new Map<string, Machine[]>();
    for (const m of shown) byPool.set(m.pool ?? '', [...(byPool.get(m.pool ?? '') ?? []), m]);
    return [...byPool.entries()];
  }, [shown]);

  const running = list.filter(isUp).length;
  const now = useNow(running > 0 ? 1000 : 15_000);
  const livePoints = computeLivePoints(fleet.data?.points, running, fleet.dataUpdatedAt, now);
  const labByPool = useMemo(() => new Map(assignedLabs.map((l) => [l.pool, l])), [assignedLabs]);

  return (
    <div className="min-h-screen">
      <Masthead />
      <main className="mx-auto max-w-6xl px-4 pb-16 pt-8 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Lab environment</h1>
            <p className="mt-1 text-ink-2">
              {fleet.isLoading
                ? 'Loading your labs…'
                : list.length === 0 && pendingLabs.length > 0
                  ? `${pendingLabs.length} on-demand ${pendingLabs.length === 1 ? 'lab' : 'labs'} ready to launch`
                  : `${list.length} ${list.length === 1 ? 'machine' : 'machines'} · ${running} running`}
            </p>
          </div>
          {list.length > 0 && <LabControls machines={list} pointsExhausted={Boolean(livePoints?.exhausted)} />}
        </div>

        {livePoints && <PointsBanner live={livePoints} />}
        {list.length > 0 && <AutoStop machines={list} schedules={schedules} />}

        {pendingLabs.length > 0 && (
          <section className="mt-6 space-y-3" aria-label="On-demand labs">
            {pendingLabs.map((lab) => (
              <OnDemandLabCard key={lab.id} lab={lab} pointsExhausted={Boolean(livePoints?.exhausted)} />
            ))}
          </section>
        )}

        {list.length > 8 && (
          <div className="relative mt-6 max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
            <input
              type="search"
              className="field pl-9"
              placeholder="Filter by name, ID or pool"
              aria-label="Filter machines"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
        )}

        {(fleet.isLoading || fleet.isError || list.length > 0 || pendingLabs.length === 0) && (
        <section className="mt-6 overflow-hidden rounded-lg border border-line bg-surface shadow-panel" aria-label="Machines">
          {fleet.isLoading ? (
            <SkeletonRows />
          ) : fleet.isError ? (
            <Notice
              icon={<AlertCircle className="h-5 w-5 text-danger" />}
              title="Couldn’t load your machines"
              body={explain(fleet.error)}
              action={<Button onClick={() => fleet.refetch()}>Try again</Button>}
            />
          ) : list.length === 0 ? (
            <Notice
              icon={<Server className="h-5 w-5 text-ink-2" />}
              title="No lab machines yet"
              body="Your account doesn’t have any labs assigned yet. Ask your instructor to assign a blueprint, then refresh this page."
            />
          ) : shown.length === 0 ? (
            <Notice
              title="No machines match"
              body={`Nothing matches “${filter}”.`}
              action={<Button onClick={() => setFilter('')}>Clear filter</Button>}
            />
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-medium sm:px-5">Machine</th>
                  <th scope="col" className="hidden px-4 py-2.5 font-medium sm:table-cell">Status</th>
                  <th scope="col" className="hidden px-4 py-2.5 font-medium lg:table-cell">Usage</th>
                  <th scope="col" className="px-4 py-2.5 sm:px-5">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              {groups.map(([pool, ms]) => {
                const net = pool ? networks.data?.[pool] : undefined;
                const prefix = net?.cidr.split('/')[1] ?? null;
                const labInfo = pool ? labByPool.get(pool) : undefined;
                const labCapExhausted =
                  labInfo?.quota_seconds !== null &&
                  labInfo?.quota_seconds !== undefined &&
                  (labInfo.used_seconds ?? 0) >= labInfo.quota_seconds;
                const blockStart = Boolean(livePoints?.exhausted || labCapExhausted);
                const blockReason = livePoints?.exhausted
                  ? '0 points remaining — ask your instructor to add points'
                  : labCapExhausted
                    ? 'This lab has reached its allocated point limit'
                    : undefined;
                return (
                  <tbody key={pool} className="divide-y divide-line border-b border-line last:border-b-0">
                    {(groups.length > 1 || net || labInfo?.quota_points != null) && (
                      <tr className="bg-canvas">
                        <th colSpan={4} scope="rowgroup" className="px-4 py-2 text-sm font-semibold sm:px-5">
                          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                            <span>
                              {pool || 'No pool'} <span className="font-normal text-ink-2">· {ms.length}</span>
                              {labInfo?.quota_points != null && (
                                <span className={`data ml-2 text-xs font-normal ${labCapExhausted ? 'text-danger' : 'text-ink-2'}`}>
                                  · lab quota {formatPoints(labInfo.used_points ?? 0)} / {formatPoints(labInfo.quota_points)} pts used
                                </span>
                              )}
                            </span>
                            {net && (
                              <span className="data text-xs font-normal text-ink-2">
                                {net.cidr} · {net.domain}
                                {net.gateway && ` · gw ${net.gateway}`}
                              </span>
                            )}
                          </div>
                        </th>
                      </tr>
                    )}
                    {ms.map((m) => (
                      <MachineRow
                        key={m.id}
                        m={m}
                        ip={net?.machines[m.name] ?? null}
                        prefix={prefix}
                        domain={net?.domain ?? null}
                        startDisabled={blockStart}
                        startDisabledReason={blockReason}
                      />
                    ))}
                  </tbody>
                );
              })}
            </table>
          )}
        </section>
        )}
      </main>
    </div>
  );
}

function PointsBanner({ live }: { live: NonNullable<ReturnType<typeof computeLivePoints>> }) {
  const toneClass = live.exhausted
    ? 'border-danger bg-danger-soft text-danger'
    : live.low
      ? 'border-warn bg-warn-soft'
      : 'border-line bg-surface';

  return (
    <div className={`mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-4 py-3 text-sm sm:px-5 ${toneClass}`}>
      <span className="flex items-center gap-2 font-medium">
        {live.runningVms > 0 ? (
          <Coins className={`h-4 w-4 ${live.exhausted ? 'text-danger' : live.low ? 'text-warn-ink' : 'text-accent'}`} aria-hidden />
        ) : (
          <PauseCircle className={`h-4 w-4 ${live.exhausted ? 'text-danger' : 'text-ok'}`} aria-hidden />
        )}
        Points
      </span>

      <span className="data font-semibold">
        {formatPoints(live.points)} pts
        <span className={`font-normal ${live.exhausted ? 'text-danger' : 'text-ink-2'}`}>
          {' '}
          ({formatDuration(live.balanceSeconds)} VM time · 1 pt = 15 min)
        </span>
      </span>

      <span className={`flex-1 ${live.exhausted ? 'text-danger' : live.low ? 'text-warn-ink' : 'text-ink-2'}`}>
        {live.exhausted ? (
          'Out of points — running machines shut down automatically. Ask your instructor to add points.'
        ) : live.runningVms > 0 ? (
          <>
            Burning <strong className="data font-medium text-ink">{live.burnPointsPerHour} pts/hr</strong> across {live.runningVms} running{' '}
            {live.runningVms === 1 ? 'VM' : 'VMs'} (<strong className="data font-medium text-ink">{formatClock(live.wallSeconds ?? 0)}</strong>{' '}
            left at current usage). Stop unused VMs to save points.
          </>
        ) : (
          'Paused — all VMs are stopped, saving your points and remaining lab time.'
        )}
      </span>
    </div>
  );
}

function OnDemandLabCard({ lab, pointsExhausted }: { lab: StudentLabSummary; pointsExhausted: boolean }) {
  const qc = useQueryClient();
  const launch = useMutation({
    mutationFn: () => proxmoxApi.launchLab(lab.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['machines'] }),
  });

  const labCapExhausted = lab.quota_seconds != null && (lab.used_seconds ?? 0) >= lab.quota_seconds;
  const blockedByPoints = pointsExhausted || labCapExhausted;
  const busy = launch.isPending || lab.status === 'provisioning' || lab.status === 'waiting_for_node' || lab.status === 'reclaiming';
  const statusMsg =
    lab.status === 'waiting_for_node'
      ? 'Starting an additional Proxmox lab server — your machines will launch automatically once it comes online (usually 2–3 minutes).'
      : lab.status === 'provisioning'
        ? `Preparing your isolated network and cloning ${lab.planned_machines.length} machines${lab.node_name ? ` on ${lab.node_name}` : ''} (about 15–30 seconds)…`
        : lab.status === 'reclaiming'
          ? 'Cleaning up previous session…'
          : null;

  return (
    <div className="rounded-lg border border-line bg-surface p-4 shadow-panel sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="text-base font-semibold">{lab.blueprint_name}</h2>
            <span className="data text-xs text-ink-2">{lab.pool}</span>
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

        <Button
          variant="primary"
          disabled={busy || blockedByPoints}
          title={
            pointsExhausted
              ? '0 points remaining — ask your instructor to add points'
              : labCapExhausted
                ? 'This lab has reached its allocated point limit'
                : undefined
          }
          onClick={() => launch.mutate()}
        >
          {busy ? <Loader2 className="animate-spin" /> : <Play />}
          {lab.status === 'waiting_for_node'
            ? 'Waking server…'
            : lab.status === 'provisioning' || launch.isPending
              ? 'Launching…'
              : lab.status === 'failed'
                ? 'Retry launch'
                : 'Launch lab'}
        </Button>
      </div>

      {statusMsg && (
        <p className="mt-3 flex items-center gap-2 text-sm text-ink-2">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent" aria-hidden />
          {statusMsg}
        </p>
      )}
      {(launch.isError || (lab.status === 'failed' && lab.launch_error)) && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {launch.isError ? explain(launch.error) : lab.launch_error}
        </p>
      )}
    </div>
  );
}

function MachineRow({
  m,
  ip,
  prefix,
  domain,
  startDisabled,
  startDisabledReason,
}: {
  m: Machine;
  ip: string | null;
  prefix: string | null;
  domain: string | null;
  startDisabled?: boolean;
  startDisabledReason?: string;
}) {
  const act = useMachineAction(m);
  const up = isUp(m);
  return (
    <>
      <tr className="align-middle">
        <td className="px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium">{m.name}</span>
            {ip && (
              <span className="data text-xs text-ink-2">
                {ip}
                {prefix ? `/${prefix}` : ''}
              </span>
            )}
          </div>
          <div className="data mt-0.5 text-xs text-ink-2">
            {m.type === 'qemu' ? 'VM' : 'CT'} {m.vmid} · {m.node}
            {domain && ` · ${m.name}.${domain}`}
          </div>
          <MachineStatus m={m} pending={act.pending} className="mt-1 text-xs text-ink-2 sm:hidden" />
        </td>
        <td className="hidden px-4 py-3 sm:table-cell">
          <MachineStatus m={m} pending={act.pending} />
        </td>
        <td className="data hidden px-4 py-3 text-xs text-ink-2 lg:table-cell">
          {up ? (
            <>
              CPU {Math.round((m.cpu ?? 0) * 100)}% of {m.maxcpu} · {formatBytes(m.mem)} / {formatBytes(m.maxmem)}
              <br />
              Up {formatDuration(m.uptime ?? 0)}
            </>
          ) : (
            '—'
          )}
        </td>
        <td className="px-4 py-3 sm:px-5">
          <div className="flex items-center justify-end gap-1.5">
            <Button
              size="sm"
              variant="primary"
              disabled={!up}
              title={up ? undefined : 'Start the machine to open its console'}
              onClick={() => openConsoleWindow(m)}
            >
              <MonitorPlay />
              <span className="sr-only sm:not-sr-only">Console</span>
            </Button>
            <MachineActions m={m} act={act} compact startDisabled={startDisabled} startDisabledReason={startDisabledReason} />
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
function LabControls({ machines, pointsExhausted }: { machines: Machine[]; pointsExhausted: boolean }) {
  const qc = useQueryClient();
  const [confirmStop, setConfirmStop] = useState(false);
  const stopped = machines.filter((m) => m.status === 'stopped');
  const up = machines.filter(isUp);

  const bulk = useMutation({
    mutationFn: async (action: 'start' | 'shutdown') => {
      const targets = action === 'start' ? stopped : up;
      const sched = await proxmoxApi.schedules(machines.map((m) => m.vmid)).catch(() => null);
      const deadline = labDeadline(sched ?? undefined);
      const mins = deadline
        ? Math.max(15, Math.round((deadline.getTime() - Date.now()) / 60_000))
        : DEFAULT_AUTOSTOP_MIN;
      const results = await Promise.allSettled(
        targets.map(async (m) => {
          await proxmoxApi.power(m, action);
          if (!sched?.enabled) return;
          await (action === 'start' ? proxmoxApi.setAutoStop(m, mins) : proxmoxApi.cancelAutoStop(m)).catch(() => {});
        }),
      );
      const failed = results.filter((r) => r.status === 'rejected').length;
      if (failed) throw new Error(`${failed} of ${targets.length} machines didn’t respond. Check them in the list.`);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['machines'] });
      qc.invalidateQueries({ queryKey: ['schedules'] });
    },
  });

  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex gap-2">
        <Button
          disabled={bulk.isPending || stopped.length === 0 || pointsExhausted}
          title={pointsExhausted ? '0 points remaining — ask your instructor to add points' : undefined}
          onClick={() => bulk.mutate('start')}
        >
          {bulk.isPending && bulk.variables === 'start' ? <Loader2 className="animate-spin" /> : <Play />}
          Start all
        </Button>
        <Button disabled={bulk.isPending || up.length === 0} onClick={() => setConfirmStop(true)}>
          {bulk.isPending && bulk.variables === 'shutdown' ? <Loader2 className="animate-spin" /> : <Power />}
          Shut down all
        </Button>
      </div>
      {bulk.isError && (
        <p className="text-sm text-danger" role="alert">
          {explain(bulk.error)}
        </p>
      )}
      {confirmStop && (
        <ConfirmDialog
          tone="day"
          open
          onOpenChange={setConfirmStop}
          title={`Shut down ${up.length} running ${up.length === 1 ? 'machine' : 'machines'}?`}
          body="Each machine gets a clean shutdown. Save your work in every console first."
          confirmLabel="Shut down all"
          onConfirm={() => bulk.mutate('shutdown')}
        />
      )}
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
  if (unavailable) {
    body = <span className="text-ink-2">Off on this server. Machines keep running until you shut them down.</span>;
  } else if (running.length === 0) {
    body = (
      <span className="text-ink-2">
        Starting a machine sets a {DEFAULT_AUTOSTOP_MIN / 60}-hour timer so the lab doesn’t run all night.
      </span>
    );
  } else if (!deadline) {
    body = (
      <>
        <span className="flex-1">Running machines won’t stop on their own.</span>
        <Button size="sm" disabled={set.isPending} onClick={() => set.mutate(DEFAULT_AUTOSTOP_MIN)}>
          Stop after {DEFAULT_AUTOSTOP_MIN / 60} h
        </Button>
      </>
    );
  } else {
    body = (
      <>
        <span className="flex-1">
          Running machines shut down in <strong className="font-semibold tabular-nums">{formatDuration(remainingMin * 60)}</strong>
          <span className="text-ink-2"> · at {deadline.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
        </span>
        <div className="flex items-center gap-1" role="group" aria-label="Adjust auto-stop">
          <Button
            size="sm"
            disabled={set.isPending || remainingMin <= STEP_MIN}
            onClick={() => set.mutate(clamp(remainingMin - STEP_MIN))}
            aria-label={`Shut down ${STEP_MIN} minutes sooner`}
          >
            <Minus /> {STEP_MIN} min
          </Button>
          <Button
            size="sm"
            disabled={set.isPending || remainingMin >= MAX_AUTOSTOP_MIN}
            onClick={() => set.mutate(clamp(remainingMin + STEP_MIN))}
            aria-label={`Keep running ${STEP_MIN} minutes longer`}
          >
            <Plus /> {STEP_MIN} min
          </Button>
        </div>
      </>
    );
  }

  const soon = deadline && running.length > 0 && remainingMin <= 15;
  return (
    <div
      className={`mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-4 py-3 text-sm sm:px-5 ${
        soon ? 'border-warn bg-warn-soft' : 'border-line bg-surface'
      }`}
    >
      <span className="flex items-center gap-2 font-medium">
        <Clock className={`h-4 w-4 ${soon ? 'text-warn-ink' : 'text-ink-2'}`} aria-hidden />
        Auto-stop
      </span>
      {body}
      {set.isError && (
        <span className="w-full text-danger" role="alert">
          {explain(set.error)}
        </span>
      )}
    </div>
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
