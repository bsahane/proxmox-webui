import cron from 'node-cron';
import { AutoStopScheduleModel } from '../models/AutoStopSchedule.js';
import { asToken, pveError, shutdownVm } from './proxmox.js';
import { logger } from '../utils/logger.js';
import { config } from '../config/index.js';
import { settings } from './settings.js';
import { proposeJob } from './jobs.js';
import { audit } from './audit.js';
import { END_GRACE_DAYS, claimLabs, endedLabs, expiredLabs, guestsByPool, tagged } from './labs.js';

let schedulerTask: cron.ScheduledTask | null = null;

async function stopVM(node: string, vmid: number, type: 'qemu' | 'lxc'): Promise<boolean> {
  try {
    await shutdownVm(node, type, vmid);
    logger.info(`Shutdown sent to ${type} ${vmid} on ${node}`);
    return true;
  } catch (error: any) {
    logger.error(`Failed to stop VM ${vmid}: ${error.response?.status ?? ''} ${error.message}`);
    return false;
  }
}

// Process pending schedules
async function processPendingSchedules() {
  if (!settings().apiToken) return; // admin hasn't set a token yet; keep schedules pending
  try {
    const pendingSchedules = await AutoStopScheduleModel.getPendingSchedules();

    if (pendingSchedules.length === 0) {
      return;
    }

    logger.info(`Processing ${pendingSchedules.length} pending auto-stop schedule(s)`);

    for (const schedule of pendingSchedules) {
      try {
        logger.info(
          `Executing auto-stop for VM ${schedule.vmid} (${schedule.vm_name}) on node ${schedule.node_name}`
        );

        const success = await stopVM(
          schedule.node_name,
          schedule.vmid,
          schedule.vm_type
        );

        if (success) {
          await AutoStopScheduleModel.markAsExecuted(schedule.id);
          logger.info(`Successfully executed auto-stop for VM ${schedule.vmid}`);
        } else {
          await AutoStopScheduleModel.markAsFailed(
            schedule.id,
            'Failed to send shutdown command to Proxmox'
          );
        }
      } catch (error: any) {
        logger.error(`Error processing schedule ${schedule.id}`, error);
        await AutoStopScheduleModel.markAsFailed(
          schedule.id,
          error.message || 'Unknown error'
        );
      }
    }
  } catch (error) {
    logger.error('Error in scheduler task', error);
  }
}

/* ── Lab end dates ───────────────────────────────────────────────────── */

// A shutdown takes up to 2 min (then a hard stop), and a guest keeps reporting "running" meanwhile:
// don't send it again every tick. Memory only; a restart just sends one more.
const RESEND_MS = 5 * 60_000;
const shutdownSent = new Map<number, number>();
export const SYSTEM_ACTOR = 'Exam Lab (end dates)';

/** Every tick: turn off machines of labs past their end date; after the grace period, propose deleting them. */
async function processEndedLabs() {
  try {
    const labs = await endedLabs();
    if (!labs.length) return;
    const { toStop, toDelete } = expiredLabs(labs, Date.now(), END_GRACE_DAYS);

    // Stopping uses the auto-stop token (VM.PowerMgmt, plus VM.Audit to see the machines). No token: the Overview warns.
    const api = asToken();
    if (api && toStop.length) {
      const pools = await guestsByPool(api);
      for (const lab of toStop) {
        const guests = pools.get(lab.pool) ?? [];
        // Only machines Exam Lab created; anything else in the pool is left alone.
        for (const g of guests.filter((x) => x.status === 'running' && tagged(x))) {
          if (Date.now() - (shutdownSent.get(g.vmid) ?? 0) < RESEND_MS) continue;
          shutdownSent.set(g.vmid, Date.now());
          try {
            await shutdownVm(g.node, g.type, g.vmid);
            logger.info(`Lab ${lab.pool} has ended: shutdown sent to ${g.name} (${g.vmid})`);
          } catch (e) {
            logger.error(`Lab ${lab.pool} has ended, but ${g.name} (${g.vmid}) didn't accept a shutdown: ${pveError(e)}`);
          }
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
    await processPendingSchedules();
    await processEndedLabs();
  });

  // Cleanup old schedules daily at 2 AM
  cron.schedule('0 2 * * *', async () => {
    await cleanupOldSchedules();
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

