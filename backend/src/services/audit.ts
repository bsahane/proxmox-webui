import { query } from '../database/index.js';
import { logger } from '../utils/logger.js';

/** Record an admin action. Never throws: a failed audit write must not undo the action it describes. */
export async function audit(actor: string, action: string, target: string | null = null, detail: object | null = null) {
  try {
    await query('INSERT INTO audit_log (actor, action, target, detail) VALUES ($1, $2, $3, $4)', [actor, action, target, detail]);
  } catch (e) {
    logger.error(`Audit write failed for ${action} by ${actor}: ${(e as Error).message}`);
  }
}
