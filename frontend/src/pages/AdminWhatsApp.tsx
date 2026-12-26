import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronRight, Loader2, MessageCircle, Plus, QrCode, RotateCw, Square, Trash2 } from 'lucide-react';
import { ConfirmDialog, StatusDot } from '@/components/machine';
import { ComposeWhatsApp, type ComposeStart } from '@/components/whatsapp-compose';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { plural, useWhatsApp } from '@/lib/updates';
import { cn } from '@/lib/utils';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type {
  NotificationSettingsPatch, NumberUse, WhatsAppBroadcast, WhatsAppDriverName, WhatsAppNumber, WhatsAppSendStatus, WhatsAppState,
} from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';

/** OpenWA's session states, in an admin's words. */
function stateOf(n: Pick<WhatsAppNumber, 'status'>) {
  switch (n.status) {
    case 'ready':
      return { label: 'Connected', dot: 'bg-ok' };
    case 'qr_ready':
      return { label: 'Waiting for a scan', dot: 'bg-warn' };
    case 'initializing':
    case 'authenticating':
      return { label: 'Connecting…', dot: 'bg-warn', busy: true };
    case 'action_required':
      return { label: 'Needs attention', dot: 'bg-danger' };
    case 'failed':
      return { label: 'Failed', dot: 'bg-danger' };
    default:
      return { label: 'Not connected', dot: 'bg-idle' };
  }
}
const isStopped = (status: string) => ['created', 'disconnected', 'failed'].includes(status);

export default function AdminWhatsApp() {
  const wa = useWhatsApp();
  const [message, setMessage] = useState<ComposeStart | null>(null);
  if (wa.error)
    return (
      <div className="mt-6">
        <Alert>{explain(wa.error)}</Alert>
      </div>
    );
  if (!wa.data) return <Loading>Loading WhatsApp…</Loading>;
  const ready = wa.data.numbers.some((n) => n.status === 'ready' && n.on);

  return (
    <div className="mt-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <p className="max-w-prose text-ink-2">
          Message students on WhatsApp from numbers you link here. Only administrators can use it. Student numbers are kept under Students.
        </p>
        {wa.data.configured && (
          <Button variant="primary" disabled={!ready} title={ready ? undefined : 'Connect a number and switch it on first'} onClick={() => setMessage({ text: '', audience: { everyone: false, cohorts: [], userids: [] } })}>
            <MessageCircle aria-hidden /> New message
          </Button>
        )}
      </div>
      {wa.data.error && <Alert>{wa.data.error}</Alert>}
      {wa.data.configured && !wa.data.error && <Numbers state={wa.data} />}
      {wa.data.configured && <Sent state={wa.data} />}
      <GatewayPanel key={wa.data.url} state={wa.data} />
      <NotificationChannelsPanel />
      <ComposeWhatsApp start={message} onClose={() => setMessage(null)} />
    </div>
  );
}

/* ── Numbers ────────────────────────────────────────────────────────────── */

