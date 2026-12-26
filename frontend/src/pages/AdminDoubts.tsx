import { Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FileText, FlaskConical, Loader2, RotateCcw, Search, Send, Sparkles } from 'lucide-react';
import { DoubtAttachmentPicker, DoubtMessageAttachment } from '@/components/doubt-attachment';
import { MarkdownBody } from '@/components/notes';
import { Button } from '@/components/ui/button';
import { Alert, Loading } from '@/components/ui/feedback';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { DOUBT_LABEL, handleDoubtPaste } from '@/lib/academy';
import { pushToast } from '@/lib/ui-store';
import { formatDay, plural } from '@/lib/updates';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { DoubtItem, DoubtStatus } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
type Filter = 'open' | 'answered' | 'resolved' | 'all';

/** Student lab and note doubts, with AI-drafted step-by-step replies under the instructor's review. */
export default function AdminDoubts() {
  const doubts = useQuery({ queryKey: ['admin-doubts'], queryFn: () => proxmoxApi.adminDoubts(), refetchInterval: 30_000 });
  const threadAnchor = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<Filter>('open');
  const [find, setFind] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const all = useMemo(() => doubts.data ?? [], [doubts.data]);
  const openCount = all.filter((d) => d.status === 'open').length;

  const shown = useMemo(() => {
    const q = find.trim().toLowerCase();
    return all
      .filter((d) => (filter === 'all' ? true : d.status === filter))
      .filter(
        (d) =>
          !q ||
          [d.subject, d.student ?? '', d.userid ?? '', d.cohort ?? '', d.pool, d.note_title ?? '', d.last_body ?? ''].some((v) =>
            v.toLowerCase().includes(q),
          ),
      );
  }, [all, filter, find]);

  useEffect(() => {
    if (shown.length && (selectedId === null || !shown.some((d) => d.id === selectedId))) {
      setSelectedId(shown[0].id);
    } else if (!shown.length) {
      setSelectedId(null);
    }
  }, [shown, selectedId]);

  if (doubts.isLoadingError) return <Alert>{explain(doubts.error)}</Alert>;
  if (!doubts.data) return <Loading>Loading student doubts…</Loading>;

  return (
    <div className="mt-6 space-y-5">
      <p className="max-w-prose text-ink-2">
        Technical questions students ask from their course and lab pages, linked to the lab or document they were working on.
        {openCount > 0 && <strong className="font-medium text-ink"> {plural(openCount, 'doubt')} waiting for an answer.</strong>}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          size="sm"
          ariaLabel="Filter doubts"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'open', label: `Needs reply${openCount ? ` (${openCount})` : ''}` },
            { value: 'answered', label: 'Answered' },
            { value: 'resolved', label: 'Resolved' },
            { value: 'all', label: 'All' },
          ]}
        />
        <search>
          <label className="relative block">
            <span className="sr-only">Search doubts</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
            <input
              type="search"
              className="field w-64 pl-8"
              placeholder="Topic, student, lab, note…"
              value={find}
              onChange={(e) => setFind(e.target.value)}
            />
          </label>
        </search>
      </div>

      {shown.length === 0 ? (
        <p className={cn(panel, 'px-5 py-12 text-center text-ink-2')}>
          {all.length === 0 ? 'No student doubts yet. Students can ask from their Course page.' : 'No doubts match this filter.'}
        </p>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[20rem_minmax(0,1fr)] lg:items-start">
          <ul className={cn(panel, 'max-h-[72vh] divide-y divide-line overflow-y-auto')} aria-label="Doubts">
            {shown.map((d) => (
              <DoubtListItem
                key={d.id}
                d={d}
                active={d.id === selectedId}
                onSelect={() => {
                  setSelectedId(d.id);
                  if (window.innerWidth < 1024) {
                    requestAnimationFrame(() => {
                      threadAnchor.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    });
                  }
                }}
              />
            ))}
          </ul>
          <div ref={threadAnchor} className="min-w-0 scroll-mt-16">
            {selectedId !== null && <DoubtDetail key={selectedId} id={selectedId} />}
          </div>
        </div>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: DoubtStatus }) {
  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center rounded-control border px-2 text-xs font-medium',
        status === 'open'
          ? 'border-warn text-warn-ink'
          : status === 'answered'
            ? 'border-accent text-accent-ink'
            : 'border-ok/40 text-ok',
      )}
    >
      {DOUBT_LABEL[status]}
    </span>
  );
}

