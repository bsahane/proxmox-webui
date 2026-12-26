/**
 * Key & text-typing dispatcher for same-origin Proxmox console iframes:
 * - QEMU noVNC (`window.UI.rfb` RFB keysyms + `#noVNC_canvas` / `#noVNC_keyboardinput` fallback)
 * - LXC xterm.js (`window.term` / `.xterm-helper-textarea` KeyboardEvent, paste, and input)
 */

export const X11_KEYSYM = {
  BackSpace: 0xff08,
  Tab: 0xff09,
  Return: 0xff0d,
  Escape: 0xff1b,
  Home: 0xff50,
  Left: 0xff51,
  Up: 0xff52,
  Right: 0xff53,
  Down: 0xff54,
  Page_Up: 0xff55,
  Page_Down: 0xff56,
  End: 0xff57,
  Insert: 0xff63,
  Shift_L: 0xffe1,
  Control_L: 0xffe3,
  Alt_L: 0xffe9,
  Delete: 0xffff,
} as const;

export interface ConsoleModifiers {
  ctrl: boolean;
  alt: boolean;
}

export interface ConsoleKeySpec {
  id: string;
  label: string;
  key: string;
  code: string;
  keyCode: number;
  keysym: number;
  ansi: string;
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  isPrintable?: boolean;
}

export interface KeyDescriptor {
  id: string;
  key: string;
  code: string;
  keyCode: number;
  keysym: number;
  ansi: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  isPrintable: boolean;
}

export interface CharKeyStroke {
  char: string;
  key: string;
  code: string | null;
  keyCode: number;
  keysym: number;
  shift: boolean;
  ansi: string;
}

export interface ConsoleStripKey {
  id: string;
  label: string;
  ariaLabel?: string;
  qemuOnly?: boolean;
  confirm?: boolean;
}

export interface TypeTextOptions {
  enter?: boolean;
  /** Per-character throttle for QEMU noVNC so PS/2 & virtio keyboard buffers never drop characters (default 12ms). */
  charDelayMs?: number;
  /** Maximum characters per paste chunk for LXC xterm.js so Linux N_TTY 4096-byte buffers never overflow (default 512). */
  chunkSize?: number;
  onProgress?: (sent: number, total: number) => void;
  signal?: AbortSignal;
}

// US QWERTY physical code + DOM keyCode + shift flag for non-alphanumeric ASCII 0x20..0x7e.
const ASCII_PUNCTUATION: Record<string, { code: string; keyCode: number; shift: boolean }> = {
  ' ': { code: 'Space', keyCode: 32, shift: false },
  '!': { code: 'Digit1', keyCode: 49, shift: true },
  '@': { code: 'Digit2', keyCode: 50, shift: true },
  '#': { code: 'Digit3', keyCode: 51, shift: true },
  '$': { code: 'Digit4', keyCode: 52, shift: true },
  '%': { code: 'Digit5', keyCode: 53, shift: true },
  '^': { code: 'Digit6', keyCode: 54, shift: true },
  '&': { code: 'Digit7', keyCode: 55, shift: true },
  '*': { code: 'Digit8', keyCode: 56, shift: true },
  '(': { code: 'Digit9', keyCode: 57, shift: true },
  ')': { code: 'Digit0', keyCode: 48, shift: true },
  '`': { code: 'Backquote', keyCode: 192, shift: false },
  '~': { code: 'Backquote', keyCode: 192, shift: true },
  '-': { code: 'Minus', keyCode: 189, shift: false },
  '_': { code: 'Minus', keyCode: 189, shift: true },
  '=': { code: 'Equal', keyCode: 187, shift: false },
  '+': { code: 'Equal', keyCode: 187, shift: true },
  '[': { code: 'BracketLeft', keyCode: 219, shift: false },
  '{': { code: 'BracketLeft', keyCode: 219, shift: true },
  ']': { code: 'BracketRight', keyCode: 221, shift: false },
  '}': { code: 'BracketRight', keyCode: 221, shift: true },
  '\\': { code: 'Backslash', keyCode: 220, shift: false },
  '|': { code: 'Backslash', keyCode: 220, shift: true },
  ';': { code: 'Semicolon', keyCode: 186, shift: false },
  ':': { code: 'Semicolon', keyCode: 186, shift: true },
  "'": { code: 'Quote', keyCode: 222, shift: false },
  '"': { code: 'Quote', keyCode: 222, shift: true },
  ',': { code: 'Comma', keyCode: 188, shift: false },
  '<': { code: 'Comma', keyCode: 188, shift: true },
  '.': { code: 'Period', keyCode: 190, shift: false },
  '>': { code: 'Period', keyCode: 190, shift: true },
  '/': { code: 'Slash', keyCode: 191, shift: false },
  '?': { code: 'Slash', keyCode: 191, shift: true },
};