function Numbers({ state }: { state: WhatsAppState }) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['whatsapp'] });
  const [linking, setLinking] = useState<Pick<WhatsAppNumber, 'id' | 'name'> | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const start = useMutation({ mutationFn: (id: string) => proxmoxApi.startWhatsAppNumber(id), onSettled: refresh });
  const add = useMutation({
    mutationFn: () => proxmoxApi.addWhatsAppNumber(name.trim()),
    onSuccess: (n) => {
      refresh();
      setAdding(false);
      setName('');
      link(n);
    },
  });
  const link = (n: WhatsAppNumber) => {
    setLinking(n);
    start.reset();
    if (isStopped(n.status)) start.mutate(n.id);
  };

  return (
    <section className={cn(panel, 'overflow-hidden')} aria-labelledby="wa-numbers">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
        <h2 id="wa-numbers" className="font-semibold">
          Your numbers
        </h2>
        <Button size="sm" aria-expanded={adding} onClick={() => setAdding((a) => !a)}>
          <Plus aria-hidden /> Add number
        </Button>
      </header>
      {adding && (
        <form
          className="border-b border-line bg-surface-2 px-4 py-4 sm:px-5"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <label htmlFor="wa-name" className="field-label">
            Name for this number
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="wa-name"
              className="field w-64 max-w-full"
              placeholder="rhcsa-desk"
              pattern="[A-Za-z0-9\-]{3,50}"
              title="3 to 50 letters, digits and hyphens"
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Button type="submit" variant="primary" disabled={add.isPending}>
              {add.isPending && <Loader2 className="animate-spin" />}
              Continue to QR code
            </Button>
          </div>
          <p className="mt-2 max-w-prose text-sm text-ink-2">
            Use a spare number, not your main one. OpenWA is an unofficial WhatsApp client, and WhatsApp can restrict numbers that use one, above all new numbers that message many people at once.
          </p>
          {add.isError && (
            <div className="mt-3">
              <Alert>{explain(add.error)}</Alert>
            </div>
          )}
        </form>
      )}
      {state.numbers.length === 0 ? (
        !adding && <p className="px-5 py-10 text-center text-ink-2">No numbers yet. Add one and scan the QR code with its phone.</p>
      ) : (
        <ul className="divide-y divide-line">
          {state.numbers.map((n) => (
            <NumberRow key={n.id} n={n} hold={state.paused[n.id]?.reason} onLink={() => link(n)} />
          ))}
        </ul>
      )}
      {state.numbers.length > 0 && (
        <p className="border-t border-line px-4 py-3 text-sm text-ink-2 sm:px-5">
          A number that is switched off stays linked, but this app doesn’t send from it or read it. Collecting chats copies every one-to-one chat from the moment you tick it, so don’t use it on a personal number. AI only drafts replies, and you send them from the Desk, unless you let it send by itself.
        </p>
      )}
      <Modal open={linking !== null} onOpenChange={(o) => !o && setLinking(null)} title={linking ? `Connect “${linking.name}”` : ''}>
        {linking && (
          <LinkNumber
            id={linking.id}
            startError={start.isError ? explain(start.error) : null}
            starting={start.isPending}
            onRestart={() => start.mutate(linking.id)}
            onClose={() => setLinking(null)}
          />
        )}
      </Modal>
    </section>
  );
}

/** What this app does with the number. Off here doesn't unlink it from WhatsApp. */
function Uses({ n }: { n: WhatsAppNumber & NumberUse }) {
  const qc = useQueryClient();
  const change = useMutation({
    mutationFn: (c: Partial<NumberUse>) => proxmoxApi.useWhatsAppNumber(n.id, c),
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: ['whatsapp'] }), qc.invalidateQueries({ queryKey: ['desk'] })]),
  });
  const [confirm, setConfirm] = useState(false);
  const now = { on: n.on, desk: n.desk, ai: n.ai, auto: n.auto, ...(change.isPending ? change.variables : {}) };
  const box = (key: keyof NumberUse, label: string, enabled: boolean) => (
    <label className={cn('flex min-h-8 items-center gap-2', enabled ? 'cursor-pointer' : 'text-ink-2')}>
      <input type="checkbox" className="h-4 w-4 shrink-0" checked={enabled && now[key]} disabled={!enabled || change.isPending} onChange={(e) => (key === 'auto' && e.target.checked ? setConfirm(true) : change.mutate({ [key]: e.target.checked }))} />
      {label}
    </label>
  );
  return (
    <fieldset className="flex basis-full flex-wrap gap-x-6">
      <legend className="sr-only">Use of {n.name}</legend>
      {box('on', 'Switched on', true)}
      {box('desk', 'Collect chats on the Desk', now.on)}
      {box('ai', 'Draft replies with AI', now.on && now.desk)}
      {box('auto', 'Send AI replies automatically', now.on && now.desk && now.ai)}
      {change.isError && (
        <p role="alert" className="basis-full text-danger">
          {explain(change.error)}
        </p>
      )}
      <ConfirmDialog
        tone="day"
        open={confirm}
        onOpenChange={setConfirm}
        title={`Let AI answer on “${n.name}” by itself?`}
        body="New questions that your class details fully answer get a reply without you reading it first. So do students’ course questions, if you allow that on the Desk. Anything else waits on the Desk. In a chat where you or someone else has replied, the AI only drafts until you hand it back. One person gets at most 10 automatic replies in 24 hours."
        confirmLabel="Send automatically"
        onConfirm={() => change.mutate({ auto: true })}
      />
    </fieldset>
  );
}