function DoubtListItem({ d, active, onSelect }: { d: DoubtItem; active: boolean; onSelect: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={active ? 'true' : undefined}
        className={cn(
          'w-full px-4 py-3.5 text-left text-sm transition-colors',
          active ? 'bg-accent-soft/35' : 'hover:bg-surface-2',
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <span className="font-medium text-ink [overflow-wrap:anywhere]">{d.subject}</span>
          <StatusBadge status={d.status} />
        </div>
        <p className="mt-1 text-xs text-ink-2">
          {d.student || d.userid?.replace(/@pve$/, '')}
          {d.cohort && ` · ${d.cohort}`} · {formatDay(d.updated_at)}
        </p>
        {d.last_body && <p className="mt-1.5 line-clamp-2 text-xs text-ink-2">{d.last_body}</p>}
      </button>
    </li>
  );
}

function DoubtDetail({ id }: { id: number }) {
  const qc = useQueryClient();
  const thread = useQuery({ queryKey: ['admin-doubt', id], queryFn: () => proxmoxApi.adminDoubtThread(id) });
  const [reply, setReply] = useState('');
  const [attachment, setAttachment] = useState<string | null>(null);
  const [pasteBusy, setPasteBusy] = useState(false);
  const [pasteErr, setPasteErr] = useState<string | null>(null);
  const [seededDraft, setSeededDraft] = useState<string | null>(null);

  useEffect(() => {
    if (thread.data?.draft && seededDraft !== thread.data.draft && !reply.trim()) {
      setReply(thread.data.draft);
      setSeededDraft(thread.data.draft);
    }
  }, [thread.data?.draft, seededDraft, reply]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['admin-doubts'] });
    qc.invalidateQueries({ queryKey: ['admin-doubt', id] });
  };

  const send = useMutation({
    mutationFn: () => proxmoxApi.replyAdminDoubt(id, reply, attachment),
    onSuccess: () => {
      setReply('');
      setAttachment(null);
      setPasteErr(null);
      pushToast({ title: 'Reply sent to student', tone: 'ok' });
      refresh();
    },
  });

  const draftAi = useMutation({
    mutationFn: () => proxmoxApi.draftDoubtReply(id),
    onSuccess: (draft) => {
      setReply(draft);
      setSeededDraft(draft);
      pushToast({ title: 'AI draft ready — review before sending' });
      refresh();
    },
  });

  const toggleStatus = useMutation({
    mutationFn: (next: 'open' | 'resolved') => proxmoxApi.setAdminDoubtStatus(id, next),
    onSuccess: (_r, next) => {
      pushToast({ title: next === 'resolved' ? 'Marked resolved' : 'Reopened' });
      refresh();
    },
  });

  if (thread.isError) return <Alert>{explain(thread.error)}</Alert>;
  if (!thread.data) return <Loading>Opening thread…</Loading>;
  const t = thread.data;

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (reply.trim()) send.mutate();
  };

  return (
    <section className={cn(panel, 'overflow-hidden')} aria-labelledby="doubt-heading">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <h2 id="doubt-heading" className="text-lg font-semibold [overflow-wrap:anywhere]">
            {t.subject}
          </h2>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-2">
            <span>
              <strong className="font-medium text-ink">{t.student}</strong> (<span className="data">{t.userid.replace(/@pve$/, '')}</span>
              {t.cohort && ` · ${t.cohort}`})
            </span>
            {t.pool && (
              <span className="data inline-flex items-center gap-1">
                <FlaskConical className="h-3.5 w-3.5" aria-hidden /> {t.pool}
              </span>
            )}
            {t.note_title && (
              <span className="inline-flex items-center gap-1">
                <FileText className="h-3.5 w-3.5" aria-hidden /> {t.note_title}
              </span>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status={t.status} />
          <Button
            size="sm"
            variant="secondary"
            disabled={toggleStatus.isPending}
            onClick={() => toggleStatus.mutate(t.status === 'resolved' ? 'open' : 'resolved')}
          >
            {t.status === 'resolved' ? (
              <>
                <RotateCcw aria-hidden /> Reopen
              </>
            ) : (
              <>
                <CheckCircle2 aria-hidden /> Resolve
              </>
            )}
          </Button>
        </div>
      </header>

      <ol className="divide-y divide-line">
        {t.messages.map((m) => (
          <li key={m.id} className={cn('px-5 py-4 text-sm', m.from_staff && 'bg-surface-2/45')}>
            <div className="mb-2 flex items-baseline justify-between gap-2 text-xs text-ink-2">
              <span className="font-medium text-ink">{m.from_staff ? `Instructor (${m.author})` : m.author}</span>
              <time dateTime={m.created_at}>
                {new Date(m.created_at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
              </time>
            </div>
            <Suspense fallback={<p className="whitespace-pre-wrap">{m.body}</p>}>
              <MarkdownBody text={m.body} />
            </Suspense>
            {(m.attachment ?? m.attachment_data) && (
              <DoubtMessageAttachment src={(m.attachment ?? m.attachment_data)!} />
            )}
          </li>
        ))}
      </ol>

      <form onSubmit={submit} className="space-y-3 border-t border-line bg-surface-2/30 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="doubt-reply" className="field-label mb-0">
            Instructor reply (Markdown supported)
          </label>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={draftAi.isPending}
            onClick={() => draftAi.mutate()}
          >
            {draftAi.isPending ? <Loader2 className="animate-spin" /> : <Sparkles aria-hidden />}
            {draftAi.isPending ? 'Drafting…' : 'Draft with AI'}
          </Button>
        </div>
        <textarea
          id="doubt-reply"
          name="reply"
          className="field min-h-32 font-mono text-sm"
          maxLength={8000}
          placeholder="Explain the root cause and the exact command or config file to check (paste screenshots with Ctrl+V / ⌘V)…"
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          onPaste={(e) => handleDoubtPaste(e, setAttachment, setPasteBusy, setPasteErr)}
          required
        />
        <DoubtAttachmentPicker value={attachment} onChange={setAttachment} busy={pasteBusy} error={pasteErr} />
        {(send.isError || draftAi.isError || toggleStatus.isError) && (
          <Alert>{explain(send.error ?? draftAi.error ?? toggleStatus.error)}</Alert>
        )}
        {t.draft_error && !draftAi.isError && <p className="text-xs text-warn-ink">Last AI draft attempt: {t.draft_error}</p>}
        <div className="flex items-center gap-2">
          <Button type="submit" variant="primary" disabled={send.isPending || pasteBusy || !reply.trim()}>
            {send.isPending ? <Loader2 className="animate-spin" /> : <Send aria-hidden />}
            Send reply
          </Button>
        </div>
      </form>
    </section>
  );
}
