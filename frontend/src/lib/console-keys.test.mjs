// Run with `npm test` (Node strips TypeScript types directly).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CONSOLE_KEYS,
  CONSOLE_STRIP_KEYS,
  X11_KEYSYM,
  charToKeyStroke,
  chunkText,
  keyDescriptor,
  sendConsoleSpecialKey,
  textToKeyStrokes,
  typeTextIntoConsole,
} from './console-keys.ts';

test('CONSOLE_KEYS and keyDescriptor cover X11 keysyms, ANSI sequences, and DOM key/code', () => {
  const esc = keyDescriptor('esc');
  assert.equal(esc.keysym, 0xff1b);
  assert.equal(esc.ansi, '\x1b');
  assert.equal(esc.key, 'Escape');
  assert.equal(esc.code, 'Escape');
  assert.equal(esc.isPrintable, false);

  const tab = keyDescriptor('tab');
  assert.equal(tab.keysym, 0xff09);
  assert.equal(tab.ansi, '\t');
  assert.equal(tab.key, 'Tab');
  assert.equal(tab.code, 'Tab');

  const enter = keyDescriptor('enter');
  assert.equal(enter.keysym, 0xff0d);
  assert.equal(enter.ansi, '\r');
  assert.equal(enter.key, 'Enter');
  assert.equal(enter.code, 'Enter');

  // X11 cursor arrows: Left 0xff51, Up 0xff52, Right 0xff53, Down 0xff54
  assert.deepEqual(
    ['left', 'up', 'right', 'down'].map((id) => {
      const d = keyDescriptor(id);
      return [d.keysym, d.ansi, d.key, d.code];
    }),
    [
      [0xff51, '\x1b[D', 'ArrowLeft', 'ArrowLeft'],
      [0xff52, '\x1b[A', 'ArrowUp', 'ArrowUp'],
      [0xff53, '\x1b[C', 'ArrowRight', 'ArrowRight'],
      [0xff54, '\x1b[B', 'ArrowDown', 'ArrowDown'],
    ],
  );

  // Modifier keysyms
  assert.equal(X11_KEYSYM.Control_L, 0xffe3);
  assert.equal(X11_KEYSYM.Alt_L, 0xffe9);
  assert.equal(X11_KEYSYM.Shift_L, 0xffe1);

  // Every strip key resolves cleanly in CONSOLE_KEYS
  for (const item of CONSOLE_STRIP_KEYS) {
    assert.ok(item.id in CONSOLE_KEYS, `missing strip key ${item.id}`);
    const d = keyDescriptor(item.id);
    assert.ok(d !== null, `keyDescriptor(${item.id}) returned null`);
    assert.ok(d.keysym > 0);
    assert.ok(d.ansi.length > 0);
    assert.ok(d.key.length > 0);
    assert.ok(d.code.length > 0);
  }
});

test('Ctrl+letter produces \\x01..\\x1a and Alt+key produces \\x1b<ch>', () => {
  for (let i = 0; i < 26; i++) {
    const lower = String.fromCharCode(97 + i);
    const upper = String.fromCharCode(65 + i);
    const expectedAnsi = String.fromCharCode(1 + i);

    const fromLower = keyDescriptor(lower, { ctrl: true, alt: false });
    assert.equal(fromLower.ansi, expectedAnsi);
    assert.equal(fromLower.keysym, 97 + i);
    assert.equal(fromLower.ctrl, true);
    assert.equal(fromLower.shift, false);
    assert.equal(fromLower.isPrintable, false);

    // Auto-capitalized mobile input ('C' with Ctrl latched) still sends unshifted Ctrl+c.
    const fromUpper = keyDescriptor(upper, { ctrl: true, alt: false });
    assert.equal(fromUpper.ansi, expectedAnsi);
    assert.equal(fromUpper.keysym, 97 + i);
    assert.equal(fromUpper.shift, false);

    const altOnly = keyDescriptor(lower, { ctrl: false, alt: true });
    assert.equal(altOnly.ansi, `\x1b${lower}`);
    assert.equal(altOnly.alt, true);
    assert.equal(altOnly.isPrintable, false);
  }

  // Alt + punctuation (e.g. bash Alt+. last argument) and modified arrows
  assert.equal(keyDescriptor('.', { ctrl: false, alt: true }).ansi, '\x1b.');
  assert.equal(keyDescriptor('slash', { ctrl: true, alt: false }).ansi, '\x1f');
  assert.equal(keyDescriptor('up', { ctrl: true, alt: false }).ansi, '\x1b[1;5A');
  assert.equal(keyDescriptor('left', { ctrl: false, alt: true }).ansi, '\x1b[1;3D');
  assert.equal(keyDescriptor('delete', { ctrl: true, alt: true }).ansi, '\x1b[3;7~');
  assert.equal(keyDescriptor('ctrl_c', { ctrl: false, alt: true }).ansi, '\x1b\x03');
});

