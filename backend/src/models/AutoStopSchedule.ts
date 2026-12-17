import { query } from '../database/index.js';
import { logger } from '../utils/logger.js';

export interface AutoStopSchedule {
  id: string;
  vmid: number;
  node_name: string;
  vm_name: string;
  vm_type: 'qemu' | 'lxc';
  stop_at: Date;
  created_at: Date;
  created_by?: string;
  status: 'pending' | 'executed' | 'cancelled' | 'failed';
  executed_at?: Date;
  error_message?: string;
}

export interface CreateAutoStopSchedule {
  vmid: number;
  node_name: string;
  vm_name: string;
  vm_type: 'qemu' | 'lxc';
  stop_at: Date;
  created_by?: string;
}

export class AutoStopScheduleModel {
  // Create a new auto-stop schedule
  static async create(data: CreateAutoStopSchedule): Promise<AutoStopSchedule> {
    const sql = `
      INSERT INTO autostop_schedules 
      (vmid, node_name, vm_name, vm_type, stop_at, created_by, status)
      VALUES ($1, $2, $3, $4, $5, $6, 'pending')
      ON CONFLICT (vmid, node_name) WHERE status = 'pending'
      DO UPDATE SET 
        stop_at = EXCLUDED.stop_at,
        vm_name = EXCLUDED.vm_name,
        created_at = CURRENT_TIMESTAMP
      RETURNING *
    `;

    try {
      const result = await query(sql, [
        data.vmid,
        data.node_name,
        data.vm_name,
        data.vm_type,
        data.stop_at,
        data.created_by || 'system'
      ]);

      logger.info(`Auto-stop schedule created for VM ${data.vmid} at ${data.stop_at}`);
      return result.rows[0];
    } catch (error) {
      logger.error('Failed to create auto-stop schedule', error);
      throw error;
    }
  }

  // Get all pending schedules that should be executed
  static async getPendingSchedules(): Promise<AutoStopSchedule[]> {
    const sql = `
      SELECT * FROM autostop_schedules
      WHERE status = 'pending' AND stop_at <= NOW()
      ORDER BY stop_at ASC
    `;

    try {
      const result = await query(sql);
      return result.rows;
    } catch (error) {
      logger.error('Failed to get pending schedules', error);
      throw error;
    }
  }

  // Pending schedules for a set of VMs
  static async getPendingFor(vmids: number[]): Promise<AutoStopSchedule[]> {
    if (vmids.length === 0) return [];
    const result = await query(
      `SELECT * FROM autostop_schedules WHERE status = 'pending' AND vmid = ANY($1::int[])`,
      [vmids]
    );
    return result.rows;
  }

  // Get schedule by VM ID
  static async getByVmId(vmid: number, node_name: string): Promise<AutoStopSchedule | null> {
    const sql = `
      SELECT * FROM autostop_schedules
      WHERE vmid = $1 AND node_name = $2 AND status = 'pending'
      LIMIT 1
    `;

    try {
      const result = await query(sql, [vmid, node_name]);
      return result.rows[0] || null;
    } catch (error) {
      logger.error('Failed to get schedule', error);
      throw error;
    }
  }

  // Mark schedule as executed
  static async markAsExecuted(id: string): Promise<void> {
    const sql = `
      UPDATE autostop_schedules
      SET status = 'executed', executed_at = NOW()
      WHERE id = $1
    `;

    try {
      await query(sql, [id]);
      logger.info(`Auto-stop schedule ${id} marked as executed`);
    } catch (error) {
      logger.error('Failed to mark schedule as executed', error);
      throw error;
    }
  }

  // Mark schedule as failed
  static async markAsFailed(id: string, errorMessage: string): Promise<void> {
    const sql = `
      UPDATE autostop_schedules
      SET status = 'failed', executed_at = NOW(), error_message = $2
      WHERE id = $1
    `;

    try {
      await query(sql, [id, errorMessage]);
      logger.error(`Auto-stop schedule ${id} marked as failed: ${errorMessage}`);
    } catch (error) {
      logger.error('Failed to mark schedule as failed', error);
      throw error;
    }
  }

  // Cancel a schedule
  static async cancel(vmid: number, node_name: string): Promise<boolean> {
    const sql = `
      UPDATE autostop_schedules
      SET status = 'cancelled'
      WHERE vmid = $1 AND node_name = $2 AND status = 'pending'
    `;

    try {
      const result = await query(sql, [vmid, node_name]);
      const cancelled = (result.rowCount || 0) > 0;
      if (cancelled) {
        logger.info(`Auto-stop schedule cancelled for VM ${vmid}`);
      }
      return cancelled;
    } catch (error) {
      logger.error('Failed to cancel schedule', error);
      throw error;
    }
  }

  // Get all schedules (for admin/debugging)
  static async getAll(limit: number = 100): Promise<AutoStopSchedule[]> {
    const sql = `
      SELECT * FROM autostop_schedules
      ORDER BY created_at DESC
      LIMIT $1
    `;

    try {
      const result = await query(sql, [limit]);
      return result.rows;
    } catch (error) {
      logger.error('Failed to get all schedules', error);
      throw error;
    }
  }

  // Cleanup old executed/failed schedules (keep last 7 days)
  static async cleanup(): Promise<number> {
    const sql = `
      DELETE FROM autostop_schedules
      WHERE status IN ('executed', 'failed', 'cancelled')
      AND executed_at < NOW() - INTERVAL '7 days'
    `;

    try {
      const result = await query(sql);
      const deletedCount = result.rowCount || 0;
      if (deletedCount > 0) {
        logger.info(`Cleaned up ${deletedCount} old auto-stop schedules`);
      }
      return deletedCount;
    } catch (error) {
      logger.error('Failed to cleanup old schedules', error);
      throw error;
    }
  }
}

