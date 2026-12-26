import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { closePool, initDatabase, query } from '../database/index.js';
import { encryptSecret } from '../utils/crypto.js';
import {
  NOTIFICATION_EVENTS,
  NOTIFICATION_EVENT_IDS,
  crossedPointsThreshold,
  getNotificationSettingsView,
  listUserNotifications,
  markNotificationsRead,
  notify,
  pointsLowDedupeKey,
  readMarkNotificationsInput,
  readNotificationSettings,
  resolveChannels,
} from './notify.js';
import { createCloudApiDriver } from './openwa.js';
import { adjustStudentPoints, deleteStudentPoints, ensureStudentPoints } from './points.js';
import { EMPTY_WHATSAPP_CLOUD, loadSettings, saveSettings, settings } from './settings.js';
import { saveContacts, saveOwnContact } from './whatsapp.js';

const STU_A = 'zznotifya@pve';
const STU_B = 'zznotifyb@pve';
const SESSION = 'zz-notify-wa';

test('event catalogue & pure channel resolution: defaults + partial admin overrides', () => {
  assert.deepEqual(NOTIFICATION_EVENT_IDS, [
    'enquiry.ack',
    'enquiry.staff_alert',
    'class.reminder',
    'class.absent',
    'fee.reminder',
    'doubt.reply',
    'placement.stage',
    'exam.graded',
    'points.low',
    'access.expiring',
    'digest.owner',
    'referral.reward',
    'review.request',
  ]);

  assert.deepEqual(resolveChannels('doubt.reply', {}), { inApp: true, whatsapp: true });
  assert.deepEqual(resolveChannels('enquiry.ack', {}), { inApp: false, whatsapp: true });
  assert.deepEqual(resolveChannels('digest.owner', {}), { inApp: false, whatsapp: true });

  const overrides = {
    'doubt.reply': { whatsapp: false },
    'digest.owner': { inApp: true, whatsapp: false },
  };
  assert.deepEqual(resolveChannels('doubt.reply', overrides), { inApp: true, whatsapp: false });
  assert.deepEqual(resolveChannels('digest.owner', overrides), { inApp: true, whatsapp: false });
  assert.deepEqual(resolveChannels('exam.graded', overrides), {
    inApp: NOTIFICATION_EVENTS['exam.graded'].inApp,
    whatsapp: NOTIFICATION_EVENTS['exam.graded'].whatsapp,
  });
});

test('points threshold crossing: detects 25% and 10% crossings without re-firing on subsequent ticks', () => {
  const granted = 1_000;
  // Above 25% -> still above 25%
  assert.equal(crossedPointsThreshold(900, 251, granted), null);
  // Crossing onto 25% exact boundary
  assert.equal(crossedPointsThreshold(251, 250, granted), 25);
  // Burning further while already <= 25% and > 10% does not re-trigger
  assert.equal(crossedPointsThreshold(250, 200, granted), null);
  assert.equal(crossedPointsThreshold(200, 101, granted), null);
  // Crossing onto 10% exact boundary
  assert.equal(crossedPointsThreshold(101, 100, granted), 10);
  // Burning further below 10% does not re-trigger
  assert.equal(crossedPointsThreshold(100, 40, granted), null);
  // Large single drop crossing both 25% and 10% reports the tighter 10% warning
  assert.equal(crossedPointsThreshold(400, 80, granted), 10);
  // Adding points (balance increasing) never triggers a low-points warning
  assert.equal(crossedPointsThreshold(50, 500, granted), null);
  assert.equal(crossedPointsThreshold(100, 50, 0), null);

  assert.equal(pointsLowDedupeKey('asha@pve', 25, 1_080_000), 'points.low:asha@pve:25:1080000');
  assert.equal(pointsLowDedupeKey('asha@pve', 10, 1_080_000), 'points.low:asha@pve:10:1080000');
});

