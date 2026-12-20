import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeMac,
  slugifyNodeName,
  summarizePowerConfig,
  toPublicNode,
  validatePowerConfig,
  type ProxmoxNode,
} from './nodes.js';
import { autoscaleErrors, normalizeAutoscale } from './settings.js';
import { encryptJson, encryptSecret } from '../utils/crypto.js';

test('slugifyNodeName produces clean URL-safe node identifiers', () => {
  assert.equal(slugifyNodeName('Primary Rack 1'), 'primary-rack-1');
  assert.equal(slugifyNodeName('  Worker_Node #2!! '), 'worker-node-2');
  assert.equal(slugifyNodeName('---'), 'node-1');
});

test('validatePowerConfig validates WoL, Redfish, IPMI and Webhook configs and preserves secrets on partial edits', () => {
  // WoL
  assert.ok(validatePowerConfig('wol', { mac: 'not-a-mac' }).error);
  const wol = validatePowerConfig('wol', { mac: 'aa-bb-cc-dd-ee-ff', broadcastIp: '192.168.1.255' });
  assert.equal(wol.error, undefined);
  assert.deepEqual(wol.config, { mac: 'AA:BB:CC:DD:EE:FF', broadcastIp: '192.168.1.255', port: 9, relayViaPrimary: false });
  assert.equal(normalizeMac('00-11-22-aa-bb-cc'), '00:11:22:AA:BB:CC');

  // Redfish preserves existing password when omitted on update
  const rf1 = validatePowerConfig('redfish', { bmcUrl: 'https://192.168.1.50/', username: 'admin', password: 'secret' });
  assert.equal(rf1.error, undefined);
  const rf2 = validatePowerConfig('redfish', { bmcUrl: 'https://192.168.1.51' }, rf1.config);
  assert.deepEqual(rf2.config, { bmcUrl: 'https://192.168.1.51', username: 'admin', password: 'secret' });

  // IPMI
  assert.ok(validatePowerConfig('ipmi', { host: 'bad host!', username: 'u', password: 'p' }).error);
  const ipmi = validatePowerConfig('ipmi', { host: '192.168.1.60', username: 'ADMIN', password: 'pw' });
  assert.deepEqual(ipmi.config, { host: '192.168.1.60', port: 623, username: 'ADMIN', password: 'pw' });

  // Webhook
  const wh = validatePowerConfig('webhook', {
    wakeUrl: 'https://pdu.lab.local/outlet/3/on',
    method: 'post',
    headers: '{"Authorization":"Bearer xyz"}',
  });
  assert.equal(wh.error, undefined);
  assert.deepEqual(summarizePowerConfig('webhook', wh.config), {
    wakeUrl: 'https://pdu.lab.local/outlet/3/on',
    method: 'POST',
    headerKeys: ['Authorization'],
    hasBody: false,
  });
});

test('toPublicNode strips encrypted token and BMC password secrets', () => {
  const row: ProxmoxNode = {
    id: 2,
    slug: 'worker-1',
    name: 'Worker 1',
    host: '192.168.1.209',
    port: 8006,
    pve_node: 'pve2',
    api_token_enc: encryptSecret('examlab@pve!controller=top-secret-uuid'),
    token_id: 'examlab@pve!controller',
    is_primary: false,
    priority: 20,
    sched_state: 'online',
    power_state: 'online',
    max_ram_ratio: 0.85,
    power_driver: 'redfish',
    power_config_enc: encryptJson({ bmcUrl: 'https://192.168.1.50', username: 'root', password: 'bmc-password' }),
    cached_maxmem: 64 * 1024 ** 3,
    cached_mem: 8 * 1024 ** 3,
    cached_maxcpu: 16,
    cached_cpu: 0.12,
    foreign_guests: 0,
    last_error: null,
    last_seen_at: null,
    last_boot_at: null,
    wake_sent_at: null,
    idle_since: null,
    created_at: new Date().toISOString(),
  };
  const pub = toPublicNode(row);
  const serialized = JSON.stringify(pub);
  assert.ok(!serialized.includes('top-secret-uuid'));
  assert.ok(!serialized.includes('bmc-password'));
  assert.equal(pub.has_token, true);
  assert.equal(pub.token_id, 'examlab@pve!controller');
  assert.deepEqual(pub.power_summary, { bmcUrl: 'https://192.168.1.50', username: 'root', hasPassword: true, systemId: '' });
});

test('autoscaleErrors enforces anti-flap hysteresis gap between scale-up and scale-down', () => {
  const ok = normalizeAutoscale({ enabled: true, scaleUpRamPct: 75, scaleDownRamPct: 50 });
  assert.deepEqual(autoscaleErrors(ok), []);

  const flapping = normalizeAutoscale({ enabled: true, scaleUpRamPct: 70, scaleDownRamPct: 65 });
  assert.ok(autoscaleErrors(flapping).some((e) => e.includes('10% below')));
});
