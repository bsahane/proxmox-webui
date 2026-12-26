import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { config } from '../config/index.js';
import {
  CsrfError,
  hasRole,
  isOwnerClaimed,
  requireAuthenticated,
  requireRole,
  resolveCaller,
  wrap,
  type Caller,
  type StaffRole,
} from '../middleware/admin.js';
import { audit } from '../services/audit.js';
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  changeOwnStaffPassword,
  changeOwnStudentPassword,
  completePasswordReset,
  createAppSession,
  createStaffUser,
  deleteAppSession,
  deleteStaffUser,
  getAppSession,
  getStaffByUsername,
  hashPassword,
  listStaffUsers,
  markStaffLogin,
  passwordProblem,
  requestPasswordReset,
  sessionCookie,
  setStaffUserPassword,
  staffActorOf,
  updateStaffUser,
  verifyPassword,
  verifyTotp,
} from '../services/auth.js';
import { getPersonAuth, isPersonAlumni, savePersonPasswordHash, syncOwnStudentOnLogin } from '../services/people.js';
import {
  authenticateProxmox,
  changeOwnProxmoxPassword,
  listProxmoxRealms,
  verifyTicketIdentity,
} from '../services/proxmox.js';
import { isOwner } from '../services/settings.js';
import { decryptSecret } from '../utils/crypto.js';

export const authRouter = Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: config.nodeEnv === 'test' ? 10_000 : 40,
  message: { message: 'Too many authentication attempts. Wait a few minutes and try again.' },
  standardHeaders: true,
  legacyHeaders: false,
});

function isSecureRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim();
  return proto === 'https';
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
    secure: isSecureRequest(req),
    maxAge: SESSION_TTL_MS,
  });
}

function clearSessionCookies(req: Request, res: Response): void {
  const secure = isSecureRequest(req);
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'strict', path: '/', secure });
  res.clearCookie('PVEAuthCookie', { path: '/', secure });
}

async function toSessionView(c: {
  actor: string;
  displayName: string;
  roles: StaffRole[];
  isStudent: boolean;
  hasPveAdmin: boolean;
  pveTicket?: string | null;
  csrfToken: string | null;
}) {
  let isAlumni = false;
  if (c.isStudent) {
    const person = await getPersonAuth(c.actor);
    isAlumni = isPersonAlumni(person, Boolean(c.pveTicket));
  }
  return {
    authenticated: true as const,
    username: c.actor,
    displayName: c.displayName,
    roles: c.roles,
    isStudent: c.isStudent,
    isAlumni,
    hasPveAdmin: c.hasPveAdmin,
    ownerClaimed: await isOwnerClaimed(),
    csrfToken: c.csrfToken ?? '',
  };
}

const staffIdOf = (raw: string) => (/^[1-9]\d{0,8}$/.test(raw) ? Number(raw) : null);

/* ── Public / session endpoints ───────────────────────────────────────── */

authRouter.get('/realms', wrap(async (_req, res) => {
  res.json(await listProxmoxRealms());
}));

authRouter.get('/session', wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const caller = await resolveCaller(req, { skipCsrf: true });
  if (!caller) {
    res.json({ authenticated: false, ownerClaimed: await isOwnerClaimed() });
    return;
  }
  res.json(await toSessionView(caller));
}));

authRouter.post('/renew', requireAuthenticated, wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const rawToken = sessionCookie(req.headers.cookie);
  if (rawToken) {
    const refreshed = await getAppSession(rawToken, { forceRenewPve: true });
    if (!refreshed) {
      clearSessionCookies(req, res);
      res.status(401).json({ message: 'Your session has ended. Sign in again.' });
      return;
    }
    res.json(await toSessionView(refreshed));
    return;
  }
  res.json(await toSessionView(res.locals.caller as Caller));
}));

authRouter.post('/logout', wrap(async (req, res) => {
  const rawToken = sessionCookie(req.headers.cookie);
  if (rawToken) {
    try {
      await resolveCaller(req);
    } catch (e) {
      if (e instanceof CsrfError) {
        res.status(403).json({ message: e.message });
        return;
      }
      throw e;
    }
    await deleteAppSession(rawToken);
  }
  clearSessionCookies(req, res);
  res.status(204).end();
}));

