import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocateSubnetIndex, capacity, normalizeSpec, parseCidr, resolveLabNetwork, shiftDomain, specErrors, templateWarnings } from './blueprints.js';
import type { NodeInfo, TemplateInfo } from './readiness.js';

const base = () =>
  normalizeSpec({
    network: { mode: 'isolated', cidr: '172.25.250.0/24', domain: 'lab.example.com', dns: '172.25.250.254' },
    machines: [
      { name: 'utility', template: 9100, ip: '172.25.250.254', memory: 256 },
      { name: 'servera', template: 9000, ip: '172.25.250.10', cores: 2, memory: 2048 },
      { name: 'serverb', template: 9000, ip: '', cores: 2, memory: 2048, extra_disks: [5, 5] },
    ],
  });

test('CIDR parsing rejects host bits and silly prefixes', () => {
  assert.deepEqual(parseCidr('172.25.250.0/24'), { net: 2887383552, size: 256 });
  assert.equal(parseCidr('172.25.250.1/24'), null);
  assert.equal(parseCidr('10.0.0.0/8'), null);
  assert.equal(parseCidr('300.1.1.0/24'), null);
});

test('a sensible RHCSA layout has no errors; empty IP means "student configures it"', () => {
  const s = base();
  assert.deepEqual(specErrors(s), []);
  assert.equal(s.machines[2].ip, null);
});

test('structural mistakes are caught with the machine named', () => {
  const s = base();
  s.machines[1].ip = '172.25.250.254'; // same as utility
  s.machines[2].name = 'servera'; // duplicate
  s.machines[0].ip = '172.25.251.5'; // outside the subnet
  s.network.mode = 'nat'; // without a gateway
  const e = specErrors(s).join('\n');
  assert.match(e, /servera: name is used twice/);
  assert.match(e, /utility: IP 172\.25\.251\.5 is outside/);
  assert.match(e, /NAT mode needs a gateway/);
  s.machines[0].ip = '172.25.250.255';
  assert.match(specErrors(s).join('\n'), /broadcast/);
});

const tmpl = (vmid: number, over: Partial<TemplateInfo> = {}): TemplateInfo => ({
  vmid, name: `t${vmid}`, node: 'pve', type: 'qemu', storages: ['local-lvm'], linkedClone: true, agent: true, cloudinit: true, ...over,
});

test('template warnings: missing, container with disks, no cloud-init, split nodes', () => {
  const s = base();
  assert.equal(templateWarnings(s, []).length, 3, 'every machine points at a missing template');
  const w = templateWarnings(s, [tmpl(9100, { type: 'lxc', node: 'pve2', cloudinit: null, agent: null }), tmpl(9000, { cloudinit: false })]).join('\n');
  assert.match(w, /servera: t9000 has no cloud-init/);
  assert.doesNotMatch(w, /serverb: t9000 has no cloud-init/, 'serverb has no IP to set');
  assert.match(w, /spread over pve2, pve|spread over pve, pve2/);
});

test('capacity counts whole labs by memory and knows where the templates are', () => {
  const s = base(); // 256 + 2048 + 2048 = 4352 MiB
  const gib = 1024 ** 3;
  const nodes: NodeInfo[] = [{ node: 'pve', status: 'online', cpu: 0, maxcpu: 4, mem: 10.7 * gib, maxmem: 15.5 * gib }];
  const [c] = capacity(s, [tmpl(9100), tmpl(9000)], nodes);
  assert.equal(c.fitsNow, 1); // 4.8 GiB free
  assert.equal(c.fitsEmpty, 3); // 15.5 GiB total
  assert.equal(c.templatesHere, true);
  assert.equal(capacity(s, [], nodes)[0].templatesHere, false);
});

