import { Router, Request, Response, NextFunction } from 'express';
import { query } from '../database/index.js';
import { CsrfError, resolveCaller, type Caller } from '../middleware/admin.js';
import { NODE_RE, pveError, userCan, verifyTicketIdentity, waitTask } from '../services/proxmox.js';
import { labsByPools, launchLabOnDemand } from '../services/labs.js';
import { resolveLabNetwork } from '../services/blueprints.js';
import { invalidateNodeResourcesCache } from '../services/nodeCache.js';
import { authorizeGuestAccess, studentFleetView } from '../services/studentAccess.js';
import {
  checkStudentCanRunVm,
  getStudentPoints,
  listDailyPointUsage,
  listPointLedger,
  triggerPointsMeterNow,
} from '../services/points.js';
import { visibleNoteBody, visibleNotes } from '../services/notes.js';
import { settings } from '../services/settings.js';
import { listExams, readExamProgress, readExamStart, startExam, updateExam } from '../services/exams.js';
import { applyTemplateParams, GRADING_BUSY, isLabBeingGraded } from '../services/grading.js';

export const labsRouter = Router();

const POOL_RE = /^[A-Za-z0-9._-]{1,64}$/;
const POWER_ACTIONS = new Set(['start', 'shutdown', 'reboot', 'stop', 'reset']);
type Handler = (req: Request, res: Response, next: NextFunction) => Promise<void>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res, next).catch(next);

labsRouter.use(wrap(async (req: Request, res: Response, next: NextFunction) => {
  try {
    const caller = await resolveCaller(req);
    if (!caller) {
      res.status(401).json({ message: 'Sign in to Proxmox first.' });
      return;
    }
    if (!caller.pveTicket && !caller.isStudent) {
      res.status(403).json({ message: 'This account does not have Proxmox lab access.' });
      return;
    }
    res.locals.caller = caller;
    res.locals.ticket = caller.pveTicket ?? '';
    res.locals.csrf = caller.pveCsrf ?? '';
    next();
  } catch (e) {
    if (e instanceof CsrfError) {
      res.status(403).json({ message: e.message });
      return;
    }
    throw e;
  }
}));

/** Unified student/admin lab & machine view across all registered standalone Proxmox servers. */
labsRouter.get('/mine', wrap(async (_req: Request, res: Response) => {
  const sessionCaller = res.locals.caller as Caller;
  if (!res.locals.ticket) {
    res.json({
      labs: [],
      machines: [],
      points: await getStudentPoints(sessionCaller.actor),
      alumni: true,
    });
    return;
  }
  const view = await studentFleetView(res.locals.ticket, res.locals.csrf);
  if (!view) {
    res.status(401).json({ message: 'Your session has ended. Sign in again.' });
    return;
  }
  res.json({ labs: view.labs, machines: view.machines, points: view.points });
}));

/** Current student point balance, recent point ledger entries, and daily per-pool usage. */
labsRouter.get('/points', wrap(async (_req: Request, res: Response) => {
  const sessionCaller = res.locals.caller as Caller;
  if (!res.locals.ticket) {
    const [points, ledger, dailyUsage] = await Promise.all([
      getStudentPoints(sessionCaller.actor),
      listPointLedger(sessionCaller.actor, 25),
      listDailyPointUsage(sessionCaller.actor, 30),
    ]);
    res.json({ points, ledger, dailyUsage });
    return;
  }
  const view = await studentFleetView(res.locals.ticket, res.locals.csrf);
  if (!view) {
    res.status(401).json({ message: 'Your session has ended. Sign in again.' });
    return;
  }
  const [ledger, dailyUsage] = view.caller.isAdmin
    ? [[], []]
    : await Promise.all([
        listPointLedger(view.caller.username, 25),
        listDailyPointUsage(view.caller.username, 30),
      ]);
  res.json({ points: view.points, ledger, dailyUsage });
}));

/** Notes and question papers shared with the caller's labs (or cohort course blueprint for alumni). */
labsRouter.get('/notes', wrap(async (_req: Request, res: Response) => {
  const sessionCaller = res.locals.caller as Caller;
  if (!res.locals.ticket) {
    res.json(await visibleNotes(sessionCaller.actor));
    return;
  }
  const caller = await verifyTicketIdentity(res.locals.ticket);
  if (!caller) {
    res.status(401).json({ message: 'Your session has ended. Sign in again.' });
    return;
  }
  res.json(await visibleNotes(caller.isAdmin ? null : caller.username));
}));

