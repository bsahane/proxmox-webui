import cron from 'node-cron';
import axios from 'axios';
import { AutoStopScheduleModel } from '../models/AutoStopSchedule.js';
import { logger } from '../utils/logger.js';
import { config } from '../config/index.js';

let schedulerTask: cron.ScheduledTask | null = null;

// Proxmox API helper
async function stopVM(node: string, vmid: number, type: 'qemu' | 'lxc'): Promise<boolean> {
  try {
    const endpoint = type === 'qemu' ? 'qemu' : 'lxc';
    const url = `https://${config.proxmox.host}:${config.proxmox.port}/api2/json/nodes/${node}/${endpoint}/${vmid}/status/shutdown`;

    logger.info(`Sending shutdown command to ${type} VM ${vmid} on node ${node}`);

    // Note: This requires authentication. In production, you'd need to:
    // 1. Store Proxmox credentials securely
    // 2. Get auth ticket from Proxmox
    // 3. Include PVEAuthCookie in request

    // For now, this is a placeholder that shows the structure
    // The actual implementation would need proper authentication
    await axios.post(
      url,
      {},
      {
        headers: {
          'Content-Type': 'application/json',
        },
        httpsAgent: new (await import('https')).Agent({
          rejectUnauthorized: false // For self-signed certificates
        }),
        timeout: 10000
      }
    );

    logger.info(`VM ${vmid} shutdown command sent successfully`);
    return true;
  } catch (error: any) {
    logger.error(`Failed to stop VM ${vmid}`, error);
    return false;
  }
}

// Process pending schedules
async function processPendingSchedules() {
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

