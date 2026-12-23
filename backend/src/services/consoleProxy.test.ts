import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildConsoleInterceptorScript, buildConsoleQuery, classifyConsoleSubpath, rewriteConsoleHtml } from './consoleProxy.js';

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

test('rewriteConsoleHtml prefixes static assets, ES module imports, INCLUDE_URI, unlocks viewport zoom, and injects interceptor', () => {
  const raw = `<!DOCTYPE html><html><head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
    <link rel="stylesheet" href="/novnc/app/styles/base.css">
    <script src="/pve2/js/pvemanagerlib.js"></script>
    <script>INCLUDE_URI='/novnc/include';</script>
    <script type="module">import UI from "/novnc/app.js?ver=1.7.0-3"; UI.start({});</script>
  </head><body></body></html>`;
  const out = rewriteConsoleHtml(raw, '/api/console/worker-1/qemu/105');
  assert.ok(out.includes('user-scalable=yes'));
  assert.ok(!out.includes('user-scalable=no'));
  assert.ok(out.includes('href="/api/console/worker-1/qemu/105/pve/novnc/app/styles/base.css"'));
  assert.ok(out.includes('src="/api/console/worker-1/qemu/105/pve/pve2/js/pvemanagerlib.js"'));
  assert.ok(out.includes("INCLUDE_URI='/api/console/worker-1/qemu/105/pve/novnc/include'"));
  assert.ok(out.includes('import UI from "/api/console/worker-1/qemu/105/pve/novnc/app.js?ver=1.7.0-3"'));
  assert.ok(out.includes('delete window.VideoDecoder;'));
  assert.ok(out.includes('examlab-console-gesture'));
  assert.ok(out.includes('id="examlab-console-layout"'));
  assert.ok(out.includes('"/api/console/worker-1/qemu/105/pve"'));
});

test('buildConsoleQuery sets all query parameters required by Proxmox noVNC and xterm.js', () => {
  const kvm = buildConsoleQuery('qemu', 102, 'servera', 'pve');
  assert.equal(kvm.get('console'), 'kvm');
  assert.equal(kvm.get('novnc'), '1');
  assert.equal(kvm.get('vmid'), '102');
  assert.equal(kvm.get('vmname'), 'servera');
  assert.equal(kvm.get('node'), 'pve');
  assert.equal(kvm.get('resize'), 'scale');

  const lxc = buildConsoleQuery('lxc', 202, 'ct1', 'pve2');
  assert.equal(lxc.get('console'), 'lxc');
  assert.equal(lxc.get('xtermjs'), '1');
  assert.equal(lxc.get('vmid'), '202');
  assert.equal(lxc.get('node'), 'pve2');
});