test('readNotificationSettings &readMarkNotificationsInput validate trust boundary and redact secrets', () => {
  const cur = {
    ...settings(),
    notifications: {},
    whatsappDriver: 'openwa' as const,
    whatsappCloud: { ...EMPTY_WHATSAPP_CLOUD },
  };

  assert.ok('error' in readNotificationSettings({ notifications: { 'unknown.event': { inApp: true } } }, cur));
  assert.ok('error' in readNotificationSettings({ whatsappDriver: 'cloud_api' }, cur), 'cannot enable cloud_api without credentials');
  assert.ok('error' in readNotificationSettings({ whatsappCloud: { phoneNumberId: 'abc', accessToken: 'EAA1234567890token' } }, cur));

  const saved = readNotificationSettings(
    {
      notifications: { 'fee.reminder': { whatsapp: false }, 'exam.graded': { inApp: true, whatsapp: true } },
      whatsappDriver: 'cloud_api',
      whatsappCloud: { phoneNumberId: '123456789012', accessToken: 'EAA_secret_meta_token_12345', businessAccountId: '9876543210' },
    },
    cur,
  );
  assert.ok(!('error' in saved));
  assert.equal(saved.whatsappDriver, 'cloud_api');
  assert.deepEqual(saved.notifications, { 'fee.reminder': { whatsapp: false } }); // matches default for exam.graded, so omitted
  assert.notEqual(saved.whatsappCloud.accessTokenEnc, 'EAA_secret_meta_token_12345');

  const view = getNotificationSettingsView({ ...cur, ...saved });
  assert.equal(view.whatsappCloud.tokenSaved, true);
  assert.equal('accessToken' in view.whatsappCloud, false);
  assert.equal('accessTokenEnc' in view.whatsappCloud, false);

  // Changing phoneNumberId without supplying a new accessToken is rejected
  const moved = readNotificationSettings(
    { whatsappCloud: { phoneNumberId: '999999999999', accessToken: '' } },
    { ...cur, ...saved },
  );
  assert.ok('error' in moved);

  assert.ok('error' in readMarkNotificationsInput({}));
  assert.ok('error' in readMarkNotificationsInput({ ids: [0] }));
  assert.deepEqual(readMarkNotificationsInput({ all: true }), { all: true });
  assert.deepEqual(readMarkNotificationsInput({ ids: [3, 1, 3] }), { all: false, ids: [3, 1] });
});

async function cleanUp() {
  await query('DELETE FROM notifications WHERE userid IN ($1, $2)', [STU_A, STU_B]);
  await query('DELETE FROM wa_messages WHERE userid IN ($1, $2)', [STU_A, STU_B]);
  await query('DELETE FROM wa_broadcasts WHERE session_id = $1', [SESSION]);
  await query('DELETE FROM student_contacts WHERE userid IN ($1, $2)', [STU_A, STU_B]);
  await deleteStudentPoints(STU_A);
  await deleteStudentPoints(STU_B);
}

before(async () => {
  await initDatabase();
  await loadSettings();
  await cleanUp();
});

after(async () => {
  await saveSettings({
    notifications: {},
    whatsappDriver: 'openwa',
    whatsappCloud: { ...EMPTY_WHATSAPP_CLOUD },
  });
  await cleanUp();
  await closePool();
});

const fakeSender = async () => ({
  id: SESSION,
  name: 'Notify Test Desk',
  status: 'ready',
  phone: '919999900099',
  lastError: null,
});

test('Postgres dedupe: duplicate dedupeKey skips both in-app insert and WhatsApp broadcast', async () => {
  await saveContacts([{ userid: STU_A, phone: '919888800001' }], 'root@pam');

  const first = await notify(
    {
      event: 'exam.graded',
      userid: STU_A,
      name: 'Asha',
      title: 'RHCSA Paper 1: 255/300 (Passed)',
      body: 'You scored 255 out of 300.',
      link: '/exam',
      dedupeKey: 'exam.graded:test-attempt-1',
    },
    { resolveSender: fakeSender },
  );
  assert.deepEqual(first, { inApp: true, whatsapp: true, deduped: false });

  const duplicate = await notify(
    {
      event: 'exam.graded',
      userid: STU_A,
      name: 'Asha',
      title: 'RHCSA Paper 1: 255/300 (Passed)',
      body: 'You scored 255 out of 300.',
      link: '/exam',
      dedupeKey: 'exam.graded:test-attempt-1',
    },
    { resolveSender: fakeSender },
  );
  assert.deepEqual(duplicate, { inApp: false, whatsapp: false, deduped: true });

  const waCount = (await query('SELECT COUNT(*)::int AS n FROM wa_messages WHERE userid = $1', [STU_A])).rows[0].n;
  assert.equal(waCount, 1, 'WhatsApp outbox received exactly one message');

  // When WhatsApp gateway is unconfigured, in-app notification still succeeds cleanly
  const unconfigured = await notify(
    {
      event: 'doubt.reply',
      userid: STU_A,
      title: 'Reply on “LVM resize”',
      body: 'Run lvextend -r.',
      link: '/course?tab=doubts',
    },
    { resolveSender: async () => ({ error: 'WhatsApp isn’t set up' }) },
  );
  assert.deepEqual(unconfigured, { inApp: true, whatsapp: false, deduped: false });

  const inbox = await listUserNotifications(STU_A);
  assert.equal(inbox.unread, 2);
  assert.equal(inbox.items.length, 2);

  assert.equal(await markNotificationsRead(STU_A, { all: false, ids: [inbox.items[0].id] }), 1);
  assert.equal((await listUserNotifications(STU_A)).unread, 1);

  assert.equal(await markNotificationsRead(STU_A, { all: true }), 1);
  assert.equal((await listUserNotifications(STU_A)).unread, 0);
});