authRouter.post('/login', authLimiter, wrap(async (req, res) => {
  const rawUser = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const realm = typeof req.body?.realm === 'string' && /^[A-Za-z0-9._-]{1,32}$/.test(req.body.realm.trim()) ? req.body.realm.trim() : 'pve';
  const otp = typeof req.body?.otp === 'string' ? req.body.otp.trim() : undefined;

  if (!rawUser || !password) {
    res.status(400).json({ message: 'Enter your username and password.' });
    return;
  }

  const lowerUser = rawUser.toLowerCase();
  const isExplicitPveRealm = lowerUser.includes('@') && !lowerUser.endsWith('@staff');

  // 1) App-managed staff password login (bare username slug or `@staff` handle)
  if (!isExplicitPveRealm) {
    const staff = await getStaffByUsername(lowerUser);
    if (staff && staff.password_hash) {
      if (!staff.enabled) {
        res.status(403).json({ message: 'This staff account is disabled.' });
        return;
      }
      if (!(await verifyPassword(password, staff.password_hash))) {
        res.status(401).json({ message: 'Invalid username or password.' });
        return;
      }
      if (staff.totp_secret_enc) {
        if (!otp) {
          res.status(401).json({ code: 'TOTP_REQUIRED', message: 'Enter your 6-digit authenticator code.' });
          return;
        }
        const secret = decryptSecret(staff.totp_secret_enc);
        if (!verifyTotp(secret, otp)) {
          res.status(401).json({ code: 'TOTP_INVALID', message: 'Invalid 6-digit authenticator code.' });
          return;
        }
      }
      const actor = staffActorOf(staff.username);
      await markStaffLogin(staff.id);
      const { token, session } = await createAppSession({
        actor,
        displayName: staff.display_name,
        kind: 'staff',
        roles: staff.roles,
        isStudent: false,
        hasPveAdmin: false,
      });
      setSessionCookie(req, res, token);
      res.json(await toSessionView(session));
      return;
    }
    if (lowerUser.endsWith('@staff')) {
      res.status(401).json({ message: 'Invalid username or password.' });
      return;
    }
  }

  // 2) Proxmox authentication (`/access/ticket` + optional 2-step `PVE:!tfa!` TOTP)
  const pveUserid = rawUser.includes('@') ? rawUser : `${rawUser}@${realm}`;
  if (!/^[^\s@/:]{1,64}@[A-Za-z0-9._-]{1,32}$/.test(pveUserid)) {
    res.status(400).json({ message: 'Enter a valid username.' });
    return;
  }

  const pveLogin = await authenticateProxmox(pveUserid, password, otp);
  if (pveLogin.kind === 'totp_required') {
    res.status(401).json({ code: 'TOTP_REQUIRED', message: 'Enter your 6-digit authenticator code.' });
    return;
  }
  if (pveLogin.kind === 'error') {
    // 3) Alumni & walk-in student fallback (`people.password_hash`) when Proxmox lab login fails
    const fallbackUserid = (rawUser.includes('@') ? rawUser : `${rawUser}@pve`).toLowerCase();
    const person = await getPersonAuth(fallbackUserid);
    if (person && person.password_hash) {
      if (await verifyPassword(password, person.password_hash)) {
        if (!person.enabled) {
          res.status(403).json({ message: 'This student account is disabled.' });
          return;
        }
        const displayName = `${person.firstname} ${person.lastname}`.trim() || person.username;
        const { token, session } = await createAppSession({
          actor: person.userid,
          displayName,
          kind: 'student',
          roles: [],
          isStudent: true,
          hasPveAdmin: false,
          pveTicket: null,
          pveCsrf: null,
        });
        setSessionCookie(req, res, token);
        res.json(await toSessionView(session));
        return;
      }
      res.status(401).json({ message: 'Invalid username or password.' });
      return;
    }

    res.status(pveLogin.status).json({
      ...(pveLogin.code && { code: pveLogin.code }),
      message: pveLogin.message,
    });
    return;
  }

  const verified = await verifyTicketIdentity(pveLogin.ticket);
  if (!verified) {
    res.status(401).json({ message: 'Could not verify Proxmox session.' });
    return;
  }

  const staffEntry = await getStaffByUsername(verified.username);
  if (staffEntry && !staffEntry.enabled) {
    res.status(403).json({ message: 'This staff account is disabled.' });
    return;
  }

  const roleSet = new Set<StaffRole>(staffEntry?.enabled ? staffEntry.roles : []);
  if (verified.isAdmin) roleSet.add('lab_admin');
  if (isOwner(verified.username)) roleSet.add('owner');
  const roles = [...roleSet];

  let displayName = staffEntry?.display_name ?? verified.username;
  const isStudent = !verified.isAdmin && roles.length === 0;
  const kind = verified.isAdmin ? 'pve_admin' : isStudent ? 'student' : 'staff';

  if (staffEntry) {
    await markStaffLogin(staffEntry.id);
  }
  if (isStudent) {
    const synced = await syncOwnStudentOnLogin(pveLogin.ticket, verified.username);
    displayName = synced.displayName;
    const savedHash = await hashPassword(password);
    await savePersonPasswordHash(verified.username, savedHash);
  }

  const { token, session } = await createAppSession({
    actor: verified.username,
    displayName,
    kind,
    roles,
    isStudent,
    hasPveAdmin: verified.isAdmin,
    pveTicket: pveLogin.ticket,
    pveCsrf: pveLogin.csrf,
  });
  setSessionCookie(req, res, token);
  res.json(await toSessionView(session));
}));

/* ── Self-service password change & WhatsApp OTP reset ────────────────── */