function NumberRow({ n, hold, onLink }: { n: WhatsAppNumber & NumberUse; hold?: string; onLink: () => void }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const remove = useMutation({ mutationFn: () => proxmoxApi.removeWhatsAppNumber(n.id), onSuccess: () => qc.invalidateQueries({ queryKey: ['whatsapp'] }) });
  const st = stateOf(n);
  const problem = remove.isError ? explain(remove.error) : n.status !== 'ready' ? n.lastError : hold ? `Sending is on hold: ${hold}` : null;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm sm:px-5">
      <div className="min-w-0 flex-1 basis-40">
        <p className="font-medium [overflow-wrap:anywhere]">{n.name}</p>
        <p className="data text-xs text-ink-2">{n.phone ? `+${n.phone}` : 'not linked yet'}</p>
      </div>
      <p className="flex w-40 items-center gap-2">
        <StatusDot className={n.on ? st.dot : 'bg-idle'} busy={n.on && st.busy} />
        {n.on ? st.label : 'Switched off'}
      </p>
      <div className="ml-auto flex gap-1">
        {n.status !== 'ready' && (
          <Button size="sm" onClick={onLink}>
            <QrCode aria-hidden /> Connect
          </Button>
        )}
        <Button size="icon" variant="ghost" disabled={remove.isPending} onClick={() => setConfirm(true)} aria-label={`Remove ${n.name}`} title="Remove">
          {remove.isPending ? <Loader2 className="animate-spin" /> : <Trash2 aria-hidden />}
        </Button>
      </div>
      <Uses n={n} />
      {problem && <p className={cn('basis-full', remove.isError ? 'text-danger' : 'text-warn-ink')}>{problem}</p>}
      <ConfirmDialog
        tone="day"
        open={confirm}
        onOpenChange={setConfirm}
        title={`Remove “${n.name}”?`}
        body="The number is unlinked and deleted from OpenWA, including for anything else that uses it there. Messages still waiting to go out from it will fail. The WhatsApp account itself isn’t touched."
        confirmLabel="Remove number"
        onConfirm={() => remove.mutate()}
      />
    </li>
  );
}

/** Shows the QR code and follows the number until the phone has scanned it. */
function LinkNumber({ id, starting, startError, onRestart, onClose }: { id: string; starting: boolean; startError: string | null; onRestart: () => void; onClose: () => void }) {
  const qc = useQueryClient();
  const live = useQuery({
    queryKey: ['whatsapp-number', id],
    queryFn: async () => {
      const n = await proxmoxApi.whatsappNumber(id);
      if (n.status === 'ready') qc.invalidateQueries({ queryKey: ['whatsapp'] });
      return n;
    },
    refetchInterval: (q) => (q.state.data?.status === 'ready' ? false : 2500),
    gcTime: 0, // a QR code is a credential: don't keep it around
  });
  const n = live.data;

  if (n?.status === 'ready')
    return (
      <div className="space-y-4">
        <p role="status" className="flex items-center gap-2 text-ok">
          <Check className="h-5 w-5 motion-safe:animate-check-pop" aria-hidden /> Connected{n.phone && <span className="data">as +{n.phone}</span>}
        </p>
        <div className="flex justify-end">
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    );

  const stopped = !starting && n !== undefined && isStopped(n.status);
  const problem = stopped ? (startError ?? n.lastError ?? 'The number isn’t connecting.') : n?.status === 'action_required' ? (n.lastError ?? 'OpenWA needs attention on this number.') : live.isError ? explain(live.error) : null;
  return (
    <div className="grid gap-6 sm:grid-cols-[14rem_minmax(0,1fr)]">
      {/* A QR code must stay dark on white to scan, whatever the theme. */}
      <div className="grid aspect-square w-full max-w-56 place-items-center overflow-hidden rounded-md border border-line bg-surface-2">
        {n?.qr ? (
          <img src={n.qr} alt="QR code to scan with WhatsApp" className="h-full w-full bg-[white] object-contain p-2 [image-rendering:pixelated]" />
        ) : (
          <p role="status" className="flex flex-col items-center gap-2 px-4 text-center text-sm text-ink-2">
            {stopped ? (
              'No code yet'
            ) : (
              <>
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> {n?.status === 'authenticating' ? 'Scanned, signing in…' : 'Getting the code. This can take a minute.'}
              </>
            )}
          </p>
        )}
      </div>
      <div className="space-y-4 text-sm">
        <ol className="list-decimal space-y-2 pl-5">
          <li>Open WhatsApp on the phone that has this number.</li>
          <li>Go to Settings, then Linked devices.</li>
          <li>Tap Link a device and point the phone at the code.</li>
        </ol>
        <p className="text-ink-2">The code changes by itself every so often. Keep the phone online; it stays the owner of the account.</p>
        {problem && <Alert>{problem}</Alert>}
        {stopped && (
          <Button onClick={onRestart}>
            <RotateCw aria-hidden /> Try again
          </Button>
        )}
      </div>
    </div>
  );
}

