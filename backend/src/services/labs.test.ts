import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applySdn, editNic, ensureVnet, expiredLabs, machineConfig, pickLabsToReclaim, placeLabs, poolName, removeVnet, selectNodesForLabs, vnetId, withNodeSdnLock } from './labs.js';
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

test('selectNodesForLabs priority bin-packs Primary first, skips draining nodes, and flags unplaced labs in strictCapacity mode', () => {
  // spec() uses 256 + 2048 + 2048 = 4352 MiB (~4.25 GiB) per lab
  const t = (vmid: number, node: string): TemplateInfo => ({
    vmid,
    node,
    name: `t${vmid}`,
    type: 'qemu',
    storages: ['local-lvm'],
    linkedClone: true,
    agent: true,
    cloudinit: true,
  });
  const templates = [
    t(9100, 'primary'), t(9000, 'primary'),
    t(9100, 'worker-1'), t(9000, 'worker-1'),
    t(9100, 'worker-2'), t(9000, 'worker-2'),
    t(9100, 'worker-draining'), t(9000, 'worker-draining'),
  ];
  const nodes: NodeInfo[] = [
    // Primary fits 2 labs (10 GiB * 0.9 = 9 GiB budget -> 2 * 4.25 GiB = 8.5 GiB)
    { node: 'primary', nodeId: 1, pveNode: 'pve', isPrimary: true, priority: 10, maxRamRatio: 0.9, status: 'online', cpu: 0, maxcpu: 8, mem: 0, maxmem: 10 * GiB },
    // Worker 2 has MUCH more free RAM (64 GiB), but higher priority number (30) than Worker 1 (20)!
    { node: 'worker-2', nodeId: 3, pveNode: 'pve', isPrimary: false, priority: 30, maxRamRatio: 0.9, status: 'online', cpu: 0, maxcpu: 16, mem: 0, maxmem: 64 * GiB },
    // Worker 1 fits 2 labs (10 GiB * 0.9 = 9 GiB) with priority 20
    { node: 'worker-1', nodeId: 2, pveNode: 'pve', isPrimary: false, priority: 20, maxRamRatio: 0.9, status: 'online', cpu: 0, maxcpu: 8, mem: 0, maxmem: 10 * GiB },
    // Draining worker has highest priority 15, must be skipped!
    { node: 'worker-draining', nodeId: 4, pveNode: 'pve', isPrimary: false, priority: 15, schedState: 'draining', status: 'online', cpu: 0, maxcpu: 16, mem: 0, maxmem: 64 * GiB },
  ];

  // Placing 5 labs bin-packs: 2 on primary, then 2 on worker-1 (priority 20), then 1 on worker-2 (priority 30)!
  const res = selectNodesForLabs(5, spec(), templates, nodes, new Map(), { strictCapacity: true });
  assert.equal(res.unplaced, 0);
  assert.deepEqual(
    res.placements.map((p) => p.node),
    ['primary', 'primary', 'worker-1', 'worker-1', 'worker-2'],
  );

  // When only primary is online (fits 2 labs) and 4 students launch labs in strictCapacity mode: 2 placed, 2 unplaced (triggers Scale-Up!)
  const onlyPrimary = [nodes[0]];
  const burst = selectNodesForLabs(4, spec(), templates, onlyPrimary, new Map(), { strictCapacity: true });
  assert.deepEqual(burst.placements.map((p) => p.node), ['primary', 'primary']);
  assert.equal(burst.unplaced, 2);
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

test('per_student machineConfig assigns shifted student IPs and strips inherited DHCP when ip is null', () => {
  const pdf = normalizeSpec({
    network: {
      mode: 'isolated',
      addressing: 'per_student',
      cidr: '172.24.0.0/24',
      domain: 'domain0.example.com',
      dns: '172.24.0.254',
      gateway: '172.24.0.254',
    },
    machines: [
      { name: 'utility', template: 9100, ip: '172.24.0.100', cores: 1, memory: 512 },
      { name: 'node1', template: 9000, ip: '172.24.0.110', cores: 2, memory: 2048 },
      { name: 'node2', template: 9000, ip: null, cores: 2, memory: 2048 },
    ],
  });

  const s1 = machineConfig({
    type: 'qemu',
    current: { net0: 'virtio=AA:BB:CC:DD:EE:01,bridge=vmbr0', ipconfig0: 'ip=dhcp' },
    template: {},
    machine: pdf.machines[1],
    spec: pdf,
    vnet: 'l0001',
    slug: 'ex200',
    subnetIndex: 0,
  });
  assert.equal(s1.params.ipconfig0, 'ip=172.24.0.110/24,gw=172.24.0.254');
  assert.equal(s1.params.nameserver, '172.24.0.254');
  assert.equal(s1.params.searchdomain, 'domain0.example.com');
  assert.deepEqual(s1.remove, []);

  const s2 = machineConfig({
    type: 'qemu',
    current: { net0: 'virtio=AA:BB:CC:DD:EE:02,bridge=vmbr0', ipconfig0: 'ip=dhcp' },
    template: {},
    machine: pdf.machines[1],
    spec: pdf,
    vnet: 'l0002',
    slug: 'ex200',
    subnetIndex: 1,
  });
  assert.equal(s2.params.ipconfig0, 'ip=172.24.1.110/24,gw=172.24.1.254');
  assert.equal(s2.params.nameserver, '172.24.1.254');
  assert.equal(s2.params.searchdomain, 'domain1.example.com');

  // Unconfigured machine strips inherited ipconfig0/nameserver/searchdomain from template.
  const unconf = machineConfig({
    type: 'qemu',
    current: { net0: 'virtio,bridge=vmbr0', ipconfig0: 'ip=dhcp', nameserver: '1.1.1.1', searchdomain: 'old.local' },
    template: {},
    machine: pdf.machines[2],
    spec: pdf,
    vnet: 'l0002',
    slug: 'ex200',
    subnetIndex: 1,
  });
  assert.equal(unconf.params.ipconfig0, undefined);
  assert.deepEqual(unconf.remove.sort(), ['ipconfig0', 'nameserver', 'searchdomain']);

  // LXC unconfigured machine strips ip/gw from net0.
  const unconfCt = machineConfig({
    type: 'lxc',
    current: { net0: 'name=eth0,bridge=vmbr0,ip=dhcp,gw=10.0.0.1' },
    template: {},
    machine: pdf.machines[2],
    spec: pdf,
    vnet: 'l0002',
    slug: 'ex200',
    subnetIndex: 1,
  });
  assert.equal(unconfCt.params.net0, 'name=eth0,bridge=l0002');
});

test('ensureVnet attaches per-student SDN subnet + gateway and removeVnet deletes subnets before VNet', async () => {
  const calls: { method: string; path: string; body?: string }[] = [];
  const vnets: { vnet: string; zone: string; state?: string }[] = [];
  const subnets = new Map<string, { id: string; subnet: string; gateway?: string; snat?: number; state?: string }[]>();

  const api = {
    get: async (path: string) => {
      if (path === 'cluster/sdn/zones') return { data: { data: [{ zone: 'examlab', type: 'simple' }] } };
      if (path === 'cluster/sdn/vnets') return { data: { data: vnets } };
      const m = /^cluster\/sdn\/vnets\/([^/]+)\/subnets$/.exec(path);
      if (m) return { data: { data: subnets.get(m[1]) ?? [] } };
      throw new Error(`unexpected GET ${path}`);
    },
    post: async (path: string, body: URLSearchParams) => {
      calls.push({ method: 'POST', path, body: body.toString() });
      if (path === 'cluster/sdn/vnets') {
        vnets.push({ vnet: body.get('vnet')!, zone: body.get('zone')!, state: 'new' });
      }
      const m = /^cluster\/sdn\/vnets\/([^/]+)\/subnets$/.exec(path);
      if (m) {
        const cidr = body.get('subnet')!;
        const id = `examlab-${cidr.replace('/', '-')}`;
        subnets.set(m[1], [
          ...(subnets.get(m[1]) ?? []),
          { id, subnet: cidr, gateway: body.get('gateway') ?? undefined, snat: Number(body.get('snat') ?? 0), state: 'new' },
        ]);
      }
      return { data: { data: null } };
    },
    put: async (path: string) => {
      calls.push({ method: 'PUT', path });
      return { data: { data: null } };
    },
    delete: async (path: string) => {
      calls.push({ method: 'DELETE', path });
      return { data: { data: null } };
    },
  } as any;

  const pdf = normalizeSpec({
    network: {
      mode: 'nat',
      addressing: 'per_student',
      cidr: '172.24.0.0/24',
      domain: 'domain0.example.com',
      dns: '172.24.0.254',
      gateway: '172.24.0.254',
    },
    machines: [{ name: 'node1', template: 9000, ip: '172.24.0.110', cores: 2, memory: 2048 }],
  });

  await ensureVnet(api, { vnet: 'l0002', pool: 'gsahane-ex200', subnet_index: 1, spec: pdf });
  assert.deepEqual(calls, [
    { method: 'POST', path: 'cluster/sdn/vnets', body: 'vnet=l0002&zone=examlab&alias=gsahane-ex200' },
    { method: 'POST', path: 'cluster/sdn/vnets/l0002/subnets', body: 'subnet=172.24.1.0%2F24&type=subnet&gateway=172.24.1.254&snat=1' },
  ]);

  // applySdn detects pending subnet even if the VNet itself has no pending state.
  vnets[0].state = undefined;
  calls.length = 0;
  await applySdn(api);
  assert.deepEqual(calls, [{ method: 'PUT', path: 'cluster/sdn' }]);

  // removeVnet removes the subnet first, then the VNet.
  calls.length = 0;
  await removeVnet(api, { vnet: 'l0002' });
  assert.deepEqual(calls, [
    { method: 'DELETE', path: 'cluster/sdn/vnets/l0002/subnets/examlab-172.24.1.0-24' },
    { method: 'DELETE', path: 'cluster/sdn/vnets/l0002' },
  ]);
});

test('pickLabsToReclaim reclaims only ready, non-pinned, non-busy labs stopped past reclaimAfterMinutes', () => {
  const now = Date.parse('2027-02-01T12:00:00Z');
  const min = 60_000;
  const base = { id: 1, status: 'ready' as const, pinned: false, node_id: 2, stopped_since: new Date(now - 31 * min).toISOString(), job_status: null };

  assert.deepEqual(pickLabsToReclaim([base], now, 30).map((l) => l.id), [1]);
  assert.deepEqual(pickLabsToReclaim([base], now, 0), [], '0 disables auto-reclaim');
  assert.deepEqual(pickLabsToReclaim([{ ...base, pinned: true }], now, 30), [], 'pinned labs stay on their node');
  assert.deepEqual(pickLabsToReclaim([{ ...base, stopped_since: new Date(now - 29 * min).toISOString() }], now, 30), [], 'under threshold');
  assert.deepEqual(pickLabsToReclaim([{ ...base, stopped_since: null }], now, 30), [], 'still running');
  assert.deepEqual(pickLabsToReclaim([{ ...base, job_status: 'running' }], now, 30), [], 'locked by admin job');
});

test('withNodeSdnLock serializes SDN operations per standalone node while allowing parallel runs across different nodes', async () => {
  const trace: string[] = [];
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

  await Promise.all([
    withNodeSdnLock('worker-1', async () => {
      trace.push('w1-a-start');
      await delay(25);
      trace.push('w1-a-end');
    }),
    withNodeSdnLock('worker-1', async () => {
      trace.push('w1-b-start');
      trace.push('w1-b-end');
    }),
    withNodeSdnLock('worker-2', async () => {
      trace.push('w2-start');
    }),
  ]);

  assert.ok(trace.indexOf('w1-a-end') < trace.indexOf('w1-b-start'), 'worker-1 operations run sequentially');
  assert.ok(trace.includes('w2-start'));
});
