import { Router, Request, Response, NextFunction } from 'express';
import { CsrfError, resolveCaller } from '../middleware/admin.js';
import { AutoStopScheduleModel } from '../models/AutoStopSchedule.js';
import { NODE_RE } from '../services/proxmox.js';
import { listNodes, nodeDecryptedToken } from '../services/nodes.js';
import { authorizeGuestAccess, studentFleetView } from '../services/studentAccess.js';
import { getStudentPoints } from '../services/points.js';
import { settings } from '../services/settings.js';
import { logger } from '../utils/logger.js';

export const autoStopRouter = Router();

const MAX_MINUTES = 24 * 60;

// Express 4 does not forward rejected promises to the error handler on its own.
type Handler = (req: Request, res: Response, next: NextFunction) => Promise<void>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res, next).catch(next);

async function autoStopEnabled(): Promise<boolean> {
  if (settings().apiToken) return true;
  const nodes = await listNodes();
  return nodes.some((n) => Boolean(nodeDecryptedToken(n)));
}

// Every route needs a Proxmox login; per-VM rights are checked via Exam Lab ownership or Primary Proxmox ACL.
autoStopRouter.use(wrap(async (req: Request, res: Response, next: NextFunction) => {
  try {
    const caller = await resolveCaller(req);
    if (!caller) {
      res.status(401).json({ message: 'Sign in to Proxmox first.' });
      return;
    }
    if (!caller.pveTicket) {
      res.status(403).json({ message: 'This account does not have Proxmox lab access.' });
      return;
    }
    res.locals.caller = caller;
    res.locals.ticket = caller.pveTicket;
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

// Pending schedules for the caller's visible VMs across all registered nodes.
autoStopRouter.get('/schedules', wrap(async (req: Request, res: Response) => {
  const view = await studentFleetView(res.locals.ticket);
  if (!view) {
    res.status(401).json({ message: 'Your session has ended. Sign in again.' });
    return;
  }
  const requested = new Set(
    String(req.query.vmids ?? '')
      .split(',')
      .map((v) => parseInt(v, 10))
      .filter((v) => Number.isInteger(v) && v > 0),
  );
  const allowedKeys = new Set(
    view.machines
      .filter((m) => requested.size === 0 || requested.has(m.vmid))
      .map((m) => `${m.node}:${m.vmid}`),
  );
  const vmids = [...new Set(view.machines.map((m) => m.vmid))];
  const allPending = await AutoStopScheduleModel.getPendingFor(vmids);
  const schedules = allPending.filter(
    (s) => allowedKeys.has(`${s.node_slug}:${s.vmid}`) || allowedKeys.has(`${s.node_name}:${s.vmid}`),
  );
  res.json({
    enabled: await autoStopEnabled(),
    schedules: schedules.map((s) => ({
      vmid: s.vmid,
      node: s.node_slug || s.node_name,
      stop_at: s.stop_at,
    })),
  });
}));

// Create or replace the schedule for one VM on a specific registered node.
autoStopRouter.post('/schedule', wrap(async (req: Request, res: Response) => {
  const { vmid, node, name, type, minutes } = req.body ?? {};
  const id = Number(vmid);
  const mins = Number(minutes);
  if (
    !Number.isInteger(id) ||
    id < 1 ||
    typeof node !== 'string' ||
    !NODE_RE.test(node) ||
    !['qemu', 'lxc'].includes(type) ||
    !Number.isInteger(mins) ||
    mins < 1 ||
    mins > MAX_MINUTES
  ) {
    res.status(400).json({ message: `Expected vmid, node, type (qemu|lxc) and minutes (1–${MAX_MINUTES}).` });
    return;
  }

  const access = await authorizeGuestAccess(res.locals.ticket, node, id, 'VM.PowerMgmt');
  if (!access) {
    res.status(403).json({ message: `You don't have power rights on machine ${id}.` });
    return;
  }
  if (!nodeDecryptedToken(access.node)) {
    res.status(503).json({ message: `Auto-stop needs an API token on node “${access.node.name}”. An admin can add one under Admin → Nodes.` });
    return;
  }

  let effectiveMins = mins;
  if (!access.caller.isAdmin) {
    const pts = await getStudentPoints(access.caller.username);
    if (pts.balance_seconds <= 0) {
      res.status(403).json({ message: 'You have 0 points remaining.' });
      return;
    }
    const maxPointMins = Math.max(1, Math.ceil(pts.balance_seconds / 60));
    effectiveMins = Math.min(mins, maxPointMins);
  }

  const schedule = await AutoStopScheduleModel.create({
    vmid: id,
    node_id: access.node.id,
    node_slug: access.node.slug,
    node_name: access.pveNode,
    vm_name: String(name || access.guest.name || id).slice(0, 255),
    vm_type: type,
    stop_at: new Date(Date.now() + effectiveMins * 60_000),
    created_by: access.caller.username,
  });
  logger.info(`Auto-stop for VM ${id} on ${access.node.slug} set to ${new Date(schedule.stop_at).toISOString()}`);
  res.status(201).json({ vmid: id, node: access.node.slug, stop_at: schedule.stop_at });
}));

// Cancel the pending schedule for one VM.
autoStopRouter.delete('/schedule/:vmid/:node', wrap(async (req: Request, res: Response) => {
  const id = parseInt(req.params.vmid, 10);
  if (!Number.isInteger(id) || !NODE_RE.test(req.params.node)) {
    res.status(400).json({ message: 'Invalid machine.' });
    return;
  }
  const access = await authorizeGuestAccess(res.locals.ticket, req.params.node, id, 'VM.PowerMgmt');
  if (!access) {
    res.status(403).json({ message: `You don't have power rights on machine ${id}.` });
    return;
  }
  await AutoStopScheduleModel.cancel(id, access.node.slug);
  res.status(204).end();
}));
