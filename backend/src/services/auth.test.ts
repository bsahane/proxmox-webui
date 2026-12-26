// Needs PostgreSQL: POSTGRES_HOST=localhost POSTGRES_PORT=5433 POSTGRES_PASSWORD=… npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { closePool, initDatabase, query } from '../database/index.js';
import { CsrfError, resolveCaller } from '../middleware/admin.js';
import {
  NEUTRAL_RESET_MESSAGE,
  STAFF_ROLES,
  base32Decode,
  base32Encode,
  changeOwnStaffPassword,
  completeStaffPasswordReset,
  createAppSession,
  createStaffUser,
  deleteAppSession,
  deleteStaffUser,
  generateTotpSecret,
  getAppSession,
  getStaffByUsername,
  hasRole,
  hashPassword,
  normalizeRoles,
  requestStaffPasswordReset,
  totpAt,
  updateStaffUser,
  validateSessionCsrf,
  verifyPassword,
  verifyTotp,
} from './auth.js';

async function cleanUp() {
  await query("DELETE FROM app_sessions WHERE actor LIKE 'authtest_%'");
  await query("DELETE FROM staff_users WHERE username LIKE 'authtest_%'");
  await query("DELETE FROM audit_log WHERE actor LIKE 'authtest_%' OR target LIKE 'authtest_%'");
}

before(async () => {
  await initDatabase();
  await cleanUp();
});

after(async () => {
  await cleanUp();
  await closePool();
});

test('scrypt password hashing produces unique salted hashes and verifies in constant time', async () => {
  const h1 = await hashPassword('CorrectHorseBatteryStaple!');
  const h2 = await hashPassword('CorrectHorseBatteryStaple!');
  assert.ok(h1.startsWith('scrypt$'));
  assert.notEqual(h1, h2, 'each hash must carry a fresh random salt');

  assert.equal(await verifyPassword('CorrectHorseBatteryStaple!', h1), true);
  assert.equal(await verifyPassword('CorrectHorseBatteryStaple!', h2), true);
  assert.equal(await verifyPassword('WrongPassword123', h1), false);
  assert.equal(await verifyPassword('', h1), false);
  assert.equal(await verifyPassword('CorrectHorseBatteryStaple!', 'invalid$hash'), false);
  assert.equal(await verifyPassword('CorrectHorseBatteryStaple!', null), false);
});

test('RFC 6238 TOTP base32 round-trip and ±1 window verification', () => {
  // RFC 6238 standard SHA-1 seed "12345678901234567890" -> T=59s (step 1) = 287082 (8 digits) -> mod 1e6 = 287082
  const rfcSecret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));
  assert.equal(base32Decode(rfcSecret).toString('ascii'), '12345678901234567890');
  assert.equal(totpAt(rfcSecret, 1n), '287082');

  const secret = generateTotpSecret();
  const fixedNow = 1_700_000_000_000;
  const step = BigInt(Math.floor(fixedNow / 30_000));
  const currentCode = totpAt(secret, step);
  const prevCode = totpAt(secret, step - 1n);
  const expiredCode = totpAt(secret, step - 3n);

  assert.equal(verifyTotp(secret, currentCode, fixedNow), true);
  assert.equal(verifyTotp(secret, prevCode, fixedNow), true, 'adjacent 30s window is accepted');
  assert.equal(verifyTotp(secret, expiredCode, fixedNow), false, 'stale code outside window is rejected');
  assert.equal(verifyTotp(secret, 'not-6d', fixedNow), false);
});

