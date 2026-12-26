import type { CourseNote } from '@/types/proxmox';

export const OFFLINE_NOTES_STORAGE_KEY = 'skynet_offline_notes_v1';
export const OFFLINE_NOTES_CACHE_NAME = 'skynet-notes-v1';
export const OFFLINE_NOTES_MAX_BYTES = 2 * 1024 * 1024; // ~2 MB LRU cap in localStorage

export interface OfflineNoteRecord {
  id: number;
  title: string;
  body: string;
  savedAt: number;
  bytes: number;
}

interface StoredOfflineNotesPayload {
  version: 1;
  entries: OfflineNoteRecord[];
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface OfflineNotesOptions {
  storage?: StorageLike | null;
  maxBytes?: number;
  now?: () => number;
  cacheStorage?: CacheStorage | null;
}

export interface SyncOfflineNotesResult {
  savedIds: number[];
  failedIds: number[];
  totalBytes: number;
}

const encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return encoder.encode(value).byteLength;
}

function resolveStorage(explicit?: StorageLike | null): StorageLike | null {
  if (explicit !== undefined) return explicit;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function resolveCacheStorage(explicit?: CacheStorage | null): CacheStorage | null {
  if (explicit !== undefined) return explicit;
  try {
    return typeof caches !== 'undefined' ? caches : null;
  } catch {
    return null;
  }
}

function isValidRecord(item: unknown): item is OfflineNoteRecord {
  if (!item || typeof item !== 'object') return false;
  const r = item as Record<string, unknown>;
  return (
    typeof r.id === 'number' &&
    Number.isFinite(r.id) &&
    typeof r.title === 'string' &&
    typeof r.body === 'string' &&
    typeof r.savedAt === 'number' &&
    Number.isFinite(r.savedAt)
  );
}

function readEntries(storage: StorageLike | null): OfflineNoteRecord[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(OFFLINE_NOTES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<StoredOfflineNotesPayload>;
    if (!Array.isArray(parsed?.entries)) return [];
    return parsed.entries.filter(isValidRecord).map((entry) => ({
      id: entry.id,
      title: entry.title,
      body: entry.body,
      savedAt: entry.savedAt,
      bytes: typeof entry.bytes === 'number' && entry.bytes >= 0 ? entry.bytes : utf8ByteLength(entry.title + entry.body),
    }));
  } catch {
    return [];
  }
}

function serializePayload(entries: OfflineNoteRecord[]): string {
  const payload: StoredOfflineNotesPayload = { version: 1, entries };
  return JSON.stringify(payload);
}

function writeEntriesWithCap(
  storage: StorageLike | null,
  entries: OfflineNoteRecord[],
  maxBytes: number,
): OfflineNoteRecord[] {
  const kept = entries.slice();
  // Entries are ordered from least-recently-used (index 0) to most-recently-used (last index).
  while (kept.length > 0 && utf8ByteLength(serializePayload(kept)) > maxBytes) {
    if (kept.length === 1) {
      // A single entry larger than the total cap cannot fit without breaking the budget.
      kept.pop();
      break;
    }
    kept.shift();
  }

  if (!storage) return kept;

  const maxAttempts = kept.length + 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      storage.setItem(OFFLINE_NOTES_STORAGE_KEY, serializePayload(kept));
      return kept;
    } catch {
      // Browser storage quota may be tighter than 2 MB; evict oldest entry and retry until it fits.
      if (kept.length <= 1) return [];
      kept.shift();
    }
  }
  return [];
}

