import { getClient, query } from '../database/index.js';
import { AutoStopScheduleModel } from '../models/AutoStopSchedule.js';
import { logger } from '../utils/logger.js';
import { audit } from './audit.js';
import type { BlueprintSpec } from './blueprints.js';
import { today } from './fees.js';
import { guestsByPool } from './labs.js';
import { gradingPools } from './grading.js';
import { recordLoopHeartbeat } from './leader.js';
import { asNodeToken, listNodes, nodeDecryptedToken, type ProxmoxNode } from './nodes.js';
import { crossedPointsThreshold, notify, pointsLowDedupeKey, type LowPointsPct, type NotifyDeps } from './notify.js';
import { pveError, shutdownVmOn } from './proxmox.js';
import { DEFAULT_HOURS_PER_VM, settings } from './settings.js';
import { USERID_RE } from './students.js';

/**
 * Student point & time metering system:
 * - 1 point = 15 minutes (900 seconds) of single-VM runtime.
 * - 1 hour  = 4 points (3,600 seconds).
 * - Default new-student allocation = 300 hours per VM (1,200 points = 1,080,000 seconds per VM).
 * - Stopping VMs pauses point deduction immediately down to the second.
 * - Reaching 0 points (or a lab's optional quota) automatically shuts down running VMs across all nodes.
 */

export const SECONDS_PER_POINT = 15 * 60; // 900s
export const POINTS_PER_HOUR = 4; // 60 / 15
export const MAX_TICK_ELAPSED_SEC = 120; // cap single tick delta so server downtime never retroactively bills students
export const POINTS_ACTOR = 'Exam Lab (points meter)';

export type PointsAdjustMode = 'add' | 'deduct' | 'set' | 'ensure_min';

export interface StudentPointsSummary {
  userid: string;
  balance_seconds: number;
  points: number;
  hours_remaining: number;
  /** Estimated wall-clock seconds remaining at current active VM count (null when 0 VMs are running). */
  wall_seconds_remaining: number | null;
  running_vms: number;
  burn_points_per_hour: number;
  total_granted_seconds: number;
  total_used_seconds: number;
  seconds_per_point: number;
}

export interface PointLedgerEntry {
  id: string;
  at: string;
  userid: string;
  delta_seconds: number;
  delta_points: number;
  balance_after: number;
  balance_after_points: number;
  reason: string;
  actor: string;
  lab_id: number | null;
}

export interface DailyPointUsageEntry {
  day: string;
  pool: string;
  used_seconds: number;
  used_points: number;
}

export interface MeteredVm {
  nodeId: number;
  nodeSlug: string;
  pveNode: string;
  vmid: number;
  name: string;
  type: 'qemu' | 'lxc';
  labId: number | null;
  pool: string | null;
}

export interface LabQuotaSnapshot {
  id: number;
  pool: string;
  quotaSeconds: number | null;
  usedSeconds: number;
}

export interface StudentMeterEvaluation {
  nextBalanceSeconds: number;
  burnedSeconds: number;
  nextLastMeteredAtMs: number | null;
  runningVms: number;
  labBurnByLabId: Map<number, number>;
  poolBurnByPool: Map<string, number>;
  vmsToShutdown: { vm: MeteredVm; reason: 'points_exhausted' | 'lab_quota_exhausted' }[];
}

export function secondsToPoints(seconds: number): number {
  return Math.round((Math.max(0, Number(seconds) || 0) / SECONDS_PER_POINT) * 100) / 100;
}

export function pointsToSeconds(points: number): number {
  if (!Number.isFinite(points) || points <= 0) return 0;
  return Math.max(0, Math.round(points * SECONDS_PER_POINT));
}

export function hoursToSeconds(hours: number): number {
  if (!Number.isFinite(hours) || hours <= 0) return 0;
  return Math.max(0, Math.round(hours * 3600));
}

export function secondsToHours(seconds: number): number {
  return Math.round((Math.max(0, Number(seconds) || 0) / 3600) * 100) / 100;
}

export function defaultSecondsPerVm(): number {
  const h = settings().defaultHoursPerVm || DEFAULT_HOURS_PER_VM;
  return hoursToSeconds(h);
}

export function courseBudgetSeconds(
  spec: Pick<BlueprintSpec, 'machines' | 'hours_per_vm'>,
  fallbackHoursPerVm = settings().defaultHoursPerVm || DEFAULT_HOURS_PER_VM,
): number {
  const hoursPerVm = spec.hours_per_vm ?? fallbackHoursPerVm;
  const vmCount = Math.max(1, spec.machines.length);
  return hoursToSeconds(vmCount * hoursPerVm);
}

