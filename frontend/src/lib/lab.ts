import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { MeterTone } from '@/components/ui/meter';
import type { Machine, PowerAction, Schedules, StaffRole, StudentFleetResponse, StudentPointsSummary } from '@/types/proxmox';

export type LabAction = PowerAction | 'rebuild';

/** 1 point = 15 minutes (900 seconds); 4 points = 1 hour; default 300 hours = 1,200 points per VM. */
export const SECONDS_PER_POINT = 900;
export const POINTS_PER_HOUR = 4;
export const DEFAULT_HOURS_PER_VM = 300;

/** Default auto-stop applied when a machine is started and no lab timer exists yet. */
export const DEFAULT_AUTOSTOP_MIN = 120;
export const MAX_AUTOSTOP_MIN = 24 * 60;

export const ACTIONS: Record<LabAction, { label: string; busy: string }> = {
  start: { label: 'Start', busy: 'Starting…' },
  shutdown: { label: 'Shut down', busy: 'Shutting down…' },
  reboot: { label: 'Reboot', busy: 'Rebooting…' },
  reset: { label: 'Reset', busy: 'Resetting…' },
  stop: { label: 'Power off', busy: 'Powering off…' },
  rebuild: { label: 'Rebuild', busy: 'Rebuilding…' },
};

/** Label + dot colour for a machine, accounting for an in-flight action. */
export function statusOf(m: Machine, pending: LabAction | null) {
  if (pending) return { label: ACTIONS[pending].busy, dot: 'bg-warn', busy: true };
  if (m.lock) return { label: `Locked (${m.lock})`, dot: 'bg-warn', busy: true };
  if (m.status === 'running') return { label: 'Running', dot: 'bg-ok', busy: false };
  if (m.status === 'paused') return { label: 'Paused', dot: 'bg-warn', busy: false };
  if (m.status === 'stopped') return { label: 'Stopped', dot: 'bg-idle', busy: false };
  return { label: m.status || 'Unknown', dot: 'bg-idle', busy: false };
}

export function useMyFleet() {
  const username = useAuthStore((s) => s.username);
  const canUseLab = useAuthStore((s) => s.isStudent || s.hasPveAdmin);
  return useQuery({
    queryKey: ['machines', username],
    enabled: username !== null && canUseLab,
    queryFn: () => proxmoxApi.myFleet(),
    refetchInterval: (q) => {
      const busy = q.state.data?.labs.some((l) =>
        l.status === 'waiting_for_node' || l.status === 'provisioning' || l.status === 'reclaiming',
      );
      return busy ? 3_000 : 15_000;
    },
  });
}

export function useMachines() {
  const fleet = useMyFleet();
  return {
    ...fleet,
    data: fleet.data?.machines,
  };
}

/** Student "Today at Skynet" summary: next class, pending homework, practice streak, readiness & alumni status. */
export function useMyToday() {
  const username = useAuthStore((s) => s.username);
  const isStudent = useAuthStore((s) => s.isStudent);
  return useQuery({
    queryKey: ['my-today', username],
    enabled: username !== null && isStudent,
    queryFn: () => proxmoxApi.myToday(),
    staleTime: 30_000,
    refetchInterval: 2 * 60_000,
  });
}

export function usePublicSettings() {
  return useQuery({ queryKey: ['publicSettings'], queryFn: () => proxmoxApi.publicSettings(), staleTime: 60_000 });
}

export function usePublicHome() {
  return useQuery({ queryKey: ['public-home'], queryFn: () => proxmoxApi.publicHome(), staleTime: 60_000 });
}

/** The public course page: its courses, and the institute's name and contacts (Settings → Institute). */
export function usePublicCourses(enabled = true) {
  return useQuery({ queryKey: ['public-courses'], queryFn: () => proxmoxApi.publicCourses(), staleTime: 60_000, enabled });
}

/** '' until loaded or when not set; callers fall back to APP_NAME or leave it out. */
export const useInstituteName = () => usePublicCourses().data?.institute.name ?? '';

/** Role check across staff workspaces; 'owner' satisfies every workspace role check. */
export function hasStaffRole(roles: readonly StaffRole[], ...allowed: StaffRole[]): boolean {
  if (!roles.length) return false;
  if (roles.includes('owner')) return true;
  if (!allowed.length) return roles.length > 0;
  return allowed.some((r) => roles.includes(r));
}

export function useHasPveAdmin(): boolean {
  return useAuthStore((s) => s.hasPveAdmin);
}

export function useHasRole(...allowed: StaffRole[]): boolean {
  const roles = useAuthStore((s) => s.roles);
  return hasStaffRole(roles, ...allowed);
}

/** Synchronous staff/admin check backed by the app session store (never hits /api2/json/access/permissions). */
export function useIsAdmin(): { data: boolean; isLoading: false; isError: false } {
  const isStaff = useAuthStore((s) => s.isStaff);
  return { data: isStaff, isLoading: false, isError: false };
}

export function useSchedules(machines: Machine[] | undefined) {
  const ids = (machines ?? []).map((m) => m.vmid);
  return useQuery({
    queryKey: ['schedules', ids.join(',')],
    queryFn: () => proxmoxApi.schedules(ids),
    enabled: ids.length > 0,
    refetchInterval: 30_000,
    retry: false,
  });
}

