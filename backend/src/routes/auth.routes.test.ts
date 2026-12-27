// Needs PostgreSQL (`POSTGRES_HOST` / `POSTGRES_PORT` / `POSTGRES_PASSWORD`).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { closePool, initDatabase, query } from '../database/index.js';
import { errorHandler } from '../middleware/errorHandler.js';
import { STAFF_ROLES, createAppSession, createStaffUser } from '../services/auth.js';
import { loadSettings, settings } from '../services/settings.js';
import { saveOwnContact } from '../services/whatsapp.js';
import { encryptSecret } from '../utils/crypto.js';
import { academyRouter, meRouter } from './academy.js';
import { adminRouter } from './admin.js';
import { authRouter } from './auth.js';
import { feesRouter } from './fees.js';
import { adminMessagingRouter } from './messaging.js';

describe('HTTP session, CSRF, and 6-role workspace route guards', () => {
  let server: Server;
  let baseUrl = '';
  const createdUsernames: string[] = [];
  const createdWalkIns: string[] = [];

  before(async () => {
    await initDatabase();
    await loadSettings();

    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRouter);
    app.use('/api/admin/fees', feesRouter);
    app.use('/api/admin/academy', academyRouter);
    app.use('/api/admin/messaging', adminMessagingRouter);
    app.use('/api/admin', adminRouter);
    app.use('/api/me', meRouter);
    app.use(errorHandler);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    for (const u of createdWalkIns) {
      await query('DELETE FROM people WHERE userid = $1', [u]).catch(() => {});
      await query('DELETE FROM student_contacts WHERE userid = $1', [u]).catch(() => {});
      await query('DELETE FROM point_ledger WHERE userid = $1', [u]).catch(() => {});
      await query('DELETE FROM student_points WHERE userid = $1', [u]).catch(() => {});
    }
    await query('DELETE FROM batches WHERE id = $1', ['zztestbatch']).catch(() => {});
    for (const u of createdUsernames) {
      await query('DELETE FROM app_sessions WHERE actor = $1 OR actor = $2', [u, `${u}@staff`]).catch(() => {});
      await query('DELETE FROM staff_users WHERE username = $1', [u]).catch(() => {});
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closePool();
  });

  it('issues HttpOnly SameSite=Strict el_session cookies (never PVEAuthCookie) and enforces CSRF + workspace roles', async () => {
    const suffix = String(Date.now()).slice(-6);
    const ownerUser = `zzowner${suffix}`;
    const counsellorUser = `zzcouns${suffix}`;
    const accountantUser = `zzacct${suffix}`;
    const trainerUser = `zztrain${suffix}`;
    createdUsernames.push(ownerUser, counsellorUser, accountantUser, trainerUser);

    for (const [username, roles] of [
      [ownerUser, ['owner']],
      [counsellorUser, ['counsellor']],
      [accountantUser, ['accountant']],
      [trainerUser, ['trainer']],
    ] as const) {
      const res = await createStaffUser({
        username,
        displayName: username,
        password: 'Password123!',
        roles: [...roles],
      });
      assert.ok('staff' in res, `expected staff creation for ${username}`);
    }

    async function loginStaff(username: string) {
      const r = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, password: 'Password123!' }),
      });
      assert.equal(r.status, 200);
      const setCookie = r.headers.get('set-cookie') ?? '';
      assert.match(setCookie, /el_session=[^;]+/);
      assert.match(setCookie, /HttpOnly/i);
      assert.match(setCookie, /SameSite=Strict/i);
      assert.doesNotMatch(setCookie, /PVEAuthCookie/);
      const cookie = setCookie.split(';')[0]!;
      const body = (await r.json()) as { csrfToken: string; roles: string[] };
      assert.ok(body.csrfToken.length >= 32);
      return { cookie, csrf: body.csrfToken };
    }

    const counsellor = await loginStaff(counsellorUser);
    const accountant = await loginStaff(accountantUser);
    const trainer = await loginStaff(trainerUser);
    const owner = await loginStaff(ownerUser);

    // Counsellor: can read enquiries, blocked from fees and Proxmox nodes
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/academy/enquiries`, { headers: { cookie: counsellor.cookie } })).status,
      200,
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/fees`, { headers: { cookie: counsellor.cookie } })).status,
      403,
    );

    // CSRF enforcement on mutating requests: blocked without X-CSRF-Token, succeeds with X-CSRF-Token
    const walkUsername = `zzwalk${suffix}`;
    createdWalkIns.push(`${walkUsername}@pve`);
    const noCsrf = await fetch(`${baseUrl}/api/admin/students/walk-in`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: counsellor.cookie },
      body: JSON.stringify({ username: walkUsername, firstname: 'Rahul', cohort: 'zztestbatch' }),
    });
    assert.equal(noCsrf.status, 403);

    const withCsrf = await fetch(`${baseUrl}/api/admin/students/walk-in`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: counsellor.cookie,
        'x-csrf-token': counsellor.csrf,
      },
      body: JSON.stringify({ username: walkUsername, firstname: 'Rahul', cohort: 'zztestbatch' }),
    });
    assert.equal(withCsrf.status, 201);
    const walkBody = (await withCsrf.json()) as { userid: string; has_pve_account: boolean };
    assert.equal(walkBody.userid, `${walkUsername}@pve`);
    assert.equal(walkBody.has_pve_account, false);

    // Accountant: can read fees, blocked from enquiries and owner-only course mutations
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/fees`, { headers: { cookie: accountant.cookie } })).status,
      200,
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/academy/enquiries`, { headers: { cookie: accountant.cookie } })).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/admin/fees/courses`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: accountant.cookie,
            'x-csrf-token': accountant.csrf,
          },
          body: JSON.stringify({ name: 'Blocked Course', duration: '1m', fee: 1000, instalments: 1 }),
        })
      ).status,
      403,
    );

    // Trainer: can read doubts, blocked from fees and Proxmox cluster nodes
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/academy/doubts`, { headers: { cookie: trainer.cookie } })).status,
      200,
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/fees`, { headers: { cookie: trainer.cookie } })).status,
      403,
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/nodes`, { headers: { cookie: trainer.cookie } })).status,
      403,
    );

    // Owner (app-only, without Proxmox Sys.Modify): can manage staff, fees, enquiries, doubts, but NOT Proxmox cluster nodes
    assert.equal(
      (await fetch(`${baseUrl}/api/auth/staff`, { headers: { cookie: owner.cookie } })).status,
      200,
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/fees`, { headers: { cookie: owner.cookie } })).status,
      200,
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/academy/enquiries`, { headers: { cookie: owner.cookie } })).status,
      200,
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/nodes`, { headers: { cookie: owner.cookie } })).status,
      403,
    );

    // Student session: can read own notifications, blocked from staff routes
    const studentActor = `zzstud${suffix}@pve`;
    createdUsernames.push(studentActor);
    const studSess = await createAppSession({
      actor: studentActor,
      displayName: 'Test Student',
      kind: 'student',
      roles: [],
      isStudent: true,
      hasPveAdmin: false,
    });
    const studCookie = `el_session=${studSess.token}`;
    assert.equal(
      (await fetch(`${baseUrl}/api/me/notifications`, { headers: { cookie: studCookie } })).status,
      200,
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/admin/students`, { headers: { cookie: studCookie } })).status,
      403,
    );
  });

  it('sends password reset codes without storing them where staff could read them', async () => {
    const suffix = String(Date.now()).slice(-6);
    const staffUser = `zzotpstf${suffix}`;
    const studentUser = `zzotpstu${suffix}`;
    createdUsernames.push(staffUser);
    createdWalkIns.push(`${studentUser}@pve`);
    const created = await createStaffUser({ username: staffUser, displayName: staffUser, phone: '+91 98000 11122', password: 'Password123!', roles: ['trainer'] }); // not an owner: auth.test.ts counts those in parallel
    assert.ok('staff' in created);
    await query(`INSERT INTO people (userid, username, firstname, phone, enabled) VALUES ($1, $2, 'Asha', '919800011133', TRUE)`, [`${studentUser}@pve`, studentUser]);

    const sent: { chatId: string; text: string }[] = [];
    const gatewayServer = createServer(async (q, r) => {
      let raw = '';
      for await (const d of q) raw += d;
      if (q.method === 'POST') sent.push(JSON.parse(raw));
      const number = { id: 'zzotp', name: 'Test', status: 'ready' };
      const body = q.method === 'POST' ? { messageId: 'm' } : q.url === '/api/sessions' ? [number] : number;
      r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => gatewayServer.listen(0, '127.0.0.1', () => resolve()));
    const before = { ...settings() };
    Object.assign(settings(), {
      openwaUrl: `http://127.0.0.1:${(gatewayServer.address() as AddressInfo).port}`,
      openwaKeyEnc: encryptSecret('k'),
      whatsappDriver: 'openwa',
      waNumbers: {},
    });

    try {
      const forgot = async (username: string) => {
        const r = await fetch(`${baseUrl}/api/auth/forgot-password`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username }),
        });
        assert.equal(r.status, 200);
      };
      await forgot(staffUser);
      await forgot(studentUser);
      for (let i = 0; i < 100 && sent.length < 2; i++) await new Promise((r) => setTimeout(r, 20));

      // Stored nowhere, and no staff role finds it in the message list. Checked before delivery,
      // so code that queues them fails here on the leak itself.
      const stored = await query(
        `SELECT body FROM wa_broadcasts WHERE body LIKE '%password reset code%' AND created_at > NOW() - INTERVAL '1 minute'
         UNION ALL SELECT body FROM wa_messages WHERE body LIKE '%password reset code%' AND queued_at > NOW() - INTERVAL '1 minute'`,
      );
      for (const role of STAFF_ROLES) {
        const actor = `${staffUser}-${role}@staff`;
        createdUsernames.push(actor);
        const s = await createAppSession({ actor, displayName: role, kind: 'staff', roles: [role], isStudent: false, hasPveAdmin: false });
        const r = await fetch(`${baseUrl}/api/admin/messaging/whatsapp/messages`, { headers: { cookie: `el_session=${s.token}` } });
        assert.equal(r.status, role === 'lab_admin' ? 403 : 200, role);
        assert.doesNotMatch(await r.text(), /\d{6} is your .*password reset code/, `${role} can read a reset code`);
      }
      assert.equal(stored.rowCount, 0);

      // Both people did get one.
      assert.deepEqual(sent.map((m) => m.chatId).sort(), ['919800011122@c.us', '919800011133@c.us']);
      for (const m of sent) assert.match(m.text, /^\d{6} is your .*password reset code\./);

      // A student who stopped WhatsApp messages gets no code.
      await saveOwnContact(`${studentUser}@pve`, null);
      await forgot(studentUser);
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(sent.length, 2);
    } finally {
      Object.assign(settings(), before);
      gatewayServer.close();
    }
  });
});
