import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Megaphone, MessageCircle, Newspaper, Pencil, Plus, Trash2 } from 'lucide-react';
import { AudiencePicker } from '@/components/audience';
import { ConfirmDialog } from '@/components/machine';
import { MarkdownEditor } from '@/components/markdown-editor';
import { ComposeWhatsApp, type ComposeStart } from '@/components/whatsapp-compose';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { POST_KIND, describeAudience, formatDay, plural, useWhatsApp } from '@/lib/updates';
import { pushToast } from '@/lib/ui-store';
import { APP_NAME, cn } from '@/lib/utils';
import { Alert, Loading } from '@/components/ui/feedback';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { AdminPost, Cohort, PostInput, Student } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';

type Draft = PostInput & { id: number | null };
const BLANK: Draft = { id: null, kind: 'announcement', title: '', body: '', pinned: false, published: false, everyone: false, cohorts: [], userids: [] };

/** The WhatsApp text that points at a post; the admin can change it before sending. */
const messageFor = (p: Pick<AdminPost, 'id' | 'title' | 'everyone' | 'cohorts' | 'userids'>): ComposeStart => ({
  text: `Hi {name}, there is an update for you on ${APP_NAME}:\n\n*${p.title}*\n${location.origin}/updates/${p.id}`,
  audience: { everyone: p.everyone, cohorts: p.cohorts, userids: p.userids },
});

export default function AdminUpdates() {
  const posts = useQuery({ queryKey: ['admin-posts'], queryFn: () => proxmoxApi.adminPosts() });
  const cohorts = useQuery({ queryKey: ['cohorts'], queryFn: () => proxmoxApi.cohorts() });
  const students = useQuery({ queryKey: ['students'], queryFn: () => proxmoxApi.students() });
  const wa = useWhatsApp();
  const canMessage = Boolean(wa.data?.numbers.some((n) => n.status === 'ready'));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState<ComposeStart | null>(null);
  const edit = useMutation({
    mutationFn: async (p: AdminPost): Promise<Draft> => ({
      id: p.id,
      kind: p.kind,
      title: p.title,
      pinned: p.pinned,
      published: p.published_at !== null,
      everyone: p.everyone,
      cohorts: p.cohorts,
      userids: p.userids,
      body: await proxmoxApi.adminPostBody(p.id),
    }),
    onSuccess: setDraft,
  });

  const error = posts.error ?? cohorts.error ?? students.error;
  if (error)
    return (
      <div className="mt-6">
        <Alert>{explain(error)}</Alert>
      </div>
    );
  if (!posts.data || !cohorts.data || !students.data) return <Loading>Loading updates…</Loading>;

  if (draft)
    return (
      <PostEditor
        initial={draft}
        cohorts={cohorts.data}
        students={students.data}
        canMessage={canMessage}
        onClose={() => setDraft(null)}
        onMessage={(p) => setMessage(messageFor(p))}
      />
    );

  return (
    <div className="mt-6 space-y-4">
      <p className="max-w-prose text-ink-2">
        Announcements and articles for your students. They see a count on the bell, a notice on their Lab page and the full text under Updates.
      </p>
      <Button variant="primary" onClick={() => setDraft(BLANK)}>
        <Plus aria-hidden /> New update
      </Button>
      {edit.isError && <Alert>{explain(edit.error)}</Alert>}

      {posts.data.length === 0 ? (
        <p className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>Nothing published yet. Write an update, then choose which cohorts or students it is for.</p>
      ) : (
        <ul className={cn(panel, 'divide-y divide-line overflow-hidden')}>
          {posts.data.map((p) => (
            <PostRow
              key={p.id}
              p={p}
              opening={edit.isPending && edit.variables?.id === p.id}
              onEdit={() => edit.mutate(p)}
              onMessage={canMessage && p.published_at ? () => setMessage(messageFor(p)) : undefined}
            />
          ))}
        </ul>
      )}
      <ComposeWhatsApp start={message} onClose={() => setMessage(null)} />
    </div>
  );
}

function PostRow({ p, opening, onEdit, onMessage }: { p: AdminPost; opening: boolean; onEdit: () => void; onMessage?: () => void }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const remove = useMutation({
    mutationFn: () => proxmoxApi.deletePost(p.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-posts'] });
      qc.invalidateQueries({ queryKey: ['updates'] });
    },
  });
  const Icon = p.kind === 'article' ? Newspaper : Megaphone;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_14rem_auto] sm:px-5">
      <div className="flex min-w-0 items-start gap-2.5">
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-ink-2" aria-hidden />
        <div className="min-w-0">
          <p className="font-medium [overflow-wrap:anywhere]">{p.title}</p>
          <p className="text-xs text-ink-2">
            {POST_KIND[p.kind]}
            {p.pinned && ', pinned'}, {p.published_at ? `published ${formatDay(p.published_at)}` : `saved ${formatDay(p.updated_at)}`} by {p.updated_by}
          </p>
        </div>
      </div>
      <div className="col-start-1 row-start-2 min-w-0 pl-[1.625rem] sm:col-start-2 sm:row-start-1 sm:pl-0">
        <p className="truncate font-medium">{describeAudience(p)}</p>
        {p.published_at ? <p className="text-xs text-ink-2">Read by {plural(p.reads, 'student')}</p> : <p className="text-xs text-warn-ink">Draft, students can’t see it</p>}
      </div>
      <div className="col-start-2 row-start-1 flex justify-end gap-1 sm:col-start-3">
        {onMessage && (
          <Button size="icon" variant="ghost" onClick={onMessage} aria-label={`Send “${p.title}” on WhatsApp`} title="Send on WhatsApp">
            <MessageCircle aria-hidden />
          </Button>
        )}
        <Button size="sm" disabled={opening} onClick={onEdit} aria-label={`Edit ${p.title}`}>
          {opening ? <Loader2 className="animate-spin" /> : <Pencil aria-hidden />}
          Edit
        </Button>
        <Button size="icon" variant="ghost" disabled={remove.isPending} onClick={() => setConfirm(true)} aria-label={`Delete ${p.title}`} title="Delete">
          <Trash2 aria-hidden />
        </Button>
      </div>
      {remove.isError && (
        <p role="alert" className="col-span-full text-danger">
          {explain(remove.error)}
        </p>
      )}
      <ConfirmDialog
        tone="day"
        open={confirm}
        onOpenChange={setConfirm}
        title={`Delete “${p.title}”?`}
        body="It is erased for every student, along with who has read it. This can’t be undone. To hide it but keep it, choose Edit, then Unpublish."
        confirmLabel="Delete"
        onConfirm={() => remove.mutate()}
      />
    </li>
  );
}

