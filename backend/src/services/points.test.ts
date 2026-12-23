import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_TICK_ELAPSED_SEC,
  POINTS_PER_HOUR,
  SECONDS_PER_POINT,
  courseBudgetSeconds,
  evaluateStudentMeterTick,
  hoursToSeconds,
  pointsToSeconds,
  secondsToHours,
  secondsToPoints,
  toPointsSummary,
  type LabQuotaSnapshot,
  type MeteredVm,
} from './points.js';

const vm = (vmid: number, labId: number | null = 10): MeteredVm => ({
  nodeId: 1,
  nodeSlug: 'primary',
  pveNode: 'pve',
  vmid,
  name: `vm-${vmid}`,
  type: 'qemu',
  labId,
  pool: 'alice-rhcsa',
});

test('point conversion: 1 point = 15 minutes (900s), 300 hours = 1,200 points', () => {
  assert.equal(SECONDS_PER_POINT, 900);
  assert.equal(POINTS_PER_HOUR, 4);
  assert.equal(pointsToSeconds(1), 900);
  assert.equal(secondsToPoints(900), 1);
  assert.equal(hoursToSeconds(300), 1_080_000);
  assert.equal(secondsToPoints(hoursToSeconds(300)), 1200);
  assert.equal(secondsToHours(pointsToSeconds(1200)), 300);
});

test('courseBudgetSeconds multiplies per-VM course hours by blueprint machine count', () => {
  const twoVmRhcsa = { machines: [{}, {}] as any, hours_per_vm: 300 };
  assert.equal(secondsToPoints(courseBudgetSeconds(twoVmRhcsa, 300)), 2400); // 2 VMs * 300h * 4 pts/h

  const customWorkshop = { machines: [{}, {}, {}] as any, hours_per_vm: 20 };
  assert.equal(secondsToPoints(courseBudgetSeconds(customWorkshop, 300)), 240); // 3 VMs * 20h * 4 pts/h
});

test('stopping all VMs immediately pauses point deduction and saves exact fractional time', () => {
  const t0 = 1_700_000_000_000;
  // First tick when 1 VM starts: arms lastMeteredAtMs with 0 burn
  const startTick = evaluateStudentMeterTick({
    balanceSeconds: 3600, // 4 pts (1h)
    lastMeteredAtMs: null,
    nowMs: t0,
    activeVms: [vm(101)],
  });
  assert.equal(startTick.burnedSeconds, 0);
  assert.equal(startTick.nextBalanceSeconds, 3600);
  assert.equal(startTick.nextLastMeteredAtMs, t0);

  // 45 seconds later with 1 VM running: deducts 45s (0.05 pts), leaving 3555s (59m 15s)
  const runTick = evaluateStudentMeterTick({
    balanceSeconds: startTick.nextBalanceSeconds,
    lastMeteredAtMs: startTick.nextLastMeteredAtMs,
    nowMs: t0 + 45_000,
    activeVms: [vm(101)],
  });
  assert.equal(runTick.burnedSeconds, 45);
  assert.equal(runTick.nextBalanceSeconds, 3555);
  assert.equal(runTick.vmsToShutdown.length, 0);

  // Student stops VM: 0 burn, lastMeteredAtMs resets to null, 3555s preserved
  const stopTick = evaluateStudentMeterTick({
    balanceSeconds: runTick.nextBalanceSeconds,
    lastMeteredAtMs: runTick.nextLastMeteredAtMs,
    nowMs: t0 + 90_000,
    activeVms: [],
  });
  assert.equal(stopTick.burnedSeconds, 0);
  assert.equal(stopTick.nextBalanceSeconds, 3555);
  assert.equal(stopTick.nextLastMeteredAtMs, null);
  assert.equal(stopTick.runningVms, 0);
});

test('multi-VM burn scales with running VM count and stopping 1 of 2 VMs halves burn rate', () => {
  const t0 = 1_700_000_000_000;
  // 2 VMs running for 30s = 60 VM-seconds burned, attributed to lab 10
  const dualTick = evaluateStudentMeterTick({
    balanceSeconds: 1800, // 2 pts
    lastMeteredAtMs: t0,
    nowMs: t0 + 30_000,
    activeVms: [vm(101, 10), vm(102, 10)],
  });
  assert.equal(dualTick.burnedSeconds, 60);
  assert.equal(dualTick.nextBalanceSeconds, 1740);
  assert.equal(dualTick.labBurnByLabId.get(10), 60);

  // Student stops vm-102 and keeps only vm-101 running for 30s = 30 VM-seconds burned
  const singleTick = evaluateStudentMeterTick({
    balanceSeconds: dualTick.nextBalanceSeconds,
    lastMeteredAtMs: dualTick.nextLastMeteredAtMs,
    nowMs: t0 + 60_000,
    activeVms: [vm(101, 10)],
  });
  assert.equal(singleTick.burnedSeconds, 30);
  assert.equal(singleTick.nextBalanceSeconds, 1710);

  // Summary reports wall-clock remaining time divided by live running VM count
  const summaryDual = toPointsSummary(
    { userid: 'alice@pve', balance_seconds: 1800, total_granted_seconds: 1800, total_used_seconds: 0, running_vms: 2 },
    2,
  );
  assert.equal(summaryDual.wall_seconds_remaining, 900); // 15 min wall time when 2 VMs burn 2 pts
  assert.equal(summaryDual.burn_points_per_hour, 8);
});

