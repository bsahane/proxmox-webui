import { Router, Request, Response } from 'express';
import { AutoStopScheduleModel } from '../models/AutoStopSchedule.js';
import { logger } from '../utils/logger.js';

export const autoStopRouter = Router();

// Create or update an auto-stop schedule
autoStopRouter.post('/schedule', async (req: Request, res: Response): Promise<void> => {
  try {
    const { vmid, node_name, vm_name, vm_type, minutes } = req.body;

    // Validation
    if (!vmid || !node_name || !vm_name || !vm_type || !minutes) {
      res.status(400).json({
        error: 'Missing required fields',
        required: ['vmid', 'node_name', 'vm_name', 'vm_type', 'minutes']
      });
      return;
    }

    if (!['qemu', 'lxc'].includes(vm_type)) {
      res.status(400).json({
        error: 'Invalid vm_type',
        message: 'vm_type must be either "qemu" or "lxc"'
      });
      return;
    }

    const minutesNum = parseInt(minutes, 10);
    if (isNaN(minutesNum) || minutesNum < 1 || minutesNum > 1440) {
      res.status(400).json({
        error: 'Invalid minutes value',
        message: 'minutes must be between 1 and 1440 (24 hours)'
      });
      return;
    }

    // Calculate stop time
    const stopAt = new Date(Date.now() + minutesNum * 60 * 1000);

    // Create schedule
    const schedule = await AutoStopScheduleModel.create({
      vmid: parseInt(vmid, 10),
      node_name,
      vm_name,
      vm_type,
      stop_at: stopAt,
      created_by: req.ip || 'unknown'
    });

    logger.info(`Auto-stop scheduled for VM ${vmid} in ${minutes} minutes`);

    res.status(201).json({
      message: 'Auto-stop scheduled successfully',
      schedule: {
        id: schedule.id,
        vmid: schedule.vmid,
        stop_at: schedule.stop_at,
        minutes: minutesNum
      }
    });
  } catch (error: any) {
    logger.error('Failed to create auto-stop schedule:', error);
    res.status(500).json({
      error: 'Failed to create schedule',
      message: error.message
    });
  }
});

// Get schedule for a specific VM
autoStopRouter.get('/schedule/:vmid/:node', async (req: Request, res: Response): Promise<void> => {
  try {
    const { vmid, node } = req.params;

    const schedule = await AutoStopScheduleModel.getByVmId(
      parseInt(vmid, 10),
      node
    );

    if (!schedule) {
      res.status(404).json({
        message: 'No active schedule found for this VM'
      });
      return;
    }

    const minutesRemaining = Math.max(
      0,
      Math.ceil((new Date(schedule.stop_at).getTime() - Date.now()) / 60000)
    );

    res.json({
      schedule: {
        id: schedule.id,
        vmid: schedule.vmid,
        stop_at: schedule.stop_at,
        minutes_remaining: minutesRemaining,
        status: schedule.status
      }
    });
  } catch (error: any) {
    logger.error('Failed to get schedule:', error);
    res.status(500).json({
      error: 'Failed to get schedule',
      message: error.message
    });
  }
});

// Cancel an auto-stop schedule
autoStopRouter.delete('/schedule/:vmid/:node', async (req: Request, res: Response): Promise<void> => {
  try {
    const { vmid, node } = req.params;

    const cancelled = await AutoStopScheduleModel.cancel(
      parseInt(vmid, 10),
      node
    );

    if (!cancelled) {
      res.status(404).json({
        message: 'No active schedule found to cancel'
      });
      return;
    }

    logger.info(`Auto-stop cancelled for VM ${vmid}`);

    res.json({
      message: 'Auto-stop cancelled successfully',
      vmid: parseInt(vmid, 10)
    });
  } catch (error: any) {
    logger.error('Failed to cancel schedule:', error);
    res.status(500).json({
      error: 'Failed to cancel schedule',
      message: error.message
    });
  }
});

// Get all schedules (admin endpoint)
autoStopRouter.get('/schedules', async (req: Request, res: Response) => {
  try {
    const limit = parseInt(req.query.limit as string, 10) || 100;
    const schedules = await AutoStopScheduleModel.getAll(limit);

    res.json({
      count: schedules.length,
      schedules: schedules.map(s => ({
        id: s.id,
        vmid: s.vmid,
        node_name: s.node_name,
        vm_name: s.vm_name,
        stop_at: s.stop_at,
        status: s.status,
        created_at: s.created_at
      }))
    });
  } catch (error: any) {
    logger.error('Failed to get schedules:', error);
    res.status(500).json({
      error: 'Failed to get schedules',
      message: error.message
    });
  }
});

