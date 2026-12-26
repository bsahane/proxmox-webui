import { audit } from './audit.js';
import { LEADER_LOCKS, recordLoopHeartbeat, withLeaderLock } from './leader.js';
import {
  dispatchWaitingLabs,
  plannedMemory,
  registerScaleUpTrigger,
  syncStoppedAndReclaimIdleLabs,
} from './labs.js';
import { getNode, listNodes, refreshNodeStatus, type ProxmoxNode } from './nodes.js';
import { safeShutdownProxmoxNode, wakeProxmoxNode } from './powerDrivers.js';
import { settings, type AutoscaleSettings } from './settings.js';
import { query } from '../database/index.js';
import { logger } from '../utils/logger.js';

export const AUTOSCALER_ACTOR = 'Exam Lab (autoscaler)';
const GiB = 1024 ** 3;
const TYPICAL_LAB_BYTES = 4.5 * GiB; // fallback slot denominator when no blueprint average is provided

export interface ScalerNodeSnapshot {
  id: number;
  slug: string;
  isPrimary: boolean;
  priority: number;
  schedState: 'online' | 'draining' | 'maintenance';
  powerState: 'online' | 'waking' | 'shutting_down' | 'offline' | 'error';
  powerDriver: string;
  maxRamRatio: number;
  maxmem: number; // bytes
  committedMem: number; // max(live mem, promised lab mem) in bytes
  foreignGuests: number;
  activeLabs: number; // labs with >= 1 running VM or status === 'provisioning'
  pinnedLabs: number;
  wakeSentAtMs: number | null;
  lastBootAtMs: number | null;
  idleSinceMs: number | null;
}

export interface AutoscaleEvaluationInput {
  nodes: ScalerNodeSnapshot[];
  policy: AutoscaleSettings;
  waitingLabsCount: number;
  avgLabBytes?: number;
  nowMs: number;
}

export interface AutoscaleDecision {
  timedOutNodeIds: number[];
  undrainNodeIds: number[];
  wakeNodeIds: number[];
  startDrainNodeIds: number[];
  clearIdleNodeIds: number[];
  shutdownNodeIds: number[];
  fleetRamPct: number;
}

/**
 * Pure, deterministic autoscaling & hysteresis evaluator (unit-tested).
 */
