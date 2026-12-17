import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTemplate } from './readiness.js';

const storage = new Map([
  ['local-lvm', 'lvmthin'],
  ['local', 'dir'],
]);

test('VM template on LVM-thin with agent and cloud-init', () => {
  const r = analyzeTemplate(
    'qemu',
    {
      scsi0: 'local-lvm:base-9000-disk-0,size=20G',
      ide2: 'local-lvm:vm-9000-cloudinit,media=cdrom',
      ide0: 'local:iso/rhel-9.4.iso,media=cdrom',
      agent: 'enabled=1,fstrim_cloned_disks=1',
    },
    storage,
  );
  assert.deepEqual(r, { storages: ['local-lvm'], linkedClone: true, agent: true, cloudinit: true });
});

test('raw disk on directory storage cannot be linked-cloned; qcow2 can', () => {
  assert.equal(analyzeTemplate('qemu', { virtio0: 'local:9001/base-9001-disk-0.raw' }, storage).linkedClone, false);
  assert.equal(analyzeTemplate('qemu', { virtio0: 'local:9001/base-9001-disk-0.qcow2', agent: '0' }, storage).linkedClone, true);
  assert.equal(analyzeTemplate('qemu', { virtio0: 'local:9001/base-9001-disk-0.qcow2', agent: '0' }, storage).agent, false);
});

test('container: bind mounts ignored, dir storage not linkable', () => {
  const r = analyzeTemplate('lxc', { rootfs: 'local-lvm:base-9100-disk-0,size=8G', mp0: '/srv/repo,mp=/var/www/repo' }, storage);
  assert.deepEqual(r, { storages: ['local-lvm'], linkedClone: true, agent: null, cloudinit: null });
  assert.equal(analyzeTemplate('lxc', { rootfs: 'local:9100/base-9100-disk-0.raw' }, storage).linkedClone, false);
});
