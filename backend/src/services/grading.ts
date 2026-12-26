import { randomBytes } from 'node:crypto';
import { query } from '../database/index.js';
import { logger } from '../utils/logger.js';
import { resolveLabNetwork, type BlueprintSpec } from './blueprints.js';
import { guestsByPool, tagged } from './labs.js';
import { LEADER_LOCKS, recordLoopHeartbeat, withLeaderLock } from './leader.js';
import { autoCompleteLessonsForObjectives, OBJECTIVE_SLUG_RE } from './learning.js';
import { asNodeToken, getNode, getPrimaryNode, nodeDecryptedToken, type ProxmoxNode } from './nodes.js';
import { notify } from './notify.js';
import { pveError, waitTask, type Pve } from './proxmox.js';

/**
 * Auto-graded practice exams via the QEMU guest agent (docs/GRADING-PLAN.md).
 *
 * Safety invariants:
 *   1. Check scripts (`notes.checks`) are admin-only and never sent to students; students only see check labels & pass/fail.
 *   2. Only guests tagged `examlab` inside the attempt's own lab pool are ever rebooted or executed against.
 *   3. Only the student's newest attempt on a lab, ended within the last 30 minutes, is picked up automatically.
 */

export interface GradeCheck {
  index: number;
  task: number;
  machine: string;
  points: number;
  objective?: string;
  label: string;
  script: string;
}

export interface GradeCheckResult {
  task: number;
  machine: string;
  points: number;
  earned: number;
  passed: boolean;
  objective?: string;
  label: string;
}

export interface ExamGrade {
  score: number;
  maxScore: number;
  passScore: number;
  passed: boolean;
  gradedAt: string;
  checks: GradeCheckResult[];
  machineNotes: Record<string, string>;
  error?: string;
}

const HEADER_RE = /^##\s+(\d+)\s+([A-Za-z0-9][A-Za-z0-9_-]{0,31})\s+(\d+)\s+(.+?)\s*$/;
const PARAM_DIRECTIVE_RE = /^\s*#\s*@param\b(.*)$/;
const PARAM_NAME_RE = /^[A-Z][A-Z0-9_]{0,31}$/;
const PARAM_VALUE_RE = /^[A-Za-z0-9._:/@-]{1,64}$/;
const MAX_STDIN_BYTES = 60 * 1024; // Proxmox caps agent/exec input-data at 64 KiB
const PASS_RATIO = 0.7; // 210 / 300 on standard Red Hat exams
const MAX_CONCURRENT_GRADES = 5;
const GRADE_WINDOW_MINUTES = 30;

/* ── Pure parser, parameterized templates, script builder & output parser ─ */