labsRouter.get('/notes/:id', wrap(async (req: Request, res: Response) => {
  const sessionCaller = res.locals.caller as Caller;
  let readerUsername: string | null;
  if (!res.locals.ticket) {
    readerUsername = sessionCaller.actor;
  } else {
    const caller = await verifyTicketIdentity(res.locals.ticket);
    if (!caller) {
      res.status(401).json({ message: 'Your session has ended. Sign in again.' });
      return;
    }
    readerUsername = caller.isAdmin ? null : caller.username;
  }
  const id = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : null;
  let body = id === null ? null : await visibleNoteBody(id, readerUsername);
  if (body === null) {
    res.status(404).json({ message: 'This document isn’t shared with you any more.' });
    return;
  }
  const rawAttemptId = typeof req.query.attemptId === 'string' ? req.query.attemptId.trim() : '';
  if (id !== null && /^\d{1,9}$/.test(rawAttemptId)) {
    const att = (
      await query(
        'SELECT params FROM exam_attempts WHERE id = $1 AND note_id = $2 AND ($3::text IS NULL OR userid = $3) LIMIT 1',
        [Number(rawAttemptId), id, readerUsername],
      )
    ).rows[0];
    if (att?.params && typeof att.params === 'object' && !Array.isArray(att.params)) {
      body = applyTemplateParams(body, att.params as Record<string, string>);
    }
  }
  res.json({ body });
}));

/* ── Practice exams (own attempts only; see services/exams.ts) ─────────── */

/** The verified Proxmox caller for active lab operations; answers 401/403 itself when missing. */
async function callerOr401(res: Response) {
  if (!res.locals.ticket) {
    res.status(403).json({ message: 'Active Proxmox lab access is required for this action.' });
    return null;
  }
  const caller = await verifyTicketIdentity(res.locals.ticket);
  if (!caller) res.status(401).json({ message: 'Your session has ended. Sign in again.' });
  return caller;
}

labsRouter.get('/exams', wrap(async (_req: Request, res: Response) => {
  const sessionCaller = res.locals.caller as Caller;
  if (!res.locals.ticket) {
    res.json(await listExams(sessionCaller.actor, 50));
    return;
  }
  const caller = await callerOr401(res);
  if (caller) res.json(await listExams(caller.username, 50));
}));

labsRouter.post('/exams', wrap(async (req: Request, res: Response) => {
  const caller = await callerOr401(res);
  if (!caller) return;
  const start = readExamStart(req.body);
  if ('error' in start) {
    res.status(400).json({ message: start.error });
    return;
  }
  const out = await startExam(caller.username, start, caller.isAdmin);
  if ('error' in out) {
    res.status(out.status).json({ message: out.error });
    return;
  }
  res.status(201).json(out);
}));

labsRouter.patch('/exams/:id', wrap(async (req: Request, res: Response) => {
  const caller = await callerOr401(res);
  if (!caller) return;
  const progress = readExamProgress(req.body);
  if ('error' in progress) {
    res.status(400).json({ message: progress.error });
    return;
  }
  if (!/^\d{1,9}$/.test(req.params.id) || !(await updateExam(Number(req.params.id), caller.username, progress))) {
    res.status(404).json({ message: 'That exam has already ended.' });
    return;
  }
  res.status(204).end();
}));

/** Launch an assigned on-demand lab onto an available online node (or wake a standby server). */
labsRouter.post('/launch/:labId', wrap(async (req: Request, res: Response) => {
  if (!res.locals.ticket) {
    res.status(403).json({ message: 'Active Proxmox lab access is required for this action.' });
    return;
  }
  const caller = await verifyTicketIdentity(res.locals.ticket);
  if (!caller) {
    res.status(401).json({ message: 'Your session has ended. Sign in again.' });
    return;
  }
  const labId = Number(req.params.labId);
  if (!Number.isInteger(labId) || labId < 1) {
    res.status(400).json({ message: 'Invalid lab ID.' });
    return;
  }
  try {
    const result = await launchLabOnDemand(labId, caller);
    invalidateNodeResourcesCache();
    res.status(202).json(result);
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg === 'No such lab.' ? 404 : /only launch your own/i.test(msg) ? 403 : 400;
    res.status(code).json({ message: msg });
  }
}));

/** Power action on one machine across any registered standalone node. */
labsRouter.post('/machines/:nodeSlug/:type/:vmid/power', wrap(async (req: Request, res: Response) => {
  const { nodeSlug, type } = req.params;
  const vmid = Number(req.params.vmid);
  const action = String(req.body?.action ?? '');
  if (!NODE_RE.test(nodeSlug) || (type !== 'qemu' && type !== 'lxc') || !Number.isInteger(vmid) || vmid < 1 || !POWER_ACTIONS.has(action)) {
    res.status(400).json({ message: 'Expected valid node, guest type, vmid and power action.' });
    return;
  }

  const access = await authorizeGuestAccess(res.locals.ticket, nodeSlug, vmid, 'VM.PowerMgmt', res.locals.csrf);
  if (!access || access.guest.type !== type) {
    res.status(403).json({ message: 'Your account isn’t allowed to power this machine.' });
    return;
  }

  // ponytail: students on the primary node can also power their VMs through /api2 directly; only the exam UI lock covers that.
  if (await isLabBeingGraded(access.pool)) {
    res.status(409).json({ message: GRADING_BUSY });
    return;
  }

  if (!access.caller.isAdmin && (action === 'start' || action === 'reboot' || action === 'reset')) {
    const blocked = await checkStudentCanRunVm(access.caller.username, access.labId);
    if (blocked) {
      res.status(403).json({ message: blocked });
      return;
    }
  }

  try {
    const upid: string = (await access.api.post(`nodes/${access.pveNode}/${type}/${vmid}/status/${action}`, new URLSearchParams())).data.data;
    if (upid && upid.startsWith('UPID:')) await waitTask(access.api, upid, 180_000);
    if (access.labId) {
      await query(
        action === 'start' || action === 'reboot' || action === 'reset'
          ? 'UPDATE labs SET last_active_at = NOW(), stopped_since = NULL WHERE id = $1'
          : 'UPDATE labs SET last_active_at = NOW() WHERE id = $1',
        [access.labId],
      );
    }
    invalidateNodeResourcesCache(access.node.id);
    triggerPointsMeterNow();
    res.status(204).end();
  } catch (e) {
    res.status(400).json({ message: pveError(e) });
  }
}));

