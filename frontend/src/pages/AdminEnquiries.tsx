import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, MessageCircle, Phone, Search, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { ENQUIRY_LABEL, ENQUIRY_ORDER, plainDay, showPhone, waLink } from '@/lib/academy';
import { pushToast } from '@/lib/ui-store';
import { formatDay, plural } from '@/lib/updates';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { Enquiry, EnquiryStatus } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const OPEN: EnquiryStatus[] = ['new', 'contacted', 'demo'];

type Show = 'open' | 'due' | 'joined' | 'lost' | 'all';

/** Enquiries from the public course page, worked from New to Joined (or Not joining). */
export default function AdminEnquiries() {
  const list = useQuery({ queryKey: ['enquiries'], queryFn: () => proxmoxApi.enquiries(), refetchInterval: 60_000 });
  const [show, setShow] = useState<Show>('open');
  const [find, setFind] = useState('');
  const [editing, setEditing] = useState<Enquiry | null>(null);
  const [deleting, setDeleting] = useState<Enquiry | null>(null);
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: (id: number) => proxmoxApi.deleteEnquiry(id),
    onSuccess: () => pushToast({ title: 'Enquiry deleted' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['enquiries'] }),
  });

  const today = todayIST();
  const all = list.data ?? [];
  const isDue = (e: Enquiry) => OPEN.includes(e.status) && e.follow_up !== null && e.follow_up <= today;
  const counts = { new: all.filter((e) => e.status === 'new').length, due: all.filter(isDue).length };
  const shown = useMemo(() => {
    const q = find.trim().toLowerCase();
    return all
      .filter((e) => (show === 'all' ? true : show === 'open' ? OPEN.includes(e.status) : show === 'due' ? isDue(e) : e.status === show))
      .filter((e) => !q || [e.name, e.phone, e.course, e.message, e.note].some((v) => v.toLowerCase().includes(q)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, show, find, today]);

  if (list.isLoadingError) return <Alert>{explain(list.error)}</Alert>;
  if (!list.data) return <Loading>Loading enquiries…</Loading>;

  return (
    <div className="mt-6 space-y-5">
      <p className="max-w-prose text-ink-2">
        People who asked about a course on the public course page{' '}
        <a href="/courses" target="_blank" rel="noreferrer" className="data text-accent-ink underline underline-offset-2">
          /courses
        </a>
        . {counts.new > 0 && <strong className="font-medium text-ink">{plural(counts.new, 'new enquiry', 'new enquiries')} to call back. </strong>}
        {counts.due > 0 && <strong className="font-medium text-warn-ink">{plural(counts.due, 'follow-up')} due today or earlier.</strong>}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          size="sm"
          ariaLabel="Show"
          value={show}
          onChange={setShow}
          options={[
            { value: 'open', label: 'Open' },
            { value: 'due', label: `Follow up${counts.due ? ` (${counts.due})` : ''}` },
            { value: 'joined', label: 'Joined' },
            { value: 'lost', label: 'Not joining' },
            { value: 'all', label: 'All' },
          ]}
        />
        <label className="relative">
          <span className="sr-only">Search enquiries</span>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
          <input className="field w-64 pl-8" placeholder="Name, number, course…" value={find} onChange={(e) => setFind(e.target.value)} />
        </label>
      </div>
      {del.isError && <Alert>{explain(del.error)}</Alert>}

      {shown.length === 0 ? (
        <p className={cn(panel, 'px-5 py-12 text-center text-ink-2')}>
          {all.length === 0 ? 'No enquiries yet. List a course on the public page (Owner › Courses › Show on the course page) and share the link.' : 'Nothing matches.'}
        </p>
      ) : (
        <ul className={cn(panel, 'divide-y divide-line')} aria-label="Enquiries">
          {shown.map((e) => (
            <li key={e.id} className="grid gap-x-6 gap-y-2 px-4 py-4 sm:px-5 lg:grid-cols-[minmax(0,1fr)_14rem]">
              <div className="min-w-0">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium">{e.name}</span>
                  <span className="text-sm text-ink-2">
                    {[e.course || 'No course picked', e.mode === 'online' ? 'Online' : e.mode === 'offline' ? 'Classroom' : null].filter(Boolean).join(' · ')}
                  </span>
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <a href={`tel:+${e.phone}`} className="data inline-flex items-center gap-1 hover:text-accent-ink">
                    <Phone className="h-3.5 w-3.5" aria-hidden /> {showPhone(e.phone)}
                  </a>
                  <a href={waLink(e.phone, `Hello ${e.name.split(' ')[0]}, thanks for asking about ${e.course || 'our courses'}.`)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-ink-2 hover:text-accent-ink">
                    <MessageCircle className="h-3.5 w-3.5" aria-hidden /> WhatsApp
                  </a>
                  {e.email && (
                    <a href={`mailto:${e.email}`} className="text-ink-2 hover:text-accent-ink">
                      {e.email}
                    </a>
                  )}
                  <span className="text-ink-2">Received {formatDay(e.created_at)}</span>
                </p>
                {e.message && <p className="mt-2 max-w-prose whitespace-pre-line text-sm">“{e.message}”</p>}
                {e.note && <p className="mt-1.5 max-w-prose whitespace-pre-line text-sm text-ink-2">Note: {e.note}</p>}
              </div>
              <div className="flex flex-wrap items-start gap-2 lg:flex-col lg:items-stretch">
                <span
                  className={cn(
                    'inline-flex h-7 items-center rounded-control border px-2 text-xs font-medium',
                    e.status === 'new' ? 'border-accent text-accent-ink' : e.status === 'joined' ? 'border-ok text-ok' : 'border-line text-ink-2',
                  )}
                >
                  {ENQUIRY_LABEL[e.status]}
                </span>
                {e.follow_up && OPEN.includes(e.status) && (
                  <span className={cn('text-xs', isDue(e) ? 'font-medium text-warn-ink' : 'text-ink-2')}>Follow up {plainDay(e.follow_up)}</span>
                )}
                <div className="flex gap-1">
                  <Button size="sm" onClick={() => setEditing(e)}>
                    Update
                  </Button>
                  <Button size="icon" variant="ghost" aria-label={`Delete enquiry from ${e.name}`} onClick={() => setDeleting(e)}>
                    <Trash2 aria-hidden />
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      <Modal open={editing !== null} onOpenChange={(o) => !o && setEditing(null)} title={`Enquiry from ${editing?.name ?? ''}`}>
        {editing && <EnquiryEditor e={editing} onDone={() => setEditing(null)} />}
      </Modal>
      <ConfirmDialog
        tone="day"
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete the enquiry from ${deleting?.name ?? ''}?`}
        body="Their number, message and your notes are removed for good. Use “Not joining” instead to keep a record."
        confirmLabel="Delete enquiry"
        onConfirm={() => {
          if (deleting) del.mutate(deleting.id);
          setDeleting(null);
        }}
      />
    </div>
  );
}

function EnquiryEditor({ e, onDone }: { e: Enquiry; onDone: () => void }) {
  const [status, setStatus] = useState<EnquiryStatus>(e.status === 'new' ? 'contacted' : e.status);
  const [note, setNote] = useState(e.note);
  const [followUp, setFollowUp] = useState(e.follow_up ?? '');
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => proxmoxApi.changeEnquiry(e.id, { status, note, followUp: OPEN.includes(status) && followUp ? followUp : null }),
    onSuccess: () => {
      pushToast({ title: 'Enquiry updated', detail: status === 'joined' ? 'Add them under Students, then enrol them under Fees.' : undefined });
      onDone();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['enquiries'] }),
  });
  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate();
      }}
    >
      <fieldset>
        <legend className="field-label">Where it stands</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {ENQUIRY_ORDER.map((s) => (
            <label key={s} className={cn('flex cursor-pointer items-center gap-2 rounded-control border px-3 py-2 text-sm', status === s ? 'border-accent bg-accent-soft/40' : 'border-line')}>
              <input type="radio" name="status" checked={status === s} onChange={() => setStatus(s)} /> {ENQUIRY_LABEL[s]}
            </label>
          ))}
        </div>
      </fieldset>
      {OPEN.includes(status) && (
        <div>
          <label htmlFor="enq-follow" className="field-label">
            Follow up on
          </label>
          <input id="enq-follow" type="date" className="field max-w-48" value={followUp} onChange={(ev) => setFollowUp(ev.target.value)} />
        </div>
      )}
      <div>
        <label htmlFor="enq-note" className="field-label">
          Note
        </label>
        <textarea id="enq-note" className="field min-h-24" maxLength={1000} placeholder="Called, wants the Saturday batch; sending fee details." value={note} onChange={(ev) => setNote(ev.target.value)} />
      </div>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}
