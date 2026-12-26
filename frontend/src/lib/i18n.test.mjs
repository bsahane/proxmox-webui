import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PUBLIC_DICTIONARY,
  PUBLIC_LOCALES,
  PUBLIC_LOCALE_LABELS,
  PUBLIC_LOCALE_NAMES,
  PUBLIC_LOCALE_STORAGE_KEY,
  normalizePublicLocale,
  readPublicLocale,
  tPublic,
  writePublicLocale,
} from './i18n.ts';
import {
  OFFLINE_NOTES_CACHE_NAME,
  OFFLINE_NOTES_STORAGE_KEY,
  clearOfflineNotes,
  getOfflineNote,
  listOfflineNoteIds,
  saveNoteOffline,
  syncNotesForOffline,
  utf8ByteLength,
} from './offline-notes.ts';

const DEVANAGARI_RE = /[\u0900-\u097F]/;
const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;

// Keys whose natural Indian usage is an internationally recognized brand/tech name in Latin script.
const BRAND_ONLY_KEYS = new Set(['whatsappUs']);

function extractPlaceholders(template) {
  return Array.from(template.matchAll(PLACEHOLDER_RE), (m) => m[1]).sort();
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeMemoryCacheStorage() {
  const buckets = new Map();
  return {
    buckets,
    async open(name) {
      if (!buckets.has(name)) buckets.set(name, new Map());
      const bucket = buckets.get(name);
      return {
        async put(req, res) {
          const key = typeof req === 'string' ? req : req.url;
          bucket.set(key, res);
        },
        async match(req) {
          const key = typeof req === 'string' ? req : req.url;
          return bucket.get(key);
        },
      };
    },
  };
}

test('PUBLIC_LOCALES defines en, hi, and mr with native labels and full names', () => {
  assert.deepEqual(PUBLIC_LOCALES, ['en', 'hi', 'mr']);
  assert.deepEqual(PUBLIC_LOCALE_LABELS, { en: 'EN', hi: 'हिंदी', mr: 'मराठी' });
  assert.ok(PUBLIC_LOCALE_NAMES.en.includes('English'));
  assert.ok(DEVANAGARI_RE.test(PUBLIC_LOCALE_NAMES.hi));
  assert.ok(DEVANAGARI_RE.test(PUBLIC_LOCALE_NAMES.mr));
});

test('every English public i18n key exists, is non-empty, uses Devanagari in hi/mr, and preserves placeholders', () => {
  const enKeys = Object.keys(PUBLIC_DICTIONARY.en);
  assert.ok(enKeys.length >= 45, `expected rich public dictionary, got ${enKeys.length} keys`);

  for (const locale of ['hi', 'mr']) {
    const table = PUBLIC_DICTIONARY[locale];
    assert.deepEqual(Object.keys(table).sort(), enKeys.slice().sort(), `key mismatch in ${locale}`);

    for (const key of enKeys) {
      const enVal = PUBLIC_DICTIONARY.en[key];
      const trVal = table[key];
      assert.equal(typeof trVal, 'string', `${locale}.${key} must be a string`);
      assert.ok(trVal.trim().length > 0, `${locale}.${key} must be non-empty`);

      if (!BRAND_ONLY_KEYS.has(key)) {
        assert.ok(
          DEVANAGARI_RE.test(trVal),
          `${locale}.${key} ("${trVal}") should contain Devanagari script`,
        );
      }

      assert.deepEqual(
        extractPlaceholders(trVal),
        extractPlaceholders(enVal),
        `${locale}.${key} placeholders must match en.${key}`,
      );
    }
  }
});

test('tPublic interpolates {n} and {name} placeholders cleanly, handles 0, and falls back to en', () => {
  assert.equal(tPublic('en', 'seatsLeft', { n: 4 }), '4 seats left');
  assert.equal(tPublic('hi', 'seatsLeft', { n: 4 }), '4 सीटें उपलब्ध');
  assert.equal(tPublic('mr', 'seatsLeft', { n: 0 }), '0 जागा शिल्लक');

  assert.equal(tPublic('hi', 'thankYouTitle', { name: 'राहुल' }), 'धन्यवाद, राहुल');
  assert.equal(tPublic('mr', 'confirmDemoBooking', { name: 'स्नेहा' }), 'स्नेहा, तुमची जागा राखीव झाली आहे');
  assert.equal(tPublic('mr', 'upToInstalments', { n: 3 }), '3 सोप्या हप्त्यांमध्ये');

  // Unknown locale gracefully falls back to English; missing var leaves token intact.
  assert.equal(tPublic('fr', 'exploreCourses'), 'Explore courses');
  assert.equal(tPublic(null, 'thankYouTitle', {}), 'Thank you, {name}');
  assert.equal(normalizePublicLocale('mr-IN'), 'mr');
  assert.equal(normalizePublicLocale('HI'), 'hi');
  assert.equal(normalizePublicLocale('unknown'), 'en');
});

test('readPublicLocale and writePublicLocale persist under skynet_lang', () => {
  const storage = makeMemoryStorage();
  assert.equal(readPublicLocale(storage), 'en');

  writePublicLocale('mr', storage);
  assert.equal(storage.getItem(PUBLIC_LOCALE_STORAGE_KEY), 'mr');
  assert.equal(readPublicLocale(storage), 'mr');

  writePublicLocale('hi', storage);
  assert.equal(readPublicLocale(storage), 'hi');
});

test('offline-notes stores, promotes on read, and evicts least-recently-used entries within maxBytes', () => {
  const storage = makeMemoryStorage();
  let clock = 1_700_000_000_000;
  const now = () => {
    clock += 1000;
    return clock;
  };

  // Budget roomy enough for ~2 medium notes, forcing LRU eviction when a 3rd arrives.
  const bodyA = '# LVM Storage\n' + 'pvcreate vgcreate lvcreate '.repeat(8);
  const bodyB = '# SELinux Booleans\n' + 'semanage fcontext restorecon '.repeat(8);
  const bodyC = '# Chrony & Network\n' + 'nmcli con mod chronyc sources '.repeat(8);
  const maxBytes = 680;
  const opts = { storage, maxBytes, now, cacheStorage: null };

  assert.ok(saveNoteOffline(101, 'LVM Notes', bodyA, opts));
  assert.ok(saveNoteOffline(102, 'SELinux Notes', bodyB, opts));
  assert.deepEqual(listOfflineNoteIds(opts), [101, 102]);

  // Touching note 101 makes 101 most-recently-used and 102 least-recently-used.
  const read101 = getOfflineNote(101, opts);
  assert.equal(read101?.title, 'LVM Notes');
  assert.equal(read101?.body, bodyA);
  assert.deepEqual(listOfflineNoteIds(opts), [102, 101]);

  // Saving note 103 must evict 102 (least-recently-used) while keeping 101 and staying <= maxBytes.
  assert.ok(saveNoteOffline(103, 'Networking Notes', bodyC, opts));
  assert.equal(getOfflineNote(102, opts), null);
  assert.equal(getOfflineNote(101, opts)?.body, bodyA);
  assert.equal(getOfflineNote(103, opts)?.body, bodyC);

  const rawJson = storage.getItem(OFFLINE_NOTES_STORAGE_KEY);
  assert.ok(rawJson);
  assert.ok(
    utf8ByteLength(rawJson) <= maxBytes,
    `serialized store (${utf8ByteLength(rawJson)} B) must not exceed maxBytes (${maxBytes} B)`,
  );

  // An oversized single note larger than maxBytes is rejected cleanly without evicting existing notes.
  const huge = 'x'.repeat(maxBytes * 2);
  assert.equal(saveNoteOffline(999, 'Too Big', huge, opts), null);
  assert.deepEqual(listOfflineNoteIds(opts), [101, 103]);
  assert.ok(utf8ByteLength(storage.getItem(OFFLINE_NOTES_STORAGE_KEY)) <= maxBytes);

  clearOfflineNotes(opts);
  assert.deepEqual(listOfflineNoteIds(opts), []);
});

test('syncNotesForOffline populates both localStorage and skynet-notes-v1 Cache Storage', async () => {
  const storage = makeMemoryStorage();
  const cacheStorage = makeMemoryCacheStorage();
  const notes = [
    { id: 11, kind: 'notes', title: 'Boot & Root Reset', updated_at: '2026-12-26T00:00:00Z', course: 'RHCSA', pools: [] },
    { id: 12, kind: 'paper', title: 'EX200 Mock Paper 1', updated_at: '2026-12-26T00:00:00Z', course: 'RHCSA', pools: [] },
    { id: 13, kind: 'notes', title: 'Unreachable Note', updated_at: '2026-12-26T00:00:00Z', course: 'RHCSA', pools: [] },
  ];

  const result = await syncNotesForOffline(
    notes,
    async (id) => {
      if (id === 13) throw new Error('network dropped');
      return `Markdown content for #${id}`;
    },
    { storage, cacheStorage },
  );

  assert.deepEqual(result.savedIds, [11, 12]);
  assert.deepEqual(result.failedIds, [13]);
  assert.ok(result.totalBytes > 0);
  assert.equal(getOfflineNote(11, { storage })?.body, 'Markdown content for #11');
  assert.equal(getOfflineNote(12, { storage })?.body, 'Markdown content for #12');

  const cacheBucket = cacheStorage.buckets.get(OFFLINE_NOTES_CACHE_NAME);
  assert.ok(cacheBucket, 'expected skynet-notes-v1 cache to be warmed');
  const cachedNote11 = await cacheBucket.get('/api/labs/notes/11').json();
  assert.deepEqual(cachedNote11, { body: 'Markdown content for #11' });
  const cachedList = await cacheBucket.get('/api/labs/notes').json();
  assert.equal(cachedList.length, 3);
});

test('sw.js caches /api/labs/notes* network-first with offline fallback and never intercepts sensitive or non-GET routes', async () => {
  const fs = await import('node:fs/promises');
  const vm = await import('node:vm');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');

  const here = path.dirname(fileURLToPath(import.meta.url));
  const swSource = await fs.readFile(path.resolve(here, '../../public/sw.js'), 'utf8');

  const listeners = new Map();
  const cacheStorage = makeMemoryCacheStorage();
  let online = true;

  const sandbox = {
    URL,
    Set,
    Promise,
    Response,
    caches: cacheStorage,
    fetch: async (req) => {
      if (!online) throw new Error('offline');
      const url = typeof req === 'string' ? req : req.url;
      return new Response(JSON.stringify({ body: `live:${url}` }), { status: 200 });
    },
    self: {
      location: { origin: 'https://lab.skynetlinux.in' },
      skipWaiting: () => Promise.resolve(),
      clients: { claim: () => Promise.resolve() },
      addEventListener: (type, fn) => listeners.set(type, fn),
    },
  };

  vm.runInNewContext(swSource, sandbox);
  const onFetch = listeners.get('fetch');
  assert.equal(typeof onFetch, 'function');

  function dispatchFetch(url, method = 'GET', headers = {}) {
    let handled = null;
    const req = {
      url,
      method,
      headers: { get: (h) => headers[h.toLowerCase()] ?? null },
    };
    onFetch({
      request: req,
      respondWith: (promise) => {
        handled = promise;
      },
    });
    return handled;
  }

  // Never intercept auth, console, admin, Proxmox /api2, or non-GET requests.
  for (const blocked of [
    ['https://lab.skynetlinux.in/api/auth/session', 'GET'],
    ['https://lab.skynetlinux.in/api/console/vnc', 'GET'],
    ['https://lab.skynetlinux.in/api/admin/students', 'GET'],
    ['https://lab.skynetlinux.in/api2/json/nodes', 'GET'],
    ['https://lab.skynetlinux.in/api/labs/notes/7', 'POST'],
  ]) {
    assert.equal(dispatchFetch(blocked[0], blocked[1]), null, `${blocked[1]} ${blocked[0]} must not be cached`);
  }

  // Online request populates skynet-notes-v1; offline request serves the cached copy.
  const noteUrl = 'https://lab.skynetlinux.in/api/labs/notes/7';
  const liveRes = await dispatchFetch(noteUrl, 'GET');
  assert.ok(liveRes);
  assert.deepEqual(await liveRes.json(), { body: `live:${noteUrl}` });

  online = false;
  const offlineRes = await dispatchFetch(noteUrl, 'GET');
  assert.ok(offlineRes);
  assert.deepEqual(await offlineRes.json(), { body: `live:${noteUrl}` });
});