test('injected interceptor rewrites every Proxmox noVNC XHR, fetch, and WebSocket URL into the scoped proxy', () => {
  const basePrefix = '/api/console/primary/qemu/102';
  const scriptTag = buildConsoleInterceptorScript(basePrefix);
  const code = scriptTag.replace(/^<script>/, '').replace(/<\/script>$/, '');

  const xhrUrls: string[] = [];
  const fetchUrls: string[] = [];
  const wsUrls: string[] = [];

  class FakeXHR {
    open(_method: string, url: string) {
      xhrUrls.push(url);
    }
  }
  class FakeWS {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(public url: string, public protocols?: string | string[]) {
      wsUrls.push(url);
    }
  }

  const win: Record<string, any> = {
    VideoDecoder: function () {},
    location: {
      href: 'https://lab.example.com/api/console/primary/qemu/102?console=kvm&novnc=1&vmid=102&vmname=servera&node=pve&resize=scale',
      host: 'lab.example.com',
    },
    fetch: (input: string | { url: string }) => {
      fetchUrls.push(typeof input === 'string' ? input : input.url);
      return Promise.resolve();
    },
    WebSocket: FakeWS,
  };

  vm.runInNewContext(code, {
    window: win,
    XMLHttpRequest: FakeXHR,
    URL,
    Request: class {
      constructor(public url: string) {}
    },
  });

  assert.equal(win.VideoDecoder, undefined);
  new FakeXHR().open('GET', '/api2/json/nodes/pve/qemu/102/status/current?');
  new FakeXHR().open('POST', '/api2/json/nodes/pve/qemu/102/vncproxy');
  win.fetch('/novnc/package.json');
  win.fetch('/novnc/app/locale/en-US.json');
  new win.WebSocket(
    'wss://lab.example.com/api2/json/nodes/pve/qemu/102/vncwebsocket?port=5900&vncticket=PVEVNC%3Aabc',
    ['binary'],
  );

  assert.deepEqual(xhrUrls, [
    '/api/console/primary/qemu/102/pve/api2/json/nodes/pve/qemu/102/status/current?',
    '/api/console/primary/qemu/102/pve/api2/json/nodes/pve/qemu/102/vncproxy',
  ]);
  assert.deepEqual(fetchUrls, [
    '/api/console/primary/qemu/102/pve/novnc/package.json',
    '/api/console/primary/qemu/102/pve/novnc/app/locale/en-US.json',
  ]);
  assert.deepEqual(wsUrls, [
    'wss://lab.example.com/api/console/primary/qemu/102/pve/api2/json/nodes/pve/qemu/102/vncwebsocket?port=5900&vncticket=PVEVNC%3Aabc',
  ]);

  const pvePrefix = `${basePrefix}/pve`;
  for (const u of xhrUrls) assert.equal(classifyConsoleSubpath(u.slice(pvePrefix.length), 'pve', 'qemu', 102), 'api');
  for (const u of fetchUrls) assert.equal(classifyConsoleSubpath(u.slice(pvePrefix.length), 'pve', 'qemu', 102), 'asset');
  const wsParsed = new URL(wsUrls[0]);
  assert.equal(classifyConsoleSubpath(wsParsed.pathname.slice(pvePrefix.length) + wsParsed.search, 'pve', 'qemu', 102), 'ws');
});

