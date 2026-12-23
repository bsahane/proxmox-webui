import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWolMagicPacket } from './powerDrivers.js';
import { evaluateAutoscaleDecision, shouldPollNodeStatus, type ScalerNodeSnapshot } from './autoscaler.js';
import { hasControllerPrivs } from './nodes.js';
import { DEFAULT_AUTOSCALE, type AutoscaleSettings } from './settings.js';

const GiB = 1024 ** 3;
const MIN = 60_000;

const policy = (over: Partial<AutoscaleSettings> = {}): AutoscaleSettings => ({
  ...DEFAULT_AUTOSCALE,
  enabled: true,
  scaleUpRamPct: 75,
  scaleDownRamPct: 50,
  minFreeLabSlots: 1,
  minOnlineNodes: 1,
  idleShutdownMinutes: 20,
  minUptimeMinutes: 30,
  bootTimeoutSeconds: 300,
  ...over,
});

const snap = (over: Partial<ScalerNodeSnapshot> & Pick<ScalerNodeSnapshot, 'id' | 'slug'>): ScalerNodeSnapshot => ({
  isPrimary: false,
  priority: 20,
  schedState: 'online',
  powerState: 'online',
  powerDriver: 'wol',
  maxRamRatio: 0.85,
  maxmem: 32 * GiB,
  committedMem: 0,
  foreignGuests: 0,
  activeLabs: 0,
  pinnedLabs: 0,
  wakeSentAtMs: null,
  lastBootAtMs: 0,
  idleSinceMs: null,
  ...over,
});

test('buildWolMagicPacket produces valid 102-byte magic packet with 6x0xFF header and 16 MAC repetitions', () => {
  const pkt = buildWolMagicPacket('AA:BB:CC:11:22:33');
  assert.equal(pkt.length, 102);
  assert.equal(pkt.subarray(0, 6).toString('hex'), 'ffffffffffff');
  assert.equal(pkt.subarray(6, 12).toString('hex'), 'aabbcc112233');
  assert.equal(pkt.subarray(96, 102).toString('hex'), 'aabbcc112233');
  assert.throws(() => buildWolMagicPacket('invalid-mac'));
});

test('autoscaler wakes lowest-priority offline standby node when RAM crosses 75% or labs are waiting, and avoids duplicate wakes while booting', () => {
  const now = 1_000_000_000;
  const primary = snap({ id: 1, slug: 'primary', isPrimary: true, priority: 10, maxmem: 20 * GiB, committedMem: 14 * GiB, activeLabs: 3 }); // 14 / 17 = 82%
  const w1 = snap({ id: 2, slug: 'worker-1', priority: 20, powerState: 'offline' });
  const w2 = snap({ id: 3, slug: 'worker-2', priority: 30, powerState: 'offline' });

  const d1 = evaluateAutoscaleDecision({ nodes: [primary, w2, w1], policy: policy(), waitingLabsCount: 0, nowMs: now });
  assert.deepEqual(d1.wakeNodeIds, [2], 'wakes worker-1 (priority 20) ahead of worker-2 (priority 30)');

  // Once worker-1 is waking (adds 32 * 0.85 = 27.2 GiB expected ceiling -> 14 / 44.2 = 32%), it does NOT wake worker-2 too!
  const w1Waking = { ...w1, powerState: 'waking' as const, wakeSentAtMs: now - 30_000 };
  const d2 = evaluateAutoscaleDecision({ nodes: [primary, w1Waking, w2], policy: policy(), waitingLabsCount: 0, nowMs: now });
  assert.deepEqual(d2.wakeNodeIds, []);

  // If worker-1 exceeds bootTimeoutSeconds (300s), it times out AND fails over to waking worker-2!
  const w1Stuck = { ...w1, powerState: 'waking' as const, wakeSentAtMs: now - 305_000 };
  const d3 = evaluateAutoscaleDecision({ nodes: [primary, w1Stuck, w2], policy: policy(), waitingLabsCount: 1, nowMs: now });
  assert.deepEqual(d3.timedOutNodeIds, [2]);
  assert.deepEqual(d3.wakeNodeIds, [3]);
});

test('autoscaler un-drains an already-online draining node before cold-booting an offline server', () => {
  const now = 1_000_000_000;
  const primary = snap({ id: 1, slug: 'primary', isPrimary: true, priority: 10, maxmem: 20 * GiB, committedMem: 15 * GiB, activeLabs: 3 });
  const draining = snap({ id: 2, slug: 'worker-1', priority: 20, powerState: 'online', schedState: 'draining', idleSinceMs: now - 5 * MIN });
  const offline = snap({ id: 3, slug: 'worker-2', priority: 30, powerState: 'offline' });

  const d = evaluateAutoscaleDecision({ nodes: [primary, draining, offline], policy: policy(), waitingLabsCount: 1, nowMs: now });
  assert.deepEqual(d.undrainNodeIds, [2]);
  assert.deepEqual(d.wakeNodeIds, []);
});