test('per_student addressing shifts CIDR, IPs, gateway, DNS and domain per student (RHCSA-9 PDF layout)', () => {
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
      { name: 'node2', template: 9000, ip: '172.24.0.111', cores: 2, memory: 2048, extra_disks: [5, 5] },
    ],
  });
  assert.deepEqual(specErrors(pdf), []);

  const s0 = resolveLabNetwork(pdf, 0);
  assert.equal(s0.network.cidr, '172.24.0.0/24');
  assert.equal(s0.network.domain, 'domain0.example.com');
  assert.equal(s0.network.gateway, '172.24.0.254');
  assert.equal(s0.network.dns, '172.24.0.254');
  assert.deepEqual(s0.machines.map((m) => m.ip), ['172.24.0.100', '172.24.0.110', '172.24.0.111']);

  const s1 = resolveLabNetwork(pdf, 1);
  assert.equal(s1.network.cidr, '172.24.1.0/24');
  assert.equal(s1.network.domain, 'domain1.example.com');
  assert.equal(s1.network.gateway, '172.24.1.254');
  assert.equal(s1.network.dns, '172.24.1.254');
  assert.deepEqual(s1.machines.map((m) => m.ip), ['172.24.1.100', '172.24.1.110', '172.24.1.111']);

  assert.equal(shiftDomain('domain{n}.example.com', 5), 'domain5.example.com');
  assert.equal(shiftDomain('lab.example.com', 5), 'lab.example.com');

  // Shared mode keeps the exact CIDR/IPs regardless of subnetIndex.
  const shared = resolveLabNetwork(base(), 3);
  assert.equal(shared.network.cidr, '172.25.250.0/24');
  assert.equal(shared.machines[1].ip, '172.25.250.10');

  // In per_student mode, a machine cannot reuse the Proxmox VNet gateway IP.
  pdf.machines[0].ip = '172.24.0.254';
  assert.match(specErrors(pdf).join('\n'), /matches the gateway/);
});

test('allocateSubnetIndex picks the lowest non-overlapping subnet index', () => {
  assert.equal(allocateSubnetIndex('172.24.0.0/24', []), 0);
  assert.equal(allocateSubnetIndex('172.24.0.0/24', ['172.24.0.0/24']), 1);
  assert.equal(allocateSubnetIndex('172.24.0.0/24', ['172.24.0.0/24', '172.24.2.0/24']), 1);
  assert.equal(allocateSubnetIndex('172.24.0.0/24', ['172.24.0.0/23']), 2);
});

test('multi-node standalone templates: identical VMIDs across nodes or template_name fallbacks both work without false split warnings', () => {
  const s = normalizeSpec({
    network: { mode: 'isolated', cidr: '172.25.250.0/24', domain: 'lab.example.com', dns: '172.25.250.254' },
    machines: [
      { name: 'utility', template: 9100, template_name: 'tpl-utility', ip: '172.25.250.254', memory: 256 },
      { name: 'servera', template: 9000, template_name: 'tpl-rhel9', ip: '172.25.250.10', cores: 2, memory: 2048 },
    ],
  });
  const gib = 1024 ** 3;
  // Node 1 has VMIDs 9000/9100; Node 2 has different VMIDs (501/502) with matching names!
  const templates: TemplateInfo[] = [
    tmpl(9100, { node: 'primary', name: 'tpl-utility' }),
    tmpl(9000, { node: 'primary', name: 'tpl-rhel9' }),
    tmpl(501, { node: 'worker-1', name: 'tpl-utility' }),
    tmpl(502, { node: 'worker-1', name: 'tpl-rhel9' }),
  ];
  const nodes: NodeInfo[] = [
    { node: 'primary', status: 'online', cpu: 0, maxcpu: 8, mem: 2 * gib, maxmem: 16 * gib, maxRamRatio: 0.85 },
    { node: 'worker-1', status: 'online', cpu: 0, maxcpu: 16, mem: 2 * gib, maxmem: 32 * gib, maxRamRatio: 0.85 },
  ];

  assert.deepEqual(templateWarnings(s, templates), []);
  const cap = capacity(s, templates, nodes);
  assert.equal(cap[0].templatesHere, true);
  assert.equal(cap[1].templatesHere, true);
});

test('blueprint hours_per_vm normalizes cleanly and rejects invalid bounds', () => {
  const s = normalizeSpec({ ...base(), hours_per_vm: '300' });
  assert.equal(s.hours_per_vm, 300);
  assert.deepEqual(specErrors(s), []);

  const bad = normalizeSpec({ ...base(), hours_per_vm: 0 });
  assert.match(specErrors(bad).join('\n'), /Course hours per VM/);
});
