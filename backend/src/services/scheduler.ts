import cron from 'node-cron';
import { AutoStopScheduleModel, type AutoStopSchedule } from '../models/AutoStopSchedule.js';
import { pveError, shutdownVmOn } from './proxmox.js';
import { asNodeToken, getNode, getNodeBySlug, getPrimaryNode, listNodes, nodeDecryptedToken, type ProxmoxNode } from './nodes.js';
import { logger } from '../utils/logger.js';
import { config } from '../config/index.js';
import { proposeJob } from './jobs.js';
import { audit } from './audit.js';
import { END_GRACE_DAYS, claimLabs, endedLabs, expiredLabs, guestsByPool, tagged } from './labs.js';
import { sendDueClassReminders } from './institute.js';
import { runLeadsTick } from './leads.js';
import { runAccessExpiryWarningsTick } from './learning.js';
import { runOwnerDigestTick } from './billing.js';
import { gradingPools } from './grading.js';
import { LEADER_LOCKS, recordLoopHeartbeat, withLeaderLock } from './leader.js';

let schedulerTask: cron.ScheduledTask | null = null;
let lastExpiryWarningTickAt = 0;
const EXPIRY_WARNING_INTERVAL_MS = 15 * 60_000;

async function resolveScheduleNode(s: Pick<AutoStopSchedule, 'node_id' | 'node_slug' | 'node_name'>): Promise<ProxmoxNode | null> {
  if (s.node_id) {
    const byId = await getNode(s.node_id);
    if (byId) return byId;
  }
  if (s.node_slug) {
    const bySlug = await getNodeBySlug(s.node_slug);
    if (bySlug) return bySlug;
  }
  const all = await listNodes();
  return all.find((n) => n.pve_node === s.node_name) ?? getPrimaryNode();
}

/** `'graded'`: the VM's lab is being auto-graded right now, so the stop waits (the grader pushes `stop_at` an hour ahead). */
async function stopVM(schedule: AutoStopSchedule, busyPools: Set<string>): Promise<boolean | 'graded'> {
  try {
    const node = await resolveScheduleNode(schedule);
    if (!node || !nodeDecryptedToken(node)) return false;
    if (node.power_state === 'offline') return true; // host is already powered off
    const api = asNodeToken(node);
    if (busyPools.size) {
      // ponytail: a narrow auto-stop token can't see pool membership, so then this check can't tell and the stop goes ahead.
      const pool = [...(await guestsByPool(api))].find(([, gs]) => gs.some((g) => g.vmid === schedule.vmid))?.[0];
      if (pool && busyPools.has(pool)) return 'graded';
    }
    await shutdownVmOn(api, schedule.node_name || node.pve_node, schedule.vm_type, schedule.vmid);
    logger.info(`Shutdown sent to ${schedule.vm_type} ${schedule.vmid} on ${node.slug} (${schedule.node_name})`);
    return true;
  } catch (error: any) {
    logger.error(`Failed to stop VM ${schedule.vmid}: ${error.response?.status ?? ''} ${error.message}`);
    return false;
  }
}

// Process pending schedules across all registered nodes
async function processPendingSchedules() {
  try {
    const pendingSchedules = await AutoStopScheduleModel.getPendingSchedules();
    if (pendingSchedules.length === 0) return;

    const nodes = await listNodes();
    if (!nodes.some((n) => Boolean(nodeDecryptedToken(n)))) return; // no node token set yet; keep schedules pending

    logger.info(`Processing ${pendingSchedules.length} pending auto-stop schedule(s)`);
    const busyPools = await gradingPools();

    for (const schedule of pendingSchedules) {
      try {
        logger.info(
          `Executing auto-stop for VM ${schedule.vmid} (${schedule.vm_name}) on ${schedule.node_slug || schedule.node_name}`,
        );

        const success = await stopVM(schedule, busyPools);

        if (success === 'graded') {
          logger.info(`Auto-stop for VM ${schedule.vmid} waits: its exam is being graded`);
        } else if (success) {
          await AutoStopScheduleModel.markAsExecuted(schedule.id);
          logger.info(`Successfully executed auto-stop for VM ${schedule.vmid}`);
        } else {
          await AutoStopScheduleModel.markAsFailed(
            schedule.id,
            'Failed to send shutdown command to Proxmox (missing token or unreachable node)',
          );
        }
      } catch (error: any) {
        logger.error(`Error processing schedule ${schedule.id}`, error);
        await AutoStopScheduleModel.markAsFailed(schedule.id, error.message || 'Unknown error');
      }
    }
  } catch (error) {
    logger.error('Error in scheduler task', error);
  }
}

/* ── Lab end dates ───────────────────────────────────────────────────── */

const RESEND_MS = 5 * 60_000;
const shutdownSent = new Map<string, number>();
export const SYSTEM_ACTOR = 'Exam Lab (end dates)';

