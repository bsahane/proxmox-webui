import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { BookOpen, Check, Download, FileQuestion, Flag, HelpCircle, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { TaskSlot, countMarks, markTask, type ExamSession, type Mark } from '@/lib/exam';
import { applyAttemptParams, type ExamTask } from '@/lib/exam-tasks';
import { NOTE_KIND, useNoteBody } from '@/lib/notes';
import { listOfflineNoteIds, syncNotesForOffline } from '@/lib/offline-notes';
import { pushToast, useWhileOpen } from '@/lib/ui-store';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { CourseNote, NoteKind } from '@/types/proxmox';

export const MarkdownBody = lazy(() => import('@/components/markdown'));

export function NoteIcon({ kind, className }: { kind: NoteKind; className?: string }) {
  const Icon = kind === 'paper' ? FileQuestion : BookOpen;
  return <Icon className={cn('h-4 w-4 shrink-0', className)} aria-hidden />;
}

/** A lab's documents, listed beside the course they belong to; opens the reader. */
export function NoteLinks({ notes, className }: { notes: CourseNote[]; className?: string }) {
  const [openId, setOpenId] = useState<number | null>(null);
  const shownId = useWhileOpen(openId !== null, openId);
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
            className="fixed inset-y-0 right-0 z-50 w-[min(46rem,100vw)] border-l border-line bg-surface text-ink shadow-pop animate-slide-in focus:outline-none"
          >
            <Dialog.Title className="sr-only">Notes and question papers</Dialog.Title>
            {shownId !== null && <NotesPanel notes={notes} initialId={shownId} onClose={() => setOpenId(null)} />}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

/** The exam's question paper, with the marks the student has put on its tasks. */
export interface Tracker {
  noteId: number;
  tasks: ExamTask[];
  marks: ExamSession['marks'];
  attemptId?: number;
  params?: Record<string, string> | null;
}

/** Reader: pick a document, scroll it. Fills its container, so the host decides whether it's docked, a sheet or full screen. */
export function NotesPanel({
  notes,
  initialId,
  tone = 'day',
  tracker,
  onClose,
}: {
  notes: CourseNote[];
  initialId?: number;
  tone?: 'day' | 'night';
  tracker?: Tracker;
  onClose: () => void;
}) {
  const night = tone === 'night';
  const [picked, setPicked] = useState(initialId);
  const [savedOfflineIds, setSavedOfflineIds] = useState<Set<number>>(() => new Set(listOfflineNoteIds()));
  const [syncingOffline, setSyncingOffline] = useState(false);
  const note = notes.find((n) => n.id === picked) ?? notes[0];
  const isTrackedPaper = Boolean(tracker && note && tracker.noteId === note.id);
  const body = useNoteBody(note, isTrackedPaper ? tracker?.attemptId : undefined);
  useEffect(() => {
    if (body.data !== undefined) {
      setSavedOfflineIds(new Set(listOfflineNoteIds()));
    }
  }, [body.data, note?.id]);
  const allSavedOffline = notes.length > 0 && notes.every((n) => savedOfflineIds.has(n.id));
  const handleSyncOffline = async () => {
    if (syncingOffline || notes.length === 0) return;
    setSyncingOffline(true);
    try {
      const res = await syncNotesForOffline(notes, (id) => proxmoxApi.noteBody(id));
      setSavedOfflineIds(new Set(listOfflineNoteIds()));
      if (res.failedIds.length === 0) {
        pushToast({
          title: `Saved ${res.savedIds.length} ${res.savedIds.length === 1 ? 'note' : 'notes'} for offline reading`,
          tone: 'ok',
        });
      } else {
        pushToast({
          title: `Saved ${res.savedIds.length} offline (${res.failedIds.length} could not download)`,
        });
      }
    } finally {
      setSyncingOffline(false);
    }
  };
  const renderedBody =
    body.data !== undefined
      ? isTrackedPaper
        ? applyAttemptParams(body.data, tracker?.params)
        : body.data
      : undefined;
  const scroller = useRef<HTMLDivElement>(null);
  const tracked = tracker && tracker.tasks.length > 0 && tracker.noteId === note?.id ? tracker : null;
  const slot = useCallback(
    (line: number) => {
      const i = tracked ? tracked.tasks.findIndex((t) => t.line === line) : -1;
      return i < 0 ? null : <TaskMarks index={i} title={tracked!.tasks[i].title} mark={tracked!.marks?.[i] ?? null} />;
    },
    [tracked],
  );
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
        {!tracker && (
          <>
            <Button
              size="sm"
              variant={night ? 'night-ghost' : 'ghost'}
              disabled={syncingOffline}
              onClick={handleSyncOffline}
              title={allSavedOffline ? 'Saved offline — tap to refresh offline copies' : 'Save all course notes for offline reading'}
            >
              {syncingOffline ? (
                <Loader2 className="animate-spin" aria-hidden />
              ) : allSavedOffline ? (
                <Check className="text-ok" aria-hidden />
              ) : (
                <Download aria-hidden />
              )}
              <span>{allSavedOffline ? 'Saved offline' : 'Save all offline'}</span>
            </Button>
            <Button size="sm" variant={night ? 'night-ghost' : 'ghost'} asChild>
              <Link to={`/course?tab=doubts&note=${note.id}`} onClick={onClose}>
                <HelpCircle aria-hidden />
                <span className="max-sm:sr-only">Ask doubt</span>
              </Link>
            </Button>
          </>
        )}
        <Button size="icon" variant={night ? 'night-ghost' : 'ghost'} onClick={onClose} aria-label="Close notes" title="Close notes">
          <X />
        </Button>
      </div>
      {tracked && (
        <TaskStrip
          tracker={tracked}
          onGo={(line) => scroller.current?.querySelector(`[data-line="${line}"]`)?.scrollIntoView({ block: 'start', behavior: 'instant' })}
        />
      )}
      {/* Keyed by document: switching starts at the top. Focusable so the keyboard can scroll it. */}
      <div key={note.id} ref={scroller} tabIndex={0} role="region" aria-label={note.title} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-10 pt-4 focus-visible:-outline-offset-2 sm:px-5">
        {renderedBody !== undefined ? (
          <Suspense fallback={loading}>
            <TaskSlot.Provider value={tracked ? slot : null}>
              <MarkdownBody text={renderedBody} />
            </TaskSlot.Provider>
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

/** Every task as a numbered chip: progress at a glance, and a way to jump to one. */
function TaskStrip({ tracker, onGo }: { tracker: Tracker; onGo: (line: number) => void }) {
  const { tasks, marks } = tracker;
  const { done, review } = countMarks(marks, tasks.length);
  return (
    <div className="shrink-0 border-b border-night-line bg-night-2 px-4 py-2.5 sm:px-5">
      <p className="text-sm text-night-ink-2" role="status">
        <span className="font-medium text-night-ink">
          {done} of {tasks.length} tasks done
        </span>
        {review > 0 && ` · ${review} to review`}
      </p>
      <ol className="mt-2 flex max-h-24 flex-wrap gap-1 overflow-y-auto" aria-label="Tasks">
        {tasks.map((t, i) => {
          const mark = marks?.[i];
          const number = /\d{1,3}/.exec(t.title.slice(0, 14))?.[0] ?? i + 1;
          return (
            <li key={t.line}>
              <button
                type="button"
                onClick={() => onGo(t.line)}
                title={t.title}
                aria-label={`Go to ${t.title}${mark === 'done' ? ', done' : mark === 'review' ? ', to review' : ''}`}
                className={cn(
                  'data inline-flex h-7 min-w-8 items-center justify-center gap-1 rounded-control border px-1.5 text-xs font-medium transition-colors hover:bg-night-3',
                  mark === 'done'
                    ? 'border-ok/50 text-ok'
                    : mark === 'review'
                      ? 'border-warn/60 text-warn'
                      : 'border-night-line text-night-ink-2 hover:text-night-ink',
                )}
              >
                {number}
                {mark === 'done' && <Check className="h-3 w-3" aria-hidden />}
                {mark === 'review' && <Flag className="h-3 w-3" aria-hidden />}
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const MARKS: { mark: Mark; label: string; Icon: typeof Check; on: string }[] = [
  { mark: 'done', label: 'Done', Icon: Check, on: 'border-ok/50 bg-night-3 text-ok' },
  { mark: 'review', label: 'Review', Icon: Flag, on: 'border-warn/60 bg-night-3 text-warn' },
];

function TaskMarks({ index, title, mark }: { index: number; title: string; mark: Mark | null }) {
  return (
    <span className="flex shrink-0 gap-1" role="group" aria-label={`Mark ${title}`}>
      {MARKS.map(({ mark: value, label, Icon, on }) => (
        <button
          key={value}
          type="button"
          aria-pressed={mark === value}
          title={value === 'done' ? 'Mark this task done' : 'Come back to this task later'}
          onClick={() => markTask(index, mark === value ? null : value)}
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-control border px-2 text-xs font-medium transition-colors [@media(pointer:coarse)]:h-9',
            mark === value ? on : 'border-night-line text-night-ink-2 hover:bg-night-3 hover:text-night-ink',
          )}
        >
          <Icon className="h-3.5 w-3.5" aria-hidden /> {label}
        </button>
      ))}
    </span>
  );
}

/** Beside the console on wide screens; over it (console stays connected underneath) on narrow ones. */
export function DockedNotes({ notes, open, tracker, onClose }: { notes: CourseNote[]; open: boolean; tracker?: Tracker; onClose: () => void }) {
  if (!notes.length) return null;
  return (
    <aside
      id="notes-dock"
      hidden={!open}
      aria-label="Notes and question papers"
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
      className={cn('absolute inset-0 z-30 bg-night lg:static lg:w-[clamp(22rem,34%,36rem)] lg:shrink-0 lg:border-l lg:border-night-line', !open && 'hidden')}
    >
      <NotesPanel notes={notes} initialId={tracker?.noteId} tone="night" tracker={tracker} onClose={onClose} />
    </aside>
  );
}

/** `progress` is the tasks done so far, like "3/10". */
export function NotesToggle({ open, progress, onToggle, className }: { open: boolean; progress?: string; onToggle: () => void; className?: string }) {
  return (
    <Button
      size="sm"
      variant={open ? 'night-active' : 'night'}
      className={cn('shrink-0', progress ? 'max-sm:px-2' : 'max-sm:w-9 max-sm:px-0', className)}
      aria-expanded={open}
      aria-controls="notes-dock"
      title={open ? 'Hide notes' : 'Show notes and question papers'}
      onClick={onToggle}
    >
      <BookOpen />
      <span className="max-sm:sr-only">{progress ? 'Paper' : 'Notes'}</span>
      {progress && (
        <span className="data text-night-ink-2">
          {progress}
          <span className="sr-only"> tasks done</span>
        </span>
      )}
    </Button>
  );
}