test('opt-out handling: student who stopped WhatsApp gets in-app notification only', async () => {
  await saveContacts([{ userid: STU_B, phone: '919888800002' }], 'root@pam');
  await saveOwnContact(STU_B, null); // student opts out

  const out = await notify(
    {
      event: 'placement.stage',
      userid: STU_B,
      phone: '919888800002', // even if caller supplies a phone explicitly, opt-out wins
      title: 'Acme Cloud: Shortlisted',
      body: 'Technical interview Friday 3 PM.',
      link: '/course?tab=placements',
    },
    { resolveSender: fakeSender },
  );
  assert.deepEqual(out, { inApp: true, whatsapp: false, deduped: false });
  const waRows = (await query('SELECT 1 FROM wa_messages WHERE userid = $1', [STU_B])).rowCount;
  assert.equal(waRows, 0);
  assert.equal((await listUserNotifications(STU_B)).unread, 1);
});

test('points.low end-to-end: fires at 25% and 10%, dedupes repeats, and resets when more points are granted', async () => {
  await query('DELETE FROM notifications WHERE userid = $1', [STU_A]);
  await ensureStudentPoints([STU_A], { initialSecondsOverride: 1000, actor: 'root@pam' });

  // Drop from 1000 -> 250 (25% of 1000): fires 25% warning
  await adjustStudentPoints({ userids: [STU_A], mode: 'deduct', seconds: 750, reason: 'Lab burn', actor: 'root@pam' });
  // Drop from 250 -> 200 (20% of 1000): already below 25%, no new warning
  await adjustStudentPoints({ userids: [STU_A], mode: 'deduct', seconds: 50, reason: 'Lab burn', actor: 'root@pam' });
  // Drop from 200 -> 90 (9% of 1000): fires 10% warning
  await adjustStudentPoints({ userids: [STU_A], mode: 'deduct', seconds: 110, reason: 'Lab burn', actor: 'root@pam' });

  let notes = (await listUserNotifications(STU_A)).items.filter((n) => n.event === 'points.low');
  assert.equal(notes.length, 2);

  // Grant +1000s -> total_granted_seconds becomes 2000, balance becomes 1090 (54.5%)
  await adjustStudentPoints({ userids: [STU_A], mode: 'add', seconds: 1000, reason: 'Top-up', actor: 'root@pam' });
  // Drop from 1090 -> 490 (24.5% of 2000): fresh total_granted_seconds, so a new 25% warning fires!
  await adjustStudentPoints({ userids: [STU_A], mode: 'deduct', seconds: 600, reason: 'Lab burn', actor: 'root@pam' });

  notes = (await listUserNotifications(STU_A)).items.filter((n) => n.event === 'points.low');
  assert.equal(notes.length, 3);
});

test('cloud_api WhatsApp driver: posts v20.0 Graph API payload using decrypted token without hitting network', async () => {
  const calls: { url: string; body: any; token: string }[] = [];
  const driver = createCloudApiDriver(async (url, body, token) => {
    calls.push({ url, body, token });
    return { status: 200, data: { messages: [{ id: 'wamid.test123' }] } };
  });

  await saveSettings({
    whatsappDriver: 'cloud_api',
    whatsappCloud: {
      phoneNumberId: '109876543210',
      accessTokenEnc: encryptSecret('EAAB_test_token_value'),
      businessAccountId: '',
    },
  });

  assert.equal(driver.configured(), true);
  await driver.sendText('any-session', '919888800001@c.us', 'Hello from Cloud API');

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://graph.facebook.com/v20.0/109876543210/messages');
  assert.equal(calls[0].token, 'EAAB_test_token_value');
  assert.deepEqual(calls[0].body, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: '919888800001',
    type: 'text',
    text: { preview_url: false, body: 'Hello from Cloud API' },
  });
});