export function toPointsSummary(
  row: {
    userid: string;
    balance_seconds: number | string;
    total_granted_seconds: number | string;
    total_used_seconds: number | string;
    running_vms: number | string;
  },
  liveRunningVms?: number,
): StudentPointsSummary {
  const balance = Math.max(0, Number(row.balance_seconds) || 0);
  const granted = Math.max(0, Number(row.total_granted_seconds) || 0);
  const used = Math.max(0, Number(row.total_used_seconds) || 0);
  const running = liveRunningVms !== undefined ? Math.max(0, liveRunningVms) : Math.max(0, Number(row.running_vms) || 0);
  return {
    userid: row.userid,
    balance_seconds: balance,
    points: secondsToPoints(balance),
    hours_remaining: secondsToHours(balance),
    wall_seconds_remaining: running > 0 ? Math.floor(balance / running) : null,
    running_vms: running,
    burn_points_per_hour: running * POINTS_PER_HOUR,
    total_granted_seconds: granted,
    total_used_seconds: used,
    seconds_per_point: SECONDS_PER_POINT,
  };
}

/**
 * Pure, deterministic metering evaluator for one student across all running/paused VMs.
 * - Burns 1 VM-second per running VM per elapsed wall-clock second.
 * - Pauses completely (`burnedSeconds = 0`, `nextLastMeteredAtMs = null`) when all VMs are stopped.
 * - Caps single-tick elapsed delta to `MAX_TICK_ELAPSED_SEC` so backend restarts never overbill.
 * - Flags running VMs for automatic shutdown when student balance hits 0 or a lab's quota is reached.
 */
export function evaluateStudentMeterTick(input: {
  balanceSeconds: number;
  lastMeteredAtMs: number | null;
  nowMs: number;
  activeVms: MeteredVm[];
  labsById?: Map<number, LabQuotaSnapshot>;
}): StudentMeterEvaluation {
  const { lastMeteredAtMs, nowMs, activeVms, labsById } = input;
  const balanceSeconds = Math.max(0, Math.floor(input.balanceSeconds));
  const labBurnByLabId = new Map<number, number>();
  const poolBurnByPool = new Map<string, number>();
  const vmsToShutdown: { vm: MeteredVm; reason: 'points_exhausted' | 'lab_quota_exhausted' }[] = [];

  if (activeVms.length === 0) {
    return {
      nextBalanceSeconds: balanceSeconds,
      burnedSeconds: 0,
      nextLastMeteredAtMs: null,
      runningVms: 0,
      labBurnByLabId,
      poolBurnByPool,
      vmsToShutdown,
    };
  }

  if (balanceSeconds <= 0) {
    for (const vm of activeVms) {
      vmsToShutdown.push({ vm, reason: 'points_exhausted' });
    }
    return {
      nextBalanceSeconds: 0,
      burnedSeconds: 0,
      nextLastMeteredAtMs: nowMs,
      runningVms: activeVms.length,
      labBurnByLabId,
      poolBurnByPool,
      vmsToShutdown,
    };
  }

  let elapsedSec = 0;
  let nextLastMeteredAtMs = nowMs;

  if (lastMeteredAtMs !== null) {
    const rawElapsed = Math.floor((nowMs - lastMeteredAtMs) / 1000);
    if (rawElapsed <= 0) {
      elapsedSec = 0;
      nextLastMeteredAtMs = lastMeteredAtMs;
    } else {
      elapsedSec = Math.min(MAX_TICK_ELAPSED_SEC, rawElapsed);
      // Keep the unbilled part-second for the next tick; dropping it undercharged by up to 1s per tick.
      nextLastMeteredAtMs = nowMs - ((nowMs - lastMeteredAtMs) % 1000);
    }
  }

  const rawBurn = elapsedSec * activeVms.length;
  const burnedSeconds = Math.min(balanceSeconds, rawBurn);
  const nextBalanceSeconds = balanceSeconds - burnedSeconds;

  if (elapsedSec > 0) {
    let remainingPoolBurn = burnedSeconds;
    for (const vm of activeVms) {
      if (vm.labId !== null) {
        labBurnByLabId.set(vm.labId, (labBurnByLabId.get(vm.labId) ?? 0) + elapsedSec);
      }
      const alloc = Math.min(elapsedSec, remainingPoolBurn);
      if (alloc > 0) {
        const poolKey = vm.pool ?? '';
        poolBurnByPool.set(poolKey, (poolBurnByPool.get(poolKey) ?? 0) + alloc);
        remainingPoolBurn -= alloc;
      }
    }
  }

  if (nextBalanceSeconds <= 0) {
    for (const vm of activeVms) {
      vmsToShutdown.push({ vm, reason: 'points_exhausted' });
    }
  } else if (labsById) {
    for (const vm of activeVms) {
      if (vm.labId === null) continue;
      const snap = labsById.get(vm.labId);
      if (!snap || snap.quotaSeconds === null) continue;
      const nextLabUsed = snap.usedSeconds + (labBurnByLabId.get(snap.id) ?? 0);
      if (nextLabUsed >= snap.quotaSeconds) {
        vmsToShutdown.push({ vm, reason: 'lab_quota_exhausted' });
      }
    }
  }

  return {
    nextBalanceSeconds,
    burnedSeconds,
    nextLastMeteredAtMs,
    runningVms: activeVms.length,
    labBurnByLabId,
    poolBurnByPool,
    vmsToShutdown,
  };
}

