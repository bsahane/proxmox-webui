import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editNic, expiredLabs, machineConfig, placeLabs, poolName, vnetId } from './labs.js';
import { normalizeSpec } from './blueprints.js';
import type { NodeInfo, TemplateInfo } from './readiness.js';

const spec = (mode: 'isolated' | 'nat' = 'isolated') =>
  normalizeSpec({
    network: { mode, cidr: '172.25.250.0/24', domain: 'lab.example.com', dns: '172.25.250.254', gateway: mode === 'nat' ? '172.25.250.254' : null },
    machines: [
      { name: 'utility', template: 9100, ip: '172.25.250.254', memory: 256 },
      { name: 'servera', template: 9000, ip: '172.25.250.10', cores: 2, memory: 2048 },
      { name: 'serverb', template: 9000, ip: null, cores: 2, memory: 2048, extra_disks: [5, 5] },
    ],
  });
const [utility, servera, serverb] = spec().machines;
const GiB = 2 ** 30;

test('VNet ids fit Proxmox’s 8-character limit and never collide', () => {
  assert.equal(vnetId(7), 'l0007');
  assert.equal(vnetId(9_999_999), 'l9999999');
  assert.throws(() => vnetId(10_000_000));
  assert.throws(() => vnetId(0));
  assert.equal(poolName('bob@pve', 'rhcsa9'), 'bob-rhcsa9');
});

test('editNic swaps the bridge, drops VLAN tags, keeps model and MAC', () => {
  assert.equal(
    editNic('virtio=BC:24:11:00:00:01,bridge=vmbr0,tag=20,firewall=1', 'virtio', { bridge: 'l0001', tag: null }),
    'virtio=BC:24:11:00:00:01,firewall=1,bridge=l0001',
  );
  assert.equal(editNic(undefined, 'virtio', { bridge: 'l0001' }), 'virtio,bridge=l0001');
});

test('VM clone: only the lab NIC survives, the IP goes through cloud-init', () => {
  const current = { net0: 'virtio=BC:24:11:00:00:01,bridge=vmbr0', net1: 'virtio,bridge=vmbr0', ipconfig1: 'ip=dhcp', scsi0: 'local-hdd:9000/base-9000-disk-0.qcow2/140/vm-140-disk-0.qcow2' };
  const { params, remove } = machineConfig({ type: 'qemu', current, template: { scsi0: 'x' }, machine: servera, spec: spec(), vnet: 'l0001', slug: 'rhcsa9' });
  assert.equal(params.net0, 'virtio=BC:24:11:00:00:01,bridge=l0001');
  assert.equal(params.ipconfig0, 'ip=172.25.250.10/24');
  assert.equal(params.nameserver, '172.25.250.254');
  assert.equal(params.searchdomain, 'lab.example.com');
  assert.equal(params.tags, 'examlab;rhcsa9');
  assert.deepEqual(remove.sort(), ['ipconfig1', 'net1']);
});

test('extra disks use the machine’s own storage and format, and are not added twice', () => {
  const disk = 'local-hdd:9000/base-9000-disk-0.qcow2/141/vm-141-disk-0.qcow2';
  const cfg = (current: Record<string, string>, template: Record<string, string>) =>
    machineConfig({ type: 'qemu', current, template, machine: serverb, spec: spec(), vnet: 'l0001', slug: 'rhcsa9' });

  const first = cfg({ scsi0: disk, ide2: 'local-hdd:141/vm-141-cloudinit.qcow2,media=cdrom' }, { scsi0: 'x', ide2: 'y' });
  assert.equal(first.params.virtio0, 'local-hdd:5,format=qcow2');
  assert.equal(first.params.virtio1, 'local-hdd:5,format=qcow2');
  assert.equal(first.params.ipconfig0, undefined, 'no IP: the student configures it');

  const again = cfg({ scsi0: disk, virtio0: 'local-hdd:141/vm-141-disk-1.qcow2,size=5G' }, { scsi0: 'x' });
  assert.equal(again.params.virtio0, undefined);
  assert.equal(again.params.virtio1, 'local-hdd:5,format=qcow2', 'only the one still missing');

  assert.throws(() => cfg({}, {}), /no disk/);
});

test('container: IP on net0; a NAT gateway keeps its uplink, the others route through it', () => {
  const iso = machineConfig({ type: 'lxc', current: { net0: 'name=eth0,bridge=vmbr0,hwaddr=BC:24:11:00:00:02,ip=dhcp,type=veth' }, template: {}, machine: utility, spec: spec(), vnet: 'l0002', slug: 'rhcsa9' });
  assert.equal(iso.params.net0, 'name=eth0,hwaddr=BC:24:11:00:00:02,type=veth,bridge=l0002,ip=172.25.250.254/24');
  assert.equal(iso.params.net1, undefined);

  const nat = spec('nat');
  const gw = machineConfig({ type: 'lxc', current: { net0: 'name=eth0,bridge=vmbr0', net1: 'name=eth1,bridge=vmbr0' }, template: {}, machine: nat.machines[0], spec: nat, vnet: 'l0002', slug: 'x' });
  assert.equal(gw.params.net1, 'name=eth1,bridge=vmbr0,ip=dhcp');
  assert.deepEqual(gw.remove, [], 'the uplink is kept, not deleted');
  const srv = machineConfig({ type: 'qemu', current: { net0: 'virtio,bridge=vmbr0' }, template: {}, machine: nat.machines[1], spec: nat, vnet: 'l0002', slug: 'x' });
  assert.equal(srv.params.ipconfig0, 'ip=172.25.250.10/24,gw=172.25.250.254');
  assert.equal(srv.params.net1, undefined);
});