test('staff role normalization and role matrix checks (hasRole)', () => {
  assert.equal(STAFF_ROLES.length, 6);
  assert.deepEqual(normalizeRoles(['trainer', 'counsellor', 'trainer']), ['trainer', 'counsellor']);
  assert.equal(normalizeRoles(['owner', 'superadmin']), null);
  assert.equal(normalizeRoles('owner'), null);

  const owner = { roles: ['owner'] as const };
  const counsellor = { roles: ['counsellor'] as const };
  const trainer = { roles: ['trainer'] as const };
  const accountant = { roles: ['accountant'] as const };
  const placement = { roles: ['placement'] as const };
  const labAdmin = { roles: ['lab_admin'] as const };
  const student = { roles: [] as const };

  // Owner passes every staff workspace check
  for (const role of STAFF_ROLES) {
    assert.equal(hasRole(owner, role), true, `owner should satisfy ${role}`);
  }

  // Scoped roles see only their permitted workspaces
  assert.equal(hasRole(counsellor, 'counsellor'), true);
  assert.equal(hasRole(counsellor, 'accountant'), false);
  assert.equal(hasRole(counsellor, 'lab_admin'), false);

  assert.equal(hasRole(accountant, 'owner', 'accountant'), true);
  assert.equal(hasRole(accountant, 'trainer', 'placement'), false);

  assert.equal(hasRole(trainer, 'trainer', 'placement'), true);
  assert.equal(hasRole(placement, 'placement'), true);
  assert.equal(hasRole(labAdmin, 'lab_admin'), true);
  assert.equal(hasRole(labAdmin, 'accountant'), false);

  // Student has no staff access
  assert.equal(hasRole(student), false);
  assert.equal(hasRole(student, 'counsellor'), false);
});

test('app_sessions token creation, encrypted Proxmox ticket storage, CSRF validation, and expiry', async () => {
  const { token, session } = await createAppSession({
    actor: 'authtest_priya@staff',
    displayName: 'Priya Sharma',
    kind: 'staff',
    roles: ['counsellor'],
    isStudent: false,
    hasPveAdmin: false,
    pveTicket: 'PVE:authtest_priya@pve:65A1::sig',
    pveCsrf: '65A1:csrf-secret',
  });

  // Raw token is never stored in Postgres, and Proxmox secrets are encrypted at rest
  const rawRow = (await query('SELECT token_hash, pve_ticket_enc, pve_csrf_enc FROM app_sessions WHERE id = $1', [session.id])).rows[0];
  assert.notEqual(rawRow.token_hash, token);
  assert.ok(String(rawRow.pve_ticket_enc).startsWith('v1:'));
  assert.ok(String(rawRow.pve_csrf_enc).startsWith('v1:'));

  const loaded = await getAppSession(token);
  assert.ok(loaded);
  assert.equal(loaded.actor, 'authtest_priya@staff');
  assert.deepEqual(loaded.roles, ['counsellor']);
  assert.equal(loaded.pveTicket, 'PVE:authtest_priya@pve:65A1::sig');
  assert.equal(loaded.pveCsrf, '65A1:csrf-secret');

  // CSRF validation + resolveCaller mutating request enforcement
  assert.equal(validateSessionCsrf(loaded, loaded.csrfToken), true);
  assert.equal(validateSessionCsrf(loaded, 'wrong-csrf'), false);

  const getCaller = await resolveCaller({
    method: 'GET',
    headers: { cookie: `el_session=${token}` },
  });
  assert.equal(getCaller?.actor, 'authtest_priya@staff');

  await assert.rejects(
    () =>
      resolveCaller({
        method: 'POST',
        headers: { cookie: `el_session=${token}` },
      }),
    CsrfError,
  );

  const postCaller = await resolveCaller({
    method: 'POST',
    headers: { cookie: `el_session=${token}`, 'x-csrf-token': loaded.csrfToken },
  });
  assert.equal(postCaller?.actor, 'authtest_priya@staff');

  // Expired sessions are not returned
  const expired = await createAppSession({
    actor: 'authtest_expired@staff',
    displayName: 'Expired',
    kind: 'staff',
    roles: ['trainer'],
    isStudent: false,
    hasPveAdmin: false,
    ttlMs: -1000,
  });
  assert.equal(await getAppSession(expired.token), null);

  await deleteAppSession(token);
  assert.equal(await getAppSession(token), null);
});

