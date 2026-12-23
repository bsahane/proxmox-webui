import { Suspense, lazy, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import * as Dialog from '@radix-ui/react-dialog';
import { BookOpen, FileQuestion, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { NOTE_KIND } from '@/lib/notes';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { CourseNote, NoteKind } from '@/types/proxmox';

export const MarkdownBody = lazy(() => import('@/components/markdown'));

export function NoteIcon({ kind, className }: { kind: NoteKind; className?: string }) {
  const Icon = kind === 'paper' ? FileQuestion : BookOpen;
  return <Icon className={cn('h-4 w-4 shrink-0', className)} aria-hidden />;
}

/** A lab's documents, listed beside the course they belong to; opens the reader. */
export function NoteLinks({ notes, className }: { notes: CourseNote[]; className?: string }) {
  const [openId, setOpenId] = useState<number | null>(null);
  if (!notes.length) return null;
  return (
    <>
      <ul className={cn('flex flex-wrap gap-2', className)} aria-label="Notes and question papers">
        {notes.map((n) => (
          <li key={n.id} className="min-w-0 max-w-full">
            <Button size="sm" className="max-w-full font-normal" onClick={() => setOpenId(n.id)}>
              <NoteIcon kind={n.kind} className="text-ink-2" />
              <span className="sr-only">{NOTE_KIND[n.kind]}:</span>
              <span className="truncate">{n.title}</span>
            </Button>
          </li>
        ))}
      </ul>
      <Dialog.Root open={openId !== null} onOpenChange={(o) => !o && setOpenId(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim animate-fade" />
          <Dialog.Content
            aria-describedby={undefined}
            className="fixed inset-y-0 right-0 z-50 w-[min(46rem,100vw)] border-l border-line bg-surface text-ink shadow-pop animate-fade focus:outline-none"
          >
            <Dialog.Title className="sr-only">Notes and question papers</Dialog.Title>
            {openId !== null && <NotesPanel notes={notes} initialId={openId} onClose={() => setOpenId(null)} />}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

/** Reader: pick a document, scroll it. Fills its container, so the host decides whether it's docked, a sheet or full screen. */
export function NotesPanel({
  notes,
  initialId,
  tone = 'day',
  onClose,
}: {
  notes: CourseNote[];
  initialId?: number;
  tone?: 'day' | 'night';
  onClose: () => void;
}) {
  const night = tone === 'night';
  const [picked, setPicked] = useState(initialId);
  const note = notes.find((n) => n.id === picked) ?? notes[0];
  const username = useAuthStore((s) => s.username);
  const body = useQuery({
    // updated_at in the key: an edited document replaces the cached text on the next poll.
    queryKey: ['note-body', username, note?.id, note?.updated_at],
    queryFn: () => proxmoxApi.noteBody(note!.id),
    enabled: Boolean(note),
    staleTime: Infinity,
  });
  if (!note) return null;
  const dim = night ? 'text-night-ink-2' : 'text-ink-2';
  const loading = (
    <p className={cn('flex items-center gap-2 text-sm', dim)}>
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Opening…
    </p>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={cn('flex shrink-0 items-center gap-2 border-b py-2 pl-4 pr-2', night ? 'border-night-line bg-night-2' : 'border-line')}>
        <NoteIcon kind={note.kind} className={dim} />
        {notes.length > 1 ? (
          <select
            aria-label="Document"
            className={cn(
              'h-8 min-w-0 flex-1 truncate rounded-md border px-2 text-sm font-medium',
              night ? 'border-night-line bg-night text-night-ink' : 'border-field-line bg-surface text-ink',
            )}
            value={note.id}
            onChange={(e) => setPicked(Number(e.target.value))}
          >
            {notes.map((n) => (
              <option key={n.id} value={n.id}>
                {NOTE_KIND[n.kind]}: {n.title}
              </option>
            ))}
          </select>
        ) : (
          <p className="min-w-0 flex-1 truncate text-sm font-medium" title={note.title}>
            {note.title}
          </p>
        )}
        <Button size="icon" variant={night ? 'night-ghost' : 'ghost'} onClick={onClose} aria-label="Close notes" title="Close notes">
          <X />
        </Button>
      </div>
      {/* Keyed by document: switching starts at the top. Focusable so the keyboard can scroll it. */}
      <div key={note.id} tabIndex={0} role="region" aria-label={note.title} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-10 pt-4 focus-visible:-outline-offset-2 sm:px-5">
        {body.data !== undefined ? (
          <Suspense fallback={loading}>
            <MarkdownBody text={body.data} />
          </Suspense>
        ) : body.isError ? (
          <div role="alert" className="space-y-3 text-sm">
            <p>{explain(body.error)}</p>
            <Button size="sm" variant={night ? 'night' : 'secondary'} onClick={() => body.refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          loading
        )}
      </div>
    </div>
  );
}

/** Beside the console on wide screens; over it (console stays connected underneath) on narrow ones. */
export function DockedNotes({ notes, open, onClose }: { notes: CourseNote[]; open: boolean; onClose: () => void }) {
  if (!notes.length) return null;
  return (
    <aside
      id="notes-dock"
      hidden={!open}
      aria-label="Notes and question papers"
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
      className={cn('absolute inset-0 z-30 bg-night lg:static lg:w-[clamp(22rem,34%,36rem)] lg:shrink-0 lg:border-l lg:border-night-line', !open && 'hidden')}
    >
      <NotesPanel notes={notes} tone="night" onClose={onClose} />
    </aside>
  );
}

export function NotesToggle({ open, onToggle, className }: { open: boolean; onToggle: () => void; className?: string }) {
  return (
    <Button
      size="sm"
      variant={open ? 'night-active' : 'night'}
      className={cn('shrink-0 max-sm:w-9 max-sm:px-0', className)}
      aria-expanded={open}
      aria-controls="notes-dock"
      title={open ? 'Hide notes' : 'Show notes and question papers'}
      onClick={onToggle}
    >
      <BookOpen />
      <span className="max-sm:sr-only">Notes</span>
    </Button>
  );
}
