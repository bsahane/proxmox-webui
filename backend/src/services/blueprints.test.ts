import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capacity, normalizeSpec, parseCidr, specErrors, templateWarnings } from './blueprints.js';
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