export function parseChecks(
  raw: string | null | undefined,
): { checks: GradeCheck[]; maxScore: number; paramsSpec: Record<string, string[]> } | { error: string; line: number } {
  const src = typeof raw === 'string' ? raw : '';
  if (!src.trim()) return { checks: [], maxScore: 0, paramsSpec: {} };

  const lines = src.split(/\r?\n/);
  const checks: GradeCheck[] = [];
  const paramsSpec: Record<string, string[]> = {};
  let cur: {
    headerLine: number;
    task: number;
    machine: string;
    points: number;
    objective?: string;
    label: string;
    body: string[];
  } | null = null;

  const flush = (): { error: string; line: number } | null => {
    if (!cur) return null;
    const meaningful = cur.body.some((l) => l.trim() && !l.trim().startsWith('#'));
    if (!meaningful) return { error: 'This check has no bash commands below its header.', line: cur.headerLine };
    checks.push({
      index: checks.length,
      task: cur.task,
      machine: cur.machine,
      points: cur.points,
      ...(cur.objective ? { objective: cur.objective } : {}),
      label: cur.label,
      script: cur.body.join('\n').trim(),
    });
    cur = null;
    return null;
  };

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = lines[i];
    if (line.startsWith('##')) {
      const err = flush();
      if (err) return err;
      const m = line.match(HEADER_RE);
      if (!m) {
        return { error: 'Header must look like "## <task> <machine> <points> [objective] <label>".', line: lineNo };
      }
      const task = Number(m[1]);
      const machine = m[2];
      const points = Number(m[3]);
      let rest = m[4].trim();
      let objective: string | undefined;
      if (rest.startsWith('[')) {
        const tagMatch = rest.match(/^\[([^\]]*)\]\s*(.*)$/);
        if (!tagMatch || !OBJECTIVE_SLUG_RE.test(tagMatch[1]) || !tagMatch[2].trim()) {
          return {
            error: 'Objective tag must look like "[objective-slug]" followed by the check label.',
            line: lineNo,
          };
        }
        objective = tagMatch[1];
        rest = tagMatch[2].trim();
      }
      const label = rest;
      if (task < 1 || task > 200) return { error: 'Task number must be between 1 and 200.', line: lineNo };
      if (points < 1 || points > 300) return { error: 'Points must be between 1 and 300.', line: lineNo };
      if (label.length > 200) return { error: 'Keep the check label under 200 characters.', line: lineNo };
      cur = { headerLine: lineNo, task, machine, points, objective, label, body: [] };
      continue;
    }

    if (!cur) {
      const pm = line.match(PARAM_DIRECTIVE_RE);
      if (pm) {
        const tokens = pm[1].trim().split(/\s+/).filter(Boolean);
        if (tokens.length !== 2 || !PARAM_NAME_RE.test(tokens[0])) {
          return { error: 'Parameter directive must look like "# @param NAME val1|val2".', line: lineNo };
        }
        const [name, rawChoices] = tokens;
        if (Object.hasOwn(paramsSpec, name)) {
          return { error: `Duplicate @param "${name}".`, line: lineNo };
        }
        const choices = rawChoices.split('|').map((v) => v.trim());
        if (!choices.length || choices.length > 32 || choices.some((v) => !PARAM_VALUE_RE.test(v))) {
          return {
            error: `Values for @param ${name} must be 1–32 pipe-separated safe tokens (letters, digits, . _ : / @ -).`,
            line: lineNo,
          };
        }
        paramsSpec[name] = choices;
        continue;
      }
      if (!line.trim() || line.trim().startsWith('#')) continue;
      return { error: 'Expected a "## <task> <machine> <points> <label>" header before commands.', line: lineNo };
    }
    cur.body.push(line);
  }

  const err = flush();
  if (err) return err;
  if (!checks.length) return { checks: [], maxScore: 0, paramsSpec };

  const maxScore = checks.reduce((sum, c) => sum + c.points, 0);
  return { checks, maxScore, paramsSpec };
}

/** Pick one value per `# @param NAME val1|val2|...` definition for a newly started exam attempt. */
export function chooseAttemptParams(
  paramsSpec: Record<string, string[]>,
  rng: () => number = Math.random,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, choices] of Object.entries(paramsSpec)) {
    if (!Array.isArray(choices) || !choices.length) continue;
    const r = rng();
    const idx = Math.min(choices.length - 1, Math.max(0, Math.floor((Number.isFinite(r) ? r : 0) * choices.length)));
    out[name] = choices[idx];
  }
  return out;
}

/** Substitute `{{NAME}}` placeholders in a question paper's Markdown with the attempt's chosen parameters. */
export function applyTemplateParams(
  markdown: string,
  params: Record<string, string> | null | undefined,
): string {
  if (!params) return markdown;
  return String(markdown ?? '').replace(/\{\{([A-Z][A-Z0-9_]{0,31})\}\}/g, (full, key: string) =>
    Object.hasOwn(params, key) ? String(params[key]) : full,
  );
}

/**
 * Build one self-contained root bash script for a single machine.
 * Each check is written to a temp script and executed with a 30s timeout, closed stdin and discarded output,
 * so heredocs (`python3 - <<'PY'`) and top-level `exit 1` inside a check cannot cut the runner short.
 */
