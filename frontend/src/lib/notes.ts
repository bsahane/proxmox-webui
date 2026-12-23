import { useQuery } from '@tanstack/react-query';
import { proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { CourseNote, NoteKind } from '@/types/proxmox';

export const NOTE_KIND: Record<NoteKind, string> = { paper: 'Question paper', notes: 'Notes' };

/** Documents an instructor shared with this account; polled so a paper released mid-class shows up by itself. */
export function useNotes(): CourseNote[] {
  const username = useAuthStore((s) => s.username);
  const notes = useQuery({
    queryKey: ['notes', username],
    queryFn: () => proxmoxApi.notes(),
    enabled: username !== null,
    refetchInterval: 60_000,
  });
  return notes.data ?? [];
}

export const notesForPool = (notes: CourseNote[], pool: string | undefined) => (pool ? notes.filter((n) => n.pools.includes(pool)) : []);