test('reaching 0 points flags every running VM of that student for immediate automatic shutdown', () => {
  const t0 = 1_700_000_000_000;
  const exhausted = evaluateStudentMeterTick({
    balanceSeconds: 20,
    lastMeteredAtMs: t0,
    nowMs: t0 + 15_000,
    activeVms: [vm(101, 10), vm(102, 10)], // 30s needed, only 20s left -> clamps to 0
  });
  assert.equal(exhausted.burnedSeconds, 20);
  assert.equal(exhausted.nextBalanceSeconds, 0);
  assert.equal(exhausted.vmsToShutdown.length, 2);
  assert.deepEqual(
    exhausted.vmsToShutdown.map((x) => ({ vmid: x.vm.vmid, reason: x.reason })),
    [
      { vmid: 101, reason: 'points_exhausted' },
      { vmid: 102, reason: 'points_exhausted' },
    ],
  );

  // If a student already at 0 points somehow boots a VM via raw Proxmox API, next tick shuts it down immediately
  const zeroBoot = evaluateStudentMeterTick({
    balanceSeconds: 0,
    lastMeteredAtMs: null,
    nowMs: t0 + 30_000,
    activeVms: [vm(101, 10)],
  });
  assert.equal(zeroBoot.vmsToShutdown.length, 1);
  assert.equal(zeroBoot.vmsToShutdown[0].reason, 'points_exhausted');
});

test('per-lab quota shuts down only the lab exceeding its quota while leaving other labs running', () => {
  const t0 = 1_700_000_000_000;
  const labsById = new Map<number, LabQuotaSnapshot>([
    [10, { id: 10, pool: 'alice-course1', quotaSeconds: 900, usedSeconds: 890 }],
    [20, { id: 20, pool: 'alice-course2', quotaSeconds: null, usedSeconds: 5000 }],
  ]);

  const res = evaluateStudentMeterTick({
    balanceSeconds: 50_000,
    lastMeteredAtMs: t0,
    nowMs: t0 + 15_000,
    activeVms: [vm(101, 10), vm(201, 20)],
    labsById,
  });
  assert.equal(res.nextBalanceSeconds, 50_000 - 30);
  assert.equal(res.vmsToShutdown.length, 1);
  assert.equal(res.vmsToShutdown[0].vm.vmid, 101);
  assert.equal(res.vmsToShutdown[0].reason, 'lab_quota_exhausted');
});

test('long gap between ticks is capped at MAX_TICK_ELAPSED_SEC so backend downtime never overbills', () => {
  const t0 = 1_700_000_000_000;
  const afterDowntime = evaluateStudentMeterTick({
    balanceSeconds: 100_000,
    lastMeteredAtMs: t0,
    nowMs: t0 + 8 * 3600 * 1000, // 8 hours later
    activeVms: [vm(101)],
  });
  assert.equal(afterDowntime.burnedSeconds, MAX_TICK_ELAPSED_SEC);
  assert.equal(afterDowntime.nextBalanceSeconds, 100_000 - MAX_TICK_ELAPSED_SEC);
});

test('part-seconds carry over between ticks, so an hour of uneven ticks bills an hour', () => {
  const t0 = 1_700_000_000_000;
  let balanceSeconds = 10_000;
  let lastMeteredAtMs: number | null = t0;
  for (let i = 1; i <= 240; i++) {
    // Real timers land a few ms early or late around every 15s.
    const nowMs = t0 + i * 15_000 + (i === 240 ? 0 : i % 2 ? -7 : 7);
    const tick = evaluateStudentMeterTick({ balanceSeconds, lastMeteredAtMs, nowMs, activeVms: [vm(101)] });
    balanceSeconds = tick.nextBalanceSeconds;
    lastMeteredAtMs = tick.nextLastMeteredAtMs;
  }
  assert.equal(10_000 - balanceSeconds, 3600);
});