export function buildMachineScript(
  machineChecks: Pick<GradeCheck, 'index' | 'script'>[],
  ips: Record<string, string>,
  nonce: string,
  params?: Record<string, string> | null,
): string {
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(nonce)) throw new Error('Invalid grading nonce.');
  const parts: string[] = [
    '#!/bin/bash',
    'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  ];
  for (const [host, ip] of Object.entries(ips)) {
    if (!ip) continue;
    const safeVar = host.replace(/[^A-Za-z0-9_]/g, '_');
    const safeIp = ip.replace(/[^0-9A-Fa-f.:]/g, '');
    parts.push(`export EL_IP_${safeVar}='${safeIp}'`);
  }
  if (params) {
    for (const [key, val] of Object.entries(params)) {
      if (!PARAM_NAME_RE.test(key) || typeof val !== 'string') continue;
      const safeVal = val.replace(/[^A-Za-z0-9._:/@-]/g, '');
      parts.push(`export EL_PARAM_${key}='${safeVal}'`);
    }
  }

  for (const c of machineChecks) {
    const tmp = `/tmp/.el_${nonce}_${c.index}.sh`;
    const eof = `__EL_EOF_${nonce}_${c.index}__`;
    parts.push(`cat <<'${eof}' > "${tmp}"`);
    parts.push(c.script);
    parts.push(eof);
    parts.push(`if timeout 30s /bin/bash "${tmp}" </dev/null >/dev/null 2>&1; then`);
    parts.push(`  printf '%s %d 1\\n' '${nonce}' ${c.index}`);
    parts.push('else');
    parts.push(`  printf '%s %d 0\\n' '${nonce}' ${c.index}`);
    parts.push('fi');
    parts.push(`rm -f "${tmp}"`);
  }

  parts.push(`printf '%s END\\n' '${nonce}'`);
  const script = `${parts.join('\n')}\n`;
  if (Buffer.byteLength(script) > MAX_STDIN_BYTES) {
    throw new Error(`Combined check script exceeds Proxmox’s ${MAX_STDIN_BYTES / 1024} KB guest-agent limit.`);
  }
  return script;
}

/**
 * Parse stdout from `buildMachineScript`. A missing `<nonce> END` marker means the script was cut short
 * (for example by a reboot or agent crash) and returns `null` so the machine is marked not-graded, never 0.
 */
export function parseMachineOutput(stdout: string, expectedIndices: number[], nonce: string): Map<number, boolean> | null {
  const lines = String(stdout ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.includes(`${nonce} END`)) return null;

  const out = new Map<number, boolean>();
  const prefix = `${nonce} `;
  for (const line of lines) {
    if (!line.startsWith(prefix) || line === `${nonce} END`) continue;
    const rest = line.slice(prefix.length).split(/\s+/);
    if (rest.length !== 2) continue;
    const idx = Number(rest[0]);
    if (!Number.isInteger(idx) || (rest[1] !== '0' && rest[1] !== '1')) continue;
    out.set(idx, rest[1] === '1');
  }
  for (const idx of expectedIndices) {
    if (!out.has(idx)) return null;
  }
  return out;
}

/** Pure rule from GRADING-PLAN.md §2 for whether an attempt is eligible for automatic pickup. */
export function shouldAutoGradeAttempt(
  a: {
    id: number;
    endedAtMs: number | null;
    hasChecks: boolean;
    gradeState: string | null;
    isNewestForLab: boolean;
  },
  nowMs = Date.now(),
): boolean {
  if (a.endedAtMs === null || a.endedAtMs > nowMs) return false;
  if (!a.hasChecks) return false;
  if (a.gradeState !== null && a.gradeState !== 'queued') return false;
  if (nowMs - a.endedAtMs > GRADE_WINDOW_MINUTES * 60_000) return false;
  if (!a.isNewestForLab) return false;
  return true;
}

export const passThreshold = (maxScore: number) => Math.ceil(maxScore * PASS_RATIO);

/* ── Proxmox guest-agent helpers ──────────────────────────────────────── */

async function resolveLabForAttempt(userid: string, pool: string): Promise<{
  labId: number;
  pool: string;
  subnetIndex: number;
  spec: BlueprintSpec;
  node: ProxmoxNode;
} | null> {
  const row = (
    await query(
      `SELECT l.id, l.pool, l.subnet_index, l.node_id, b.spec
       FROM labs l JOIN blueprints b ON b.id = l.blueprint_id
       WHERE l.username = $1 AND l.pool = $2 AND l.status = 'ready'`,
      [userid, pool],
    )
  ).rows[0];
  if (!row) return null;
  const node = (row.node_id ? await getNode(row.node_id) : null) ?? (await getPrimaryNode());
  if (!node || !nodeDecryptedToken(node) || node.power_state !== 'online') return null;
  return { labId: row.id, pool: row.pool, subnetIndex: row.subnet_index ?? 0, spec: row.spec as BlueprintSpec, node };
}

