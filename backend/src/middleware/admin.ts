import { Request, Response, NextFunction } from 'express';
import { authCookie, isAdmin, usernameFromTicket } from '../services/proxmox.js';

type Handler = (req: Request, res: Response, next: NextFunction) => Promise<void>;

/** Express 4 does not forward rejected promises to the error handler on its own. */
export const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res, next).catch(next);

/**
 * Admins are whoever Proxmox lets change the datacenter config (Sys.Modify on /).
 * Leaves the caller's ticket, CSRF token and username in res.locals so admin work
 * runs as that admin against Proxmox, which then enforces CSRF on every write.
 */
export const requireAdmin = wrap(async (req, res, next) => {
  const ticket = authCookie(req.headers.cookie);
  if (!ticket || !(await isAdmin(ticket))) {
    res.status(403).json({ message: 'Only Proxmox administrators (Sys.Modify on /) can do this.' });
    return;
  }
  res.locals.ticket = ticket;
  res.locals.csrf = req.get('CSRFPreventionToken') ?? '';
  res.locals.admin = usernameFromTicket(ticket);
  next();
});