authRouter.post('/password', requireAuthenticated, wrap(async (req, res) => {
  const caller = res.locals.caller as Caller;
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  if (!currentPassword) {
    res.status(400).json({ message: 'Enter your current password.' });
    return;
  }
  const prob = passwordProblem(newPassword);
  if (prob) {
    res.status(400).json({ message: prob });
    return;
  }

  if (caller.pveTicket) {
    const out = await changeOwnProxmoxPassword(caller.actor, currentPassword, newPassword, {
      ticket: caller.pveTicket,
      csrf: caller.pveCsrf ?? '',
    });
    if (!out.ok) {
      res.status(out.status).json({ message: out.message });
      return;
    }
    if (caller.isStudent) {
      await savePersonPasswordHash(caller.actor, await hashPassword(newPassword));
    }
    await audit(caller.actor, 'auth.password', caller.actor);
    res.json({ ok: true });
    return;
  }

  if (caller.isStudent) {
    const out = await changeOwnStudentPassword(caller.actor, currentPassword, newPassword, caller.sessionId);
    if ('error' in out) {
      res.status(out.status).json({ message: out.error });
      return;
    }
    await audit(caller.actor, 'auth.password', caller.actor);
    res.json({ ok: true });
    return;
  }

  const out = await changeOwnStaffPassword(caller.actor, currentPassword, newPassword, caller.sessionId);
  if ('error' in out) {
    res.status(out.status).json({ message: out.error });
    return;
  }
  await audit(caller.actor, 'auth.password', caller.actor);
  res.json({ ok: true });
}));

authRouter.post('/forgot-password', authLimiter, wrap(async (req, res) => {
  const out = await requestPasswordReset(req.body?.username);
  res.status(out.status).json({ message: out.message });
}));

authRouter.post('/reset-password', authLimiter, wrap(async (req, res) => {
  const out = await completePasswordReset(req.body?.username, req.body?.code, req.body?.newPassword);
  if ('error' in out) {
    res.status(out.status).json({ message: out.error });
    return;
  }
  res.json(out.pveSynced !== undefined ? { ok: true, pveSynced: out.pveSynced } : { ok: true });
}));

/* ── Owner Staff Management API (`/api/auth/staff`) ───────────────────── */

authRouter.get('/staff', requireRole('owner'), wrap(async (_req, res) => {
  res.json(await listStaffUsers());
}));

authRouter.post('/staff', requireRole('owner'), wrap(async (req, res) => {
  const caller = res.locals.caller as Caller;
  const bootstrapping = !hasRole(caller, 'owner') && caller.hasPveAdmin && !(await isOwnerClaimed());
  const out = await createStaffUser(req.body ?? {}, { requireOwnerRole: bootstrapping });
  if ('error' in out) {
    res.status(out.status ?? 400).json({ message: out.error });
    return;
  }
  await audit(res.locals.admin, 'staff.create', out.staff.actor, {
    roles: out.staff.roles,
    enabled: out.staff.enabled,
    hasPassword: out.staff.has_password,
    hasTotp: out.staff.has_totp,
  });
  res.status(201).json(out.totpSecret ? out : out.staff);
}));

authRouter.patch('/staff/:id', requireRole('owner'), wrap(async (req, res) => {
  const id = staffIdOf(req.params.id);
  if (id === null) {
    res.status(404).json({ message: 'That staff account does not exist.' });
    return;
  }
  const out = await updateStaffUser(id, req.body ?? {});
  if ('error' in out) {
    res.status(out.status ?? 400).json({ message: out.error });
    return;
  }
  await audit(res.locals.admin, 'staff.update', out.staff.actor, {
    roles: out.staff.roles,
    enabled: out.staff.enabled,
    hasTotp: out.staff.has_totp,
  });
  res.json(out.totpSecret ? out : out.staff);
}));

authRouter.post('/staff/:id/password', requireRole('owner'), wrap(async (req, res) => {
  const id = staffIdOf(req.params.id);
  if (id === null) {
    res.status(404).json({ message: 'That staff account does not exist.' });
    return;
  }
  const caller = res.locals.caller as Caller;
  const out = await setStaffUserPassword(id, req.body?.password, caller.sessionId);
  if ('error' in out) {
    res.status(out.status ?? 400).json({ message: out.error });
    return;
  }
  await audit(res.locals.admin, 'staff.password', out.staff.actor);
  res.json({ ok: true });
}));

authRouter.delete('/staff/:id', requireRole('owner'), wrap(async (req, res) => {
  const id = staffIdOf(req.params.id);
  if (id === null) {
    res.status(404).json({ message: 'That staff account does not exist.' });
    return;
  }
  const out = await deleteStaffUser(id, res.locals.admin);
  if ('error' in out) {
    res.status(out.status ?? 400).json({ message: out.error });
    return;
  }
  await audit(res.locals.admin, 'staff.delete', out.actor);
  res.status(204).end();
}));