export function evaluateAutoscaleDecision(input: AutoscaleEvaluationInput): AutoscaleDecision {
  const { nodes, policy, waitingLabsCount, nowMs } = input;
  const slotBytes = Math.max(512 * 1024 ** 2, input.avgLabBytes || TYPICAL_LAB_BYTES);

  const timedOutNodeIds: number[] = [];
  const undrainNodeIds: number[] = [];
  const wakeNodeIds: number[] = [];
  const startDrainNodeIds: number[] = [];
  const clearIdleNodeIds: number[] = [];
  const shutdownNodeIds: number[] = [];

  const bootTimeoutMs = policy.bootTimeoutSeconds * 1000;
  for (const n of nodes) {
    if (n.powerState === 'waking' && n.wakeSentAtMs !== null && nowMs - n.wakeSentAtMs >= bootTimeoutMs) {
      timedOutNodeIds.push(n.id);
    }
  }
  const timedOutSet = new Set(timedOutNodeIds);

  // Active schedulable online nodes + waking nodes (not timed out) count toward incoming fleet capacity
  const activeOnline = nodes.filter((n) => n.powerState === 'online' && n.schedState === 'online');
  const activeWaking = nodes.filter((n) => n.powerState === 'waking' && !timedOutSet.has(n.id) && n.schedState !== 'maintenance');

  const onlineCeiling = activeOnline.reduce((sum, n) => sum + Math.floor(n.maxmem * n.maxRamRatio), 0);
  const wakingCeiling = activeWaking.reduce((sum, n) => sum + Math.floor((n.maxmem || 16 * GiB) * n.maxRamRatio), 0);
  const totalCeiling = onlineCeiling + wakingCeiling;

  const onlineCommitted = activeOnline.reduce((sum, n) => sum + n.committedMem, 0);
  const waitingNeed = waitingLabsCount * slotBytes;
  const totalDemand = onlineCommitted + waitingNeed;

  const fleetRamPct = totalCeiling > 0 ? Math.round((totalDemand / totalCeiling) * 100) : (waitingLabsCount > 0 ? 100 : 0);
  const freeBytesAfterWaking = Math.max(0, totalCeiling - totalDemand);
  const freeSlotsAfterWaking = Math.floor(freeBytesAfterWaking / slotBytes);

  // Scale-Up triggers:
  // 1. Waiting student labs exist and currently waking capacity doesn't cover them yet (even if autoscale toggle is off, if admin enabled power drivers, wait: honour policy.enabled OR waitingLabsCount > 0 when policy.enabled!)
  const needMoreForWaiting = waitingLabsCount > 0 && wakingCeiling < waitingNeed;
  const watermarkExceeded =
    policy.enabled &&
    activeOnline.length > 0 &&
    (fleetRamPct >= policy.scaleUpRamPct || freeSlotsAfterWaking < policy.minFreeLabSlots);

  const shouldScaleUp = policy.enabled && (needMoreForWaiting || watermarkExceeded);

  if (shouldScaleUp) {
    // 1. First un-drain any online node that was draining (instant 0-second capacity!)
    const drainingOnline = nodes
      .filter((n) => n.powerState === 'online' && n.schedState === 'draining')
      .sort((a, b) => a.priority - b.priority);
    if (drainingOnline.length > 0) {
      undrainNodeIds.push(drainingOnline[0].id);
    } else {
      // 2. Otherwise wake the lowest-priority offline standby node with a configured power driver
      const standby = nodes
        .filter((n) => n.powerState === 'offline' && n.schedState !== 'maintenance' && n.powerDriver !== 'none')
        .sort((a, b) => a.priority - b.priority);
      if (standby.length > 0) {
        wakeNodeIds.push(standby[0].id);
      }
    }
    return {
      timedOutNodeIds,
      undrainNodeIds,
      wakeNodeIds,
      startDrainNodeIds,
      clearIdleNodeIds,
      shutdownNodeIds,
      fleetRamPct,
    };
  }

  // Scale-Down evaluation (only when policy.enabled and no scale-up is needed)
  if (!policy.enabled) {
    return { timedOutNodeIds, undrainNodeIds, wakeNodeIds, startDrainNodeIds, clearIdleNodeIds, shutdownNodeIds, fleetRamPct };
  }

  const allOnline = nodes.filter((n) => n.powerState === 'online' && n.schedState !== 'maintenance');
  const minKeep = Math.max(1, policy.minOnlineNodes);

  // Clear idle timers on any node that now has active labs or foreign guests
  for (const n of allOnline) {
    if ((n.activeLabs > 0 || n.foreignGuests > 0) && n.idleSinceMs !== null) {
      clearIdleNodeIds.push(n.id);
    }
  }

  if (allOnline.length <= minKeep || waitingLabsCount > 0) {
    return { timedOutNodeIds, undrainNodeIds, wakeNodeIds, startDrainNodeIds, clearIdleNodeIds, shutdownNodeIds, fleetRamPct };
  }

  // Inspect non-primary worker nodes in reverse priority order (highest priority number shuts down first)
  const workersDesc = allOnline
    .filter((n) => !n.isPrimary)
    .sort((a, b) => b.priority - a.priority || b.id - a.id);

  let remainingOnlineCount = allOnline.length;

  for (const worker of workersDesc) {
    if (remainingOnlineCount <= minKeep) break;
    if (worker.activeLabs > 0 || worker.pinnedLabs > 0 || worker.foreignGuests > 0) continue;

    // Hysteresis check: if we remove `worker` from the online fleet, do remaining online nodes stay < scaleDownRamPct?
    const remainingNodes = allOnline.filter((n) => n.id !== worker.id && !shutdownNodeIds.includes(n.id));
    const remCeiling = remainingNodes.reduce((s, n) => s + Math.floor(n.maxmem * n.maxRamRatio), 0);
    const remCommitted = remainingNodes.reduce((s, n) => s + n.committedMem, 0);
    const remPct = remCeiling > 0 ? (remCommitted / remCeiling) * 100 : 100;
    const remFreeSlots = Math.floor(Math.max(0, remCeiling - remCommitted) / slotBytes);

    if (remPct >= policy.scaleDownRamPct || remFreeSlots < policy.minFreeLabSlots) {
      // Removing this worker would leave the remaining fleet too tight — keep it online (and un-drain if it was auto-draining)
      if (worker.schedState === 'draining' && worker.idleSinceMs !== null) {
        undrainNodeIds.push(worker.id);
      }
      continue;
    }

    // Surplus worker confirmed!
    if (worker.schedState === 'online' || worker.idleSinceMs === null) {
      startDrainNodeIds.push(worker.id);
      continue;
    }

    // Already draining with idle_since set: check idleShutdownMinutes and minUptimeMinutes cooldowns
    const idleElapsedMs = nowMs - worker.idleSinceMs;
    const uptimeElapsedMs = worker.lastBootAtMs !== null ? nowMs - worker.lastBootAtMs : Infinity;
    if (
      idleElapsedMs >= policy.idleShutdownMinutes * 60_000 &&
      uptimeElapsedMs >= policy.minUptimeMinutes * 60_000 &&
      shutdownNodeIds.length === 0 // shut down at most 1 node per tick for smooth step-down
    ) {
      shutdownNodeIds.push(worker.id);
      remainingOnlineCount--;
    }
  }

  return {
    timedOutNodeIds,
    undrainNodeIds,
    wakeNodeIds,
    startDrainNodeIds,
    clearIdleNodeIds,
    shutdownNodeIds,
    fleetRamPct,
  };
}