test('all 95 printable ASCII characters 0x20..0x7e map bijectively to X11 keysyms and US QWERTY scancodes', () => {
  const seenPairs = new Set();
  for (let cp = 0x20; cp <= 0x7e; cp++) {
    const ch = String.fromCharCode(cp);
    const stroke = charToKeyStroke(ch);
    assert.ok(stroke !== null, `missing stroke for 0x${cp.toString(16)}`);
    assert.equal(stroke.keysym, cp);
    assert.equal(stroke.ansi, ch);
    assert.ok(stroke.code && stroke.code.length > 0, `missing code for ${ch}`);

    const pair = `${stroke.code}:${stroke.shift ? '1' : '0'}`;
    assert.equal(seenPairs.has(pair), false, `duplicate physical key+shift mapping ${pair} for ${ch}`);
    seenPairs.add(pair);
  }
  assert.equal(seenPairs.size, 95);
});

test('textToKeyStrokes normalizes CRLF/CR and chunkText preserves UTF-16 surrogate pairs', () => {
  const strokes = textToKeyStrokes('nmcli\r\ncon\rshow', { enter: true });
  const enterIndices = strokes
    .map((s, idx) => (s.keysym === X11_KEYSYM.Return ? idx : -1))
    .filter((idx) => idx >= 0);
  assert.deepEqual(enterIndices, [5, 9, 14]);
  assert.equal(strokes.length, 15);

  assert.deepEqual(chunkText(''), []);
  assert.deepEqual(chunkText('abcdefg', 3), ['abc', 'def', 'g']);

  // Emoji surrogate pairs must never be split across chunk boundaries.
  const withEmoji = 'a🐧b🚀c\r\nd';
  const chunks = chunkText(withEmoji, 2);
  assert.deepEqual(chunks, ['a🐧', 'b🚀', 'c\n', 'd']);
  assert.equal(chunks.join(''), 'a🐧b🚀c\nd');
});

function createMockNoVncIframe({ withRfb = true, withCadButton = false } = {}) {
  const rfbCalls = [];
  const domEvents = [];
  let cadClicked = 0;
  let canvasFocused = 0;

  const canvas = {
    id: 'noVNC_canvas',
    focus: () => {
      canvasFocused++;
    },
    dispatchEvent: (ev) => {
      domEvents.push({ type: ev.type, key: ev.key, code: ev.code, ctrlKey: ev.ctrlKey, altKey: ev.altKey, shiftKey: ev.shiftKey });
      return !ev.defaultPrevented;
    },
  };
  const cadBtn = withCadButton
    ? {
        id: 'noVNC_ctrl_alt_del_button',
        click: () => {
          cadClicked++;
        },
        dispatchEvent: () => true,
      }
    : null;

  const doc = {
    activeElement: null,
    getElementById: (id) => {
      if (id === 'noVNC_canvas') return canvas;
      if (id === 'noVNC_ctrl_alt_del_button') return cadBtn;
      return null;
    },
    querySelector: () => null,
  };

  const win = {
    document: doc,
    UI: withRfb
      ? {
          rfb: {
            sendKey: (keysym, code, down) => rfbCalls.push({ keysym, code, down }),
            sendCtrlAltDel: () => rfbCalls.push({ cad: true }),
          },
        }
      : undefined,
  };

  return {
    iframe: { contentWindow: win, contentDocument: doc },
    rfbCalls,
    domEvents,
    getCadClicked: () => cadClicked,
    getCanvasFocused: () => canvasFocused,
  };
}

test('sendConsoleSpecialKey dispatches RFB keysyms with modifiers and falls back to DOM events on noVNC', () => {
  const mock = createMockNoVncIframe({ withRfb: true });

  // Latched Ctrl + c
  assert.equal(sendConsoleSpecialKey(mock.iframe, 'c', { ctrl: true, alt: false }), true);
  assert.deepEqual(mock.rfbCalls, [
    { keysym: 0xffe3, code: 'ControlLeft', down: true },
    { keysym: 0x0063, code: 'KeyC', down: true },
    { keysym: 0x0063, code: 'KeyC', down: false },
    { keysym: 0xffe3, code: 'ControlLeft', down: false },
  ]);

  // Ctrl+Alt+Del via rfb.sendCtrlAltDel()
  mock.rfbCalls.length = 0;
  assert.equal(sendConsoleSpecialKey(mock.iframe, 'ctrl_alt_del'), true);
  assert.deepEqual(mock.rfbCalls, [{ cad: true }]);

  // Fallback to #noVNC_ctrl_alt_del_button and DOM keydown/keyup when UI.rfb is absent
  const domMock = createMockNoVncIframe({ withRfb: false, withCadButton: true });
  assert.equal(sendConsoleSpecialKey(domMock.iframe, 'ctrl_alt_del'), true);
  assert.equal(domMock.getCadClicked(), 1);

  assert.equal(sendConsoleSpecialKey(domMock.iframe, 'pipe'), true);
  assert.deepEqual(
    domMock.domEvents.map((e) => `${e.type}:${e.code}:${e.shiftKey ? 'S' : '-'}`),
    ['keydown:ShiftLeft:S', 'keydown:Backslash:S', 'keyup:Backslash:S', 'keyup:ShiftLeft:-'],
  );
});

