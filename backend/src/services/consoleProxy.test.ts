import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyConsoleSubpath, rewriteConsoleHtml } from './consoleProxy.js';

test('classifyConsoleSubpath strictly scopes API and WebSocket access to the authorized node, type, and VMID', () => {
  assert.equal(classifyConsoleSubpath('/novnc/app.js?ver=1.4', 'pve', 'qemu', 105), 'asset');
  assert.equal(classifyConsoleSubpath('/xtermjs/main.js', 'pve2', 'lxc', 202), 'asset');
  assert.equal(classifyConsoleSubpath('/novnc/../../etc/passwd', 'pve', 'qemu', 105), null);

  // Exact match allowed
  assert.equal(classifyConsoleSubpath('/api2/extjs/nodes/pve/qemu/105/vncproxy', 'pve', 'qemu', 105), 'api');
  assert.equal(classifyConsoleSubpath('/api2/json/nodes/pve2/lxc/202/termproxy', 'pve2', 'lxc', 202), 'api');
  assert.equal(
    classifyConsoleSubpath('/api2/json/nodes/pve/qemu/105/vncwebsocket?port=5900&vncticket=PVEVNC%3A123', 'pve', 'qemu', 105),
    'ws',
  );

  // Different VMID, guest type, node, or destructive endpoint is blocked
  assert.equal(classifyConsoleSubpath('/api2/extjs/nodes/pve/qemu/106/vncproxy', 'pve', 'qemu', 105), null);
  assert.equal(classifyConsoleSubpath('/api2/extjs/nodes/other/qemu/105/vncproxy', 'pve', 'qemu', 105), null);
  assert.equal(classifyConsoleSubpath('/api2/extjs/nodes/pve/lxc/105/vncproxy', 'pve', 'qemu', 105), null);
  assert.equal(classifyConsoleSubpath('/api2/json/nodes/pve/qemu/105/status/stop', 'pve', 'qemu', 105), null);
  assert.equal(classifyConsoleSubpath('/api2/json/nodes/pve/qemu/105/config', 'pve', 'qemu', 105), null);
  assert.equal(classifyConsoleSubpath('/api2/json/cluster/resources', 'pve', 'qemu', 105), null);
});

test('rewriteConsoleHtml prefixes static assets and injects the XHR/fetch/WebSocket URL interceptor', () => {
  const raw = `<!DOCTYPE html><html><head><link rel="stylesheet" href="/novnc/app/styles/base.css"><script src="/pve2/js/pvemanagerlib.js"></script></head><body></body></html>`;
  const out = rewriteConsoleHtml(raw, '/api/console/worker-1/qemu/105');
  assert.ok(out.includes('href="/api/console/worker-1/qemu/105/pve/novnc/app/styles/base.css"'));
  assert.ok(out.includes('src="/api/console/worker-1/qemu/105/pve/pve2/js/pvemanagerlib.js"'));
  assert.ok(out.includes('delete window.VideoDecoder;'));
  assert.ok(out.includes('"/api/console/worker-1/qemu/105/pve"'));
});