export const CONSOLE_KEYS = {
  esc: {
    id: 'esc',
    label: 'Esc',
    key: 'Escape',
    code: 'Escape',
    keyCode: 27,
    keysym: X11_KEYSYM.Escape,
    ansi: '\x1b',
  },
  tab: {
    id: 'tab',
    label: 'Tab',
    key: 'Tab',
    code: 'Tab',
    keyCode: 9,
    keysym: X11_KEYSYM.Tab,
    ansi: '\t',
  },
  enter: {
    id: 'enter',
    label: 'Enter',
    key: 'Enter',
    code: 'Enter',
    keyCode: 13,
    keysym: X11_KEYSYM.Return,
    ansi: '\r',
  },
  backspace: {
    id: 'backspace',
    label: 'Bksp',
    key: 'Backspace',
    code: 'Backspace',
    keyCode: 8,
    keysym: X11_KEYSYM.BackSpace,
    ansi: '\x7f',
  },
  delete: {
    id: 'delete',
    label: 'Del',
    key: 'Delete',
    code: 'Delete',
    keyCode: 46,
    keysym: X11_KEYSYM.Delete,
    ansi: '\x1b[3~',
  },
  up: {
    id: 'up',
    label: '↑',
    key: 'ArrowUp',
    code: 'ArrowUp',
    keyCode: 38,
    keysym: X11_KEYSYM.Up,
    ansi: '\x1b[A',
  },
  down: {
    id: 'down',
    label: '↓',
    key: 'ArrowDown',
    code: 'ArrowDown',
    keyCode: 40,
    keysym: X11_KEYSYM.Down,
    ansi: '\x1b[B',
  },
  left: {
    id: 'left',
    label: '←',
    key: 'ArrowLeft',
    code: 'ArrowLeft',
    keyCode: 37,
    keysym: X11_KEYSYM.Left,
    ansi: '\x1b[D',
  },
  right: {
    id: 'right',
    label: '→',
    key: 'ArrowRight',
    code: 'ArrowRight',
    keyCode: 39,
    keysym: X11_KEYSYM.Right,
    ansi: '\x1b[C',
  },
  home: {
    id: 'home',
    label: 'Home',
    key: 'Home',
    code: 'Home',
    keyCode: 36,
    keysym: X11_KEYSYM.Home,
    ansi: '\x1b[H',
  },
  end: {
    id: 'end',
    label: 'End',
    key: 'End',
    code: 'End',
    keyCode: 35,
    keysym: X11_KEYSYM.End,
    ansi: '\x1b[F',
  },
  pgup: {
    id: 'pgup',
    label: 'PgUp',
    key: 'PageUp',
    code: 'PageUp',
    keyCode: 33,
    keysym: X11_KEYSYM.Page_Up,
    ansi: '\x1b[5~',
  },
  pgdn: {
    id: 'pgdn',
    label: 'PgDn',
    key: 'PageDown',
    code: 'PageDown',
    keyCode: 34,
    keysym: X11_KEYSYM.Page_Down,
    ansi: '\x1b[6~',
  },
  slash: {
    id: 'slash',
    label: '/',
    key: '/',
    code: 'Slash',
    keyCode: 191,
    keysym: 0x002f,
    ansi: '/',
    isPrintable: true,
  },
  minus: {
    id: 'minus',
    label: '-',
    key: '-',
    code: 'Minus',
    keyCode: 189,
    keysym: 0x002d,
    ansi: '-',
    isPrintable: true,
  },
  pipe: {
    id: 'pipe',
    label: '|',
    key: '|',
    code: 'Backslash',
    keyCode: 220,
    keysym: 0x007c,
    ansi: '|',
    shift: true,
    isPrintable: true,
  },
  tilde: {
    id: 'tilde',
    label: '~',
    key: '~',
    code: 'Backquote',
    keyCode: 192,
    keysym: 0x007e,
    ansi: '~',
    shift: true,
    isPrintable: true,
  },
  colon: {
    id: 'colon',
    label: ':',
    key: ':',
    code: 'Semicolon',
    keyCode: 186,
    keysym: 0x003a,
    ansi: ':',
    shift: true,
    isPrintable: true,
  },
  ctrl_c: {
    id: 'ctrl_c',
    label: 'Ctrl+C',
    key: 'c',
    code: 'KeyC',
    keyCode: 67,
    keysym: 0x0063,
    ansi: '\x03',
    ctrl: true,
  },
  ctrl_d: {
    id: 'ctrl_d',
    label: 'Ctrl+D',
    key: 'd',
    code: 'KeyD',
    keyCode: 68,
    keysym: 0x0064,
    ansi: '\x04',
    ctrl: true,
  },
  ctrl_z: {
    id: 'ctrl_z',
    label: 'Ctrl+Z',
    key: 'z',
    code: 'KeyZ',
    keyCode: 90,
    keysym: 0x007a,
    ansi: '\x1a',
    ctrl: true,
  },
  ctrl_l: {
    id: 'ctrl_l',
    label: 'Ctrl+L',
    key: 'l',
    code: 'KeyL',
    keyCode: 76,
    keysym: 0x006c,
    ansi: '\x0c',
    ctrl: true,
  },
  ctrl_alt_del: {
    id: 'ctrl_alt_del',
    label: 'Ctrl+Alt+Del',
    key: 'Delete',
    code: 'Delete',
    keyCode: 46,
    keysym: X11_KEYSYM.Delete,
    ansi: '\x1b[3;7~',
    ctrl: true,
    alt: true,
  },
} as const satisfies Record<string, ConsoleKeySpec>;

