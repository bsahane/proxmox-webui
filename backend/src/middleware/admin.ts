import { Request, Response, NextFunction } from 'express';
import type { IncomingMessage } from 'node:http';
import {
  STAFF_ROLES,
  getAppSession,
  hasRole,
  isOwnerClaimed,
  sessionCookie,
  validateSessionCsrf,
  type SessionKind,
  type StaffRole,
} from '../services/auth.js';
import { authCookie, verifyTicketIdentity } from '../services/proxmox.js';
import { isOwner } from '../services/settings.js';

export { STAFF_ROLES, hasRole, isOwnerClaimed, type StaffRole };

type Handler = (req: Request, res: Response, next: NextFunction) => Promise<void>;

/** Express 4 does not forward rejected promises to the error handler on its own. */
export const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res, next).catch(next);

export interface Caller {
  sessionId: string | null;
  actor: string;
  displayName: string;
  kind: SessionKind;
  roles: StaffRole[];
  isStudent: boolean;
  hasPveAdmin: boolean;
  pveTicket: string | null;
  pveCsrf: string | null;
  csrfToken: string | null;
}

export class CsrfError extends Error {
  statusCode = 403;
  code = 'CSRF_INVALID';
  constructor(message = 'Session security token missing or expired. Reload the page.') {
    super(message);
    this.name = 'CsrfError';
  }
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const CALLER_CACHE = Symbol('resolvedCaller');

type HeaderBag = Pick<IncomingMessage, 'headers'> & {
  method?: string;
  get?: (name: string) => string | undefined;
  [CALLER_CACHE]?: Caller | null;
};

function readHeader(req: HeaderBag, name: string): string {
  if (typeof req.get === 'function') {
    const v = req.get(name);
    if (v) return v;
  }
  const raw = req.headers?.[name.toLowerCase()];
  return Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? '');
}

export function populateCallerLocals(res: Response, caller: Caller): void {
  res.locals.caller = caller;
  res.locals.admin = caller.actor;
  res.locals.ticket = caller.pveTicket ?? '';
  res.locals.csrf = caller.pveCsrf ?? '';
  res.locals.roles = caller.roles;
}

/**
 * Resolve the signed-in caller from `el_session` (`app_sessions`, auto-renewing server-held Proxmox
 * tickets > 15 min old and checking `X-CSRF-Token` / `CSRFPreventionToken` on mutating requests),
 * falling back to legacy `PVEAuthCookie` for existing scripts and tests.
 */
export async function resolveCaller(req: HeaderBag, opts?: { skipCsrf?: boolean }): Promise<Caller | null> {
  const method = (req.method ?? 'GET').toUpperCase();
  const checkCsrf = !opts?.skipCsrf && MUTATING_METHODS.has(method);

  if (!checkCsrf && CALLER_CACHE in req) {
    return req[CALLER_CACHE] ?? null;
  }

  const rawSessionToken = sessionCookie(readHeader(req, 'cookie'));
  if (rawSessionToken) {
    const s = await getAppSession(rawSessionToken);
    if (s) {
      if (checkCsrf) {
        const supplied = readHeader(req, 'X-CSRF-Token') || readHeader(req, 'CSRFPreventionToken');
        if (!validateSessionCsrf(s, supplied)) {
          throw new CsrfError();
        }
      }
      const caller: Caller = {
        sessionId: s.id,
        actor: s.actor,
        displayName: s.displayName,
        kind: s.kind,
        roles: s.roles,
        isStudent: s.isStudent,
        hasPveAdmin: s.hasPveAdmin,
        pveTicket: s.pveTicket,
        pveCsrf: s.pveCsrf,
        csrfToken: s.csrfToken,
      };
      req[CALLER_CACHE] = caller;
      return caller;
    }
  }

  // Backward-compatible fallback to legacy PVEAuthCookie for existing scripts and tests.
  const legacyTicket = authCookie(readHeader(req, 'cookie'));
  if (legacyTicket) {
    const verified = await verifyTicketIdentity(legacyTicket);
    if (verified) {
      const roles: StaffRole[] = verified.isAdmin
        ? isOwner(verified.username)
          ? ['owner', 'lab_admin']
          : ['lab_admin']
        : [];
      const caller: Caller = {
        sessionId: null,
        actor: verified.username,
        displayName: verified.username,
        kind: verified.isAdmin ? 'pve_admin' : 'student',
        roles,
        isStudent: !verified.isAdmin,
        hasPveAdmin: verified.isAdmin,
        pveTicket: legacyTicket,
        pveCsrf: readHeader(req, 'CSRFPreventionToken'),
        csrfToken: null,
      };
      req[CALLER_CACHE] = caller;
      return caller;
    }
  }

  req[CALLER_CACHE] = null;
  return null;
}