/* ── Sent messages ──────────────────────────────────────────────────────── */

const SEND_STATUS: Record<WhatsAppSendStatus, { label: string; tone: string }> = {
  queued: { label: 'Waiting', tone: 'text-ink-2' },
  sent: { label: 'Sent', tone: 'text-ok' },
  failed: { label: 'Failed', tone: 'text-danger' },
  unknown: { label: 'Not sure', tone: 'text-warn-ink' },
  skipped: { label: 'Skipped', tone: 'text-ink-2' },
  cancelled: { label: 'Stopped', tone: 'text-ink-2' },
};

function Sent({ state }: { state: WhatsAppState }) {
  const list = useQuery({
    queryKey: ['whatsapp-messages'],
    queryFn: () => proxmoxApi.whatsappMessages(),
    refetchInterval: (q) => (q.state.data?.some((b) => b.counts.queued) ? 4000 : 60_000),
  });
  return (
    <section className={cn(panel, 'overflow-hidden')} aria-labelledby="wa-sent">
      <h2 id="wa-sent" className="border-b border-line px-4 py-3 font-semibold sm:px-5">
        Messages
      </h2>
      {list.isError ? (
        <div className="p-4 sm:p-5">
          <Alert>{explain(list.error)}</Alert>
        </div>
      ) : !list.data ? (
        <p className="px-5 py-10 text-center text-ink-2">Loading messages…</p>
      ) : list.data.length === 0 ? (
        <p className="px-5 py-10 text-center text-ink-2">Nothing sent yet. Messages and their results appear here.</p>
      ) : (
        <ul className="divide-y divide-line">
          {list.data.map((b) => (
            <BroadcastRow key={b.id} b={b} state={state} />
          ))}
        </ul>
      )}
    </section>
  );
}

