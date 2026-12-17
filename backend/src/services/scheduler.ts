import cron from 'node-cron';
import { AutoStopScheduleModel } from '../models/AutoStopSchedule.js';
import { shutdownVm } from './proxmox.js';
import { logger } from '../utils/logger.js';
import { config } from '../config/index.js';
import { settings } from './settings.js';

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

