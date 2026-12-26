import { Suspense, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCheck, ChevronRight, Loader2, Pin } from 'lucide-react';
import { ConfirmDialog } from '@/components/machine';
import { Masthead } from '@/components/masthead';
import { MarkdownBody } from '@/components/notes';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { POST_KIND, formatDay, useNotifications, useUpdates } from '@/lib/updates';
import { usePageTitle } from '@/lib/ui-store';
import { cn } from '@/lib/utils';
import { Alert, Loading } from '@/components/ui/feedback';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { MyNotificationsResponse, NotificationItem, PostKind, UpdateItem } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';

/** Announcements and articles for this account: the list, or one of them at /updates/:id. */
export default function Updates() {
  const { id } = useParams();
  usePageTitle('Updates');
  return (
    <div className="min-h-screen">
      <Masthead />
      <main className="mx-auto max-w-7xl px-4 pb-16 pt-6 sm:px-6 sm:pt-8">{id ? <Reader key={id} id={Number(id)} /> : <List />}</main>
    </div>
  );
}

function Meta({ u }: { u: UpdateItem }) {
  return (
    <span className="flex flex-wrap items-center gap-x-2 text-sm text-ink-2">
      {u.pinned && (
        <span className="inline-flex items-center gap-1">
          <Pin className="h-3.5 w-3.5" aria-hidden /> Pinned
        </span>
      )}
      <span>{POST_KIND[u.kind]}</span>
      <time dateTime={u.published_at}>{formatDay(u.published_at)}</time>
    </span>
  );
}

