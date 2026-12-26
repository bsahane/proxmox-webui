import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  ChevronRight,
  Copy,
  Edit3,
  Loader2,
  PauseCircle,
  Play,
  Plus,
  Power,
  PowerOff,
  RefreshCw,
  Server,
  Trash2,
  Zap,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Meter } from '@/components/ui/meter';
import { ConfirmDialog, StatusDot } from '@/components/machine';
import { formatBytes, loadTone } from '@/lib/lab';
import { pushToast } from '@/lib/ui-store';
import { cn, copyText } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { Alert, Loading, Section, Modal } from '@/components/ui/feedback';
import type { AutoscaleSettings, PowerDriver, ProxmoxNodeItem } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const th = 'px-3 py-2.5 font-medium';
const td = 'px-3 py-2.5 align-top';

const DRIVER_LABELS: Record<PowerDriver, string> = {
  none: 'Manual',
  wol: 'Wake-on-LAN',
  redfish: 'Redfish BMC',
  ipmi: 'IPMI',
  webhook: 'Webhook',
};

function nodeBadge(n: ProxmoxNodeItem): { label: string; dot: string; tone: string; busy?: boolean } {
  if (n.power_state === 'waking') return { label: 'Waking…', dot: 'bg-warn', tone: 'text-warn-ink', busy: true };
  if (n.power_state === 'shutting_down') return { label: 'Shutting down…', dot: 'bg-warn', tone: 'text-warn-ink', busy: true };
  if (n.power_state === 'offline') return { label: 'Offline (standby)', dot: 'bg-idle', tone: 'text-ink-2' };
  if (n.power_state === 'error') return { label: 'Error', dot: 'bg-danger', tone: 'text-danger' };
  if (n.sched_state === 'maintenance') return { label: 'Maintenance', dot: 'bg-warn', tone: 'text-warn-ink' };
  if (n.sched_state === 'draining') return { label: 'Draining', dot: 'bg-warn', tone: 'text-warn-ink' };
  return { label: 'Online', dot: 'bg-ok', tone: '' };
}