export type ConsoleKeyId = keyof typeof CONSOLE_KEYS;

export const CONSOLE_STRIP_KEYS: readonly ConsoleStripKey[] = [
  { id: 'esc', label: 'Esc', ariaLabel: 'Escape' },
  { id: 'tab', label: 'Tab' },
  { id: 'ctrl_c', label: 'Ctrl+C', ariaLabel: 'Control C' },
  { id: 'up', label: '↑', ariaLabel: 'Up arrow' },
  { id: 'down', label: '↓', ariaLabel: 'Down arrow' },
  { id: 'left', label: '←', ariaLabel: 'Left arrow' },
  { id: 'right', label: '→', ariaLabel: 'Right arrow' },
  { id: 'slash', label: '/', ariaLabel: 'Slash' },
  { id: 'minus', label: '-', ariaLabel: 'Hyphen' },
  { id: 'pipe', label: '|', ariaLabel: 'Pipe' },
  { id: 'tilde', label: '~', ariaLabel: 'Tilde' },
  { id: 'colon', label: ':', ariaLabel: 'Colon' },
  { id: 'ctrl_d', label: 'Ctrl+D', ariaLabel: 'Control D' },
  { id: 'ctrl_alt_del', label: 'Ctrl+Alt+Del', ariaLabel: 'Control Alt Delete', qemuOnly: true, confirm: true },
];

const DOM_KEY_ALIASES: Record<string, ConsoleKeyId> = {
  Escape: 'esc',
  Tab: 'tab',
  Enter: 'enter',
  Backspace: 'backspace',
  Delete: 'delete',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Home: 'home',
  End: 'end',
  PageUp: 'pgup',
  PageDown: 'pgdn',
};

const CSI_FINAL_LETTER: Partial<Record<ConsoleKeyId, string>> = {
  up: 'A',
  down: 'B',
  right: 'C',
  left: 'D',
  home: 'H',
  end: 'F',
};

const CSI_TILDE_NUM: Partial<Record<ConsoleKeyId, number>> = {
  delete: 3,
  pgup: 5,
  pgdn: 6,
};

/** Map a single character (`0x20..0x7e`, `\n`, `\t`, or Unicode) to an X11 keysym + US QWERTY physical scancode. */
export function charToKeyStroke(ch: string): CharKeyStroke | null {
  if (!ch) return null;
  if (ch === '\n' || ch === '\r') {
    return {
      char: '\n',
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      keysym: X11_KEYSYM.Return,
      shift: false,
      ansi: '\r',
    };
  }
  if (ch === '\t') {
    return {
      char: '\t',
      key: 'Tab',
      code: 'Tab',
      keyCode: 9,
      keysym: X11_KEYSYM.Tab,
      shift: false,
      ansi: '\t',
    };
  }

  const cp = ch.codePointAt(0);
  if (cp === undefined || cp < 0x20 || cp === 0x7f) return null;

  // Lowercase ASCII a-z
  if (cp >= 0x61 && cp <= 0x7a) {
    const upper = ch.toUpperCase();
    return {
      char: ch,
      key: ch,
      code: `Key${upper}`,
      keyCode: upper.charCodeAt(0),
      keysym: cp,
      shift: false,
      ansi: ch,
    };
  }

  // Uppercase ASCII A-Z
  if (cp >= 0x41 && cp <= 0x5a) {
    return {
      char: ch,
      key: ch,
      code: `Key${ch}`,
      keyCode: cp,
      keysym: cp,
      shift: true,
      ansi: ch,
    };
  }

  // Digits 0-9
  if (cp >= 0x30 && cp <= 0x39) {
    return {
      char: ch,
      key: ch,
      code: `Digit${ch}`,
      keyCode: cp,
      keysym: cp,
      shift: false,
      ansi: ch,
    };
  }

  const punct = ASCII_PUNCTUATION[ch];
  if (punct) {
    return {
      char: ch,
      key: ch,
      code: punct.code,
      keyCode: punct.keyCode,
      keysym: cp,
      shift: punct.shift,
      ansi: ch,
    };
  }

  // Non-ASCII Unicode: X11 Latin-1 uses raw codePoint (0xa0..0xff); BMP/supplementary uses 0x01000000 | cp.
  const keysym = cp >= 0xa0 && cp <= 0xff ? cp : 0x01000000 | cp;
  return {
    char: ch,
    key: ch,
    code: null,
    keyCode: 0,
    keysym,
    shift: false,
    ansi: ch,
  };
}

function ctrlAnsiForChar(ch: string): string | null {
  const cp = ch.charCodeAt(0);
  if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) {
    return String.fromCharCode((cp & ~0x20) - 64); // 0x01..0x1a
  }
  if (ch === ' ' || ch === '@' || ch === '`') return '\x00';
  if (ch === '[') return '\x1b';
  if (ch === '\\' || ch === '|') return '\x1c';
  if (ch === ']') return '\x1d';
  if (ch === '^' || ch === '~') return '\x1e';
  if (ch === '_' || ch === '/' || ch === '?') return '\x1f';
  return null;
}