async function pingAgent(api: Pve, pveNode: string, vmid: number): Promise<boolean> {
  try {
    await api.post(`nodes/${encodeURIComponent(pveNode)}/qemu/${vmid}/agent/ping`, undefined, { timeout: 6000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Ping each VM's guest agent when an exam begins, so we can tell a broken /etc/fstab apart from a template without an agent.
 * The machines were usually just started (or rebuilt), so keep asking the silent ones for up to 3 minutes while they boot.
 */
export async function recordStartAgentPing(attemptId: number, userid: string, pool: string): Promise<void> {
  try {
    if (!pool) return;
    const ctx = await resolveLabForAttempt(userid, pool);
    if (!ctx) return;
    const api = asNodeToken(ctx.node);
    const ok: Record<string, boolean> = {};
    const deadline = Date.now() + 3 * 60_000;
    for (;;) {
      const guests = ((await guestsByPool(api)).get(pool) ?? []).filter((g) => tagged(g) && g.type === 'qemu');
      for (const g of guests) {
        if (!ok[g.name]) ok[g.name] = g.status === 'running' && (await pingAgent(api, g.node || ctx.node.pve_node, g.vmid));
      }
      await query('UPDATE exam_attempts SET agent_ok = $2 WHERE id = $1', [attemptId, ok]);
      if (Object.values(ok).every(Boolean) || Date.now() > deadline) return;
      await sleep(10_000);
    }
  } catch (e) {
    logger.debug(`Initial agent ping skipped for attempt ${attemptId}: ${(e as Error).message}`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rebootAndAwaitAgent(api: Pve, pveNode: string, vmid: number, currentStatus: string): Promise<boolean> {
  if (currentStatus !== 'running') {
    const upid: string | undefined = (await api.post(`nodes/${encodeURIComponent(pveNode)}/qemu/${vmid}/status/start`)).data?.data;
    if (upid) await waitTask(api, upid, 120_000).catch(() => {});
  } else {
    try {
      const upid: string | undefined = (await api.post(`nodes/${encodeURIComponent(pveNode)}/qemu/${vmid}/status/reboot`)).data?.data;
      if (upid) await waitTask(api, upid, 120_000);
    } catch {
      const upid: string | undefined = (await api.post(`nodes/${encodeURIComponent(pveNode)}/qemu/${vmid}/status/reset`)).data?.data;
      if (upid) await waitTask(api, upid, 60_000).catch(() => {});
    }
  }

  const deadline = Date.now() + 5 * 60_000;
  while (Date.now() < deadline) {
    if (await pingAgent(api, pveNode, vmid)) {
      await sleep(20_000); // let systemd services finish starting after qemu-guest-agent comes up
      return true;
    }
    await sleep(4000);
  }
  return false;
}

async function execViaAgent(api: Pve, pveNode: string, vmid: number, script: string): Promise<string | null> {
  const execRes = await api.post(
    `nodes/${encodeURIComponent(pveNode)}/qemu/${vmid}/agent/exec`,
    new URLSearchParams({ command: '/bin/bash', 'input-data': script }),
    { timeout: 15_000 },
  );
  const pid = execRes.data?.data?.pid;
  if (!pid) return null;

  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    await sleep(2500);
    const st = (
      await api.get(`nodes/${encodeURIComponent(pveNode)}/qemu/${vmid}/agent/exec-status`, {
        params: { pid },
        timeout: 10_000,
      })
    ).data?.data;
    if (st?.exited) {
      return typeof st['out-data'] === 'string' ? st['out-data'] : '';
    }
  }
  return null;
}

/* ── Grading loop ─────────────────────────────────────────────────────── */

const activeAttempts = new Set<number>();
let graderTimer: NodeJS.Timeout | null = null;

export const activeGradingCount = (): number => activeAttempts.size;

/**
 * Lab pools whose exam is queued for or in grading. The grader reboots those machines and runs the checks, so a shutdown,
 * power change or rollback there makes it blame the student ("didn't start again"). Every automatic power path skips them.
 */
export async function gradingPools(nowMs = Date.now()): Promise<Set<string>> {
  const rows = (
    await query(
      `SELECT pool, COALESCE(ended_at, started_at + minutes * interval '1 minute') AS ended_at
       FROM exam_attempts WHERE pool <> '' AND grade_state IN ('queued', 'running')`,
    )
  ).rows;
  return lockedPools(rows.map((r) => ({ pool: String(r.pool), endedAtMs: new Date(r.ended_at).getTime() })), nowMs);
}

/** Auto-pickup window (30) + one grading run (reboot 2 + agent 5 + checks 10) + slack. */
export const GRADING_LOCK_MAX_MINUTES = 60;

/**
 * Pools still locked for grading. A grading that has gone on this long past the attempt's end is wedged (grader stuck,
 * node token missing, a bug), so it stops locking the lab: power, auto-stop, points shutdowns and reclaim work again.
 * ponytail: measured from the attempt's end, so an admin's Grade again on an attempt older than this isn't protected from
 * power changes; a `grade_queued_at` column would fix that.
 */
export function lockedPools(rows: { pool: string; endedAtMs: number }[], nowMs: number): Set<string> {
  const cap = GRADING_LOCK_MAX_MINUTES * 60_000;
  return new Set(rows.filter((r) => Number.isFinite(r.endedAtMs) && nowMs - r.endedAtMs <= cap).map((r) => r.pool));
}

export async function isLabBeingGraded(pool: string | null | undefined): Promise<boolean> {
  return Boolean(pool) && (await gradingPools()).has(pool!);
}

export const GRADING_BUSY = 'Your exam is being checked on these machines right now. Wait for the result, then try again.';

export async function regradeAttempt(attemptId: number): Promise<{ ok: true } | { error: string; status?: number }> {
  const row = (
    await query(
      `SELECT a.id, a.pool, a.grade_state, n.checks
       FROM exam_attempts a LEFT JOIN notes n ON n.id = a.note_id
       WHERE a.id = $1`,
      [attemptId],
    )
  ).rows[0];
  if (!row) return { error: 'That exam attempt wasn’t found.', status: 404 };
  if (!row.pool) return { error: 'This attempt was not run on a provisioned lab pool.', status: 400 };
  if (!row.checks || !String(row.checks).trim()) return { error: 'Its question paper has no auto-grading checks.', status: 400 };
  if (row.grade_state === 'running') return { error: 'This attempt is already being graded right now.', status: 409 };

  await query(`UPDATE exam_attempts SET grade_state = 'queued' WHERE id = $1`, [attemptId]);
  triggerGraderNow();
  return { ok: true };
}

async function gradeOneAttempt(attemptId: number): Promise<void> {
  const row = (
    await query(
      `SELECT a.id, a.userid, a.pool, a.course, a.paper, a.agent_ok, a.params, n.title AS note_title, n.checks
       FROM exam_attempts a JOIN notes n ON n.id = a.note_id
       WHERE a.id = $1`,
      [attemptId],
    )
  ).rows[0];
  if (!row || !row.checks) {
    await query(`UPDATE exam_attempts SET grade_state = NULL WHERE id = $1`, [attemptId]);
    return;
  }

  const parsed = parseChecks(row.checks);
  if ('error' in parsed || !parsed.checks.length) {
    await query(`UPDATE exam_attempts SET grade_state = 'error', grade = $2 WHERE id = $1`, [
      attemptId,
      { error: 'The paper’s check script failed to parse.' },
    ]);
    return;
  }

  const ctx = await resolveLabForAttempt(row.userid, row.pool);
  if (!ctx) {
    await query(`UPDATE exam_attempts SET grade_state = 'error', grade = $2 WHERE id = $1`, [
      attemptId,
      { error: 'Lab server or controller token wasn’t reachable to grade this attempt.' },
    ]);
    return;
  }

  const api = asNodeToken(ctx.node);
  const poolGuests = ((await guestsByPool(api)).get(ctx.pool) ?? []).filter((g) => tagged(g) && g.type === 'qemu');

  // Extend any pending auto-stop to at least 60 minutes ahead so machines don't shut down mid-check.
  const minStop = new Date(Date.now() + 60 * 60_000);
  for (const g of poolGuests) {
    await query(
      `UPDATE autostop_schedules SET stop_at = GREATEST(stop_at, $3)
       WHERE node_slug = $1 AND vmid = $2 AND status = 'pending'`,
      [ctx.node.slug, g.vmid, minStop],
    ).catch(() => {});
  }

  const resolvedNet = resolveLabNetwork(ctx.spec, ctx.subnetIndex);
  const ips: Record<string, string> = {};
  for (const m of resolvedNet.machines) {
    if (m.ip) ips[m.name] = m.ip;
  }

  const neededMachines = [...new Set(parsed.checks.map((c) => c.machine))];
  const startAgentOk: Record<string, boolean> = row.agent_ok ?? {};
  const machineNotes: Record<string, string> = {};
  const checkOutcomes = new Map<number, boolean>();
  let templateError: string | null = null;

  await Promise.all(
    neededMachines.map(async (machineName) => {
      const guest = poolGuests.find((g) => g.name === machineName);
      const mChecks = parsed.checks.filter((c) => c.machine === machineName);
      if (!guest) {
        templateError = `Machine “${machineName}” wasn’t found in lab pool ${ctx.pool}.`;
        return;
      }
      const pveNode = guest.node || ctx.node.pve_node;
      const booted = await rebootAndAwaitAgent(api, pveNode, guest.vmid, guest.status);
      if (!booted) {
        if (startAgentOk[machineName] === true) {
          machineNotes[machineName] = `${machineName} didn’t start again after reboot. Check /etc/fstab and boot services first.`;
          for (const c of mChecks) checkOutcomes.set(c.index, false);
        } else {
          templateError = `Not graded: the guest agent on ${machineName} didn’t answer (check template setup and token permissions).`;
        }
        return;
      }

      const nonce = randomBytes(8).toString('hex');
      const attemptParams =
        row.params && typeof row.params === 'object' && !Array.isArray(row.params)
          ? (row.params as Record<string, string>)
          : null;
      const script = buildMachineScript(mChecks, ips, nonce, attemptParams);
      try {
        const stdout = await execViaAgent(api, pveNode, guest.vmid, script);
        const map = stdout !== null ? parseMachineOutput(stdout, mChecks.map((c) => c.index), nonce) : null;
        if (!map) {
          templateError = `Not graded: ${machineName} stopped before all checks finished.`;
          return;
        }
        for (const [idx, ok] of map) checkOutcomes.set(idx, ok);
      } catch (e) {
        templateError = `Not graded on ${machineName}: ${pveError(e)}`;
      }
    }),
  );

  if (templateError) {
    await query(`UPDATE exam_attempts SET grade_state = 'error', grade = $2 WHERE id = $1`, [attemptId, { error: templateError }]);
    return;
  }

  const results: GradeCheckResult[] = parsed.checks.map((c) => {
    const passed = checkOutcomes.get(c.index) === true;
    return {
      task: c.task,
      machine: c.machine,
      points: c.points,
      earned: passed ? c.points : 0,
      passed,
      ...(c.objective ? { objective: c.objective } : {}),
      label: c.label,
    };
  });
  const score = results.reduce((sum, r) => sum + r.earned, 0);
  const passScore = passThreshold(parsed.maxScore);
  const grade: ExamGrade = {
    score,
    maxScore: parsed.maxScore,
    passScore,
    passed: score >= passScore,
    gradedAt: new Date().toISOString(),
    checks: results,
    machineNotes,
  };
  await query(`UPDATE exam_attempts SET grade_state = 'done', grade = $2 WHERE id = $1`, [attemptId, grade]);

  const passedObjectives = results.filter((r) => r.passed && r.objective).map((r) => r.objective!);
  if (passedObjectives.length) {
    await autoCompleteLessonsForObjectives(String(row.userid), passedObjectives).catch((e) =>
      logger.warn(`Auto-completing lessons after exam ${attemptId} failed: ${(e as Error).message}`),
    );
  }

  const examLabel = [row.course, row.paper || row.note_title].filter(Boolean).join(' — ') || 'Practice exam';
  const verdict = grade.passed ? 'Passed' : 'Below pass mark';
  await notify({
    event: 'exam.graded',
    userid: String(row.userid),
    title: `${examLabel}: ${grade.score}/${grade.maxScore} (${verdict})`,
    body: `You scored ${grade.score} out of ${grade.maxScore} (pass mark ${grade.passScore}). Open Exam mode to review each check.`,
    link: '/exam',
    dedupeKey: `exam.graded:${attemptId}`,
    actor: 'Exam Lab (grader)',
  }).catch((e) => logger.warn(`Exam ${attemptId} graded notification failed: ${(e as Error).message}`));
}

const DEADLINE_SQL = `a.started_at + a.minutes * interval '1 minute'`;
const EFFECTIVE_END_SQL = `COALESCE(a.ended_at, CASE WHEN ${DEADLINE_SQL} <= NOW() THEN ${DEADLINE_SQL} END)`;

/** Queue newly expired gradable attempts (covers closed laptops) and run up to MAX_CONCURRENT_GRADES at once. */
async function tickGrader(): Promise<void> {
  recordLoopHeartbeat('grader');
  try {
    await withLeaderLock(LEADER_LOCKS.grader, async () => {
      // 1. Auto-queue eligible attempts whose deadline passed while the browser was closed.
      await query(
        `UPDATE exam_attempts a SET grade_state = 'queued', ended_at = COALESCE(a.ended_at, ${DEADLINE_SQL})
         FROM notes n
         WHERE a.note_id = n.id
           AND a.pool <> ''
           AND a.grade_state IS NULL
           AND n.checks IS NOT NULL AND length(trim(n.checks)) > 0
           AND ${EFFECTIVE_END_SQL} <= NOW()
           AND NOW() - ${EFFECTIVE_END_SQL} <= ($1::int * interval '1 minute')
           AND NOT EXISTS (
             SELECT 1 FROM exam_attempts newer
             WHERE newer.userid = a.userid AND newer.pool = a.pool
               AND (newer.started_at > a.started_at OR (newer.started_at = a.started_at AND newer.id > a.id))
           )`,
        [GRADE_WINDOW_MINUTES],
      );

      const slots = MAX_CONCURRENT_GRADES - activeAttempts.size;
      if (slots <= 0) return;

      const picked = (
        await query(
          `UPDATE exam_attempts SET grade_state = 'running'
           WHERE id IN (
             SELECT id FROM exam_attempts
             WHERE grade_state = 'queued'
             ORDER BY ended_at NULLS LAST, id
             LIMIT $1
             FOR UPDATE SKIP LOCKED
           )
           RETURNING id`,
          [slots],
        )
      ).rows as { id: number }[];

      for (const { id } of picked) {
        activeAttempts.add(id);
        gradeOneAttempt(id)
          .catch(async (e) => {
            logger.error(`Unexpected grading error on attempt ${id}: ${(e as Error).message}`);
            await query(`UPDATE exam_attempts SET grade_state = 'error', grade = $2 WHERE id = $1`, [
              id,
              { error: 'Grading stopped unexpectedly. An admin can run Grade again.' },
            ]).catch(() => {});
          })
          .finally(() => {
            activeAttempts.delete(id);
            if (graderTimer) setImmediate(() => void tickGrader());
          });
      }
    });
  } catch (e) {
    logger.error(`Exam grader tick failed: ${(e as Error).message}`);
  }
}

export function triggerGraderNow(): void {
  setImmediate(() => void tickGrader());
}

export async function startGrader(): Promise<void> {
  if (graderTimer) return;
  // Recover attempts interrupted by a backend restart; checks are read-only after reboot, so repeating is safe.
  await query(`UPDATE exam_attempts SET grade_state = 'queued' WHERE grade_state = 'running'`).catch(() => {});
  graderTimer = setInterval(() => void tickGrader(), 15_000);
  triggerGraderNow();
}

export function stopGrader(): void {
  if (graderTimer) {
    clearInterval(graderTimer);
    graderTimer = null;
  }
}
