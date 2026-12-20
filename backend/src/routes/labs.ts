import { Router, Request, Response, NextFunction } from 'express';
import { authCookie, userCan } from '../services/proxmox.js';
import { labsByPools } from '../services/labs.js';
import { resolveLabNetwork } from '../services/blueprints.js';

export const labsRouter = Router();

const POOL_RE = /^[A-Za-z0-9._-]{1,64}$/;
type Handler = (req: Request, res: Response) => Promise<void>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

labsRouter.use((req: Request, res: Response, next: NextFunction) => {
  const ticket = authCookie(req.headers.cookie);
  if (!ticket) {
    res.status(401).json({ message: 'Sign in to Proxmox first.' });
    return;
  }
  res.locals.ticket = ticket;
  next();
});

/** Resolved network (CIDR, domain, gateway, DNS) and per-machine IPs for the pools the caller can audit in Proxmox. */
labsRouter.get('/networks', wrap(async (req: Request, res: Response) => {
  const raw = String(req.query.pools ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter((p) => POOL_RE.test(p));
  const unique = [...new Set(raw)].slice(0, 100);
  if (!unique.length) {
    res.json({});
    return;
  }

  const allowed = (
    await Promise.all(unique.map(async (p) => ((await userCan(res.locals.ticket, `/pool/${p}`, 'VM.Audit')) ? p : null)))
  ).filter((p): p is string => p !== null);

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