test('sendConsoleSpecialKey and typeTextIntoConsole work with LXC xterm.js .xterm-helper-textarea', async () => {
  const events = [];
  const pasted = [];
  let focusCalls = 0;

  const textarea = {
    value: '',
    focus: (opts) => {
      assert.equal(opts?.preventScroll, true);
      focusCalls++;
    },
    dispatchEvent: (ev) => {
      events.push(ev);
      if (ev.type === 'keypress') ev.preventDefault();
      if (ev.type === 'paste') {
        pasted.push(ev.clipboardData.getData('text/plain'));
        ev.preventDefault();
      }
      if (ev.type === 'keydown' && !ev.altKey) {
        ev.preventDefault();
      }
      return !ev.defaultPrevented;
    },
  };

  const doc = {
    activeElement: textarea,
    getElementById: () => null,
    querySelector: (sel) => (sel === '.xterm-helper-textarea' ? textarea : null),
  };
  const iframe = { contentWindow: { document: doc }, contentDocument: doc };

  // Arrow key sends KeyboardEvent keydown/keyup on .xterm-helper-textarea
  assert.equal(sendConsoleSpecialKey(iframe, 'up'), true);
  assert.equal(events[0].type, 'keydown');
  assert.equal(events[0].key, 'ArrowUp');
  assert.equal(events[1].type, 'keyup');
  assert.ok(focusCalls >= 1);

  // Printable ':' uses keypress without bracketed paste
  events.length = 0;
  assert.equal(sendConsoleSpecialKey(iframe, 'colon'), true);
  assert.deepEqual(
    events.map((e) => `${e.type}:${e.key}`),
    ['keydown::', 'keypress::', 'keyup::'],
  );

  // Multi-chunk paste + trailing Enter outside bracketed paste
  events.length = 0;
  const progress = [];
  await typeTextIntoConsole(iframe, 'systemctl status sshd', {
    enter: true,
    chunkSize: 10,
    charDelayMs: 0,
    onProgress: (sent, total) => progress.push([sent, total]),
  });
  assert.deepEqual(pasted, ['systemctl ', 'status ssh', 'd']);
  assert.equal(events.at(-2).type, 'keydown');
  assert.equal(events.at(-2).key, 'Enter');
  assert.deepEqual(progress, [
    [0, 22],
    [10, 22],
    [20, 22],
    [21, 22],
    [22, 22],
  ]);
});

test('typeTextIntoConsole types shifted characters into noVNC and honors AbortSignal cancellation', async () => {
  const mock = createMockNoVncIframe({ withRfb: true });
  const progress = [];

  await typeTextIntoConsole(mock.iframe, 'A!', {
    enter: true,
    charDelayMs: 0,
    onProgress: (sent, total) => progress.push([sent, total]),
  });

  // 'A' (Shift + 0x41), '!' (Shift + 0x21), '\n' (Return 0xff0d unshifted)
  assert.deepEqual(mock.rfbCalls, [
    { keysym: 0xffe1, code: 'ShiftLeft', down: true },
    { keysym: 0x0041, code: 'KeyA', down: true },
    { keysym: 0x0041, code: 'KeyA', down: false },
    { keysym: 0xffe1, code: 'ShiftLeft', down: false },
    { keysym: 0xffe1, code: 'ShiftLeft', down: true },
    { keysym: 0x0021, code: 'Digit1', down: true },
    { keysym: 0x0021, code: 'Digit1', down: false },
    { keysym: 0xffe1, code: 'ShiftLeft', down: false },
    { keysym: 0xff0d, code: 'Enter', down: true },
    { keysym: 0xff0d, code: 'Enter', down: false },
  ]);
  assert.deepEqual(progress, [
    [0, 3],
    [1, 3],
    [2, 3],
    [3, 3],
  ]);

  // AbortSignal cancels an in-flight throttled typing job mid-stream
  const slowMock = createMockNoVncIframe({ withRfb: true });
  const controller = new AbortController();
  await assert.rejects(
    typeTextIntoConsole(slowMock.iframe, 'abcdefghij', {
      charDelayMs: 15,
      signal: controller.signal,
      onProgress: (sent) => {
        if (sent === 2) controller.abort();
      },
    }),
    (err) => err instanceof Error && err.name === 'AbortError',
  );
  // Exactly 2 unshifted characters ('a', 'b') = 4 sendKey calls (down+up each)
  assert.equal(slowMock.rfbCalls.length, 4);
});
