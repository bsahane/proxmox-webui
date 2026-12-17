import { Router, Request, Response, NextFunction } from 'express';
import { AutoStopScheduleModel } from '../models/AutoStopSchedule.js';
import { authCookie, userCan, NODE_RE } from '../services/proxmox.js';
import { settings } from '../services/settings.js';
import { logger } from '../utils/logger.js';

export const autoStopRouter = Router();

const MAX_MINUTES = 24 * 60;

// Express 4 does not forward rejected promises to the error handler on its own.
type Handler = (req: Request, res: Response) => Promise<void>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

// Every route needs a Proxmox login; per-VM rights are checked against Proxmox itself.
autoStopRouter.use((req: Request, res: Response, next: NextFunction) => {
  const ticket = authCookie(req.headers.cookie);
  if (!ticket) {
    res.status(401).json({ message: 'Sign in to Proxmox first.' });
    return;
  }
  res.locals.ticket = ticket;
  next();
});

// Pending schedules for the given VMs (only those the caller can see).
autoStopRouter.get('/schedules', wrap(async (req: Request, res: Response) => {
  const vmids = String(req.query.vmids ?? '')
    .split(',')
    .map((v) => parseInt(v, 10))
    .filter((v) => Number.isInteger(v) && v > 0)
    .slice(0, 200);

  const visible = (
    await Promise.all(vmids.map(async (id) => ((await userCan(res.locals.ticket, `/vms/${id}`, 'VM.Audit')) ? id : null)))
  ).filter((id): id is number => id !== null);

  const schedules = await AutoStopScheduleModel.getPendingFor(visible);
  res.json({
    enabled: Boolean(settings().apiToken),
    schedules: schedules.map((s) => ({ vmid: s.vmid, node: s.node_name, stop_at: s.stop_at })),
  });
}));

// Create or replace the schedule for one VM.
autoStopRouter.post('/schedule', wrap(async (req: Request, res: Response) => {
  if (!settings().apiToken) {
    res.status(503).json({ message: 'Auto-stop is not configured on this server (no API token; an admin can add one under Admin).' });
    return;
  }
  const { vmid, node, name, type, minutes } = req.body ?? {};
  const id = Number(vmid);
  const mins = Number(minutes);
  if (!Number.isInteger(id) || id < 1 || typeof node !== 'string' || !NODE_RE.test(node) ||
      !['qemu', 'lxc'].includes(type) || !Number.isInteger(mins) || mins < 1 || mins > MAX_MINUTES) {
    res.status(400).json({ message: `Expected vmid, node, type (qemu|lxc) and minutes (1–${MAX_MINUTES}).` });
    return;
  }
  if (!(await userCan(res.locals.ticket, `/vms/${id}`, 'VM.PowerMgmt'))) {
    res.status(403).json({ message: `You don't have power rights on machine ${id}.` });
    return;
  }

  const schedule = await AutoStopScheduleModel.create({
    vmid: id,
    node_name: node,
    vm_name: String(name || id).slice(0, 255),
    vm_type: type,
    stop_at: new Date(Date.now() + mins * 60_000),
    created_by: req.ip || 'unknown',
  });
  logger.info(`Auto-stop for VM ${id} set to ${new Date(schedule.stop_at).toISOString()}`);
  res.status(201).json({ vmid: id, node, stop_at: schedule.stop_at });
}));

// Cancel the pending schedule for one VM.
autoStopRouter.delete('/schedule/:vmid/:node', wrap(async (req: Request, res: Response) => {
  const id = parseInt(req.params.vmid, 10);
  if (!Number.isInteger(id) || !NODE_RE.test(req.params.node)) {
    res.status(400).json({ message: 'Invalid machine.' });
    return;
  }
  if (!(await userCan(res.locals.ticket, `/vms/${id}`, 'VM.PowerMgmt'))) {
    res.status(403).json({ message: `You don't have power rights on machine ${id}.` });
    return;
  }
  await AutoStopScheduleModel.cancel(id, req.params.node);
  res.status(204).end();
}));