/**
 * Resolve any `CONSOLE_KEYS` id, DOM `KeyboardEvent.key` name, or printable ASCII character
 * alongside `{ ctrl, alt }` modifiers into X11 keysym, xterm ANSI sequence, and DOM `{ key, code, keyCode }`.
 */
export function keyDescriptor(
  id: string,
  mods: ConsoleModifiers = { ctrl: false, alt: false },
): KeyDescriptor | null {
  if (!id) return null;

  const canonicalId = (
    Object.prototype.hasOwnProperty.call(CONSOLE_KEYS, id)
      ? id
      : Object.prototype.hasOwnProperty.call(DOM_KEY_ALIASES, id)
        ? DOM_KEY_ALIASES[id]
        : null
  ) as ConsoleKeyId | null;

  const spec: ConsoleKeySpec | undefined = canonicalId ? CONSOLE_KEYS[canonicalId] : undefined;

  if (spec && !spec.isPrintable) {
    const ctrl = Boolean(mods.ctrl || spec.ctrl);
    const alt = Boolean(mods.alt || spec.alt);
    const shift = Boolean(spec.shift);

    // Preset Ctrl+letter combos (ctrl_c, ctrl_d, ctrl_z, ctrl_l): prefix ESC if Alt is also latched.
    if (spec.ctrl && spec.key.length === 1) {
      return {
        id: spec.id,
        key: spec.key,
        code: spec.code,
        keyCode: spec.keyCode,
        keysym: spec.keysym,
        ansi: alt ? `\x1b${spec.ansi}` : spec.ansi,
        ctrl,
        alt,
        shift: false,
        isPrintable: false,
      };
    }

    let ansi: string = spec.ansi;
    if (ctrl || alt) {
      const modParam = 1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0);
      const letter = canonicalId ? CSI_FINAL_LETTER[canonicalId] : undefined;
      const tildeNum = canonicalId ? CSI_TILDE_NUM[canonicalId] : undefined;
      if (letter) {
        ansi = `\x1b[1;${modParam}${letter}`;
      } else if (tildeNum !== undefined) {
        ansi = `\x1b[${tildeNum};${modParam}~`;
      } else if (alt && !ctrl) {
        ansi = `\x1b${spec.ansi}`;
      }
    }

    return {
      id: spec.id,
      key: spec.key,
      code: spec.code,
      keyCode: spec.keyCode,
      keysym: spec.keysym,
      ansi,
      ctrl,
      alt,
      shift,
      isPrintable: false,
    };
  }

  // Printable character (either via named CONSOLE_KEYS like 'slash'/'pipe' or a literal character like 'c' or '/').
  const rawChar = spec ? spec.key : id;
  if (Array.from(rawChar).length !== 1) return null;

  const ctrl = Boolean(mods.ctrl);
  const alt = Boolean(mods.alt);

  // Mobile keyboards often auto-capitalize the first tapped letter ('C' instead of 'c').
  // Normalize Ctrl+letter to unshifted lowercase so VNC and xterm receive clean Control+c rather than Ctrl+Shift+C.
  const effectiveChar = ctrl && /^[A-Z]$/.test(rawChar) ? rawChar.toLowerCase() : rawChar;
  const stroke = charToKeyStroke(effectiveChar);
  if (!stroke) return null;

  let ansi = stroke.ansi;
  if (ctrl) {
    const cAnsi = ctrlAnsiForChar(effectiveChar);
    if (cAnsi !== null) ansi = cAnsi;
  }
  if (alt) {
    ansi = `\x1b${ansi}`;
  }

  return {
    id: spec ? spec.id : rawChar,
    key: stroke.key,
    code: stroke.code ?? '',
    keyCode: stroke.keyCode,
    keysym: stroke.keysym,
    ansi,
    ctrl,
    alt,
    shift: ctrl && /^[a-z]$/.test(effectiveChar) ? false : stroke.shift,
    isPrintable: !ctrl && !alt,
  };
}

/** Convert an arbitrary string into normalized keystrokes (`\r\n` / `\r` -> `\n`), optionally appending Enter. */
export function textToKeyStrokes(text: string, opts?: { enter?: boolean }): CharKeyStroke[] {
  const normalized = text.replace(/\r\n?/g, '\n');
  const full = opts?.enter ? `${normalized}\n` : normalized;
  const out: CharKeyStroke[] = [];
  for (const ch of Array.from(full)) {
    const stroke = charToKeyStroke(ch);
    if (stroke) out.push(stroke);
  }
  return out;
}

/**
 * Split text into code-point-safe chunks (never slicing UTF-16 surrogate pairs in half)
 * so large pastes into LXC xterm.js never overflow the Linux 4096-byte N_TTY input queue.
 */
export function chunkText(text: string, maxChars = 512): string[] {
  const normalized = text.replace(/\r\n?/g, '\n');
  if (!normalized) return [];
  const size = Math.max(1, Math.floor(maxChars));
  const chars = Array.from(normalized);
  const chunks: string[] = [];
  for (let i = 0; i < chars.length; i += size) {
    chunks.push(chars.slice(i, i + size).join(''));
  }
  return chunks;
}