export default function AdminNodes() {
  const fleet = useQuery({
    queryKey: ['admin-nodes'],
    queryFn: () => proxmoxApi.nodesFleet(),
    refetchInterval: (q) =>
      q.state.data?.nodes.some((n) => n.power_state === 'waking' || n.power_state === 'shutting_down') ? 4_000 : 15_000,
  });

  if (fleet.isLoadingError)
    return (
      <div className="mt-6">
        <Alert>{explain(fleet.error)}</Alert>
      </div>
    );
  if (!fleet.data) return <Loading>Loading Proxmox nodes…</Loading>;

  const { nodes, autoscale, waiting_labs, assigned_labs, controllerSetup } = fleet.data;
  const onlineNodes = nodes.filter((n) => n.power_state === 'online');
  const totalOnlineCeiling = onlineNodes.reduce((s, n) => s + Math.floor(n.cached_maxmem * n.max_ram_ratio), 0);
  const totalOnlineUsed = onlineNodes.reduce((s, n) => s + n.cached_mem, 0);
  const ramPct = totalOnlineCeiling > 0 ? Math.min(100, Math.round((totalOnlineUsed / totalOnlineCeiling) * 100)) : 0;

  return (
    <div className="mt-6 space-y-6">
      <p className="text-ink-2">
        Register multiple standalone Proxmox VE servers to expand student capacity. New lab launches pack onto lower-priority nodes first so idle
        extra servers can drain and power off cleanly.
      </p>

      {/* Fleet Summary Bar */}
      <div className={cn(panel, 'grid gap-4 p-4 sm:grid-cols-3 sm:px-5')}>
        <div>
          <p className="text-xs uppercase tracking-wide text-ink-2">Active servers</p>
          <p className="mt-1 text-lg font-semibold">
            {onlineNodes.length} <span className="text-sm font-normal text-ink-2">of {nodes.length} online</span>
          </p>
          <p className="text-xs text-ink-2">
            {autoscale.enabled ? `Autoscale on (${autoscale.scaleUpRamPct}% up / ${autoscale.scaleDownRamPct}% down)` : 'Autoscale off (manual power)'}
          </p>
        </div>

        <div>
          <p className="text-xs uppercase tracking-wide text-ink-2">Online memory budget</p>
          <p className="data mt-1 text-lg font-semibold">
            {formatBytes(totalOnlineUsed)} <span className="text-sm font-normal text-ink-2">/ {formatBytes(totalOnlineCeiling)} ({ramPct}%)</span>
          </p>
          <Meter value={ramPct / 100} tone={ramPct >= autoscale.scaleUpRamPct ? 'warn' : 'calm'} className="mt-2" />
        </div>

        <div>
          <p className="text-xs uppercase tracking-wide text-ink-2">Student demand</p>
          <p className="mt-1 text-lg font-semibold">
            {nodes.reduce((s, n) => s + n.labs.ready + n.labs.provisioning, 0)}{' '}
            <span className="text-sm font-normal text-ink-2">materialized · {assigned_labs} on-demand</span>
          </p>
          {waiting_labs > 0 ? (
            <p className="text-xs font-medium text-warn-ink">{waiting_labs} lab(s) waiting for a server to finish waking</p>
          ) : (
            <p className="text-xs text-ink-2">0 labs waiting for capacity</p>
          )}
        </div>
      </div>

      {/* Toolbar & Nodes Table */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <AddOrEditNodeModal controllerSetup={controllerSetup} existingCount={nodes.length} />
          <Button variant="ghost" size="sm" onClick={() => fleet.refetch()} disabled={fleet.isFetching}>
            <RefreshCw className={cn(fleet.isFetching && 'animate-spin')} aria-hidden />
            Refresh fleet
          </Button>
        </div>

        {nodes.length === 0 ? (
          <div className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>
            <Server className="mx-auto mb-2 h-6 w-6" aria-hidden />
            No Proxmox nodes registered yet. Add your primary Proxmox server to begin.
          </div>
        ) : (
          <div className={cn(panel, 'relative overflow-x-auto')}>
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2">
                <tr>
                  <th scope="col" className={cn(th, 'pl-4')}>Node</th>
                  <th scope="col" className={th}>State</th>
                  <th scope="col" className={th}>Capacity</th>
                  <th scope="col" className={cn(th, 'hidden md:table-cell')}>Workloads & Templates</th>
                  <th scope="col" className={cn(th, 'hidden sm:table-cell')}>Power</th>
                  <th scope="col" className={cn(th, 'pr-4 text-right')}>Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {nodes.map((n) => (
                  <NodeRow key={n.id} node={n} controllerSetup={controllerSetup} totalNodes={nodes.length} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Autoscaling Policy Section */}
      <AutoscalePolicySection initial={autoscale} />
    </div>
  );
}

function NodeRow({ node: n, controllerSetup, totalNodes }: { node: ProxmoxNodeItem; controllerSetup: string; totalNodes: number }) {
  const qc = useQueryClient();
  const [confirmOff, setConfirmOff] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [rowErr, setRowErr] = useState<string | null>(null);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['admin-nodes'] });
    qc.invalidateQueries({ queryKey: ['readiness'] });
    qc.invalidateQueries({ queryKey: ['labs'] });
  };

  const probe = useMutation({
    mutationFn: () => proxmoxApi.probeNode(n.id, true),
    onSuccess: () => {
      setRowErr(null);
      invalidate();
    },
    onError: (e) => setRowErr(explain(e)),
  });

  const wake = useMutation({
    mutationFn: () => proxmoxApi.wakeNode(n.id),
    onSuccess: () => {
      setRowErr(null);
      invalidate();
    },
    onError: (e) => setRowErr(explain(e)),
  });

  const toggleDrain = useMutation({
    mutationFn: (schedState: 'online' | 'draining') => proxmoxApi.updateNode(n.id, { schedState }),
    onSuccess: () => {
      setRowErr(null);
      invalidate();
    },
    onError: (e) => setRowErr(explain(e)),
  });

  const shutdown = useMutation({
    mutationFn: () => proxmoxApi.shutdownNode(n.id, false),
    onSuccess: () => {
      setRowErr(null);
      invalidate();
    },
    onError: (e) => setRowErr(explain(e)),
  });

  const remove = useMutation({
    mutationFn: () => proxmoxApi.deleteNode(n.id),
    onSuccess: () => {
      setRowErr(null);
      invalidate();
    },
    onError: (e) => setRowErr(explain(e)),
  });

  const st = nodeBadge(n);
  const ceiling = Math.floor(n.cached_maxmem * n.max_ram_ratio);
  const usedRatio = ceiling > 0 ? Math.min(1, n.cached_mem / ceiling) : 0;

  return (
    <>
      <tr>
        <td className={cn(td, 'pl-4')}>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium">{n.name}</span>
            {n.is_primary && (
              <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-ink">Primary</span>
            )}
            <span className="data text-xs text-ink-2">#{n.priority}</span>
          </div>
          <div className="data mt-0.5 text-xs text-ink-2">
            {n.slug} · {n.host}:{n.port} ({n.pve_node})
          </div>
          {!n.has_token && (
            <p className="mt-1 text-xs text-warn-ink">No controller token — add one via Edit for on-demand launches</p>
          )}
        </td>

        <td className={cn(td, 'whitespace-nowrap', st.tone)}>
          <span className="inline-flex items-center gap-2">
            <StatusDot className={st.dot} busy={st.busy} />
            {st.label}
          </span>
          {n.last_error && <p className="mt-1 max-w-xs whitespace-normal text-xs text-danger">{n.last_error}</p>}
        </td>

        <td className={td}>
          {n.cached_maxmem > 0 ? (
            <div className="space-y-1">
              <div className="data text-xs">
                {formatBytes(n.cached_mem)} / {formatBytes(ceiling)}{' '}
                <span className="text-ink-2">({Math.round(n.max_ram_ratio * 100)}% of {formatBytes(n.cached_maxmem)})</span>
              </div>
              <Meter value={usedRatio} tone={loadTone(usedRatio)} className="w-28" />
              <div className="data text-xs text-ink-2">
                CPU {Math.round(n.cached_cpu * 100)}% of {n.cached_maxcpu}
              </div>
            </div>
          ) : (
            <span className="text-xs text-ink-2">Unknown until probed</span>
          )}
        </td>

        <td className={cn(td, 'hidden md:table-cell')}>
          <div className="text-xs">
            <span className="font-medium">{n.labs.ready}</span> ready
            {n.labs.provisioning > 0 && <span className="text-warn-ink"> · {n.labs.provisioning} starting</span>}
            {n.foreign_guests > 0 && (
              <span className="text-ink-2" title="Non-Exam-Lab VMs running on this host prevent auto-shutdown">
                {' '}
                · {n.foreign_guests} non-lab VM{n.foreign_guests === 1 ? '' : 's'}
              </span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            {n.ready_blueprints.length > 0 ? (
              n.ready_blueprints.map((bp) => (
                <span key={bp} className="data rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink-2">
                  {bp}
                </span>
              ))
            ) : (
              <span className="text-xs text-ink-2">{n.templates_count} template{n.templates_count === 1 ? '' : 's'}</span>
            )}
          </div>
        </td>

        <td className={cn(td, 'hidden whitespace-nowrap text-xs text-ink-2 sm:table-cell')}>
          <span className="font-medium text-ink">{DRIVER_LABELS[n.power_driver]}</span>
          {n.power_driver === 'wol' && n.power_summary?.mac && <span className="data block">{n.power_summary.mac}</span>}
          {n.power_driver === 'redfish' && n.power_summary?.bmcUrl && <span className="data block">{n.power_summary.bmcUrl}</span>}
          {n.power_driver === 'ipmi' && n.power_summary?.host && <span className="data block">{n.power_summary.host}</span>}
        </td>

        <td className={cn(td, 'pr-4 text-right')}>
          <div className="inline-flex flex-wrap justify-end gap-1">
            <Button
              size="sm"
              variant="ghost"
              title="Probe node and verify SDN zone"
              disabled={probe.isPending}
              onClick={() => probe.mutate()}
            >
              <RefreshCw className={cn(probe.isPending && 'animate-spin')} aria-hidden />
              <span className="sr-only">Probe {n.name}</span>
            </Button>

            {(n.power_state === 'offline' || n.power_state === 'error') && n.power_driver !== 'none' && (
              <Button size="sm" disabled={wake.isPending} onClick={() => wake.mutate()} title={`Send ${DRIVER_LABELS[n.power_driver]} wake signal`}>
                {wake.isPending ? <Loader2 className="animate-spin" /> : <Zap aria-hidden />}
                Wake
              </Button>
            )}

            {n.power_state === 'online' && (
              <Button
                size="sm"
                variant="ghost"
                disabled={toggleDrain.isPending}
                onClick={() => toggleDrain.mutate(n.sched_state === 'draining' ? 'online' : 'draining')}
                title={n.sched_state === 'draining' ? 'Allow new lab placements again' : 'Stop placing new labs on this node'}
              >
                {n.sched_state === 'draining' ? <Play aria-hidden /> : <PauseCircle aria-hidden />}
                {n.sched_state === 'draining' ? 'Resume' : 'Drain'}
              </Button>
            )}

            {!n.is_primary && n.power_state === 'online' && (
              <Button
                size="sm"
                variant="ghost"
                className="text-danger"
                disabled={shutdown.isPending}
                onClick={() => setConfirmOff(true)}
                title="Safely power off this Proxmox host"
              >
                <PowerOff aria-hidden />
                Shut off
              </Button>
            )}

            <AddOrEditNodeModal existing={n} controllerSetup={controllerSetup} existingCount={totalNodes} />

            {(!n.is_primary || totalNodes === 1) && (
              <Button
                size="sm"
                variant="ghost"
                className="text-danger"
                disabled={remove.isPending || n.labs.total > 0}
                title={n.labs.total > 0 ? 'Drain or reclaim labs on this node before removing it' : `Remove ${n.name}`}
                onClick={() => setConfirmDel(true)}
              >
                <Trash2 aria-hidden />
                <span className="sr-only">Remove {n.name}</span>
              </Button>
            )}
          </div>
          {rowErr && <p className="mt-1 text-left text-xs text-danger">{rowErr}</p>}
        </td>
      </tr>

      <ConfirmDialog
        tone="day"
        open={confirmOff}
        onOpenChange={setConfirmOff}
        title={`Shut off ${n.name}?`}
        body={`Exam Lab will verify that 0 running VMs (both student labs and non-lab workloads) are active on ${n.host}, reclaim any stopped on-demand lab pools back to assigned state, and send a clean Proxmox host shutdown.`}
        confirmLabel="Shut off server"
        onConfirm={() => shutdown.mutate()}
      />

      <ConfirmDialog
        tone="day"
        open={confirmDel}
        onOpenChange={setConfirmDel}
        title={`Remove ${n.name} from Exam Lab?`}
        body={`This only unregisters ${n.host}:${n.port} from Exam Lab; nothing on the Proxmox server itself is deleted.`}
        confirmLabel="Remove node"
        onConfirm={() => remove.mutate()}
      />
    </>
  );
}

/* ── Add / Edit Node Modal ─────────────────────────────────────────────── */

function AddOrEditNodeModal({
  existing,
  controllerSetup,
  existingCount,
}: {
  existing?: ProxmoxNodeItem;
  controllerSetup: string;
  existingCount: number;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const [name, setName] = useState(existing?.name ?? '');
  const [slug, setSlug] = useState(existing?.slug ?? '');
  const [host, setHost] = useState(existing?.host ?? '');
  const [port, setPort] = useState(existing?.port ?? 8006);
  const [apiToken, setApiToken] = useState('');
  const [priority, setPriority] = useState(existing?.priority ?? (existingCount === 0 ? 10 : (existingCount + 1) * 10));
  const [maxRamPct, setMaxRamPct] = useState(Math.round((existing?.max_ram_ratio ?? 0.85) * 100));
  const [isPrimary, setIsPrimary] = useState(existing?.is_primary ?? existingCount === 0);
  const [driver, setDriver] = useState<PowerDriver>(existing?.power_driver ?? 'none');

  // Driver-specific fields
  const [wolMac, setWolMac] = useState(existing?.power_summary?.mac ?? '');
  const [wolBroadcast, setWolBroadcast] = useState(existing?.power_summary?.broadcastIp ?? '255.255.255.255');
  const [wolPort, setWolPort] = useState(existing?.power_summary?.port ?? 9);

  const [bmcUrl, setBmcUrl] = useState(existing?.power_summary?.bmcUrl ?? '');
  const [bmcUser, setBmcUser] = useState(existing?.power_summary?.username ?? '');
  const [bmcPass, setBmcPass] = useState('');
  const [bmcSystemId, setBmcSystemId] = useState(existing?.power_summary?.systemId ?? '');

  const [ipmiHost, setIpmiHost] = useState(existing?.power_summary?.host ?? '');
  const [ipmiPort, setIpmiPort] = useState(existing?.power_summary?.port ?? 623);

  const [wakeUrl, setWakeUrl] = useState(existing?.power_summary?.wakeUrl ?? '');
  const [wakeMethod, setWakeMethod] = useState(existing?.power_summary?.method ?? 'POST');
  const [wakeHeaders, setWakeHeaders] = useState('');

  const [monthlyCostInr, setMonthlyCostInr] = useState(String(existing?.monthly_cost_inr ?? 0));
  const [watts, setWatts] = useState(String(existing?.watts ?? 0));
  const [kwhRateInr, setKwhRateInr] = useState(String(existing?.kwh_rate_inr ?? 8.5));

  const resetForm = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      setName(existing?.name ?? '');
      setSlug(existing?.slug ?? '');
      setHost(existing?.host ?? '');
      setPort(existing?.port ?? 8006);
      setApiToken('');
      setPriority(existing?.priority ?? (existingCount === 0 ? 10 : (existingCount + 1) * 10));
      setMaxRamPct(Math.round((existing?.max_ram_ratio ?? 0.85) * 100));
      setIsPrimary(existing?.is_primary ?? existingCount === 0);
      setDriver(existing?.power_driver ?? 'none');
      setWolMac(existing?.power_summary?.mac ?? '');
      setWolBroadcast(existing?.power_summary?.broadcastIp ?? '255.255.255.255');
      setWolPort(existing?.power_summary?.port ?? 9);
      setBmcUrl(existing?.power_summary?.bmcUrl ?? '');
      setBmcUser(existing?.power_summary?.username ?? '');
      setBmcPass('');
      setBmcSystemId(existing?.power_summary?.systemId ?? '');
      setIpmiHost(existing?.power_summary?.host ?? '');
      setIpmiPort(existing?.power_summary?.port ?? 623);
      setWakeUrl(existing?.power_summary?.wakeUrl ?? '');
      setWakeMethod(existing?.power_summary?.method ?? 'POST');
      setWakeHeaders('');
      setMonthlyCostInr(String(existing?.monthly_cost_inr ?? 0));
      setWatts(String(existing?.watts ?? 0));
      setKwhRateInr(String(existing?.kwh_rate_inr ?? 8.5));
      save.reset();
    }
  };

  function buildPowerConfig() {
    if (driver === 'none') return null;
    if (driver === 'wol') return { mac: wolMac, broadcastIp: wolBroadcast, port: Number(wolPort) };
    if (driver === 'redfish') return { bmcUrl, username: bmcUser, ...(bmcPass ? { password: bmcPass } : {}), systemId: bmcSystemId };
    if (driver === 'ipmi') return { host: ipmiHost, port: Number(ipmiPort), username: bmcUser, ...(bmcPass ? { password: bmcPass } : {}) };
    if (driver === 'webhook') return { wakeUrl, method: wakeMethod, ...(wakeHeaders.trim() ? { headers: wakeHeaders.trim() } : {}) };
    return null;
  }

  const save = useMutation({
    mutationFn: async () => {
      const powerConfig = buildPowerConfig();
      const maxRamRatio = Math.min(0.98, Math.max(0.3, Number(maxRamPct) / 100));
      const costPatch = {
        monthlyCostInr: Math.max(0, Math.trunc(Number(monthlyCostInr || 0))),
        watts: Math.max(0, Math.trunc(Number(watts || 0))),
        kwhRateInr: Math.max(0, Number(kwhRateInr || 0)),
      };
      if (existing) {
        return proxmoxApi.updateNode(existing.id, {
          name,
          host,
          port: Number(port),
          ...(apiToken.trim() ? { apiToken: apiToken.trim() } : {}),
          priority: Number(priority),
          maxRamRatio,
          ...(isPrimary && !existing.is_primary ? { isPrimary: true } : {}),
          powerDriver: driver,
          powerConfig,
          ...costPatch,
        });
      }
      const created = await proxmoxApi.createNode({
        ...(slug.trim() ? { slug: slug.trim() } : {}),
        name,
        host,
        port: Number(port),
        apiToken: apiToken.trim(),
        priority: Number(priority),
        maxRamRatio,
        isPrimary,
        powerDriver: driver,
        powerConfig,
      });
      if (costPatch.monthlyCostInr > 0 || costPatch.watts > 0 || costPatch.kwhRateInr !== 8.5) {
        return proxmoxApi.updateNode(created.id, costPatch);
      }
      return created;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-nodes'] });
      qc.invalidateQueries({ queryKey: ['readiness'] });
      setOpen(false);
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <Modal
      open={open}
      onOpenChange={resetForm}
      title={existing ? `Edit ${existing.name}` : 'Add Proxmox node'}
      trigger={
        existing ? (
          <Button size="sm" variant="ghost" title={`Edit ${existing.name}`}>
            <Edit3 aria-hidden />
            <span className="sr-only">Edit {existing.name}</span>
          </Button>
        ) : (
          <Button variant="primary">
            <Plus aria-hidden /> Add Proxmox node
          </Button>
        )
      }
    >
      <details className="group mb-4 rounded-md border border-line" open={!existing}>
        <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-medium text-ink hover:bg-surface-2 [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden className="h-4 w-4 text-ink-2 transition-transform group-open:rotate-90" />
          1-minute controller token setup on the Proxmox node
        </summary>
        <div className="space-y-2 border-t border-line px-3 py-3 text-xs text-ink-2">
          <p>Run these 4 lines as <span className="data text-ink">root</span> on that standalone Proxmox server, then paste the printed token below:</p>
          <div className="relative">
            <pre className="data overflow-x-auto rounded bg-surface-2 p-2.5 pr-16 text-[11px] leading-relaxed text-ink">{controllerSetup}</pre>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="absolute right-1 top-1 h-7 px-2 text-xs"
              onClick={async () => {
                const ok = await copyText(controllerSetup);
                if (ok) {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                  pushToast({ title: 'Copied node setup script', tone: 'ok', durationMs: 2000 });
                }
              }}
            >
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <p>
            Tip: copy your local VM templates (for example VMIDs <span className="data text-ink">9000</span>, <span className="data text-ink">9001</span>, <span className="data text-ink">9100</span>) onto each worker’s local disk so fast linked clones work identically across servers.
          </p>
        </div>
      </details>

      <form onSubmit={onSubmit} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="node-name" className="field-label">Display name</label>
            <input
              id="node-name"
              className="field"
              placeholder="Worker Node 2"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          {!existing && (
            <div>
              <label htmlFor="node-slug" className="field-label">
                Short ID <span className="font-normal text-ink-2">(optional)</span>
              </label>
              <input
                id="node-slug"
                className="field data"
                placeholder="worker-2"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
              />
            </div>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
          <div>
            <label htmlFor="node-host" className="field-label">Proxmox hostname or IPv4</label>
            <input
              id="node-host"
              className="field data"
              placeholder="192.168.1.209"
              required
              value={host}
              onChange={(e) => setHost(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="node-port" className="field-label">Port</label>
            <input
              id="node-port"
              type="number"
              min={1}
              max={65535}
              className="field data"
              required
              value={port}
              onChange={(e) => setPort(Number(e.target.value))}
            />
          </div>
        </div>

        <div>
          <label htmlFor="node-token" className="field-label">
            {existing?.has_token ? `Replace controller API token (current: ${existing.token_id})` : 'ExamLabController API token'}
          </label>
          <input
            id="node-token"
            type="password"
            autoComplete="off"
            className="field data"
            placeholder="examlab@pve!controller=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
            required={!existing?.has_token}
            value={apiToken}
            onChange={(e) => setApiToken(e.target.value)}
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="node-priority" className="field-label">Packing priority</label>
            <input
              id="node-priority"
              type="number"
              min={1}
              max={10000}
              className="field data"
              required
              value={priority}
              onChange={(e) => setPriority(Number(e.target.value))}
            />
            <p className="mt-1 text-xs text-ink-2">Lower numbers fill first (Primary = 10, Worker 1 = 20, Worker 2 = 30).</p>
          </div>
          <div>
            <label htmlFor="node-ram" className="field-label">Max allocatable RAM (%)</label>
            <input
              id="node-ram"
              type="number"
              min={30}
              max={98}
              className="field data"
              required
              value={maxRamPct}
              onChange={(e) => setMaxRamPct(Number(e.target.value))}
            />
            <p className="mt-1 text-xs text-ink-2">Leaves headroom for Proxmox OS and ZFS ARC (85% recommended).</p>
          </div>
        </div>

        <div className="space-y-2 rounded-md border border-line bg-surface-2 p-3">
          <p className="text-xs font-medium text-ink">
            Cost & power <span className="font-normal text-ink-2">(optional — powers per-course margin & cost/lab-hour reports)</span>
          </p>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="node-cost" className="field-label">Monthly server cost (₹)</label>
              <input
                id="node-cost"
                type="number"
                min={0}
                max={10000000}
                step={1}
                className="field data bg-surface"
                value={monthlyCostInr}
                onChange={(e) => setMonthlyCostInr(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="node-watts" className="field-label">Power draw (Watts)</label>
              <input
                id="node-watts"
                type="number"
                min={0}
                max={50000}
                step={1}
                className="field data bg-surface"
                value={watts}
                onChange={(e) => setWatts(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="node-kwh" className="field-label">Electricity rate (₹/kWh)</label>
              <input
                id="node-kwh"
                type="number"
                min={0}
                max={200}
                step="0.1"
                className="field data bg-surface"
                value={kwhRateInr}
                onChange={(e) => setKwhRateInr(e.target.value)}
              />
            </div>
          </div>
        </div>

        {(!existing || !existing.is_primary) && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={isPrimary} onChange={(e) => setIsPrimary(e.target.checked)} />
            Always-on Primary node (holds student <span className="data">@pve</span> accounts and never auto-shuts off)
          </label>
        )}

        {!isPrimary && (
          <div className="space-y-3 rounded-md border border-line bg-surface-2 p-3">
            <div>
              <label htmlFor="node-driver" className="field-label">Automatic power-on method</label>
              <select id="node-driver" className="field bg-surface" value={driver} onChange={(e) => setDriver(e.target.value as PowerDriver)}>
                <option value="none">Manual power-on (auto-shutdown via Proxmox API still works)</option>
                <option value="wol">Wake-on-LAN (UDP magic packet)</option>
                <option value="redfish">Redfish BMC (Dell iDRAC / HPE iLO / Supermicro / Lenovo)</option>
                <option value="ipmi">IPMI v2.0 LANPlus (ipmitool)</option>
                <option value="webhook">HTTP Webhook (Smart PDU / Home Assistant / Cloud VM API)</option>
              </select>
            </div>

            {driver === 'wol' && (
              <div className="grid gap-3 sm:grid-cols-[1fr_1fr_5rem]">
                <div>
                  <label className="field-label">NIC MAC address</label>
                  <input className="field data bg-surface" placeholder="AA:BB:CC:DD:EE:FF" required value={wolMac} onChange={(e) => setWolMac(e.target.value)} />
                </div>
                <div>
                  <label className="field-label">Broadcast IP</label>
                  <input className="field data bg-surface" placeholder="192.168.1.255" value={wolBroadcast} onChange={(e) => setWolBroadcast(e.target.value)} />
                </div>
                <div>
                  <label className="field-label">Port</label>
                  <input type="number" className="field data bg-surface" value={wolPort} onChange={(e) => setWolPort(Number(e.target.value))} />
                </div>
              </div>
            )}

            {driver === 'redfish' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="field-label">BMC URL</label>
                  <input className="field data bg-surface" placeholder="https://192.168.1.50" required value={bmcUrl} onChange={(e) => setBmcUrl(e.target.value)} />
                </div>
                <div>
                  <label className="field-label">BMC Username</label>
                  <input className="field data bg-surface" required value={bmcUser} onChange={(e) => setBmcUser(e.target.value)} />
                </div>
                <div>
                  <label className="field-label">{existing?.power_summary?.hasPassword ? 'Replace BMC Password' : 'BMC Password'}</label>
                  <input
                    type="password"
                    className="field data bg-surface"
                    required={!existing?.power_summary?.hasPassword}
                    value={bmcPass}
                    onChange={(e) => setBmcPass(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="field-label">System ID <span className="font-normal text-ink-2">(optional, auto-discovered if blank)</span></label>
                  <input className="field data bg-surface" placeholder="1 or System.Embedded.1" value={bmcSystemId} onChange={(e) => setBmcSystemId(e.target.value)} />
                </div>
              </div>
            )}

            {driver === 'ipmi' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="field-label">BMC Host / IP</label>
                  <input className="field data bg-surface" placeholder="192.168.1.50" required value={ipmiHost} onChange={(e) => setIpmiHost(e.target.value)} />
                </div>
                <div>
                  <label className="field-label">Port</label>
                  <input type="number" className="field data bg-surface" value={ipmiPort} onChange={(e) => setIpmiPort(Number(e.target.value))} />
                </div>
                <div>
                  <label className="field-label">BMC Username</label>
                  <input className="field data bg-surface" required value={bmcUser} onChange={(e) => setBmcUser(e.target.value)} />
                </div>
                <div>
                  <label className="field-label">{existing?.power_summary?.hasPassword ? 'Replace BMC Password' : 'BMC Password'}</label>
                  <input
                    type="password"
                    className="field data bg-surface"
                    required={!existing?.power_summary?.hasPassword}
                    value={bmcPass}
                    onChange={(e) => setBmcPass(e.target.value)}
                  />
                </div>
              </div>
            )}

            {driver === 'webhook' && (
              <div className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-[7rem_1fr]">
                  <div>
                    <label className="field-label">Method</label>
                    <select className="field bg-surface" value={wakeMethod} onChange={(e) => setWakeMethod(e.target.value)}>
                      <option value="POST">POST</option>
                      <option value="PUT">PUT</option>
                      <option value="GET">GET</option>
                    </select>
                  </div>
                  <div>
                    <label className="field-label">Wake Webhook URL</label>
                    <input className="field data bg-surface" placeholder="https://pdu.lab.local/api/wake/worker-2" required value={wakeUrl} onChange={(e) => setWakeUrl(e.target.value)} />
                  </div>
                </div>
                <div>
                  <label className="field-label">Custom Headers JSON <span className="font-normal text-ink-2">(optional)</span></label>
                  <input
                    className="field data bg-surface"
                    placeholder='{"Authorization": "Bearer secret"}'
                    value={wakeHeaders}
                    onChange={(e) => setWakeHeaders(e.target.value)}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {save.isError && <Alert>{explain(save.error)}</Alert>}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {save.isPending && <Loader2 className="animate-spin" />}
            {save.isPending ? 'Verifying node…' : existing ? 'Save node' : 'Verify & add node'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ── Autoscaling Policy Section ────────────────────────────────────────── */

function AutoscalePolicySection({ initial }: { initial: AutoscaleSettings }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<AutoscaleSettings>(initial);

  useEffect(() => {
    setForm(initial);
  }, [initial]);

  const save = useMutation({
    mutationFn: () => proxmoxApi.saveAutoscale(form),
    onSuccess: (saved) => {
      setForm(saved);
      qc.invalidateQueries({ queryKey: ['admin-nodes'] });
    },
  });

  const setNum = (key: keyof AutoscaleSettings, val: string) =>
    setForm((prev) => ({ ...prev, [key]: Number(val) }));

  return (
    <Section
      title="Elastic autoscaling & idle reclamation"
      current={
        <span className={cn('inline-flex items-center gap-1.5 font-medium', form.enabled ? 'text-ok' : 'text-ink-2')}>
          <Power className="h-3.5 w-3.5" aria-hidden />
          {form.enabled ? 'Enabled' : 'Disabled'}
        </span>
      }
      help="Automatically wakes standby Proxmox nodes when active student memory rises, reclaims stopped on-demand labs back to assigned state, and powers down drained non-primary nodes when student load drops."
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <label className="flex items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            checked={form.enabled}
            onChange={(e) => setForm((p) => ({ ...p, enabled: e.target.checked }))}
          />
          Automatically wake standby nodes on high demand and shut off surplus idle worker nodes
        </label>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="as-up" className="field-label">Scale-up RAM (%)</label>
            <input id="as-up" type="number" min={50} max={95} className="field data" value={form.scaleUpRamPct} onChange={(e) => setNum('scaleUpRamPct', e.target.value)} />
            <p className="mt-1 text-xs text-ink-2">Wake next node above this %</p>
          </div>
          <div>
            <label htmlFor="as-down" className="field-label">Scale-down RAM (%)</label>
            <input id="as-down" type="number" min={15} max={85} className="field data" value={form.scaleDownRamPct} onChange={(e) => setNum('scaleDownRamPct', e.target.value)} />
            <p className="mt-1 text-xs text-ink-2">Keep ≥10% below scale-up</p>
          </div>
          <div>
            <label htmlFor="as-slots" className="field-label">Min free lab slots</label>
            <input id="as-slots" type="number" min={0} max={20} className="field data" value={form.minFreeLabSlots} onChange={(e) => setNum('minFreeLabSlots', e.target.value)} />
            <p className="mt-1 text-xs text-ink-2">Headroom kept ready online</p>
          </div>
          <div>
            <label htmlFor="as-min-nodes" className="field-label">Min online nodes</label>
            <input id="as-min-nodes" type="number" min={1} max={50} className="field data" value={form.minOnlineNodes} onChange={(e) => setNum('minOnlineNodes', e.target.value)} />
            <p className="mt-1 text-xs text-ink-2">Primary always stays on</p>
          </div>

          <div>
            <label htmlFor="as-reclaim" className="field-label">Reclaim stopped labs (min)</label>
            <input id="as-reclaim" type="number" min={0} max={1440} className="field data" value={form.reclaimAfterMinutes} onChange={(e) => setNum('reclaimAfterMinutes', e.target.value)} />
            <p className="mt-1 text-xs text-ink-2">0 = keep clones on disk</p>
          </div>
          <div>
            <label htmlFor="as-idle-off" className="field-label">Idle node shutoff (min)</label>
            <input id="as-idle-off" type="number" min={5} max={1440} className="field data" value={form.idleShutdownMinutes} onChange={(e) => setNum('idleShutdownMinutes', e.target.value)} />
            <p className="mt-1 text-xs text-ink-2">Wait at 0 running VMs</p>
          </div>
          <div>
            <label htmlFor="as-uptime" className="field-label">Min node uptime (min)</label>
            <input id="as-uptime" type="number" min={5} max={1440} className="field data" value={form.minUptimeMinutes} onChange={(e) => setNum('minUptimeMinutes', e.target.value)} />
            <p className="mt-1 text-xs text-ink-2">Cooldown after a boot</p>
          </div>
          <div>
            <label htmlFor="as-boot" className="field-label">Boot timeout (sec)</label>
            <input id="as-boot" type="number" min={60} max={1800} className="field data" value={form.bootTimeoutSeconds} onChange={(e) => setNum('bootTimeoutSeconds', e.target.value)} />
            <p className="mt-1 text-xs text-ink-2">Fail over to next standby</p>
          </div>
        </div>

        {save.isError && <Alert>{explain(save.error)}</Alert>}
        <div className="flex items-center gap-3">
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {save.isPending && <Loader2 className="animate-spin" />}
            Save policy
          </Button>
          {save.isSuccess && (
            <span role="status" className="inline-flex items-center gap-1 text-sm text-ok">
              <Check className="h-4 w-4" aria-hidden /> Saved
            </span>
          )}
        </div>
      </form>
    </Section>
  );
}