test('injected interceptor forwards 2-finger pinch-to-zoom and 1-finger pan gestures while leaving noVNC control bar untouched', () => {
  const scriptTag = buildConsoleInterceptorScript('/api/console/primary/qemu/102');
  const code = scriptTag.replace(/^<script>/, '').replace(/<\/script>$/, '');

  const posted: any[] = [];
  const listeners: Record<string, ((e: any) => void)[]> = {};
  let canceledCount = 0;

  const canvasTarget = {
    closest: () => null,
    dispatchEvent: (ev: any) => {
      if (ev && ev.type === 'touchcancel') {
        canceledCount++;
        // Real browser DOM synchronously invokes window capture listeners during target.dispatchEvent!
        for (const fn of listeners['touchcancel'] ?? []) fn(ev);
      }
      return true;
    },
  };
  const controlBarTarget = {
    closest: (sel: string) => (sel.includes('#noVNC_control_bar_anchor') ? {} : null),
    dispatchEvent: () => true,
  };

  const parentWin = {
    postMessage: (msg: any) => posted.push(msg),
  };

  const win: Record<string, any> = {
    innerWidth: 360,
    innerHeight: 600,
    parent: parentWin,
    location: {
      href: 'https://lab.example.com/api/console/primary/qemu/102?console=kvm&novnc=1&vmid=102&vmname=servera&node=pve&resize=scale',
      host: 'lab.example.com',
      origin: 'https://lab.example.com',
    },
    addEventListener: (type: string, fn: (e: any) => void) => {
      (listeners[type] ??= []).push(fn);
    },
  };

  class FakeTouchEvent {
    public touches: any[];
    constructor(public type: string, public init?: any) {
      this.touches = init?.touches ?? [];
    }
    preventDefault() {}
    stopPropagation() {}
  }

  const fakeKbi = { id: 'noVNC_keyboardinput', style: {} as Record<string, string> };
  let lastFocusOpts: any = null;
  class FakeHTMLElement {
    id = '';
    focus(opts?: any) {
      lastFocusOpts = opts;
    }
  }

  vm.runInNewContext(code, {
    window: win,
    document: { getElementById: (id: string) => (id === 'noVNC_keyboardinput' ? fakeKbi : null) },
    HTMLElement: FakeHTMLElement,
    XMLHttpRequest: class { open() {} },
    TouchEvent: FakeTouchEvent,
    URL,
  });

  // Focusing #noVNC_keyboardinput always forces { preventScroll: true }
  const kbiEl = new FakeHTMLElement();
  kbiEl.id = 'noVNC_keyboardinput';
  kbiEl.focus();
  assert.equal(lastFocusOpts?.preventScroll, true);

  const emit = (type: string, ev: any) => {
    for (const fn of listeners[type] ?? []) fn(ev);
  };

  // 1) Finger 1 touches canvas, then Finger 2 touches -> cancels Finger 1 in noVNC and starts focal-locked pinch
  emit('touchstart', {
    target: canvasTarget,
    touches: [{ screenX: 100, screenY: 200, clientX: 90, clientY: 180 }],
    preventDefault() {},
    stopPropagation() {},
  });
  let stopped = false;
  emit('touchstart', {
    target: canvasTarget,
    touches: [
      { screenX: 100, screenY: 200, clientX: 90, clientY: 180 },
      { screenX: 200, screenY: 200, clientX: 180, clientY: 180 }, // d0 = 100, mid client = (135, 180) -> fx = 135/360 = 0.375, fy = 180/600 = 0.3
    ],
    preventDefault() {},
    stopPropagation() { stopped = true; },
  });
  assert.equal(canceledCount, 1);
  assert.equal(stopped, true);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].phase, 'start');
  assert.equal(posted[0].fx, 0.375);
  assert.equal(posted[0].fy, 0.3);

  // Spread fingers from d=100 to d=220 (2.2x zoom) and shift midpoint +15px right
  emit('touchmove', {
    target: canvasTarget,
    touches: [
      { screenX: 55, screenY: 200, clientX: 50, clientY: 180 },
      { screenX: 275, screenY: 200, clientX: 250, clientY: 180 }, // d = 220, mid screenX = 165 (was 150 -> +15)
    ],
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(posted[1].phase, 'move');
  assert.ok(Math.abs(posted[1].totalScale - 2.2) < 1e-6);
  assert.equal(posted[1].totalDx, 15);

  emit('touchend', { target: canvasTarget, touches: [], preventDefault() {}, stopPropagation() {} });
  assert.equal(posted[2].phase, 'end');

  // 2) Parent enables zoomed 1-finger pan mode and syncs visible scroll window -> parks #noVNC_keyboardinput inside view
  emit('message', {
    origin: 'https://lab.example.com',
    data: { type: 'examlab-console-state', isZoomed: true, oneFingerPan: true, scrollLeft: 140, scrollTop: 95 },
  });
  assert.equal(fakeKbi.style.left, '152px');
  assert.equal(fakeKbi.style.top, '107px');

  // Touching inside noVNC control bar is NEVER hijacked for panning
  emit('touchstart', {
    target: controlBarTarget,
    touches: [{ screenX: 10, screenY: 300, clientX: 10, clientY: 300 }],
    preventDefault() {},
    stopPropagation() {},
  });
  let controlBarStopped = false;
  emit('touchmove', {
    target: controlBarTarget,
    touches: [{ screenX: 50, screenY: 300, clientX: 50, clientY: 300 }],
    preventDefault() {},
    stopPropagation() { controlBarStopped = true; },
  });
  assert.equal(controlBarStopped, false);
  emit('touchend', { target: controlBarTarget, touches: [], preventDefault() {}, stopPropagation() {} });

  // 1-finger drag on canvas (>7px) cancels noVNC touch and emits pan delta
  emit('touchstart', {
    target: canvasTarget,
    touches: [{ screenX: 150, screenY: 300, clientX: 150, clientY: 300 }],
    preventDefault() {},
    stopPropagation() {},
  });
  emit('touchmove', {
    target: canvasTarget,
    touches: [{ screenX: 120, screenY: 280, clientX: 120, clientY: 280 }],
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(canceledCount, 2);
  assert.equal(posted[3].phase, 'pan');
  assert.equal(posted[3].panDx, -30);
  assert.equal(posted[3].panDy, -20);

  // Subsequent drag frame continues panning without re-canceling or nulling pan1
  emit('touchmove', {
    target: canvasTarget,
    touches: [{ screenX: 105, screenY: 270, clientX: 105, clientY: 270 }],
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(canceledCount, 2);
  assert.equal(posted[4].phase, 'pan');
  assert.equal(posted[4].panDx, -15);
  assert.equal(posted[4].panDy, -10);
});