async function warmCacheResponse(
  cacheStorage: CacheStorage | null,
  path: string,
  jsonBody: unknown,
): Promise<void> {
  if (!cacheStorage || typeof Response === 'undefined') return;
  try {
    const cache = await cacheStorage.open(OFFLINE_NOTES_CACHE_NAME);
    const response = new Response(JSON.stringify(jsonBody), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
    await cache.put(path, response);
  } catch {
    // Cache Storage is unavailable in insecure origins or Node tests without a mock; localStorage still holds the note.
  }
}

/**
 * Save or update one note/paper body in the ~2 MB LRU localStorage cache and warm `skynet-notes-v1` in Cache Storage.
 */
export function saveNoteOffline(
  noteId: number,
  title: string,
  body: string,
  options?: OfflineNotesOptions,
): OfflineNoteRecord | null {
  const id = Number(noteId);
  if (!Number.isFinite(id) || id <= 0) return null;

  const storage = resolveStorage(options?.storage);
  const maxBytes = options?.maxBytes ?? OFFLINE_NOTES_MAX_BYTES;
  const timestamp = options?.now ? options.now() : Date.now();
  const cleanTitle = String(title ?? '').trim();
  const cleanBody = String(body ?? '');

  const record: OfflineNoteRecord = {
    id,
    title: cleanTitle,
    body: cleanBody,
    savedAt: timestamp,
    bytes: utf8ByteLength(cleanTitle + cleanBody),
  };

  if (utf8ByteLength(serializePayload([record])) > maxBytes) {
    return null;
  }

  const existing = readEntries(storage).filter((entry) => entry.id !== id);
  existing.push(record);

  const persisted = writeEntriesWithCap(storage, existing, maxBytes);
  const saved = persisted.find((entry) => entry.id === id) ?? null;

  if (saved) {
    void warmCacheResponse(resolveCacheStorage(options?.cacheStorage), `/api/labs/notes/${id}`, { body: cleanBody });
  }
  return saved;
}

/**
 * Read a saved note by id and promote it to most-recently-used in the LRU order.
 */
export function getOfflineNote(noteId: number, options?: OfflineNotesOptions): OfflineNoteRecord | null {
  const id = Number(noteId);
  if (!Number.isFinite(id) || id <= 0) return null;

  const storage = resolveStorage(options?.storage);
  const entries = readEntries(storage);
  const idx = entries.findIndex((entry) => entry.id === id);
  if (idx === -1) return null;

  const found = entries[idx];
  if (idx < entries.length - 1) {
    const reordered = entries.filter((entry) => entry.id !== id);
    reordered.push(found);
    if (storage) {
      try {
        storage.setItem(OFFLINE_NOTES_STORAGE_KEY, serializePayload(reordered));
      } catch {
        // Read still succeeds even if storage refuses writes.
      }
    }
  }
  return found;
}

/** Return the ids of all notes currently stored offline (from least-recently-used to most-recently-used). */
export function listOfflineNoteIds(options?: OfflineNotesOptions): number[] {
  const storage = resolveStorage(options?.storage);
  return readEntries(storage).map((entry) => entry.id);
}

/** Remove one note from offline storage, or clear all cached notes. */
export function clearOfflineNotes(options?: OfflineNotesOptions): void {
  const storage = resolveStorage(options?.storage);
  if (!storage) return;
  try {
    if (storage.removeItem) storage.removeItem(OFFLINE_NOTES_STORAGE_KEY);
    else storage.setItem(OFFLINE_NOTES_STORAGE_KEY, serializePayload([]));
  } catch {
    /* ignore storage cleanup failures */
  }
}

export type SyncableNoteMeta = Pick<CourseNote, 'id' | 'title'> & Partial<CourseNote>;

/**
 * Download and store a student's visible course notes & question papers for offline reading,
 * populating both the ~2 MB LRU `localStorage` store and the `skynet-notes-v1` Cache API store.
 */
export async function syncNotesForOffline(
  notes: ReadonlyArray<SyncableNoteMeta>,
  fetchBody: (noteId: number) => Promise<string>,
  options?: OfflineNotesOptions,
): Promise<SyncOfflineNotesResult> {
  const cacheStorage = resolveCacheStorage(options?.cacheStorage);
  const savedIds: number[] = [];
  const failedIds: number[] = [];

  for (const note of notes) {
    try {
      const body = await fetchBody(note.id);
      const saved = saveNoteOffline(note.id, note.title, body, options);
      if (saved) {
        await warmCacheResponse(cacheStorage, `/api/labs/notes/${note.id}`, { body });
        savedIds.push(note.id);
      } else {
        failedIds.push(note.id);
      }
    } catch {
      failedIds.push(note.id);
    }
  }

  if (notes.length > 0 && savedIds.length > 0) {
    await warmCacheResponse(cacheStorage, '/api/labs/notes', notes);
  }

  const storage = resolveStorage(options?.storage);
  const raw = storage?.getItem(OFFLINE_NOTES_STORAGE_KEY) ?? '';
  return {
    savedIds,
    failedIds,
    totalBytes: raw ? utf8ByteLength(raw) : 0,
  };
}
