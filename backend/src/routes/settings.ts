import { Router, Request, Response } from 'express';
import { checkToken, verifyAdminOn, HOST_RE, TOKEN_RE } from '../services/proxmox.js';
import { saveSettings, settings, type Settings } from '../services/settings.js';
import { upsertPrimaryFromSettings } from '../services/nodes.js';
import { CsrfError, hasRole, requireOwnerOrPveAdmin, requireStaff, resolveCaller, wrap } from '../middleware/admin.js';
import { audit } from '../services/audit.js';
import { logger } from '../utils/logger.js';

export const settingsRouter = Router();

// Proxmox's own rule for snapshot names.
const SNAPSHOT_RE = /^[A-Za-z][A-Za-z0-9_-]{1,39}$/;

/** Never send the token secret back, only which token is in use. */
const adminView = (s: Settings) => ({
  host: s.host,
  port: s.port,
  labSnapshot: s.labSnapshot,
  defaultHoursPerVm: s.defaultHoursPerVm,
  tokenId: s.apiToken ? s.apiToken.split('=')[0] : null,
});

// Pre-login: is a host set up yet, and which snapshot does Rebuild use.
settingsRouter.get('/public', (_req, res) => {
  const s = settings();
  res.json({ configured: Boolean(s.host), labSnapshot: s.labSnapshot, defaultHoursPerVm: s.defaultHoursPerVm });
});

settingsRouter.get('/', requireStaff, (_req, res) => {
  res.json(adminView(settings()));
});

settingsRouter.put('/', requireOwnerOrPveAdmin, wrap(async (req, res) => {
  const { labSnapshot, apiToken, defaultHoursPerVm } = req.body ?? {};
  const patch: Partial<Settings> = {};

  if (labSnapshot !== undefined) {
    if (typeof labSnapshot !== 'string' || !SNAPSHOT_RE.test(labSnapshot)) {
      res.status(400).json({ message: 'Snapshot names start with a letter and use only letters, digits, - and _ (2–40 characters).' });
      return;
    }
    patch.labSnapshot = labSnapshot;
  }

  if (defaultHoursPerVm !== undefined) {
    const h = Number(defaultHoursPerVm);
    if (!Number.isInteger(h) || h < 1 || h > 10_000) {
      res.status(400).json({ message: 'Default hours per VM must be a whole number between 1 and 10,000.' });
      return;
    }
    patch.defaultHoursPerVm = h;
  }

  if (apiToken !== undefined) {
    const token = typeof apiToken === 'string' ? apiToken.trim() : null;
    if (token === null || (token && !TOKEN_RE.test(token))) {
      res.status(400).json({ message: 'API tokens look like user@realm!tokenid=secret.' });
      return;
    }
    if (token) {
      try {
        await checkToken(token);
      } catch (e) {
        res.status(400).json({ message: (e as Error).message });
        return;
      }
    }
    patch.apiToken = token;
  }

  const saved = await saveSettings(patch);
  if (patch.apiToken !== undefined) {
    await upsertPrimaryFromSettings({ apiToken: patch.apiToken });
  }
  // Log the token id only, never the secret.
  await audit(res.locals.admin, 'settings.update', null, {
    ...(patch.labSnapshot !== undefined && { labSnapshot: patch.labSnapshot }),
    ...(patch.defaultHoursPerVm !== undefined && { defaultHoursPerVm: patch.defaultHoursPerVm }),
    ...(patch.apiToken !== undefined && { apiToken: patch.apiToken ? patch.apiToken.split('=')[0] : 'removed' }),
  });
  res.json(adminView(saved));
}));

// Point the app at a Proxmox host. Before first setup anyone may do this; afterwards only owners or Proxmox admins.
// Either way the caller must prove they are an admin on the *new* host, so a typo can't lock everyone out.
settingsRouter.post('/host', wrap(async (req, res) => {
  if (settings().host) {
    let caller;
    try {
      caller = await resolveCaller(req);
    } catch (e) {
      if (e instanceof CsrfError) {
        res.status(403).json({ message: e.message });
        return;
      }
      throw e;
    }
    if (!caller || (!hasRole(caller, 'owner') && !(caller.hasPveAdmin && caller.pveTicket))) {
      res.status(403).json({ message: 'Only the institute owner or a Proxmox administrator can change the host.' });
      return;
    }
  }

  const { host, port, username, password } = req.body ?? {};
  const h = typeof host === 'string' ? host.trim() : '';
  const p = Number(port ?? 8006);
  if (!HOST_RE.test(h) || !Number.isInteger(p) || p < 1 || p > 65535) {
    res.status(400).json({ message: 'Enter a hostname or IPv4 address and a port between 1 and 65535.' });
    return;
  }
  if (typeof username !== 'string' || !username.includes('@') || typeof password !== 'string' || !password) {
    res.status(400).json({ message: 'Enter an admin username with its realm (for example root@pam) and its password.' });
    return;
  }

  let who: string;
  try {
    who = await verifyAdminOn(h, p, username.trim(), password);
  } catch (e) {
    res.status(400).json({ message: (e as Error).message });
    return;
  }

  await saveSettings({ host: h, port: p });
  await upsertPrimaryFromSettings({ host: h, port: p });
  await audit(who, 'settings.host', `${h}:${p}`);
  logger.info(`Proxmox host set to ${h}:${p} by ${who}`);
  res.json(adminView(settings()));
}));

/** nginx auth_request target: where to proxy Proxmox traffic. Only reachable inside the Docker network. */
export function upstream(_req: Request, res: Response) {
  const { host, port } = settings();
  if (!host) {
    res.status(403).end();
    return;
  }
  res.set({ 'X-Pve-Host': host, 'X-Pve-Port': String(port) }).status(204).end();
}