/* ── Same-origin Console DOM / RFB / xterm.js Dispatch ─────────────────── */

interface NoVncRfbLike {
  sendKey?: (keysym: number, code: string | null, down?: boolean) => void;
  sendCtrlAltDel?: () => void;
}

interface XtermTerminalLike {
  input?: (data: string, wasUserInput?: boolean) => void;
  paste?: (data: string) => void;
  focus?: () => void;
}

interface ConsoleElementLike {
  id?: string;
  value?: string;
  click?: () => void;
  focus?: (options?: { preventScroll?: boolean }) => void;
  dispatchEvent: (event: Event) => boolean;
}

interface ConsoleDocumentLike {
  activeElement?: unknown;
  body?: ConsoleElementLike | null;
  getElementById: (id: string) => ConsoleElementLike | null;
  querySelector: (selector: string) => ConsoleElementLike | null;
  execCommand?: (commandId: string, showUI?: boolean, value?: string) => boolean;
}

interface ConsoleWindowLike {
  UI?: { rfb?: NoVncRfbLike | null };
  rfb?: NoVncRfbLike | null;
  PVE?: { noVNC?: { rfb?: NoVncRfbLike | null } };
  term?: XtermTerminalLike | null;
  document?: ConsoleDocumentLike;
  focus?: () => void;
  matchMedia?: (query: string) => { matches: boolean };
  KeyboardEvent?: typeof KeyboardEvent;
  InputEvent?: typeof InputEvent;
  ClipboardEvent?: typeof ClipboardEvent;
  DataTransfer?: typeof DataTransfer;
}

export interface ConsoleIframeLike {
  contentWindow?: unknown;
  contentDocument?: unknown;
}

function getConsoleContext(iframe: ConsoleIframeLike | null | undefined): {
  win: ConsoleWindowLike | null;
  doc: ConsoleDocumentLike | null;
} {
  const win = (iframe?.contentWindow as ConsoleWindowLike | null | undefined) ?? null;
  const doc =
    (iframe?.contentDocument as ConsoleDocumentLike | null | undefined) ??
    win?.document ??
    null;
  return { win, doc };
}

function getNoVncRfb(win: ConsoleWindowLike | null): NoVncRfbLike | null {
  return win?.UI?.rfb ?? win?.rfb ?? win?.PVE?.noVNC?.rfb ?? null;
}

function isCoarse(win: ConsoleWindowLike | null): boolean {
  return Boolean(win?.matchMedia?.('(pointer: coarse)').matches);
}

/** Keep keyboard focus inside the console without scrolling or popping up an closed mobile virtual keyboard. */
function restoreConsoleFocus(
  doc: ConsoleDocumentLike | null,
  win: ConsoleWindowLike | null,
  preferred?: ConsoleElementLike | null,
): void {
  if (!doc) return;
  const active = doc.activeElement;
  if (preferred && (active === preferred || !isCoarse(win))) {
    try {
      preferred.focus?.({ preventScroll: true });
      return;
    } catch {
      /* ignore */
    }
  }
  const canvas = doc.getElementById('noVNC_canvas') ?? doc.querySelector('#noVNC_container canvas');
  if (canvas && active !== doc.getElementById('noVNC_keyboardinput')) {
    try {
      canvas.focus?.({ preventScroll: true });
    } catch {
      /* ignore */
    }
  }
}