function PostEditor({
  initial,
  cohorts,
  students,
  canMessage,
  onClose,
  onMessage,
}: {
  initial: Draft;
  cohorts: Cohort[];
  students: Student[];
  canMessage: boolean;
  onClose: () => void;
  onMessage: (p: Draft & { id: number }) => void;
}) {
  const qc = useQueryClient();
  const [d, setD] = useState(initial);
  const [alsoMessage, setAlsoMessage] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const set = (patch: Partial<Draft>) => setD((cur) => ({ ...cur, ...patch }));
  const save = useMutation({
    mutationFn: ({ published }: { published: boolean }) => {
      const { id, ...post } = d;
      return proxmoxApi.savePost(id, { ...post, title: d.title.trim(), published });
    },
    onSuccess: ({ id }, { published }) => {
      qc.invalidateQueries({ queryKey: ['admin-posts'] });
      qc.invalidateQueries({ queryKey: ['updates'] });
      pushToast({ title: !published ? 'Saved as a draft' : initial.published ? 'Changes saved' : 'Published', detail: d.title.trim(), tone: 'ok' });
      onClose();
      if (published && !initial.published && alsoMessage) onMessage({ ...d, title: d.title.trim(), id });
    },
  });
  const dirty = JSON.stringify(d) !== JSON.stringify(initial);
  const written = Boolean(d.title.trim() && d.body.trim());
  const addressed = d.everyone || d.cohorts.length + d.userids.length > 0;
  const saving = (published: boolean) => save.isPending && save.variables?.published === published;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (written && addressed) save.mutate({ published: true });
  };

  return (
    <form onSubmit={submit} className="mt-6 space-y-6">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <section className={cn(panel, 'p-4 sm:p-5')} aria-label="Text">
          <label htmlFor="post-title" className="field-label">
            Title
          </label>
          <input id="post-title" className="field" maxLength={120} required value={d.title} onChange={(e) => set({ title: e.target.value })} />
          <MarkdownEditor body={d.body} title={d.title} onChange={set} />
        </section>

        <section className={cn(panel, 'space-y-5 p-4 sm:p-5')} aria-label="Type and audience">
          <div>
            <p id="post-kind" className="field-label">
              Type
            </p>
            <SegmentedControl
              fullWidth
              ariaLabelledBy="post-kind"
              value={d.kind}
              onChange={(kind) => set({ kind })}
              options={[
                { value: 'announcement', label: POST_KIND.announcement },
                { value: 'article', label: POST_KIND.article },
              ]}
            />
            <p className="mt-2 text-xs text-ink-2">{d.kind === 'announcement' ? 'Short news: a changed class, a deadline, a new lab.' : 'A longer read: a guide, a blog post, exam advice.'}</p>
          </div>
          <AudiencePicker label="Who it is for" value={d} onChange={({ everyone, cohorts, userids }) => set({ everyone, cohorts, userids })} cohorts={cohorts} students={students} />
          <div className="space-y-2.5 border-t border-line pt-4 text-sm">
            <label className="flex cursor-pointer items-center gap-2.5">
              <input type="checkbox" className="h-4 w-4 shrink-0" checked={d.pinned} onChange={(e) => set({ pinned: e.target.checked })} />
              Pin to the top of Updates
            </label>
            {canMessage && !initial.published && (
              <label className="flex cursor-pointer items-start gap-2.5">
                <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={alsoMessage} onChange={(e) => setAlsoMessage(e.target.checked)} />
                <span>
                  Tell them on WhatsApp too
                  <span className="block text-xs text-ink-2">After publishing you check the message, then send it.</span>
                </span>
              </label>
            )}
          </div>
        </section>
      </div>

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending || !written || !addressed}>
          {saving(true) && <Loader2 className="animate-spin" />}
          {initial.published ? 'Save changes' : 'Publish'}
        </Button>
        <Button type="button" disabled={save.isPending || !written} onClick={() => save.mutate({ published: false })}>
          {saving(false) && <Loader2 className="animate-spin" />}
          {initial.published ? 'Unpublish' : 'Save draft'}
        </Button>
        <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => (dirty ? setLeaving(true) : onClose())}>
          Cancel
        </Button>
        {written && !addressed && <p className="text-sm text-ink-2">Pick who it is for to publish.</p>}
      </div>
      <ConfirmDialog
        tone="day"
        open={leaving}
        onOpenChange={setLeaving}
        title="Discard your changes?"
        body="What you changed on this update since opening it will be lost."
        confirmLabel="Discard changes"
        onConfirm={onClose}
      />
    </form>
  );
}