/* ── Runtime Autoscaler Loop ──────────────────────────────────────────── */

let timer: NodeJS.Timeout | null = null;
let runningTick = false;

/**
 * Which registered nodes must be polled on each autoscaler tick:
 * - Always poll the Primary node and any node without an automated power driver (`power_driver === 'none'`),
 *   even if cached `power_state` is `'offline'` or `'error'`, so transient network blips or manual reboots
 *   recover automatically on the next tick.
 * - Poll managed workers whenever they are `'online'`, `'waking'`, or `'shutting_down'`.
 */
export function shouldPollNodeStatus(n: Pick<ProxmoxNode, 'is_primary' | 'power_driver' | 'power_state'>): boolean {
  return (
    n.is_primary ||
    n.power_driver === 'none' ||
    n.power_state === 'online' ||
    n.power_state === 'waking' ||
    n.power_state === 'shutting_down'
  );
}

export async function runAutoscalerTick(): Promise<void> {
  recordLoopHeartbeat('autoscaler');
  if (runningTick) return;
  runningTick = true;
  try {
    const locked = await withLeaderLock(LEADER_LOCKS.autoscaler, async () => runAutoscalerTickInner());
    if (!locked.acquired) return;
  } catch (err) {
    logger.error('Autoscaler tick error', err);
  } finally {
    runningTick = false;
  }
}