function BroadcastRow({ b, state }: { b: WhatsAppBroadcast; state: WhatsAppState }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const act = useMutation({
    mutationFn: async (what: 'cancel' | 'retry') => void (await (what === 'cancel' ? proxmoxApi.cancelWhatsApp(b.id) : proxmoxApi.retryWhatsApp(b.id))),
    onSettled: () => qc.invalidateQueries({ queryKey: ['whatsapp-messages'] }),
  });
  const { queued = 0, sent = 0, failed = 0, unknown = 0, skipped = 0, cancelled = 0 } = b.counts;
  const total = queued + sent + failed + unknown + skipped + cancelled;
  const who = useQuery({
    // counts in the key: the open list follows the sending
    queryKey: ['whatsapp-recipients', b.id, b.counts],
    queryFn: () => proxmoxApi.whatsappRecipients(b.id),
    enabled: open,
    placeholderData: (prev) => prev,
  });
  const from = state.numbers.find((n) => n.id === b.session_id);
  const hold = !queued || state.error ? null : from && !from.on ? `Waiting: “${b.session_name}” is switched off.` : from && from.status !== 'ready' ? `Waiting for “${b.session_name}” to be connected.` : state.paused[b.session_id] ? `On hold: ${state.paused[b.session_id].reason}` : null;
  const rest = [failed && `${failed} failed`, unknown && `${unknown} not sure`, skipped && `${skipped} skipped`, cancelled && `${cancelled} stopped`].filter(Boolean).join(', ');

  return (
    <li className="px-4 py-3 text-sm sm:px-5">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="group flex min-w-0 flex-1 basis-64 items-start gap-2 rounded-control text-left">
          <ChevronRight className={cn('mt-0.5 h-4 w-4 shrink-0 text-ink-2 transition-transform duration-150', open && 'rotate-90')} aria-hidden />
          <span className="min-w-0">
            <span className={cn('block whitespace-pre-line [overflow-wrap:anywhere] group-hover:text-ink', !open && 'line-clamp-2')}>{b.body}</span>
            <span className="mt-1 block text-xs text-ink-2">
              From {b.session_name}, {new Date(b.created_at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}, by {b.created_by}
              {b.fees && '. Fee reminder, visible to owners only'}
            </span>
          </span>
        </button>
        <div className="w-44">
          <p className="font-medium" aria-live={queued ? 'polite' : undefined}>
            {queued ? <><span className="data">{total - queued}</span> of <span className="data">{total}</span> done</> : `Sent to ${plural(sent, 'student')}`}
          </p>
          {rest && <p className={cn('text-xs', failed || unknown ? 'text-warn-ink' : 'text-ink-2')}>{rest}</p>}
        </div>
        {queued > 0 && (
          <Button size="sm" disabled={act.isPending} onClick={() => act.mutate('cancel')}>
            <Square aria-hidden /> Stop the rest
          </Button>
        )}
        {queued === 0 && failed > 0 && !b.fees && (
          <Button size="sm" disabled={act.isPending} onClick={() => act.mutate('retry')}>
            <RotateCw aria-hidden /> Try failed again
          </Button>
        )}
      </div>
      {hold && <p className="mt-2 pl-6 text-warn-ink">{hold}</p>}
      {act.isError && (
        <p role="alert" className="mt-2 pl-6 text-danger">
          {explain(act.error)}
        </p>
      )}
      {open && (
        <div className="mt-3 pl-6">
          {who.isError ? (
            <Alert>{explain(who.error)}</Alert>
          ) : !who.data ? (
            <p className="text-ink-2">Loading students…</p>
          ) : (
            <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-md border border-line">
              {who.data.map((r, i) => (
                <li key={i} className="flex flex-wrap gap-x-4 gap-y-0.5 px-3 py-2">
                  <span className="data min-w-0 flex-1 basis-32 truncate">{r.userid.replace(/@pve$/, '')}</span>
                  <span className="data text-ink-2">+{r.phone}</span>
                  <span className={cn('w-16', SEND_STATUS[r.status].tone)}>{SEND_STATUS[r.status].label}</span>
                  {r.error && <span className="basis-full text-xs text-ink-2">{r.error}</span>}
                  {r.body && <span className="basis-full whitespace-pre-line text-xs text-ink-2">{r.body}</span>}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-ink-2">Sent means WhatsApp took the message, not that it was read.</p>
        </div>
      )}
    </li>
  );
}

/* ── Gateway ────────────────────────────────────────────────────────────── */

function GatewayPanel({ state }: { state: WhatsAppState }) {
  const qc = useQueryClient();
  const [url, setUrl] = useState(state.url || 'http://openwa:2785');
  const [apiKey, setApiKey] = useState('');
  const [confirmOff, setConfirmOff] = useState(false);
  const save = useMutation({
    mutationFn: (g: { url: string; apiKey: string }) => proxmoxApi.saveWhatsAppGateway(g.url, g.apiKey),
    onSuccess: () => {
      setApiKey('');
      qc.invalidateQueries({ queryKey: ['whatsapp'] });
    },
  });
  const moved = url.trim() !== state.url;

  return (
    <details className={cn(panel, 'group')} open={!state.configured || Boolean(state.error)}>
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 sm:px-5 [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-ink-2 transition-transform duration-150 group-open:rotate-90" />
        <h2 className="font-semibold">{state.configured ? 'OpenWA connection' : 'Set up WhatsApp'}</h2>
        {state.configured && <span className="data ml-auto min-w-0 truncate text-sm text-ink-2">{state.url}</span>}
      </summary>
      <form
        className="space-y-4 border-t border-line px-4 py-4 sm:px-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ url: url.trim(), apiKey: apiKey.trim() });
        }}
      >
        <p className="max-w-prose text-sm text-ink-2">
          Messages go through{' '}
          <a href="https://github.com/rmyndharis/OpenWA" target="_blank" rel="noreferrer" className="text-accent-ink underline underline-offset-2">
            OpenWA
          </a>
          , a WhatsApp gateway you run yourself. It comes with this app: set <span className="data">OPENWA_API_KEY</span> in <span className="data">.env</span>, then start it with{' '}
          <span className="data inline-block">docker compose --profile whatsapp up -d</span>. The steps are in the README.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="wa-url" className="field-label">
              OpenWA address
            </label>
            <input id="wa-url" className="field data" spellCheck={false} required value={url} onChange={(e) => setUrl(e.target.value)} />
          </div>
          <div>
            <label htmlFor="wa-key" className="field-label">
              API key
            </label>
            <input
              id="wa-key"
              type="password"
              autoComplete="off"
              className="field data"
              required={!state.configured || moved}
              placeholder={state.configured && !moved ? 'Leave empty to keep the current key' : undefined}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
          </div>
        </div>
        {save.isError && <Alert>{explain(save.error)}</Alert>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={save.isPending || (state.configured && !moved && !apiKey.trim())}>
            {save.isPending && <Loader2 className="animate-spin" />}
            Check and save
          </Button>
          {state.configured && (
            <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => setConfirmOff(true)}>
              Turn WhatsApp off
            </Button>
          )}
        </div>
      </form>
      <ConfirmDialog
        tone="day"
        open={confirmOff}
        onOpenChange={setConfirmOff}
        title="Turn WhatsApp off?"
        body="The address and API key are removed here. Messages still waiting are held, and fail after 24 hours. Your numbers stay linked in OpenWA."
        confirmLabel="Turn off"
        onConfirm={() => save.mutate({ url: '', apiKey: '' })}
      />
    </details>
  );
}

/* ── Notification channels & Meta Cloud API ─────────────────────────────── */

function NotificationChannelsPanel() {
  const qc = useQueryClient();
  const cfg = useQuery({
    queryKey: ['notification-settings'],
    queryFn: () => proxmoxApi.notificationSettings(),
  });
  const [phoneNumberId, setPhoneNumberId] = useState<string | null>(null);
  const [businessAccountId, setBusinessAccountId] = useState<string | null>(null);
  const [accessToken, setAccessToken] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const save = useMutation({
    mutationFn: (patch: NotificationSettingsPatch) => proxmoxApi.saveNotificationSettings(patch),
    onSuccess: (next) => {
      qc.setQueryData(['notification-settings'], next);
      setAccessToken('');
      setPhoneNumberId(null);
      setBusinessAccountId(null);
    },
  });

  if (cfg.isError) return <Alert>{explain(cfg.error)}</Alert>;
  if (!cfg.data) return null;

  const { events, whatsappDriver, whatsappCloud } = cfg.data;
  const shownPhoneId = phoneNumberId ?? whatsappCloud.phoneNumberId;
  const shownBusinessId = businessAccountId ?? whatsappCloud.businessAccountId;
  const phoneMoved = shownPhoneId.trim() !== whatsappCloud.phoneNumberId;

  return (
    <details className={cn(panel, 'group')} open>
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 sm:px-5 [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-ink-2 transition-transform duration-150 group-open:rotate-90" />
        <h2 className="font-semibold">Notification channels &amp; Cloud API</h2>
        <span className="data ml-auto text-xs text-ink-2">
          {whatsappDriver === 'cloud_api' ? 'Meta Cloud API' : 'OpenWA'}
        </span>
      </summary>

      <div className="space-y-6 border-t border-line px-4 py-4 text-sm sm:px-5">
        <div>
          <p className="max-w-prose text-ink-2">
            Choose which alerts show under a student’s bell and which also queue a WhatsApp message. Students who stopped WhatsApp messages never receive them there.
          </p>
          <div className="mt-3 overflow-x-auto rounded-md border border-line">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-surface-2 text-xs text-ink-2">
                <tr>
                  <th className="px-3 py-2 font-medium">Event</th>
                  <th className="w-24 px-3 py-2 text-center font-medium">In-app</th>
                  <th className="w-28 px-3 py-2 text-center font-medium">WhatsApp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {events.map((ev) => (
                  <tr key={ev.event}>
                    <td className="px-3 py-2">
                      <span className="font-medium">{ev.label}</span>
                      <span className="data ml-2 text-xs text-ink-2">{ev.event}</span>
                    </td>
                    <td className="px-3 py-2 text-center">
                      <input
                        type="checkbox"
                        className="h-4 w-4 cursor-pointer align-middle"
                        aria-label={`${ev.label}: In-app`}
                        checked={ev.inApp}
                        disabled={save.isPending}
                        onChange={(e) =>
                          save.mutate({
                            notifications: { [ev.event]: { inApp: e.target.checked, whatsapp: ev.whatsapp } },
                          })
                        }
                      />
                    </td>
                    <td className="px-3 py-2 text-center">
                      <input
                        type="checkbox"
                        className="h-4 w-4 cursor-pointer align-middle"
                        aria-label={`${ev.label}: WhatsApp`}
                        checked={ev.whatsapp}
                        disabled={save.isPending}
                        onChange={(e) =>
                          save.mutate({
                            notifications: { [ev.event]: { inApp: ev.inApp, whatsapp: e.target.checked } },
                          })
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="space-y-4 border-t border-line pt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-semibold">Outgoing WhatsApp driver</h3>
              <p className="mt-0.5 max-w-prose text-ink-2">
                OpenWA sends from the linked numbers above and still runs the two-way Desk. Meta Cloud API sends outgoing alerts through the official Graph API v20.0.
              </p>
            </div>
            <SegmentedControl
              size="sm"
              ariaLabel="Outgoing WhatsApp driver"
              value={whatsappDriver}
              onChange={(next: WhatsAppDriverName) => save.mutate({ whatsappDriver: next })}
              options={[
                { value: 'openwa', label: 'OpenWA' },
                { value: 'cloud_api', label: 'Meta Cloud API' },
              ]}
            />
          </div>

          <form
            className="space-y-3 rounded-md border border-line bg-surface-2 p-3.5 sm:p-4"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate({
                whatsappCloud: {
                  phoneNumberId: shownPhoneId.trim(),
                  accessToken: accessToken.trim(),
                  businessAccountId: shownBusinessId.trim(),
                },
              });
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">Meta Cloud API credentials</span>
              <span className={cn('text-xs', whatsappCloud.configured ? 'text-ok' : 'text-ink-2')}>
                {whatsappCloud.configured ? 'Configured' : 'Not configured'}
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="cloud-phone-id" className="field-label">
                  Phone Number ID
                </label>
                <input
                  id="cloud-phone-id"
                  className="field data"
                  placeholder="123456789012345"
                  pattern="\d{5,25}"
                  title="5 to 25 digits from Meta App Dashboard"
                  required
                  value={shownPhoneId}
                  onChange={(e) => setPhoneNumberId(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="cloud-token" className="field-label">
                  Access token
                </label>
                <input
                  id="cloud-token"
                  type="password"
                  autoComplete="off"
                  className="field data"
                  required={!whatsappCloud.tokenSaved || phoneMoved}
                  placeholder={whatsappCloud.tokenSaved && !phoneMoved ? 'Leave empty to keep saved token' : 'EAAB…'}
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="cloud-waba-id" className="field-label">
                  Business Account ID (optional)
                </label>
                <input
                  id="cloud-waba-id"
                  className="field data"
                  placeholder="987654321098765"
                  pattern="\d{5,25}"
                  title="5 to 25 digits"
                  value={shownBusinessId}
                  onChange={(e) => setBusinessAccountId(e.target.value)}
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" variant="primary" disabled={save.isPending}>
                {save.isPending && <Loader2 className="animate-spin" />}
                Save Cloud API
              </Button>
              {whatsappCloud.configured && (
                <Button type="button" size="sm" variant="ghost" disabled={save.isPending} onClick={() => setConfirmClear(true)}>
                  Clear credentials
                </Button>
              )}
            </div>
          </form>
        </div>

        {save.isError && <Alert>{explain(save.error)}</Alert>}
      </div>

      <ConfirmDialog
        tone="day"
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title="Remove Meta Cloud API credentials?"
        body="The saved Phone Number ID and encrypted access token are deleted, and outgoing WhatsApp messages switch back to OpenWA."
        confirmLabel="Clear credentials"
        onConfirm={() => save.mutate({ whatsappCloud: { clear: true } })}
      />
    </details>
  );
}
