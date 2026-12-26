import { useQuery } from '@tanstack/react-query';
import {
  OFFLINE_NOTES_CACHE_NAME,
  getOfflineNote,
  saveNoteOffline,
} from '@/lib/offline-notes';
import { proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { CourseNote, NoteKind } from '@/types/proxmox';

export const NOTE_KIND: Record<NoteKind, string> = { paper: 'Question paper', notes: 'Notes' };

/** Documents an instructor shared with this account; polled so a paper released mid-class shows up by itself. */
export function useNotes(): CourseNote[] {
  const username = useAuthStore((s) => s.username);
  const canUseLab = useAuthStore((s) => s.isStudent || s.hasPveAdmin);
  const notes = useQuery({
    queryKey: ['notes', username],
    queryFn: async () => {
      try {
        return await proxmoxApi.notes();
      } catch (err) {
        if (typeof caches !== 'undefined') {
          const cache = await caches.open(OFFLINE_NOTES_CACHE_NAME).catch(() => null);
          const hit = await cache?.match('/api/labs/notes').catch(() => undefined);
          if (hit) return (await hit.json()) as CourseNote[];
        }
        throw err;
      }
    },
    enabled: username !== null && canUseLab,
    refetchInterval: 60_000,
  });
  return notes.data ?? [];
}

/** One document's text. updated_at is in the key, so an edited document replaces the cached text on the next poll. */
export function useNoteBody(note: CourseNote | undefined, attemptId?: number) {
  const username = useAuthStore((s) => s.username);
  return useQuery({
    queryKey: ['note-body', username, note?.id, note?.updated_at, attemptId ?? null],
    queryFn: async () => {
      const target = note!;
      try {
        const body = await proxmoxApi.noteBody(target.id, attemptId);
        saveNoteOffline(target.id, target.title, body);
        return body;
      } catch (err) {
        const cached = getOfflineNote(target.id);
        if (cached) return cached.body;
        throw err;
      }
    },
    enabled: Boolean(note),
    staleTime: Infinity,
    retry: (count) => (typeof navigator === 'undefined' || navigator.onLine) && count < 1,
  });
}

export const notesForPool = (notes: CourseNote[], pool: string | undefined) => (pool ? notes.filter((n) => n.pools.includes(pool)) : []);

const MAX_BYTES = 512 * 1024; // same limit as the backend

/** Read an uploaded file into a draft: the title comes from its first heading, else the file name. */
export async function readMarkdownFile(f: File): Promise<{ title: string; body: string; kind: NoteKind }> {
  if (f.size > MAX_BYTES) throw new Error(`${f.name} is over ${MAX_BYTES / 1024} KB. Split it into smaller documents.`);
  const body = (await f.text()).replace(/^\uFEFF/, '');
  if (body.includes('\0')) throw new Error(`${f.name} isn’t a text file. Upload Markdown (.md).`);
  if (!body.trim()) throw new Error(`${f.name} is empty.`);
  const heading = /^#\s+(.+?)\s*#*\s*$/m.exec(body)?.[1].replace(/[*_`]/g, '');
  const title = (heading ?? f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ')).trim().slice(0, 120);
  return { title, body, kind: /paper|exam|question|mock/i.test(`${f.name} ${title}`) ? 'paper' : 'notes' };
}