/* ── Database Operations ─────────────────────────────────────────────── */

/**
 * Ensure `student_points` rows exist for the given userids.
 * Missing accounts are seeded with `Math.max(1, labVmCount) * defaultHoursPerVm` hours.
 */
export async function ensureStudentPoints(
  userids: string[],
  opts: { initialSecondsOverride?: number; actor?: string; reason?: string } = {},
): Promise<Map<string, StudentPointsSummary>> {
  const unique = [...new Set(userids.filter(Boolean))];
  const out = new Map<string, StudentPointsSummary>();
  if (!unique.length) return out;

  const existing = (
    await query(
      `SELECT userid, balance_seconds, total_granted_seconds, total_used_seconds, running_vms
       FROM student_points WHERE userid = ANY($1::text[])`,
      [unique],
    )
  ).rows;
  for (const r of existing) out.set(r.userid, toPointsSummary(r));

  const missing = unique.filter((u) => !out.has(u));
  if (!missing.length) return out;

  // Count how many total machines each missing student already has across assigned labs so existing multi-VM students get 300h per VM.
  const labSpecs: { username: string; spec: BlueprintSpec }[] = (
    await query(
      `SELECT l.username, b.spec
       FROM labs l JOIN blueprints b ON b.id = l.blueprint_id
       WHERE l.username = ANY($1::text[])`,
      [missing],
    )
  ).rows;
  const vmsByUser = new Map<string, number>();
  for (const r of labSpecs) {
    const count = Array.isArray(r.spec?.machines) ? r.spec.machines.length : 1;
    vmsByUser.set(r.username, (vmsByUser.get(r.username) ?? 0) + count);
  }

  const perVmSec = defaultSecondsPerVm();
  const actor = opts.actor ?? 'system';

  const client = await getClient();
  try {
    await client.query('BEGIN');
    for (const userid of missing) {
      const vmCount = Math.max(1, vmsByUser.get(userid) ?? 1);
      const initialSec =
        opts.initialSecondsOverride !== undefined
          ? Math.max(0, Math.round(opts.initialSecondsOverride))
          : vmCount * perVmSec;
      const ins = await client.query(
        `INSERT INTO student_points (userid, balance_seconds, total_granted_seconds, total_used_seconds, running_vms)
         VALUES ($1, $2, $2, 0, 0)
         ON CONFLICT (userid) DO NOTHING
         RETURNING userid, balance_seconds, total_granted_seconds, total_used_seconds, running_vms`,
        [userid, initialSec],
      );
      if (ins.rows[0]) {
        const reason =
          opts.reason ??
          `Default starting allocation (${secondsToHours(initialSec)}h · ${secondsToPoints(initialSec)} pts)`;
        await client.query(
          `INSERT INTO point_ledger (userid, delta_seconds, balance_after, reason, actor)
           VALUES ($1, $2, $2, $3, $4)`,
          [userid, initialSec, reason, actor],
        );
        out.set(userid, toPointsSummary(ins.rows[0]));
      } else {
        const cur = (
          await client.query(
            `SELECT userid, balance_seconds, total_granted_seconds, total_used_seconds, running_vms
             FROM student_points WHERE userid = $1`,
            [userid],
          )
        ).rows[0];
        if (cur) out.set(userid, toPointsSummary(cur));
      }
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  return out;
}

export async function getStudentPoints(userid: string, liveRunningVms?: number): Promise<StudentPointsSummary> {
  const map = await ensureStudentPoints([userid]);
  const summary = map.get(userid)!;
  if (liveRunningVms === undefined || liveRunningVms === summary.running_vms) return summary;
  return toPointsSummary(summary, liveRunningVms);
}

/**
 * Check whether a non-admin student is allowed to start/launch machines right now.
 * Returns an actionable error string when blocked (0 points or lab quota reached), or null when allowed.
 */
export async function checkStudentCanRunVm(userid: string, labId?: number | null): Promise<string | null> {
  const summary = await getStudentPoints(userid);
  if (summary.balance_seconds <= 0) {
    return 'You have 0 points remaining. Running machines are disabled until your instructor adds more points.';
  }
  if (labId) {
    const lab = (
      await query('SELECT pool, quota_seconds, used_seconds FROM labs WHERE id = $1', [labId])
    ).rows[0];
    if (lab && lab.quota_seconds !== null && Number(lab.used_seconds) >= Number(lab.quota_seconds)) {
      const capPts = secondsToPoints(Number(lab.quota_seconds));
      return `Lab “${lab.pool}” has used all ${capPts} allocated lab points. Ask your instructor to increase this lab’s point limit.`;
    }
  }
  return null;
}

/**
 * Adjust points (`add`, `deduct`, `set`, or `ensure_min`) for one or more students atomically,
 * recording every change in `point_ledger`.
 */
export async function adjustStudentPoints(opts: {
  userids: string[];
  mode: PointsAdjustMode;
  seconds: number;
  reason: string;
  actor: string;
  labId?: number | null;
}): Promise<StudentPointsSummary[]> {
  const unique = [...new Set(opts.userids.filter(Boolean))];
  if (!unique.length) return [];
  await ensureStudentPoints(unique, { actor: opts.actor });

  const amount = Math.max(0, Math.round(opts.seconds));
  const reason = opts.reason.trim().slice(0, 240) || 'Admin point adjustment';
  const results: StudentPointsSummary[] = [];
  const lowAlerts: { userid: string; prevBalanceSeconds: number; nextBalanceSeconds: number; totalGrantedSeconds: number }[] = [];

  const client = await getClient();
  try {
    await client.query('BEGIN');
    for (const userid of unique) {
      const row = (
        await client.query(
          `SELECT userid, balance_seconds, total_granted_seconds, total_used_seconds, running_vms
           FROM student_points WHERE userid = $1 FOR UPDATE`,
          [userid],
        )
      ).rows[0];
      if (!row) continue;

      const cur = Math.max(0, Number(row.balance_seconds) || 0);
      let next = cur;
      if (opts.mode === 'add') next = cur + amount;
      else if (opts.mode === 'deduct') next = Math.max(0, cur - amount);
      else if (opts.mode === 'set') next = amount;
      else if (opts.mode === 'ensure_min') next = Math.max(cur, amount);

      const delta = next - cur;
      const addedGrant = delta > 0 ? delta : 0;

      const updated = (
        await client.query(
          `UPDATE student_points
           SET balance_seconds = $2,
               total_granted_seconds = total_granted_seconds + $3,
               updated_at = NOW()
           WHERE userid = $1
           RETURNING userid, balance_seconds, total_granted_seconds, total_used_seconds, running_vms`,
          [userid, next, addedGrant],
        )
      ).rows[0];

      if (delta !== 0 || opts.mode === 'set') {
        await client.query(
          `INSERT INTO point_ledger (userid, delta_seconds, balance_after, reason, actor, lab_id)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [userid, delta, next, reason, opts.actor, opts.labId ?? null],
        );
      }
      const summary = toPointsSummary(updated);
      results.push(summary);
      if (next < cur) {
        lowAlerts.push({
          userid,
          prevBalanceSeconds: cur,
          nextBalanceSeconds: next,
          totalGrantedSeconds: summary.total_granted_seconds,
        });
      }
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  for (const a of lowAlerts) {
    await checkAndNotifyLowPoints(a).catch((e) =>
      logger.warn(`Low-points notification for ${a.userid} failed: ${(e as Error).message}`),
    );
  }
  return results;
}

/** Notify a student when a balance drop crosses <= 25% or <= 10% of total_granted_seconds. */
export async function checkAndNotifyLowPoints(
  input: {
    userid: string;
    prevBalanceSeconds: number;
    nextBalanceSeconds: number;
    totalGrantedSeconds: number;
  },
  deps?: NotifyDeps,
): Promise<LowPointsPct | null> {
  const pct = crossedPointsThreshold(input.prevBalanceSeconds, input.nextBalanceSeconds, input.totalGrantedSeconds);
  if (pct === null) return null;
  const pts = secondsToPoints(input.nextBalanceSeconds);
  const hrs = secondsToHours(input.nextBalanceSeconds);
  const totalHrs = secondsToHours(input.totalGrantedSeconds);
  await notify(
    {
      event: 'points.low',
      userid: input.userid,
      title: `Lab time down to ${pct}% (${pts} pts left)`,
      body: `You have ${hrs} VM-hours (${pts} points) left out of ${totalHrs} hours. Shut down machines when you finish practising so your lab time lasts.`,
      link: '/dashboard',
      dedupeKey: pointsLowDedupeKey(input.userid, pct, input.totalGrantedSeconds),
      actor: POINTS_ACTOR,
    },
    deps,
  );
  return pct;
}

export async function setLabsQuota(
  labIds: number[],
  quotaSeconds: number | null,
  resetUsed = false,
): Promise<void> {
  if (!labIds.length) return;
  if (resetUsed) {
    await query(
      `UPDATE labs SET quota_seconds = $2, used_seconds = 0 WHERE id = ANY($1::int[])`,
      [labIds, quotaSeconds],
    );
  } else {
    await query(
      `UPDATE labs SET quota_seconds = $2 WHERE id = ANY($1::int[])`,
      [labIds, quotaSeconds],
    );
  }
}

export async function listPointLedger(userid: string, limit = 30): Promise<PointLedgerEntry[]> {
  const rows = (
    await query(
      `SELECT id, at, userid, delta_seconds, balance_after, reason, actor, lab_id
       FROM point_ledger
       WHERE userid = $1
       ORDER BY at DESC, id DESC
       LIMIT $2`,
      [userid, Math.min(200, Math.max(1, limit))],
    )
  ).rows;
  return rows.map((r) => ({
    id: String(r.id),
    at: new Date(r.at).toISOString(),
    userid: r.userid,
    delta_seconds: Number(r.delta_seconds),
    delta_points: secondsToPoints(Math.abs(Number(r.delta_seconds))) * (Number(r.delta_seconds) < 0 ? -1 : 1),
    balance_after: Number(r.balance_after),
    balance_after_points: secondsToPoints(Number(r.balance_after)),
    reason: r.reason,
    actor: r.actor,
    lab_id: r.lab_id ?? null,
  }));
}

export async function listDailyPointUsage(userid: string, limit = 30): Promise<DailyPointUsageEntry[]> {
  if (!userid) return [];
  const cap = Math.min(180, Math.max(1, Math.trunc(limit)));
  const rows = (
    await query(
      `SELECT day::text AS day, pool, used_seconds
       FROM point_daily_usage
       WHERE userid = $1
       ORDER BY day DESC, pool ASC
       LIMIT $2`,
      [userid, cap],
    )
  ).rows;
  return rows.map((r) => {
    const usedSec = Math.max(0, Number(r.used_seconds) || 0);
    return {
      day: String(r.day),
      pool: String(r.pool ?? ''),
      used_seconds: usedSec,
      used_points: secondsToPoints(usedSec),
    };
  });
}

export async function recordDailyPointUsage(
  userid: string,
  dayIst: string,
  pool: string,
  usedSeconds: number,
): Promise<void> {
  const sec = Math.max(0, Math.round(usedSeconds));
  if (!userid || sec <= 0) return;
  await query(
    `INSERT INTO point_daily_usage (userid, day, pool, used_seconds)
     VALUES ($1, $2::date, $3, $4)
     ON CONFLICT (userid, day, pool)
     DO UPDATE SET used_seconds = point_daily_usage.used_seconds + EXCLUDED.used_seconds`,
    [userid, dayIst, pool || '', sec],
  );
}

/**
 * Reset one or more students' lab point balances to a fresh default allocation on term renewal
 * (RHLS policy: unused hours do not carry over, `total_granted_seconds = freshSeconds`, `total_used_seconds = 0`,
 * and prior `points.low` / `access.expiring` dedupe keys clear so 25%/10% and 7d/1d warnings re-arm cleanly).
 */
export async function renewStudentPoints(
  userids: string[],
  actor: string,
): Promise<StudentPointsSummary[]> {
  const unique = [...new Set(userids.filter(Boolean))];
  if (!unique.length) return [];
  await ensureStudentPoints(unique, { actor });

  const labSpecs: { username: string; spec: BlueprintSpec }[] = (
    await query(
      `SELECT l.username, b.spec
       FROM labs l JOIN blueprints b ON b.id = l.blueprint_id
       WHERE l.username = ANY($1::text[])`,
      [unique],
    )
  ).rows;
  const freshByUser = new Map<string, number>();
  for (const r of labSpecs) {
    const budget = r.spec ? courseBudgetSeconds(r.spec) : defaultSecondsPerVm();
    freshByUser.set(r.username, (freshByUser.get(r.username) ?? 0) + budget);
  }
  const singleDefaultSec = defaultSecondsPerVm();
  const out: StudentPointsSummary[] = [];

  const client = await getClient();
  try {
    await client.query('BEGIN');
    for (const userid of unique) {
      const row = (
        await client.query(
          `SELECT userid, balance_seconds, running_vms FROM student_points WHERE userid = $1 FOR UPDATE`,
          [userid],
        )
      ).rows[0];
      if (!row) continue;

      const cur = Math.max(0, Number(row.balance_seconds) || 0);
      const freshSeconds = freshByUser.get(userid) ?? singleDefaultSec;
      const delta = freshSeconds - cur;

      const updated = (
        await client.query(
          `UPDATE student_points
           SET balance_seconds = $2,
               total_granted_seconds = $2,
               total_used_seconds = 0,
               updated_at = NOW()
           WHERE userid = $1
           RETURNING userid, balance_seconds, total_granted_seconds, total_used_seconds, running_vms`,
          [userid, freshSeconds],
        )
      ).rows[0];

      await client.query(
        `INSERT INTO point_ledger (userid, delta_seconds, balance_after, reason, actor)
         VALUES ($1, $2, $3, 'Term renewed (unused points reset)', $4)`,
        [userid, delta, freshSeconds, actor],
      );
      await client.query(`UPDATE labs SET used_seconds = 0 WHERE username = $1`, [userid]);
      await client.query(
        `UPDATE notifications
         SET dedupe_key = NULL
         WHERE userid = $1 AND event IN ('points.low', 'access.expiring') AND dedupe_key IS NOT NULL`,
        [userid],
      );
      out.push(toPointsSummary(updated));
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  return out;
}

export async function deleteStudentPoints(userid: string): Promise<void> {
  await query('DELETE FROM notifications WHERE userid = $1', [userid]);
  await query('DELETE FROM point_daily_usage WHERE userid = $1', [userid]);
  await query('DELETE FROM student_points WHERE userid = $1', [userid]);
  await query('DELETE FROM point_ledger WHERE userid = $1', [userid]);
}

/* ── Background Metering & Zero-Point Auto-Shutdown Loop ─────────────── */

const SHUTDOWN_RESEND_MS = 2 * 60_000;
const recentShutdowns = new Map<string, number>();

let meterTimer: NodeJS.Timeout | null = null;
let runningMeter = false;

export async function runPointsMeterTick(): Promise<void> {
  recordLoopHeartbeat('pointsMeter');
  if (runningMeter) return;
  runningMeter = true;
  try {
    const nodes = await listNodes();
    const onlineNodes = nodes.filter((n) => n.power_state === 'online' && Boolean(nodeDecryptedToken(n)));
    if (!onlineNodes.length) return;

    // Load all managed labs and known student_points accounts
    const [labRowsRes, knownStudentsRes] = await Promise.all([
      query(`SELECT id, username, pool, node_id, status, quota_seconds, used_seconds FROM labs`),
      query(`SELECT userid FROM student_points`),
    ]);

    const labByNodePool = new Map<string, { id: number; username: string; pool: string; quotaSeconds: number | null; usedSeconds: number }>();
    const labsById = new Map<number, LabQuotaSnapshot>();
    const primary = nodes.find((n) => n.is_primary);
    const allStudentIds = new Set<string>(
      knownStudentsRes.rows.map((r: any) => String(r.userid)).filter((u: string) => USERID_RE.test(u)),
    );

    for (const r of labRowsRes.rows as any[]) {
      if (!USERID_RE.test(String(r.username))) continue;
      allStudentIds.add(r.username);
      const nid = r.node_id ?? primary?.id;
      const snap: LabQuotaSnapshot = {
        id: r.id,
        pool: r.pool,
        quotaSeconds: r.quota_seconds !== null && r.quota_seconds !== undefined ? Number(r.quota_seconds) : null,
        usedSeconds: Number(r.used_seconds) || 0,
      };
      labsById.set(r.id, snap);
      if (nid) {
        labByNodePool.set(`${nid}:${r.pool}`, {
          id: r.id,
          username: r.username,
          pool: r.pool,
          quotaSeconds: snap.quotaSeconds,
          usedSeconds: snap.usedSeconds,
        });
      }
    }

    if (!allStudentIds.size) return;

    // Ensure every student with labs has a seeded student_points row
    await ensureStudentPoints([...allStudentIds]);

    // Poll running/paused VMs across all online nodes
    const activeByStudent = new Map<string, MeteredVm[]>();
    const nodeById = new Map<number, ProxmoxNode>(nodes.map((n) => [n.id, n]));
    const reachableNodeIds = new Set<number>();

    await Promise.all(
      onlineNodes.map(async (node) => {
        try {
          const api = asNodeToken(node);
          const byPool = await guestsByPool(api);
          reachableNodeIds.add(node.id);
          for (const [pool, guests] of byPool) {
            const managed = labByNodePool.get(`${node.id}:${pool}`);
            let ownerUserid: string | null = managed?.username ?? null;
            if (!ownerUserid && node.is_primary && allStudentIds.has(`${pool}@pve`)) {
              ownerUserid = `${pool}@pve`;
            }
            if (!ownerUserid) continue;

            for (const g of guests) {
              if (g.status !== 'running' && g.status !== 'paused') continue;
              const vm: MeteredVm = {
                nodeId: node.id,
                nodeSlug: node.slug,
                pveNode: g.node || node.pve_node,
                vmid: g.vmid,
                name: g.name || `${g.type}-${g.vmid}`,
                type: g.type,
                labId: managed?.id ?? null,
                pool,
              };
              activeByStudent.set(ownerUserid, [...(activeByStudent.get(ownerUserid) ?? []), vm]);
            }
          }
        } catch (e) {
          logger.warn(`Points meter skipped unreachable node ${node.slug}: ${pveError(e)}`);
        }
      }),
    );

    if (!reachableNodeIds.size) return;

    const nowMs = Date.now();
    const dayIst = today(new Date(nowMs));
    const shutdownQueue: { userid: string; vm: MeteredVm; reason: 'points_exhausted' | 'lab_quota_exhausted' }[] = [];
    const lowPointsQueue: { userid: string; prevBalanceSeconds: number; nextBalanceSeconds: number; totalGrantedSeconds: number }[] = [];

    // Update each student's metered balance atomically
    const client = await getClient();
    try {
      await client.query('BEGIN');
      const rows = (
        await client.query(
          `SELECT userid, balance_seconds, total_granted_seconds, running_vms, last_metered_at
           FROM student_points FOR UPDATE`,
        )
      ).rows;

      for (const r of rows) {
        const userid = String(r.userid);
        const activeVms = activeByStudent.get(userid) ?? [];
        const lastMs = r.last_metered_at ? new Date(r.last_metered_at).getTime() : null;
        const prevBalance = Math.max(0, Number(r.balance_seconds) || 0);
        const totalGranted = Math.max(0, Number(r.total_granted_seconds) || 0);

        const evalRes = evaluateStudentMeterTick({
          balanceSeconds: prevBalance,
          lastMeteredAtMs: lastMs,
          nowMs,
          activeVms,
          labsById,
        });

        const nextMeterIso = evalRes.nextLastMeteredAtMs !== null ? new Date(evalRes.nextLastMeteredAtMs).toISOString() : null;
        const changed =
          evalRes.burnedSeconds > 0 ||
          Number(r.running_vms) !== evalRes.runningVms ||
          (lastMs !== evalRes.nextLastMeteredAtMs);

        if (changed) {
          await client.query(
            `UPDATE student_points
             SET balance_seconds = $2,
                 total_used_seconds = total_used_seconds + $3,
                 running_vms = $4,
                 last_metered_at = $5,
                 updated_at = NOW()
             WHERE userid = $1`,
            [userid, evalRes.nextBalanceSeconds, evalRes.burnedSeconds, evalRes.runningVms, nextMeterIso],
          );
        }

        for (const [labId, burned] of evalRes.labBurnByLabId) {
          if (burned > 0) {
            await client.query(`UPDATE labs SET used_seconds = used_seconds + $2 WHERE id = $1`, [labId, burned]);
          }
        }

        if (evalRes.burnedSeconds > 0) {
          for (const [pool, burned] of evalRes.poolBurnByPool) {
            if (burned > 0) {
              await client.query(
                `INSERT INTO point_daily_usage (userid, day, pool, used_seconds)
                 VALUES ($1, $2::date, $3, $4)
                 ON CONFLICT (userid, day, pool)
                 DO UPDATE SET used_seconds = point_daily_usage.used_seconds + EXCLUDED.used_seconds`,
                [userid, dayIst, pool, burned],
              );
            }
          }
        }

        if (prevBalance > 0 && evalRes.nextBalanceSeconds === 0 && evalRes.burnedSeconds > 0) {
          await client.query(
            `INSERT INTO point_ledger (userid, delta_seconds, balance_after, reason, actor)
             VALUES ($1, $2, 0, 'Points exhausted — automatic VM shutdown triggered', $3)`,
            [userid, -evalRes.burnedSeconds, POINTS_ACTOR],
          );
        }

        if (evalRes.burnedSeconds > 0 && evalRes.nextBalanceSeconds < prevBalance) {
          lowPointsQueue.push({
            userid,
            prevBalanceSeconds: prevBalance,
            nextBalanceSeconds: evalRes.nextBalanceSeconds,
            totalGrantedSeconds: totalGranted,
          });
        }

        for (const item of evalRes.vmsToShutdown) {
          shutdownQueue.push({ userid, ...item });
        }
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    for (const a of lowPointsQueue) {
      await checkAndNotifyLowPoints(a).catch((e) =>
        logger.warn(`Low-points notification for ${a.userid} failed: ${(e as Error).message}`),
      );
    }

    // Dispatch automatic shutdowns outside the DB transaction. A lab being auto-graded is left alone until grading ends:
    // shutting it down mid-check would score the student 0.
    const busyPools = shutdownQueue.length ? await gradingPools() : new Set<string>();
    for (const { userid, vm, reason } of shutdownQueue) {
      if (vm.pool && busyPools.has(vm.pool)) continue;
      const key = `${vm.nodeSlug}:${vm.vmid}`;
      if (nowMs - (recentShutdowns.get(key) ?? 0) < SHUTDOWN_RESEND_MS) continue;
      const node = nodeById.get(vm.nodeId);
      if (!node || !nodeDecryptedToken(node) || node.power_state !== 'online') continue;

      recentShutdowns.set(key, nowMs);
      try {
        const api = asNodeToken(node);
        await shutdownVmOn(api, vm.pveNode, vm.type, vm.vmid);
        await AutoStopScheduleModel.cancel(vm.vmid, vm.nodeSlug).catch(() => {});
        const why = reason === 'lab_quota_exhausted' ? 'lab point quota reached' : 'student points reached 0';
        logger.info(`Auto-shutdown sent to ${vm.name} (${vm.vmid}) on ${vm.nodeSlug} for ${userid} (${why})`);
        await audit(POINTS_ACTOR, 'vm.points_shutdown', `${vm.nodeSlug}/${vm.vmid}`, {
          userid,
          vmName: vm.name,
          pool: vm.pool,
          reason,
        });
      } catch (e) {
        recentShutdowns.delete(key);
        logger.error(`Failed points auto-shutdown for ${vm.name} (${vm.vmid}) on ${vm.nodeSlug}: ${pveError(e)}`);
      }
    }
  } catch (err) {
    logger.error('Points meter tick error', err);
  } finally {
    runningMeter = false;
  }
}

export function triggerPointsMeterNow(): void {
  setImmediate(() => {
    void runPointsMeterTick();
  });
}

export function startPointsMeter(intervalMs = 15_000): void {
  if (meterTimer) return;
  meterTimer = setInterval(() => {
    void runPointsMeterTick();
  }, intervalMs);
  void runPointsMeterTick();
  logger.info(`Student points meter started (1 pt = 15m, interval=${Math.round(intervalMs / 1000)}s)`);
}

export function stopPointsMeter(): void {
  if (meterTimer) {
    clearInterval(meterTimer);
    meterTimer = null;
  }
}
