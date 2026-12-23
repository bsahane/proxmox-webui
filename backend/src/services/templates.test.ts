import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSpec, specErrors } from './blueprints.js';
import { TEMPLATE_NAME_RE, capturedSpec, templateCleanup } from './templates.js';

test('cleanup drops lab network, tags and flags but keeps disks and cloud-init', () => {
  const vm = templateCleanup('qemu', {
    net0: 'virtio=BC:24:11:00:00:01,bridge=l0007,tag=5', net1: 'virtio,bridge=vmbr0', net10: 'virtio,bridge=vmbr0',
    ipconfig0: 'ip=172.24.0.10/24', nameserver: '172.24.0.254', onboot: 1, protection: 1,
    scsi0: 'local-lvm:vm-1-disk-0', ide2: 'local-lvm:cloudinit', tags: 'examlab;rhcsa9',
  });
  assert.equal(vm.params.net0, 'virtio=BC:24:11:00:00:01,bridge=vmbr0');
  assert.equal(vm.params.tags, 'examlab-template', 'the examlab tag would mark it as a deletable lab machine');
  assert.deepEqual(vm.remove.sort(), ['ipconfig0', 'nameserver', 'net1', 'net10', 'onboot', 'protection']);

  const ct = templateCleanup('lxc', { net0: 'name=eth0,bridge=l0007,ip=172.24.0.10/24,gw=172.24.0.254' });
  assert.equal(ct.params.net0, 'name=eth0,bridge=vmbr0');
  assert.equal(templateCleanup('qemu', {}).params.net0, undefined);
});

test('a captured lab clones from its own templates without adding extra disks twice', () => {
  const spec = normalizeSpec({
    network: { mode: 'isolated', addressing: 'per_student', cidr: '172.24.0.0/24', domain: 'domain0.example.com' },
    machines: [
      { name: 'servera', template: 9000, ip: '172.24.0.10', cores: 2, memory: 2048 },
      { name: 'serverb', template: 9000, ip: '', cores: 1, memory: 1024, extra_disks: [5, 5] },
    ],
    clone: 'linked', autostop_minutes: 120,
  });
  const out = capturedSpec(spec, [{ name: 'tpl-a', target: 120 }, { name: 'tpl-b', target: 121 }]);
  assert.deepEqual(out.machines.map((m) => [m.name, m.template, m.template_name, m.extra_disks]), [
    ['servera', 120, 'tpl-a', []], ['serverb', 121, 'tpl-b', []],
  ]);
  assert.deepEqual(specErrors(out), []);
  assert.deepEqual(spec.machines[1].extra_disks, [5, 5], 'the source blueprint is untouched');
  assert.throws(() => capturedSpec(spec, [{ name: 'tpl-a', target: 120 }]), /serverb/);
});

test('template names must work as hostnames', () => {
  for (const ok of ['rhel9', 'tpl-rhel9-base', 'a']) assert.match(ok, TEMPLATE_NAME_RE);
  for (const bad of ['', '-a', 'a-', 'a b', 'a_b', 'a'.repeat(64)]) assert.doesNotMatch(bad, TEMPLATE_NAME_RE);
});