interface KeyEventParams {
  key: string;
  code: string;
  keyCode: number;
  charCode?: number;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

function createKeyboardEvent(
  win: ConsoleWindowLike | null,
  type: 'keydown' | 'keypress' | 'keyup',
  params: KeyEventParams,
): Event {
  const props = {
    key: params.key,
    code: params.code,
    keyCode: params.keyCode,
    which: params.keyCode,
    charCode: params.charCode ?? 0,
    ctrlKey: Boolean(params.ctrlKey),
    altKey: Boolean(params.altKey),
    shiftKey: Boolean(params.shiftKey),
  };
  const Ctor = win?.KeyboardEvent ?? (typeof KeyboardEvent !== 'undefined' ? KeyboardEvent : undefined);
  if (Ctor) {
    return new Ctor(type, { ...props, bubbles: true, cancelable: true });
  }
  const ev = new Event(type, { bubbles: true, cancelable: true });
  return Object.assign(ev, props);
}

function createInputEvent(win: ConsoleWindowLike | null, data: string, inputType = 'insertText'): Event {
  const Ctor = win?.InputEvent ?? (typeof InputEvent !== 'undefined' ? InputEvent : undefined);
  if (Ctor) {
    return new Ctor('input', { data, inputType, bubbles: true, cancelable: false });
  }
  const ev = new Event('input', { bubbles: true, cancelable: false });
  Object.assign(ev, { data, inputType });
  return ev;
}

function createPasteEvent(win: ConsoleWindowLike | null, text: string): Event {
  if (win?.ClipboardEvent && win?.DataTransfer) {
    try {
      const dt = new win.DataTransfer();
      dt.setData('text/plain', text);
      const ev = new win.ClipboardEvent('paste', {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      if (ev.clipboardData?.getData('text/plain') === text) {
        return ev;
      }
    } catch {
      /* fall through to synthetic paste Event */
    }
  }
  const ev = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', {
    value: {
      getData: (format: string) => (format === 'text/plain' || format === 'text' ? text : ''),
    },
  });
  return ev;
}

function sendRfbKeyWithMods(
  rfb: NoVncRfbLike,
  keysym: number,
  code: string | null,
  mods: { ctrl?: boolean; alt?: boolean; shift?: boolean },
): void {
  if (!rfb.sendKey) return;
  if (mods.ctrl) rfb.sendKey(X11_KEYSYM.Control_L, 'ControlLeft', true);
  if (mods.alt) rfb.sendKey(X11_KEYSYM.Alt_L, 'AltLeft', true);
  if (mods.shift) rfb.sendKey(X11_KEYSYM.Shift_L, 'ShiftLeft', true);
  rfb.sendKey(keysym, code, true);
  rfb.sendKey(keysym, code, false);
  if (mods.shift) rfb.sendKey(X11_KEYSYM.Shift_L, 'ShiftLeft', false);
  if (mods.alt) rfb.sendKey(X11_KEYSYM.Alt_L, 'AltLeft', false);
  if (mods.ctrl) rfb.sendKey(X11_KEYSYM.Control_L, 'ControlLeft', false);
}

function dispatchDomKeyWithMods(
  win: ConsoleWindowLike | null,
  target: ConsoleElementLike,
  params: { key: string; code: string; keyCode: number; ctrl?: boolean; alt?: boolean; shift?: boolean },
): Event {
  if (params.ctrl) {
    target.dispatchEvent(
      createKeyboardEvent(win, 'keydown', { key: 'Control', code: 'ControlLeft', keyCode: 17, ctrlKey: true }),
    );
  }
  if (params.alt) {
    target.dispatchEvent(
      createKeyboardEvent(win, 'keydown', {
        key: 'Alt',
        code: 'AltLeft',
        keyCode: 18,
        ctrlKey: params.ctrl,
        altKey: true,
      }),
    );
  }
  if (params.shift) {
    target.dispatchEvent(
      createKeyboardEvent(win, 'keydown', {
        key: 'Shift',
        code: 'ShiftLeft',
        keyCode: 16,
        ctrlKey: params.ctrl,
        altKey: params.alt,
        shiftKey: true,
      }),
    );
  }
  const downEv = createKeyboardEvent(win, 'keydown', {
    key: params.key,
    code: params.code,
    keyCode: params.keyCode,
    ctrlKey: params.ctrl,
    altKey: params.alt,
    shiftKey: params.shift,
  });
  target.dispatchEvent(downEv);
  target.dispatchEvent(
    createKeyboardEvent(win, 'keyup', {
      key: params.key,
      code: params.code,
      keyCode: params.keyCode,
      ctrlKey: params.ctrl,
      altKey: params.alt,
      shiftKey: params.shift,
    }),
  );
  if (params.shift) {
    target.dispatchEvent(
      createKeyboardEvent(win, 'keyup', {
        key: 'Shift',
        code: 'ShiftLeft',
        keyCode: 16,
        ctrlKey: params.ctrl,
        altKey: params.alt,
      }),
    );
  }
  if (params.alt) {
    target.dispatchEvent(
      createKeyboardEvent(win, 'keyup', { key: 'Alt', code: 'AltLeft', keyCode: 18, ctrlKey: params.ctrl }),
    );
  }
  if (params.ctrl) {
    target.dispatchEvent(createKeyboardEvent(win, 'keyup', { key: 'Control', code: 'ControlLeft', keyCode: 17 }));
  }
  return downEv;
}

function sendXtermPrintableChar(
  win: ConsoleWindowLike | null,
  xtermTextarea: ConsoleElementLike | null,
  xtermTerm: XtermTerminalLike | null,
  desc: { key: string; code: string; keyCode: number; keysym: number; ansi: string; shift: boolean },
): boolean {
  if (xtermTerm && typeof xtermTerm.input === 'function') {
    xtermTerm.input(desc.ansi, true);
    return true;
  }
  if (!xtermTextarea) {
    if (xtermTerm && typeof xtermTerm.paste === 'function') {
      xtermTerm.paste(desc.ansi);
      return true;
    }
    return false;
  }

  xtermTextarea.dispatchEvent(
    createKeyboardEvent(win, 'keydown', {
      key: desc.key,
      code: desc.code,
      keyCode: desc.keyCode,
      shiftKey: desc.shift,
    }),
  );
  const pressEv = createKeyboardEvent(win, 'keypress', {
    key: desc.key,
    code: desc.code,
    keyCode: desc.keysym,
    charCode: desc.keysym,
    shiftKey: desc.shift,
  });
  xtermTextarea.dispatchEvent(pressEv);
  xtermTextarea.dispatchEvent(
    createKeyboardEvent(win, 'keyup', {
      key: desc.key,
      code: desc.code,
      keyCode: desc.keyCode,
      shiftKey: desc.shift,
    }),
  );

  // xterm.js _keyPress calls preventDefault() when it consumes charCode; fall back to InputEvent otherwise.
  if (!pressEv.defaultPrevented) {
    xtermTextarea.value = desc.ansi;
    xtermTextarea.dispatchEvent(createInputEvent(win, desc.ansi, 'insertText'));
  }
  return true;
}

function pasteChunkIntoXterm(
  win: ConsoleWindowLike | null,
  doc: ConsoleDocumentLike | null,
  xtermTextarea: ConsoleElementLike | null,
  xtermTerm: XtermTerminalLike | null,
  chunk: string,
): boolean {
  if (xtermTerm && typeof xtermTerm.paste === 'function') {
    xtermTerm.paste(chunk);
    return true;
  }
  if (xtermTerm && typeof xtermTerm.input === 'function') {
    xtermTerm.input(chunk.replace(/\n/g, '\r'), true);
    return true;
  }
  if (!xtermTextarea) return false;

  const pasteEv = createPasteEvent(win, chunk);
  xtermTextarea.dispatchEvent(pasteEv);
  if (pasteEv.defaultPrevented) return true;

  if (doc?.activeElement === xtermTextarea && typeof doc.execCommand === 'function') {
    try {
      if (doc.execCommand('insertText', false, chunk)) return true;
    } catch {
      /* fall through */
    }
  }

  xtermTextarea.value = chunk;
  xtermTextarea.dispatchEvent(createInputEvent(win, chunk, 'insertFromPaste'));
  return true;
}

/**
 * Send a special key (or character with latched `{ ctrl, alt }` modifiers) into a QEMU noVNC or LXC xterm.js iframe.
 */
export function sendConsoleSpecialKey(
  iframe: ConsoleIframeLike | null,
  keyId: string,
  mods: ConsoleModifiers = { ctrl: false, alt: false },
): boolean {
  const { win, doc } = getConsoleContext(iframe);
  if (!win && !doc) return false;

  const rfb = getNoVncRfb(win);
  const novncCadBtn = doc?.getElementById('noVNC_ctrl_alt_del_button') ?? null;
  const novncInput = doc?.getElementById('noVNC_keyboardinput') ?? null;
  const novncCanvas = doc?.getElementById('noVNC_canvas') ?? doc?.querySelector('#noVNC_container canvas') ?? null;
  const xtermTextarea = doc?.querySelector('.xterm-helper-textarea') ?? null;
  const xtermTerm = win?.term ?? null;

  if (keyId === 'ctrl_alt_del') {
    if (rfb && typeof rfb.sendCtrlAltDel === 'function') {
      rfb.sendCtrlAltDel();
      restoreConsoleFocus(doc, win, novncInput);
      return true;
    }
    if (novncCadBtn && typeof novncCadBtn.click === 'function') {
      novncCadBtn.click();
      restoreConsoleFocus(doc, win, novncInput);
      return true;
    }
    if (rfb && typeof rfb.sendKey === 'function') {
      sendRfbKeyWithMods(rfb, X11_KEYSYM.Delete, 'Delete', { ctrl: true, alt: true });
      restoreConsoleFocus(doc, win, novncInput);
      return true;
    }
    const fallbackTarget = novncCanvas ?? novncInput ?? xtermTextarea ?? doc?.body ?? null;
    if (fallbackTarget) {
      dispatchDomKeyWithMods(win, fallbackTarget, {
        key: 'Delete',
        code: 'Delete',
        keyCode: 46,
        ctrl: true,
        alt: true,
      });
      restoreConsoleFocus(doc, win, xtermTextarea ?? novncInput);
      return true;
    }
    return false;
  }

  const desc = keyDescriptor(keyId, mods);
  if (!desc) return false;

  // 1. QEMU noVNC: RFB keysyms first, DOM KeyboardEvent fallback second.
  if (rfb && typeof rfb.sendKey === 'function') {
    sendRfbKeyWithMods(rfb, desc.keysym, desc.code || null, {
      ctrl: desc.ctrl,
      alt: desc.alt,
      shift: desc.shift,
    });
    restoreConsoleFocus(doc, win, novncInput);
    return true;
  }
  if (novncCanvas || novncInput) {
    const target = novncCanvas ?? novncInput!;
    dispatchDomKeyWithMods(win, target, {
      key: desc.key,
      code: desc.code,
      keyCode: desc.keyCode,
      ctrl: desc.ctrl,
      alt: desc.alt,
      shift: desc.shift,
    });
    restoreConsoleFocus(doc, win, novncInput);
    return true;
  }

  // 2. LXC xterm.js: .xterm-helper-textarea KeyboardEvent for control/arrow/modified keys, printable input for plain chars.
  if (xtermTextarea || xtermTerm) {
    if (desc.isPrintable) {
      const ok = sendXtermPrintableChar(win, xtermTextarea, xtermTerm, desc);
      restoreConsoleFocus(doc, win, xtermTextarea);
      return ok;
    }

    if (xtermTextarea) {
      const downEv = createKeyboardEvent(win, 'keydown', {
        key: desc.key,
        code: desc.code,
        keyCode: desc.keyCode,
        ctrlKey: desc.ctrl,
        altKey: desc.alt,
        shiftKey: desc.shift,
      });
      xtermTextarea.dispatchEvent(downEv);
      xtermTextarea.dispatchEvent(
        createKeyboardEvent(win, 'keyup', {
          key: desc.key,
          code: desc.code,
          keyCode: desc.keyCode,
          ctrlKey: desc.ctrl,
          altKey: desc.alt,
          shiftKey: desc.shift,
        }),
      );

      // On iOS/macOS, xterm.js ignores altKey by default (macOptionIsMeta = false); emit ESC + base key when unhandled.
      if (!downEv.defaultPrevented) {
        if (xtermTerm && typeof xtermTerm.input === 'function') {
          xtermTerm.input(desc.ansi, true);
        } else if (desc.alt && !desc.ctrl) {
          const base = keyDescriptor(keyId, { ctrl: false, alt: false });
          if (base && base.isPrintable) {
            xtermTextarea.dispatchEvent(
              createKeyboardEvent(win, 'keydown', { key: 'Escape', code: 'Escape', keyCode: 27 }),
            );
            xtermTextarea.dispatchEvent(
              createKeyboardEvent(win, 'keyup', { key: 'Escape', code: 'Escape', keyCode: 27 }),
            );
            sendXtermPrintableChar(win, xtermTextarea, xtermTerm, base);
          }
        }
      }
      restoreConsoleFocus(doc, win, xtermTextarea);
      return true;
    }

    if (xtermTerm && typeof xtermTerm.input === 'function') {
      xtermTerm.input(desc.ansi, true);
      return true;
    }
  }

  return false;
}

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) return signal.reason;
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Console typing cancelled.', 'AbortError');
  }
  const err = new Error('Console typing cancelled.');
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError(signal);
  }
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  throwIfAborted(signal);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Type or paste multi-character text into either QEMU noVNC (throttled character-by-character keysyms with Shift)
 * or LXC xterm.js (chunked paste/input into `.xterm-helper-textarea`), optionally pressing Enter at the end.
 */