function List() {
  const updates = useUpdates();
  const [kind, setKind] = useState<PostKind | 'all'>('all');
  const all = updates.data ?? [];
  const mixed = new Set(all.map((u) => u.kind)).size > 1;
  const shown = mixed && kind !== 'all' ? all.filter((u) => u.kind === kind) : all;

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Updates</h1>
          <p className="mt-1 text-ink-2">Personal alerts, class news and reading from your instructors.</p>
        </div>
        {mixed && (
          <SegmentedControl
            size="sm"
            ariaLabel="Show"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'all', label: 'All' },
              { value: 'announcement', label: 'Announcements' },
              { value: 'article', label: 'Articles' },
            ]}
          />
        )}
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div className="space-y-6">
          <NotificationsSection />
          {updates.isLoadingError ? (
            <Alert>{explain(updates.error)}</Alert>
          ) : !updates.data ? (
            <Loading>Loading updates…</Loading>
          ) : shown.length === 0 ? (
            <p className={cn(panel, 'px-5 py-12 text-center text-ink-2')}>No announcements yet. When your instructor publishes something for you, it appears here.</p>
          ) : (
            <section aria-labelledby="updates-posts">
              <h2 id="updates-posts" className="mb-2 text-sm font-semibold text-ink-2">
                Announcements &amp; articles
              </h2>
              <ul className={cn(panel, 'divide-y divide-line overflow-hidden')}>
                {shown.map((u) => (
                  <li key={u.id}>
                    <Link to={`/updates/${u.id}`} className="block px-4 py-4 transition-colors hover:bg-surface-2 focus-visible:-outline-offset-2 sm:px-5">
                      <span className="flex items-baseline gap-2">
                        <span className={cn('min-w-0 text-lg leading-snug [overflow-wrap:anywhere]', u.read ? 'font-medium text-ink-2' : 'font-semibold')}>{u.title}</span>
                        {!u.read && <span className="shrink-0 rounded-control bg-accent px-1.5 text-xs font-semibold leading-5 text-on-accent">New</span>}
                      </span>
                      {u.excerpt && <span className="mt-1 line-clamp-2 max-w-[72ch] text-ink-2">{u.excerpt}</span>}
                      <span className="mt-2 block">
                        <Meta u={u} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <WhatsAppChoice />
      </div>
    </>
  );
}

function Reader({ id }: { id: number }) {
  const qc = useQueryClient();
  const username = useAuthStore((s) => s.username);
  const updates = useUpdates();
  const u = updates.data?.find((x) => x.id === id);
  const body = useQuery({
    // updated_at in the key: an edited post replaces the cached text on the next poll.
    queryKey: ['update-body', username, id, u?.updated_at],
    queryFn: () => proxmoxApi.updateBody(id),
    enabled: u !== undefined,
    staleTime: Infinity,
  });

  // Opening it marked it read on the server; let the bell catch up.
  const unread = u !== undefined && !u.read;
  useEffect(() => {
    if (body.isSuccess && unread) qc.setQueryData<UpdateItem[]>(['updates', username], (list) => list?.map((x) => (x.id === id ? { ...x, read: true } : x)));
  }, [body.isSuccess, unread, id, qc, username]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  const error = updates.error ?? body.error;
  return (
    <>
      <Link to="/updates" className="inline-flex items-center gap-1.5 text-sm text-ink-2 transition-colors hover:text-ink">
        <ArrowLeft className="h-4 w-4" aria-hidden /> All updates
      </Link>
      {error ? (
        <div className="mt-6">
          <Alert>{explain(error)}</Alert>
        </div>
      ) : updates.data && !u ? (
        <p className={cn(panel, 'mt-6 px-5 py-12 text-center text-ink-2')}>This update isn’t available to you. It may have been withdrawn, or meant for another batch.</p>
      ) : !u ? (
        <Loading>Opening…</Loading>
      ) : (
        <article className={cn(panel, 'mt-4 max-w-[calc(72ch+4rem)] px-4 pb-10 pt-5 sm:px-8 sm:pt-7')}>
          <header className="max-w-[72ch] border-b border-line pb-4">
            <h1 className="text-balance text-2xl font-semibold leading-tight tracking-tight [overflow-wrap:anywhere]">{u.title}</h1>
            <div className="mt-2">
              <Meta u={u} />
            </div>
          </header>
          <div className="mt-6">
            {body.data === undefined ? (
              <Loading>Opening…</Loading>
            ) : (
              <Suspense fallback={<Loading>Opening…</Loading>}>
                <MarkdownBody text={body.data} />
              </Suspense>
            )}
          </div>
        </article>
      )}
    </>
  );
}

function formatStamp(iso: string) {
  return new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function NotificationsSection() {
  const qc = useQueryClient();
  const username = useAuthStore((s) => s.username);
  const queryKey = ['my-notifications', username] as const;
  const list = useNotifications();
  const markRead = useMutation({
    mutationFn: (payload: { ids?: number[]; all?: boolean }) => proxmoxApi.markNotificationsRead(payload),
    onMutate: async (payload) => {
      await qc.cancelQueries({ queryKey });
      const prev = qc.getQueryData<MyNotificationsResponse>(queryKey);
      if (prev) {
        const nowIso = new Date().toISOString();
        const items = prev.items.map((item) => {
          if (payload.all || payload.ids?.includes(item.id)) {
            return item.read ? item : { ...item, read: true, read_at: nowIso };
          }
          return item;
        });
        const unread = items.filter((i) => !i.read).length;
        qc.setQueryData<MyNotificationsResponse>(queryKey, { items, unread });
      }
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(queryKey, ctx.prev);
    },
    onSettled: () => qc.invalidateQueries({ queryKey }),
  });

  if (list.isLoadingError) return <Alert>{explain(list.error)}</Alert>;
  if (!list.data) return null;

  const { items, unread } = list.data;

  const renderRowBody = (n: NotificationItem) => (
    <>
      <span className="flex items-baseline justify-between gap-2">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className={cn('min-w-0 leading-snug [overflow-wrap:anywhere]', n.read ? 'font-medium text-ink-2' : 'font-semibold text-ink')}>
            {n.title}
          </span>
          {!n.read && <span className="shrink-0 rounded-control bg-accent px-1.5 text-xs font-semibold leading-5 text-on-accent">New</span>}
        </span>
        {n.link && <ChevronRight className="h-4 w-4 shrink-0 text-ink-2" aria-hidden />}
      </span>
      <span className="mt-1 block max-w-[72ch] whitespace-pre-line text-sm text-ink-2 [overflow-wrap:anywhere]">{n.body}</span>
      <time dateTime={n.created_at} className="mt-1.5 block text-xs text-ink-2">
        {formatStamp(n.created_at)}
      </time>
    </>
  );

  return (
    <section className={cn(panel, 'overflow-hidden')} aria-labelledby="my-notifications">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2">
          <h2 id="my-notifications" className="font-semibold">
            Notifications
          </h2>
          {unread > 0 && (
            <span className="data rounded-control bg-surface-2 px-2 py-0.5 text-xs font-medium text-ink-2">
              {unread} unread
            </span>
          )}
        </div>
        {unread > 0 && (
          <Button size="sm" variant="ghost" disabled={markRead.isPending} onClick={() => markRead.mutate({ all: true })}>
            <CheckCheck aria-hidden /> Mark all read
          </Button>
        )}
      </header>
      {items.length === 0 ? (
        <p className="px-4 py-6 text-sm text-ink-2 sm:px-5">
          No notifications yet. Exam results, doubt replies, class reminders and low-point warnings show up here.
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {items.map((n) => (
            <li key={n.id}>
              {n.link ? (
                <Link
                  to={n.link}
                  onClick={() => {
                    if (!n.read) markRead.mutate({ ids: [n.id] });
                  }}
                  className="block px-4 py-3.5 transition-colors hover:bg-surface-2 focus-visible:-outline-offset-2 sm:px-5"
                >
                  {renderRowBody(n)}
                </Link>
              ) : (
                <div
                  onClick={() => {
                    if (!n.read) markRead.mutate({ ids: [n.id] });
                  }}
                  role={!n.read ? 'button' : undefined}
                  tabIndex={!n.read ? 0 : undefined}
                  onKeyDown={(e) => {
                    if (!n.read && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      markRead.mutate({ ids: [n.id] });
                    }
                  }}
                  className={cn('px-4 py-3.5 sm:px-5', !n.read && 'cursor-pointer transition-colors hover:bg-surface-2')}
                >
                  {renderRowBody(n)}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The student's own number and choice. Hidden while the school doesn't use WhatsApp, and for admins. */
function WhatsAppChoice() {
  const qc = useQueryClient();
  const username = useAuthStore((s) => s.username);
  const mine = useQuery({ queryKey: ['my-whatsapp', username], queryFn: () => proxmoxApi.myWhatsApp(), staleTime: 60_000 });
  const [phone, setPhone] = useState('');
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const save = useMutation({
    mutationFn: (p: string | null) => proxmoxApi.saveMyWhatsApp(p),
    onSuccess: () => {
      setEditing(false);
      setPhone('');
      return qc.invalidateQueries({ queryKey: ['my-whatsapp'] });
    },
  });
  if (!mine.data?.enabled) return null;
  const { phone: saved, opted_out: stopped } = mine.data;

  return (
    <section className={cn(panel, 'p-4 text-sm sm:p-5')} aria-labelledby="my-wa">
      <h2 id="my-wa" className="text-base font-semibold">
        WhatsApp messages
      </h2>
      {saved && !editing ? (
        <>
          <p className="mt-1.5 text-ink-2">
            Your instructors can message you at <span className="data whitespace-nowrap text-ink">+{saved}</span>.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setEditing(true)}>
              Change number
            </Button>
            <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => setConfirm(true)}>
              Stop messages
            </Button>
          </div>
        </>
      ) : (
        <form
          className="mt-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(phone);
          }}
        >
          <p className="text-ink-2">{stopped ? 'You stopped these messages. Add your number to get them again.' : 'Add your number to get class news on WhatsApp too. Only your instructors see it.'}</p>
          <label htmlFor="my-phone" className="field-label mt-4">
            Number with country code
          </label>
          <input id="my-phone" type="tel" autoComplete="tel" className="field data" placeholder="+91 98000 00000" required value={phone} onChange={(e) => setPhone(e.target.value)} />
          <div className="mt-3 flex gap-2">
            <Button type="submit" size="sm" variant="primary" disabled={save.isPending}>
              {save.isPending && <Loader2 className="animate-spin" />}
              Get messages
            </Button>
            {editing && (
              <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            )}
          </div>
        </form>
      )}
      {save.isError && (
        <div className="mt-3">
          <Alert>{explain(save.error)}</Alert>
        </div>
      )}
      <ConfirmDialog
        tone="day"
        open={confirm}
        onOpenChange={setConfirm}
        title="Stop WhatsApp messages?"
        body="Your number is erased and your instructors can’t message you there. Updates still show here. You can turn messages on again at any time."
        confirmLabel="Stop messages"
        onConfirm={() => save.mutate(null)}
      />
    </section>
  );
}