test('autoscaler drains then shuts down highest-priority idle surplus worker only after hysteresis, idle, uptime, and foreign-VM checks pass', () => {
  const now = 2_000_000_000;
  // Primary at 4 GiB / 27.2 GiB (14.7% < 50% scaleDownRamPct)
  const primary = snap({ id: 1, slug: 'primary', isPrimary: true, priority: 10, maxmem: 32 * GiB, committedMem: 4 * GiB, activeLabs: 1 });
  const idleWorker = snap({ id: 2, slug: 'worker-1', priority: 20, maxmem: 32 * GiB, committedMem: 0, activeLabs: 0 });

  // Step 1: idle online worker enters draining first
  const step1 = evaluateAutoscaleDecision({ nodes: [primary, idleWorker], policy: policy(), waitingLabsCount: 0, nowMs: now });
  assert.deepEqual(step1.startDrainNodeIds, [2]);
  assert.deepEqual(step1.shutdownNodeIds, []);

  // Step 2: draining for 10 min (< 20 min idleShutdownMinutes) -> wait
  const draining10m = { ...idleWorker, schedState: 'draining' as const, idleSinceMs: now - 10 * MIN, lastBootAtMs: now - 60 * MIN };
  const step2 = evaluateAutoscaleDecision({ nodes: [primary, draining10m], policy: policy(), waitingLabsCount: 0, nowMs: now });
  assert.deepEqual(step2.shutdownNodeIds, []);

  // Step 3: draining for 25 min, but booted only 15 min ago (< 30 min minUptimeMinutes) -> wait
  const youngBoot = { ...idleWorker, schedState: 'draining' as const, idleSinceMs: now - 25 * MIN, lastBootAtMs: now - 15 * MIN };
  const step3 = evaluateAutoscaleDecision({ nodes: [primary, youngBoot], policy: policy(), waitingLabsCount: 0, nowMs: now });
  assert.deepEqual(step3.shutdownNodeIds, []);

  // Step 4: foreign VM running -> NEVER shut down
  const withForeign = { ...idleWorker, schedState: 'draining' as const, idleSinceMs: now - 25 * MIN, lastBootAtMs: now - 60 * MIN, foreignGuests: 1 };
  const step4 = evaluateAutoscaleDecision({ nodes: [primary, withForeign], policy: policy(), waitingLabsCount: 0, nowMs: now });
  assert.deepEqual(step4.shutdownNodeIds, []);

  // Step 5: draining >= 20m, uptime >= 30m, 0 active labs, 0 pinned labs, 0 foreign VMs -> shut down!
  const readyToOff = { ...idleWorker, schedState: 'draining' as const, idleSinceMs: now - 25 * MIN, lastBootAtMs: now - 60 * MIN };
  const step5 = evaluateAutoscaleDecision({ nodes: [primary, readyToOff], policy: policy(), waitingLabsCount: 0, nowMs: now });
  assert.deepEqual(step5.shutdownNodeIds, [2]);

  // Step 6: if Primary alone would be at 60% (>= 50% scaleDownRamPct), hysteresis prevents shutting down worker-1!
  const busyPrimary = { ...primary, committedMem: 17 * GiB }; // 17 / 27.2 = 62.5%
  const step6 = evaluateAutoscaleDecision({ nodes: [busyPrimary, readyToOff], policy: policy(), waitingLabsCount: 0, nowMs: now });
  assert.deepEqual(step6.shutdownNodeIds, []);
  assert.deepEqual(step6.undrainNodeIds, [2]);
});

test('shouldPollNodeStatus always polls Primary and manual-power nodes even when cached power_state is offline or error', () => {
  assert.equal(shouldPollNodeStatus({ is_primary: true, power_driver: 'none', power_state: 'offline' }), true);
  assert.equal(shouldPollNodeStatus({ is_primary: true, power_driver: 'wol', power_state: 'error' }), true);
  assert.equal(shouldPollNodeStatus({ is_primary: false, power_driver: 'none', power_state: 'offline' }), true);
  assert.equal(shouldPollNodeStatus({ is_primary: false, power_driver: 'wol', power_state: 'offline' }), false);
  assert.equal(shouldPollNodeStatus({ is_primary: false, power_driver: 'wol', power_state: 'waking' }), true);
  assert.equal(shouldPollNodeStatus({ is_primary: false, power_driver: 'wol', power_state: 'online' }), true);
});

test('hasControllerPrivs distinguishes full ExamLabController token from narrow /vms auto-stop token', async () => {
  const narrowApi: any = {
    get: async () => ({ data: { data: { '/': {}, '/vms': { 'VM.Audit': 1, 'VM.PowerMgmt': 1 } } } }),
  };
  const fullApi: any = {
    get: async () => ({
      data: {
        data: {
          '/': { 'Pool.Audit': 1, 'VM.Allocate': 1, 'VM.Clone': 1, 'SDN.Allocate': 1, 'VM.PowerMgmt': 1 },
        },
      },
    }),
  };
  assert.equal(await hasControllerPrivs(narrowApi), false);
  assert.equal(await hasControllerPrivs(fullApi), true);
});