test('staff CRUD protects the last active owner and forgot-password OTP enforces attempt limits & resets password', async () => {
  const ownerCreated = await createStaffUser({
    username: 'authtest_owner',
    displayName: 'Kishor Owner',
    phone: '+91 98111 22333',
    password: 'InitialPassword1!',
    roles: ['owner'],
  });
  assert.ok(!('error' in ownerCreated));

  // If no other owners exist in settings or staff_users, ensure at least one active owner remains
  const otherOwners = (
    await query("SELECT COUNT(*)::int AS n FROM staff_users WHERE id <> $1 AND enabled = TRUE AND 'owner' = ANY(roles)", [
      ownerCreated.staff.id,
    ])
  ).rows[0].n;
  if (otherOwners === 0) {
    const blockedDisable = await updateStaffUser(ownerCreated.staff.id, { enabled: false });
    assert.ok('error' in blockedDisable && blockedDisable.status === 409);
    const blockedSelfDelete = await deleteStaffUser(ownerCreated.staff.id, 'authtest_owner@staff');
    assert.ok('error' in blockedSelfDelete && blockedSelfDelete.status === 409);
  }

  // Create a trainer account with WhatsApp phone and an active session
  const trainerCreated = await createStaffUser({
    username: 'authtest_trainer',
    displayName: 'Trainer Amit',
    phone: '+91 98222 33444',
    password: 'OldPassword123!',
    roles: ['trainer'],
  });
  assert.ok(!('error' in trainerCreated));

  const oldSess = await createAppSession({
    actor: 'authtest_trainer@staff',
    displayName: 'Trainer Amit',
    kind: 'staff',
    roles: ['trainer'],
    isStudent: false,
    hasPveAdmin: false,
  });

  // Unknown username still answers with the neutral 200 message
  let capturedCode = '';
  const unknownReq = await requestStaffPasswordReset('authtest_nobody', async (_target, code) => {
    capturedCode = code;
    return { ok: true };
  });
  assert.equal(unknownReq.status, 200);
  assert.equal(unknownReq.message, NEUTRAL_RESET_MESSAGE);
  assert.equal(capturedCode, '');

  // Proxmox realm accounts tell the user to ask their instructor/admin
  const pveReq = await requestStaffPasswordReset('student99@pve', async () => ({ ok: true }));
  assert.equal(pveReq.status, 400);

  // Valid staff account generates a 6-digit OTP
  const firstReq = await requestStaffPasswordReset('authtest_trainer', async (_target, code) => {
    capturedCode = code;
    return { ok: true };
  });
  assert.equal(firstReq.status, 200);
  assert.match(capturedCode, /^\d{6}$/);

  // 5 wrong attempts exhausts the OTP code
  for (let i = 0; i < 5; i++) {
    const bad = await completeStaffPasswordReset('authtest_trainer', capturedCode === '000000' ? '999999' : '000000', 'NewPassword456!');
    assert.ok('error' in bad);
  }
  const exhausted = await completeStaffPasswordReset('authtest_trainer', capturedCode, 'NewPassword456!');
  assert.ok('error' in exhausted, 'code must be rejected once 5 wrong attempts were made');

  // Request a second OTP, then verify 4th code within 15m hits rate limit (max 3 per 15 min)
  let freshCode = '';
  await requestStaffPasswordReset('authtest_trainer', async (_t, code) => {
    freshCode = code;
    return { ok: true };
  });
  await requestStaffPasswordReset('authtest_trainer', async (_t, code) => {
    freshCode = code;
    return { ok: true };
  });
  const rateLimited = await requestStaffPasswordReset('authtest_trainer', async () => ({ ok: true }));
  assert.equal(rateLimited.status, 429);

  // Completing reset with the latest valid code updates scrypt password, revokes old sessions, and audits
  const resetOk = await completeStaffPasswordReset('authtest_trainer', freshCode, 'NewPassword456!');
  assert.deepEqual(resetOk, { ok: true });
  assert.equal(await getAppSession(oldSess.token), null, 'existing sessions must be invalidated on password reset');

  const reloaded = await getStaffByUsername('authtest_trainer');
  assert.ok(reloaded);
  assert.equal(await verifyPassword('OldPassword123!', reloaded.password_hash), false);
  assert.equal(await verifyPassword('NewPassword456!', reloaded.password_hash), true);

  // Self-service password change verifies current password
  const wrongCurrent = await changeOwnStaffPassword('authtest_trainer@staff', 'WrongOldPass', 'AnotherPass789!');
  assert.ok('error' in wrongCurrent && wrongCurrent.status === 401);
  const changedOk = await changeOwnStaffPassword('authtest_trainer@staff', 'NewPassword456!', 'AnotherPass789!');
  assert.deepEqual(changedOk, { ok: true });
});