export async function typeTextIntoConsole(
  iframe: ConsoleIframeLike | null,
  text: string,
  opts?: TypeTextOptions,
): Promise<void> {
  throwIfAborted(opts?.signal);
  const { win, doc } = getConsoleContext(iframe);
  if (!win && !doc) return;

  const rfb = getNoVncRfb(win);
  const novncInput = doc?.getElementById('noVNC_keyboardinput') ?? null;
  const novncCanvas = doc?.getElementById('noVNC_canvas') ?? doc?.querySelector('#noVNC_container canvas') ?? null;
  const xtermTextarea = doc?.querySelector('.xterm-helper-textarea') ?? null;
  const xtermTerm = win?.term ?? null;

  // 1. QEMU noVNC: throttled character-by-character typing so PS/2 & virtio buffers never drop keystrokes.
  if ((rfb && typeof rfb.sendKey === 'function') || novncCanvas || novncInput) {
    const strokes = textToKeyStrokes(text, { enter: opts?.enter });
    const total = strokes.length;
    opts?.onProgress?.(0, total);
    if (total === 0) return;

    const delayMs = opts?.charDelayMs ?? 12;
    const domTarget = novncCanvas ?? novncInput;

    for (let i = 0; i < total; i++) {
      throwIfAborted(opts?.signal);
      const s = strokes[i];
      if (rfb && typeof rfb.sendKey === 'function') {
        sendRfbKeyWithMods(rfb, s.keysym, s.code, { shift: s.shift });
      } else if (domTarget) {
        dispatchDomKeyWithMods(win, domTarget, {
          key: s.key,
          code: s.code ?? '',
          keyCode: s.keyCode,
          shift: s.shift,
        });
      }
      opts?.onProgress?.(i + 1, total);
      if (i + 1 < total && delayMs > 0) {
        await sleepWithSignal(delayMs, opts?.signal);
      }
    }
    restoreConsoleFocus(doc, win, novncInput);
    return;
  }

  // 2. LXC xterm.js: chunked paste into .xterm-helper-textarea / window.term, then real Enter key outside bracketed paste.
  if (xtermTextarea || xtermTerm) {
    const chunks = chunkText(text, opts?.chunkSize ?? 512);
    const charTotal = chunks.reduce((sum, c) => sum + Array.from(c).length, 0) + (opts?.enter ? 1 : 0);
    opts?.onProgress?.(0, charTotal);
    if (charTotal === 0) return;

    let sent = 0;
    const chunkDelayMs = opts?.charDelayMs ?? 10;
    for (let i = 0; i < chunks.length; i++) {
      throwIfAborted(opts?.signal);
      pasteChunkIntoXterm(win, doc, xtermTextarea, xtermTerm, chunks[i]);
      sent += Array.from(chunks[i]).length;
      opts?.onProgress?.(sent, charTotal);
      if (i + 1 < chunks.length && chunkDelayMs > 0) {
        await sleepWithSignal(chunkDelayMs, opts?.signal);
      }
    }

    if (opts?.enter) {
      throwIfAborted(opts?.signal);
      sendConsoleSpecialKey(iframe, 'enter');
      sent += 1;
      opts?.onProgress?.(sent, charTotal);
    } else {
      restoreConsoleFocus(doc, win, xtermTextarea);
    }
  }
}
