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

export interface AuditRow {
  id: string;
  at: string;
  actor: string;
  action: string;
  target: string | null;
  detail: Record<string, unknown> | null;
}

/** Newest first, without fee entries unless `fees` is set (owners only). `action` matches as a prefix (`lab.` or `lab.assign`), `actor` exactly. */
// ponytail: newest `limit` rows only; add `before=<id>` paging when someone needs older history.
export async function listAudit(f: { limit: number; actor?: string; action?: string; fees: boolean }): Promise<AuditRow[]> {
  const like = f.action ? `${f.action.replace(/[\\%_]/g, '\\$&')}%` : null;
  return (
    await query(
      `SELECT * FROM audit_log WHERE ($1::text IS NULL OR actor = $1) AND ($2::text IS NULL OR action LIKE $2) AND ($4::boolean OR action NOT LIKE 'fee.%')
       ORDER BY id DESC LIMIT $3`,
      [f.actor || null, like, f.limit, f.fees],
    )
  ).rows;
}