/** Roll one machine back to the configured `labSnapshot` across any registered standalone node. */
labsRouter.post('/machines/:nodeSlug/:type/:vmid/rebuild', wrap(async (req: Request, res: Response) => {
  const { nodeSlug, type } = req.params;
  const vmid = Number(req.params.vmid);
  if (!NODE_RE.test(nodeSlug) || (type !== 'qemu' && type !== 'lxc') || !Number.isInteger(vmid) || vmid < 1) {
    res.status(400).json({ message: 'Invalid machine.' });
    return;
  }

  const access = await authorizeGuestAccess(res.locals.ticket, nodeSlug, vmid, 'VM.Snapshot.Rollback', res.locals.csrf);
  if (!access || access.guest.type !== type) {
    res.status(403).json({ message: 'Your account isn’t allowed to rebuild this machine.' });
    return;
  }
  if (await isLabBeingGraded(access.pool)) {
    res.status(409).json({ message: GRADING_BUSY });
    return;
  }

  const snapName = settings().labSnapshot;
  try {
    const snaps: { name: string }[] = (await access.api.get(`nodes/${access.pveNode}/${type}/${vmid}/snapshot`)).data.data ?? [];
    if (!snaps.some((s) => s.name === snapName)) {
      res.status(400).json({ message: `${access.guest.name} has no “${snapName}” snapshot to rebuild from. Ask your instructor to create one.` });
      return;
    }
    const upid: string = (
      await access.api.post(`nodes/${access.pveNode}/${type}/${vmid}/snapshot/${encodeURIComponent(snapName)}/rollback`, new URLSearchParams())
    ).data.data;
    if (upid && upid.startsWith('UPID:')) await waitTask(access.api, upid, 180_000);
    if (access.labId) {
      await query('UPDATE labs SET last_active_at = NOW() WHERE id = $1', [access.labId]);
    }
    invalidateNodeResourcesCache(access.node.id);
    res.status(204).end();
  } catch (e) {
    res.status(400).json({ message: pveError(e) });
  }
}));

/** Resolved network (CIDR, domain, gateway, DNS) and per-machine IPs for pools the caller owns or can audit. */
labsRouter.get('/networks', wrap(async (req: Request, res: Response) => {
  if (!res.locals.ticket) {
    res.json({});
    return;
  }
  const caller = await verifyTicketIdentity(res.locals.ticket);
  if (!caller) {
    res.status(401).json({ message: 'Sign in first.' });
    return;
  }
  const raw = String(req.query.pools ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter((p) => POOL_RE.test(p));
  const unique = [...new Set(raw)].slice(0, 100);
  if (!unique.length) {
    res.json({});
    return;
  }

  // Allow pools owned by the caller in Postgres `labs`, plus any Primary-node pool Proxmox lets them audit.
  const ownedRows: { pool: string }[] = caller.isAdmin
    ? unique.map((pool) => ({ pool }))
    : (await query('SELECT pool FROM labs WHERE username = $1 AND pool = ANY($2::text[])', [caller.username, unique])).rows;
  const ownedSet = new Set(ownedRows.map((r) => r.pool));

  const remaining = unique.filter((p) => !ownedSet.has(p));
  const pveAllowed = (
    await Promise.all(remaining.map(async (p) => ((await userCan(res.locals.ticket, `/pool/${p}`, 'VM.Audit')) ? p : null)))
  ).filter((p): p is string => p !== null);

  const allowed = [...ownedSet, ...pveAllowed];
  const rows = await labsByPools(allowed);
  const out: Record<
    string,
    {
      cidr: string;
      domain: string;
      dns: string | null;
      gateway: string | null;
      mode: 'isolated' | 'nat';
      addressing: 'per_student' | 'shared';
      subnetIndex: number;
      machines: Record<string, string | null>;
    }
  > = {};

  for (const r of rows) {
    const resolved = resolveLabNetwork(r.spec, r.subnet_index);
    out[r.pool] = {
      ...resolved.network,
      subnetIndex: r.subnet_index,
      machines: Object.fromEntries(resolved.machines.map((m) => [m.name, m.ip])),
    };
  }
  res.json(out);
}));