/** Every tick: turn off machines of labs past their end date across all nodes; after grace, propose deleting them. */
async function processEndedLabs() {
  try {
    const labs = await endedLabs();
    if (!labs.length) return;
    const { toStop: ended, toDelete } = expiredLabs(labs, Date.now(), END_GRACE_DAYS);
    const busyPools = ended.length ? await gradingPools() : new Set<string>();
    const toStop = ended.filter((l) => !busyPools.has(l.pool)); // stopped on a later tick, once grading is over

    if (toStop.length) {
      const nodes = await listNodes();
      const primary = nodes.find((n) => n.is_primary);
      const nodeById = new Map(nodes.map((n) => [n.id, n]));

      const byNode = new Map<number, typeof toStop>();
      for (const lab of toStop) {
        const nid = (lab as any).node_id ?? primary?.id;
        if (!nid) continue;
        byNode.set(nid, [...(byNode.get(nid) ?? []), lab]);
      }

      for (const [nid, nodeLabs] of byNode) {
        const node = nodeById.get(nid);
        if (!node || !nodeDecryptedToken(node) || node.power_state !== 'online') continue;
        try {
          const api = asNodeToken(node);
          const pools = await guestsByPool(api);
          for (const lab of nodeLabs) {
            const guests = pools.get(lab.pool) ?? [];
            for (const g of guests.filter((x) => x.status === 'running' && tagged(x))) {
              const key = `${node.slug}:${g.vmid}`;
              if (Date.now() - (shutdownSent.get(key) ?? 0) < RESEND_MS) continue;
              shutdownSent.set(key, Date.now());
              try {
                await shutdownVmOn(api, g.node || node.pve_node, g.type, g.vmid);
                logger.info(`Lab ${lab.pool} has ended: shutdown sent to ${g.name} (${g.vmid}) on ${node.slug}`);
              } catch (e) {
                logger.error(`Lab ${lab.pool} has ended, but ${g.name} (${g.vmid}) on ${node.slug} didn't accept a shutdown: ${pveError(e)}`);
              }
            }
          }
        } catch (e) {
          logger.warn(`Ended-labs check skipped on node ${node.slug}: ${pveError(e)}`);
        }
      }
    }

    // Deleting needs an admin's ticket, which is never stored: propose a paused job; Resume is the confirmation.
    if (toDelete.length) {
      const ids = toDelete.map((l) => l.id);
      const n = ids.length;
      const summary = `Delete ${n} expired lab${n === 1 ? '' : 's'}`;
      const pools = toDelete.map((l) => l.pool);
      const jobId = await proposeJob('destroy', { labIds: ids, summary, proposed: true, pools, graceDays: END_GRACE_DAYS }, SYSTEM_ACTOR);
      await claimLabs(ids, jobId);
      await audit(SYSTEM_ACTOR, 'job.propose', pools.join(','), { jobId, kind: 'destroy' });
      logger.info(`Proposed deleting ${n} expired lab(s); waiting for an admin to resume job ${jobId}`);
    }
  } catch (error) {
    logger.error(`Error checking lab end dates: ${pveError(error)}`);
  }
}

// Cleanup old schedules (run daily)
async function cleanupOldSchedules() {
  try {
    const deletedCount = await AutoStopScheduleModel.cleanup();
    if (deletedCount > 0) {
      logger.info(`Cleaned up ${deletedCount} old schedules`);
    }
  } catch (error) {
    logger.error('Error cleaning up old schedules', error);
  }
}

// Start the scheduler
export function startAutoStopScheduler(): void {
  if (schedulerTask) {
    logger.warn('Scheduler already running');
    return;
  }

  // Check for pending schedules every minute
  schedulerTask = cron.schedule(config.scheduler.checkInterval, async () => {
    recordLoopHeartbeat('scheduler');
    await withLeaderLock(LEADER_LOCKS.scheduler, async () => {
      await processPendingSchedules();
      await processEndedLabs();
      await sendDueClassReminders().catch((e) => logger.error(`Error sending class reminders: ${(e as Error).message}`));
      await runLeadsTick().catch((e) => logger.error(`Error in leads scheduler tick: ${(e as Error).message}`));
      await runOwnerDigestTick().catch((e) => logger.error(`Error in owner digest tick: ${(e as Error).message}`));
      if (Date.now() - lastExpiryWarningTickAt >= EXPIRY_WARNING_INTERVAL_MS) {
        lastExpiryWarningTickAt = Date.now();
        await runAccessExpiryWarningsTick().catch((e) =>
          logger.error(`Error sending access expiry warnings: ${(e as Error).message}`),
        );
      }
    }).catch((e) => logger.error(`Error acquiring scheduler leader lock: ${(e as Error).message}`));
  });

  // Cleanup old schedules daily at 2 AM
  cron.schedule('0 2 * * *', async () => {
    await withLeaderLock(LEADER_LOCKS.scheduler, cleanupOldSchedules).catch((e) =>
      logger.error(`Error in daily schedule cleanup: ${(e as Error).message}`),
    );
  });

  logger.info('Auto-stop scheduler started');
}

// Stop the scheduler
export function stopAutoStopScheduler(): void {
  if (schedulerTask) {
    schedulerTask.stop();
    schedulerTask = null;
    logger.info('Auto-stop scheduler stopped');
  }
}