async function runAutoscalerTickInner(): Promise<void> {
  try {
    const policy = settings().autoscale;
    let nodes = await listNodes();
    if (!nodes.length) return;

    // 1. Poll active, primary, and manual-power nodes to keep power_state and RAM/CPU metrics fresh
    const refreshed: ProxmoxNode[] = [];
    for (const n of nodes) {
      if (shouldPollNodeStatus(n)) {
        const prevState = n.power_state;
        const updated = await refreshNodeStatus(n);
        if (prevState !== 'online' && updated.power_state === 'online') {
          logger.info(`Proxmox node ${updated.slug} is now online (was ${prevState})`);
          if (prevState === 'waking') {
            await audit(AUTOSCALER_ACTOR, 'node.online', updated.slug);
          }
        }
        refreshed.push(updated);
      } else {
        refreshed.push(n);
      }
    }
    nodes = refreshed;

    // 2. Dispatch any student labs waiting in `waiting_for_node` if capacity just came online
    await dispatchWaitingLabs();

    // 3. Reclaim stopped non-pinned labs past `policy.reclaimAfterMinutes`
    if (policy.reclaimAfterMinutes > 0) {
      await syncStoppedAndReclaimIdleLabs(policy.reclaimAfterMinutes);
    }

    // 4. Gather live lab counts & committed memory per node for autoscaler decision
    const [planned, labRows] = await Promise.all([
      plannedMemory(),
      query(`SELECT id, node_id, status, pinned, stopped_since FROM labs`),
    ]);

    const waitingLabsCount = labRows.rows.filter((l: any) => l.status === 'waiting_for_node').length;
    const activeByNode = new Map<number, number>();
    const pinnedByNode = new Map<number, number>();
    for (const l of labRows.rows as any[]) {
      if (!l.node_id) continue;
      if (l.pinned) pinnedByNode.set(l.node_id, (pinnedByNode.get(l.node_id) ?? 0) + 1);
      // A lab counts as active on its node while provisioning or while ready and NOT stopped
      const isRunningOrStarting = l.status === 'provisioning' || (l.status === 'ready' && !l.stopped_since);
      if (isRunningOrStarting) activeByNode.set(l.node_id, (activeByNode.get(l.node_id) ?? 0) + 1);
    }

    const nowMs = Date.now();
    const snapshots: ScalerNodeSnapshot[] = nodes.map((n) => ({
      id: n.id,
      slug: n.slug,
      isPrimary: n.is_primary,
      priority: n.priority,
      schedState: n.sched_state,
      powerState: n.power_state,
      powerDriver: n.power_driver,
      maxRamRatio: n.max_ram_ratio,
      maxmem: n.cached_maxmem,
      committedMem: Math.max(n.cached_mem, planned.get(n.slug) ?? 0),
      foreignGuests: n.foreign_guests,
      activeLabs: activeByNode.get(n.id) ?? 0,
      pinnedLabs: pinnedByNode.get(n.id) ?? 0,
      wakeSentAtMs: n.wake_sent_at ? Date.parse(n.wake_sent_at) : null,
      lastBootAtMs: n.last_boot_at ? Date.parse(n.last_boot_at) : null,
      idleSinceMs: n.idle_since ? Date.parse(n.idle_since) : null,
    }));

    const decision = evaluateAutoscaleDecision({
      nodes: snapshots,
      policy,
      waitingLabsCount,
      nowMs,
    });

    // Apply boot timeouts first
    for (const id of decision.timedOutNodeIds) {
      const n = nodes.find((x) => x.id === id);
      await query(
        `UPDATE proxmox_nodes SET power_state = 'error', last_error = $2 WHERE id = $1`,
        [id, `Node did not come online within ${policy.bootTimeoutSeconds}s after wake signal.`],
      );
      if (n) {
        logger.error(`Node ${n.slug} timed out while waking after ${policy.bootTimeoutSeconds}s`);
        await audit(AUTOSCALER_ACTOR, 'node.wake_timeout', n.slug);
      }
    }

    // Clear idle timers on active nodes
    if (decision.clearIdleNodeIds.length) {
      await query(`UPDATE proxmox_nodes SET idle_since = NULL WHERE id = ANY($1::int[])`, [decision.clearIdleNodeIds]);
    }

    // Un-drain nodes when capacity is needed again
    for (const id of decision.undrainNodeIds) {
      const n = nodes.find((x) => x.id === id);
      await query(`UPDATE proxmox_nodes SET sched_state = 'online', idle_since = NULL WHERE id = $1`, [id]);
      if (n) {
        logger.info(`Autoscaler returned draining node ${n.slug} back to online scheduling`);
        await audit(AUTOSCALER_ACTOR, 'node.undrain', n.slug);
      }
    }

    // Wake standby nodes
    for (const id of decision.wakeNodeIds) {
      const n = await getNode(id);
      if (!n) continue;
      try {
        await wakeProxmoxNode(n);
        await audit(AUTOSCALER_ACTOR, 'node.autowake', n.slug, { fleetRamPct: decision.fleetRamPct, waitingLabsCount });
      } catch (e) {
        const msg = (e as Error).message;
        logger.error(`Autoscaler failed to wake ${n.slug}: ${msg}`);
        await query(`UPDATE proxmox_nodes SET power_state = 'error', last_error = $2 WHERE id = $1`, [id, msg]);
      }
    }

    // Start draining idle surplus workers
    for (const id of decision.startDrainNodeIds) {
      const n = nodes.find((x) => x.id === id);
      await query(
        `UPDATE proxmox_nodes SET sched_state = 'draining', idle_since = COALESCE(idle_since, NOW()) WHERE id = $1`,
        [id],
      );
      if (n && n.sched_state !== 'draining') {
        logger.info(`Autoscaler cordoned idle surplus node ${n.slug} (draining before shutdown)`);
        await audit(AUTOSCALER_ACTOR, 'node.autodrain', n.slug);
      }
    }

    // Shut down drained surplus workers after cooldowns pass
    for (const id of decision.shutdownNodeIds) {
      const n = await getNode(id);
      if (!n) continue;
      try {
        await safeShutdownProxmoxNode(n, { allowPinned: false });
        await audit(AUTOSCALER_ACTOR, 'node.autoshutdown', n.slug);
      } catch (e) {
        logger.warn(`Autoscaler skipped shutdown of ${n.slug}: ${(e as Error).message}`);
      }
    }
  } catch (err) {
    logger.error('Autoscaler tick error', err);
  }
}

export function triggerAutoscalerNow(): void {
  setImmediate(() => {
    void runAutoscalerTick();
  });
}

export function startAutoscaler(intervalMs = 30_000): void {
  if (timer) return;
  registerScaleUpTrigger(triggerAutoscalerNow);
  timer = setInterval(() => {
    void runAutoscalerTick();
  }, intervalMs);
  logger.info(`Multi-node autoscaler started (interval=${Math.round(intervalMs / 1000)}s)`);
}

export function stopAutoscaler(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