test('placement needs every template on one online node and spreads by assigned memory', () => {
  const t = (vmid: number, node: string) => ({ vmid, node, name: `t${vmid}`, type: 'qemu', storages: [], linkedClone: true, agent: true, cloudinit: true }) as TemplateInfo;
  const n = (node: string, maxmem: number, status = 'online') => ({ node, status, cpu: 0, maxcpu: 4, mem: 0, maxmem }) as NodeInfo;
  const here = [t(9100, 'a'), t(9000, 'a')];

  assert.deepEqual(placeLabs(2, spec(), here, [n('a', 16 * GiB), n('b', 64 * GiB)], new Map()), ['a', 'a'], 'only the node with the templates');
  assert.throws(() => placeLabs(1, spec(), [t(9100, 'a'), t(9000, 'b')], [n('a', GiB), n('b', GiB)], new Map()), /one node/);
  assert.throws(() => placeLabs(1, spec(), [t(9000, 'a')], [n('a', GiB)], new Map()), /utility \(template 9100\)/);
  assert.throws(() => placeLabs(1, spec(), here, [n('a', GiB, 'offline')], new Map()), /online/);
});

test('class actions skip machines already in place, and rebuild stops before rolling back', async () => {
  const { CLASS_ACTIONS } = await import('./labs.js');
  const calls: string[] = [];
  const api = {
    post: async (path: string) => (calls.push(path), { data: { data: 'UPID:pve1:1' } }),
    get: async (path: string) => ({ data: { data: path.endsWith('/snapshot') ? [{ name: 'initial' }] : { status: 'stopped', exitstatus: 'OK' } } }),
  } as any;
  const g = (status: string) => ({ vmid: 101, node: 'pve1', type: 'qemu' as const, name: 'servera', status });

  await CLASS_ACTIONS.start(api, g('running'));
  await CLASS_ACTIONS.stop(api, g('stopped'));
  assert.deepEqual(calls, []);

  await CLASS_ACTIONS.rebuild(api, g('running'));
  assert.deepEqual(calls, ['nodes/pve1/qemu/101/status/stop', 'nodes/pve1/qemu/101/snapshot/initial/rollback']);

  api.get = async () => ({ data: { data: [] } });
  await assert.rejects(CLASS_ACTIONS.rebuild(api, g('stopped')), /no “initial” snapshot/);
});

test('expiredLabs: stop from the end date on, delete from end + grace on, never twice', () => {
  const end = Date.parse('2027-01-10T18:00:00Z');
  const day = 86_400_000;
  const lab = (o: object = {}) => ({ id: 1, status: 'ready' as const, ends_at: new Date(end).toISOString(), ...o });
  const run = (labs: ReturnType<typeof lab>[], now: number) => {
    const r = expiredLabs(labs, now, 7);
    return { stop: r.toStop.map((l) => l.id), del: r.toDelete.map((l) => l.id) };
  };

  assert.deepEqual(run([lab()], end - 1), { stop: [], del: [] });
  assert.deepEqual(run([lab()], end), { stop: [1], del: [] }); // exactly at ends_at
  assert.deepEqual(run([lab()], end + 7 * day - 1), { stop: [1], del: [] });
  assert.deepEqual(run([lab()], end + 7 * day), { stop: [1], del: [1] }); // exactly at grace
  assert.deepEqual(run([lab({ ends_at: null })], end + 30 * day), { stop: [], del: [] });

  // Only ready labs have machines to stop; a failed one can still be deleted.
  assert.deepEqual(run([lab({ status: 'failed' })], end + 8 * day), { stop: [], del: [1] });
  // Busy with another job: wait for it.
  assert.deepEqual(run([lab({ job_kind: 'provision', job_status: 'waiting_for_admin' })], end + 8 * day).del, []);
  // Already offered after the grace ran out (cancelled or failed): not offered again...
  const offered = { job_kind: 'destroy', job_status: 'cancelled', job_created_at: new Date(end + 7 * day).toISOString() };
  assert.deepEqual(run([lab(offered)], end + 9 * day).del, []);
  // ...but a destroy job from before the (moved) end date doesn't count.
  assert.deepEqual(run([lab({ ...offered, job_created_at: new Date(end - day).toISOString() })], end + 9 * day).del, [1]);
  // Grace 0 (testing): delete as soon as it ends.
  assert.deepEqual(expiredLabs([lab()], end, 0).toDelete.map((l) => l.id), [1]);
});