export function useLabNetworks(machines: Machine[] | undefined) {
  const pools = [...new Set((machines ?? []).map((m) => m.pool).filter((p): p is string => Boolean(p)))].sort();
  return useQuery({
    queryKey: ['lab-networks', pools.join(',')],
    queryFn: () => proxmoxApi.labNetworks(pools),
    enabled: pools.length > 0,
    staleTime: 60_000,
    retry: false,
  });
}

/** The lab's auto-stop deadline: the latest pending stop time across its machines. */
export function labDeadline(s: Schedules | undefined): Date | null {
  if (!s?.schedules.length) return null;
  return new Date(Math.max(...s.schedules.map((x) => new Date(x.stop_at).getTime())));
}

function cachedSchedules(qc: QueryClient): Schedules | undefined {
  return qc.getQueriesData<Schedules>({ queryKey: ['schedules'] }).find(([, d]) => d)?.[1];
}

/** Run a power action / rebuild on one machine and keep auto-stop in step with it. */
export function useMachineAction(m: Machine) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const isStudent = useIsAdmin().data === false;

  const mutation = useMutation({
    mutationFn: async (action: LabAction) => {
      setError(null);
      if (action === 'rebuild') await proxmoxApi.rebuild(m);
      else await proxmoxApi.power(m, action);

      // Auto-stop is best effort: never fail the power action because the scheduler is down.
      const sched = cachedSchedules(qc);
      // An admin also sees the server's other guests, some in pools of their own; a lab timer must never shut one down.
      const inLab = isStudent || qc.getQueryData<StudentFleetResponse>(['machines'])?.labs.some((l) => l.pool === m.pool);
      if (sched?.enabled && (inLab || action !== 'start')) {
        try {
          if (action === 'start') {
            const deadline = labDeadline(sched);
            const mins = deadline
              ? Math.max(15, Math.round((deadline.getTime() - Date.now()) / 60_000))
              : DEFAULT_AUTOSTOP_MIN;
            await proxmoxApi.setAutoStop(m, mins);
          } else if (action === 'shutdown' || action === 'stop') {
            await proxmoxApi.cancelAutoStop(m);
          }
        } catch {
          /* shown by the auto-stop panel on its next refresh */
        }
      }
    },
    onError: (err) => setError(explain(err)),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['machines'] });
      qc.invalidateQueries({ queryKey: ['schedules'] });
    },
  });

  return {
    run: (action: LabAction) => mutation.mutate(action),
    pending: mutation.isPending ? (mutation.variables as LabAction) : null,
    error,
    clearError: () => setError(null),
  };
}

export const isUp = (m: Machine) => m.status === 'running' || m.status === 'paused';

/** Start or shut down a whole lab, keeping auto-stop in step. */
export function useBulkPower(machines: Machine[]) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (action: 'start' | 'shutdown') => {
      const targets = machines.filter((m) => (action === 'start' ? m.status === 'stopped' : isUp(m)));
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
}

/** Current time, re-rendering every `ms`. */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

export function formatBytes(bytes = 0): string {
  if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 ** 2)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
}

export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${String(m).padStart(2, '0')} m`;
  return `${m} m`;
}

/** h:mm:ss for countdowns */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function formatPoints(points: number): string {
  const n = Math.max(0, Number(points) || 0);
  if (Number.isInteger(n)) return n.toLocaleString();
  return n.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 2 });
}

/**
 * Smooth client-side point & time interpolation between 15s `/api/labs/mine` polls
 * while any VM is running, freezing immediately when all VMs are stopped.
 */
export function computeLivePoints(
  points: StudentPointsSummary | null | undefined,
  runningVms: number,
  dataUpdatedAt: number,
  nowMs: number,
) {
  if (!points) return null;
  const elapsedSec = runningVms > 0 && dataUpdatedAt > 0 ? Math.max(0, Math.floor((nowMs - dataUpdatedAt) / 1000)) : 0;
  const balanceSeconds = Math.max(0, points.balance_seconds - elapsedSec * runningVms);
  const livePoints = Math.round((balanceSeconds / SECONDS_PER_POINT) * 100) / 100;
  const vmHours = Math.round((balanceSeconds / 3600) * 10) / 10;
  const wallSeconds = runningVms > 0 ? Math.floor(balanceSeconds / runningVms) : null;
  return {
    balanceSeconds,
    points: livePoints,
    vmHours,
    runningVms,
    burnPointsPerHour: runningVms * POINTS_PER_HOUR,
    wallSeconds,
    exhausted: balanceSeconds <= 0,
    low: balanceSeconds > 0 && balanceSeconds <= 3600, // <= 1 VM-hour (4 points)
  };
}

export function openConsoleWindow(m: Pick<Machine, 'node' | 'type' | 'vmid' | 'name'>) {
  const q = new URLSearchParams({ name: m.name });
  window.open(
    `/console/${encodeURIComponent(m.node)}/${m.type}/${m.vmid}?${q}`,
    `console-${m.node}-${m.vmid}`,
    'width=1280,height=860,resizable=yes',
  );
}

/** How full a server or machine is: worth a look above 85%, a problem above 95%. */
export const loadTone = (used: number): MeterTone => (used > 0.95 ? 'danger' : used > 0.85 ? 'warn' : 'calm');