/**
 * Extract the caller's server-held Proxmox `{ ticket, csrf, caller }` from `el_session` (with legacy
 * `PVEAuthCookie` fallback). Works for both Express `Request` and HTTP `IncomingMessage` WebSocket upgrades.
 */
export async function requestPveTicket(
  req: HeaderBag,
  opts?: { skipCsrf?: boolean },
): Promise<{ ticket: string; csrf: string; caller: Caller } | null> {
  const caller = await resolveCaller(req, opts);
  if (!caller || !caller.pveTicket) return null;
  return { ticket: caller.pveTicket, csrf: caller.pveCsrf ?? '', caller };
}

async function resolveOrReply(req: Request, res: Response): Promise<Caller | null> {
  try {
    const caller = await resolveCaller(req);
    if (!caller) {
      res.status(401).json({ message: 'Your session has ended. Sign in again.' });
      return null;
    }
    populateCallerLocals(res, caller);
    return caller;
  } catch (e) {
    if (e instanceof CsrfError) {
      res.status(403).json({ message: e.message });
      return null;
    }
    throw e;
  }
}

/** Any authenticated user (student, staff, or Proxmox admin). */
export const requireAuthenticated = wrap(async (req, res, next) => {
  const caller = await resolveOrReply(req, res);
  if (caller) next();
});

/** Any signed-in staff user with at least one `StaffRole`. */
export const requireStaff = wrap(async (req, res, next) => {
  const caller = await resolveOrReply(req, res);
  if (!caller) return;
  if (!caller.roles.length) {
    res.status(403).json({ message: 'Staff access is required for this action.' });
    return;
  }
  next();
});

/**
 * Require one of `allowed` staff roles.
 * `'owner'` always passes `requireRole`; before any owner is claimed, a `hasPveAdmin` caller may
 * access `'owner'` endpoints to bootstrap ownership.
 */
export const requireRole = (...allowed: StaffRole[]) =>
  wrap(async (req, res, next) => {
    const caller = await resolveOrReply(req, res);
    if (!caller) return;
    if (hasRole(caller, ...allowed)) {
      next();
      return;
    }
    if (allowed.includes('owner') && caller.hasPveAdmin && !(await isOwnerClaimed())) {
      next();
      return;
    }
    res.status(403).json({ message: `This action requires ${allowed.join(' or ')} permissions.` });
  });

/** Require a live Proxmox cluster-admin session (`Sys.Modify` on `/` + server-held Proxmox ticket). */
export const requirePveAdmin = wrap(async (req, res, next) => {
  const caller = await resolveOrReply(req, res);
  if (!caller) return;
  if (!caller.hasPveAdmin || !caller.pveTicket) {
    res.status(403).json({ message: 'Only Proxmox administrators (Sys.Modify on /) can do this.' });
    return;
  }
  next();
});

/** Require either the institute `owner` role or a live Proxmox administrator session. */
export const requireOwnerOrPveAdmin = wrap(async (req, res, next) => {
  const caller = await resolveOrReply(req, res);
  if (!caller) return;
  if (hasRole(caller, 'owner') || (caller.hasPveAdmin && Boolean(caller.pveTicket))) {
    next();
    return;
  }
  res.status(403).json({ message: 'Only the institute owner or a Proxmox administrator can do this.' });
});

/** Legacy alias for Proxmox cluster-admin routes. */
export const requireAdmin = requirePveAdmin;
