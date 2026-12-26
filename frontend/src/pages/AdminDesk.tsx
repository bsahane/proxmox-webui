import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, ChevronRight, History, Loader2, RotateCw, Send, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { plural, useWhatsApp } from '@/lib/updates';
import { cn } from '@/lib/utils';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { AiProvider, DeskChat, DeskState, StudyHelp } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';

const nameOf = (c: DeskChat) => c.lead?.name || c.name || (c.phone ? `+${c.phone}` : 'Number hidden');
const when = (iso: string) => {
  const d = new Date(iso);
  const today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString([], today ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

export default function AdminDesk() {
  const desk = useQuery({ queryKey: ['desk'], queryFn: () => proxmoxApi.desk(), refetchInterval: 5000 });
  const wa = useWhatsApp();
  const [openId, setOpenId] = useState<number | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  if (desk.error && !desk.data)
    return (
      <div className="mt-6">
        <Alert>{explain(desk.error)}</Alert>
      </div>
    );
  if (!desk.data || !wa.data) return <Loading>Loading the desk…</Loading>;

  const { chats, on, aiReady, facts, error } = desk.data;
  const numbers = wa.data.numbers;
  const several = numbers.filter((n) => n.on && n.desk).length > 1;
  const drafts = (c: DeskChat) => aiReady && facts !== '' && numbers.some((n) => n.id === c.session_id && n.ai);
  const sendsItself = (c: DeskChat) => drafts(c) && numbers.some((n) => n.id === c.session_id && n.auto);
  const auto = numbers.filter((n) => n.auto).map((n) => `“${n.name}”`);
  const numberOf = (c: DeskChat) => (several ? numbers.find((n) => n.id === c.session_id)?.name : undefined);
  const waiting = chats.filter((c) => c.waiting).length;
  const open = chats.find((c) => c.id === openId);

  return (
    <div className="mt-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-64 max-w-prose flex-1 text-ink-2">
          People who write to your enquiry numbers appear here with a reply drafted from your class details.{' '}
          {auto.length ? `On ${auto.join(', ')}, AI sends replies your class details fully cover. The rest wait for you.` : 'Nothing is sent until you press Send.'}
        </p>
        <Button size="sm" variant="secondary" onClick={() => setReviewOpen(true)}>
          <History aria-hidden /> AI-sent review
        </Button>
      </div>
      {error && <Alert>New messages can’t be fetched right now. {error}</Alert>}
      {on && (!aiReady || !facts) && (
        <p role="status" className="rounded-md border border-line bg-surface-2 px-3 py-2.5 text-sm text-ink-2">
          Replies aren’t drafted yet: add {[!facts && 'your class details', !aiReady && 'an AI provider'].filter(Boolean).join(' and ')} below. You can still write replies yourself.
        </p>
      )}
      {!on && (
        <p role="status" className="rounded-md border border-line bg-surface-2 px-3 py-2.5 text-sm text-ink-2">
          The desk isn’t collecting chats. Tick “Collect chats on the Desk” for a number under{' '}
          <Link to="/admin/whatsapp" className="text-accent-ink underline underline-offset-2">
            WhatsApp
          </Link>
          .
        </p>
      )}
      {on && (
        <section className={cn(panel, 'overflow-hidden lg:grid lg:grid-cols-[20rem_minmax(0,1fr)]')} aria-label="Enquiries">
          <div className={cn('min-w-0 lg:block lg:border-r lg:border-line', open && 'hidden')}>
            <h2 className="border-b border-line px-4 py-3 font-semibold">{waiting ? `${plural(waiting, 'chat')} waiting` : 'Nobody is waiting'}</h2>
            {chats.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-ink-2">No enquiries yet. New messages show up here within a few seconds.</p>
            ) : (
              <ul className="divide-y divide-line lg:max-h-[36rem] lg:overflow-y-auto">
                {chats.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      aria-current={c.id === openId ? 'true' : undefined}
                      onClick={() => setOpenId(c.id)}
                      className={cn('block w-full px-4 py-3 text-left text-sm transition-colors hover:bg-surface-2 focus-visible:-outline-offset-2', c.id === openId && 'bg-surface-2')}
                    >
                      <span className="flex items-baseline justify-between gap-3">
                        <span className={cn('min-w-0 truncate', c.waiting ? 'font-semibold' : 'text-ink-2')}>{nameOf(c)}</span>
                        <span className="data shrink-0 text-xs text-ink-2">{when(c.last_at)}</span>
                      </span>
                      <span className="mt-0.5 block truncate text-ink-2">
                        {c.last_from_me && (c.last_by_ai ? 'AI: ' : 'You: ')}
                        {c.last_body}
                      </span>
                      <ChatNote c={c} number={numberOf(c)} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {open ? (
            <Chat key={open.id} c={open} number={numberOf(open)} drafting={drafts(open)} auto={sendsItself(open)} onClose={() => setOpenId(null)} />
          ) : (
            <p className="hidden place-items-center px-6 py-16 text-center text-ink-2 lg:grid">Pick a chat to read it and answer.</p>
          )}
        </section>
      )}
      <ClassDetails saved={facts} />
      <CourseHelp saved={desk.data.study} autoNumbers={auto} />
      <AiSettings desk={desk.data} />
      <AutoSentReviewModal
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        chatIds={new Set(chats.map((c) => c.id))}
        onOpenChat={(chatId) => {
          setOpenId(chatId);
          setReviewOpen(false);
        }}
      />
    </div>
  );
}

function AutoSentReviewModal({
  open,
  onOpenChange,
  chatIds,
  onOpenChat,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  chatIds: Set<number>;
  onOpenChat: (chatId: number) => void;
}) {
  const autoSent = useQuery({
    queryKey: ['desk-auto-sent'],
    queryFn: () => proxmoxApi.deskAutoSent(),
    enabled: open,
  });

  return (
    <Modal open={open} onOpenChange={onOpenChange} title="AI-sent replies review (newest 50)">
      <div className="space-y-4">
        <p className="text-xs text-ink-2">
          Weekly quality audit of the most recent replies sent automatically by AI, paired with the incoming WhatsApp message that triggered each one.
        </p>
        {autoSent.isError ? (
          <Alert>{explain(autoSent.error)}</Alert>
        ) : !autoSent.data ? (
          <Loading>Loading auto-sent replies…</Loading>
        ) : autoSent.data.length === 0 ? (
          <p className="rounded-md border border-line bg-surface-2 px-4 py-8 text-center text-sm text-ink-2">
            No replies have been auto-sent by AI yet.
          </p>
        ) : (
          <ol className="max-h-[60vh] space-y-3 overflow-y-auto pr-1 text-sm">
            {autoSent.data.map((item) => {
              const who = item.name || (item.phone ? `+${item.phone}` : `Chat #${item.chat_id}`);
              const canJump = chatIds.has(item.chat_id);
              return (
                <li key={item.id} className="space-y-2 rounded-md border border-line bg-surface-2/40 p-3.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-ink-2">
                    <span className="font-semibold text-ink">{who}</span>
                    <div className="flex items-center gap-2">
                      <span className="data">{when(item.at)}</span>
                      {canJump && (
                        <button
                          type="button"
                          onClick={() => onOpenChat(item.chat_id)}
                          className="font-medium text-accent-ink underline underline-offset-2"
                        >
                          Open chat
                        </button>
                      )}
                    </div>
                  </div>
                  {item.prompt_body && (
                    <div className="rounded border border-line bg-surface px-3 py-2 text-xs">
                      <p className="font-medium text-ink-2">Incoming message:</p>
                      <p className="mt-0.5 whitespace-pre-line text-ink [overflow-wrap:anywhere]">
                        {item.prompt_body}
                      </p>
                    </div>
                  )}
                  <div className="rounded border border-accent/35 bg-accent-soft/25 px-3 py-2 text-xs">
                    <p className="font-medium text-accent-ink">AI auto-sent reply:</p>
                    <p className="mt-0.5 whitespace-pre-line text-ink [overflow-wrap:anywhere]">
                      {item.body}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        <div className="flex justify-end">
          <Button size="sm" variant="secondary" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function ChatNote({ c, number }: { c: DeskChat; number?: string }) {
  const bits = [number, c.userid && 'Student', c.lead?.course, c.muted && 'You handle this one'].filter(Boolean).join(' · ');
  const state = !c.waiting ? null : c.draft_error ? { text: 'No draft', tone: 'text-danger' } : c.check_reason ? { text: 'Check before sending', tone: 'text-warn-ink' } : c.draft ? { text: 'Draft ready', tone: 'text-ok' } : null;
  if (!bits && !state) return null;
  return (
    <span className="mt-1 flex flex-wrap gap-x-3 text-xs text-ink-2">
      {state && <span className={cn('font-medium', state.tone)}>{state.text}</span>}
      {bits && <span>{bits}</span>}
    </span>
  );
}

/* ── One chat ───────────────────────────────────────────────────────────── */

function Chat({ c, number, drafting, auto, onClose }: { c: DeskChat; number?: string; drafting: boolean; auto: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [typed, setTyped] = useState<string | null>(null); // null = show the draft as it is
  const [confirm, setConfirm] = useState(false);
  const end = useRef<HTMLLIElement>(null);
  const messages = useQuery({
    queryKey: ['desk-chat', c.id, c.last_id], // follows the list: a new message there loads it here
    queryFn: () => proxmoxApi.deskMessages(c.id),
    placeholderData: (prev) => prev,
  });
  const shown = messages.data?.[messages.data.length - 1]?.id;
  useEffect(() => {
    const list = end.current?.parentElement;
    if (list) list.scrollTop = list.scrollHeight;
  }, [shown]);

  const refresh = () => qc.invalidateQueries({ queryKey: ['desk'] });
  const send = useMutation({
    // Sent against the newest message on screen, not the newest one known.
    mutationFn: (text: string) => proxmoxApi.replyFromDesk(c.id, text, shown ?? 0),
    onSuccess: () => setTyped(null),
    onSettled: refresh,
  });
  const change = useMutation({
    mutationFn: (what: 'mute' | 'unmute' | 'done' | 'redraft' | 'handover') => proxmoxApi.changeDeskChat(c.id, what),
    onSuccess: (_r, what) => what === 'redraft' && setTyped(null),
    onSettled: refresh,
  });
  const remove = useMutation({ mutationFn: () => proxmoxApi.deleteDeskChat(c.id), onSuccess: onClose, onSettled: refresh });

  const text = typed ?? c.draft ?? '';
  const writing = drafting && c.waiting && !c.muted && !c.drafted;
  const problem = send.error ?? change.error ?? remove.error;
  const facts = [c.phone && `+${c.phone}`, c.userid && `student ${c.userid.replace(/@pve$/, '')}`, c.lead?.course && `asked about ${c.lead.course}`, c.lead?.note, number && `wrote to ${number}`].filter(Boolean).join(', ');

  return (
    <div className="flex min-w-0 flex-col">
      <header className="flex items-start gap-2 border-b border-line px-4 py-3">
        <Button size="icon" variant="ghost" className="lg:hidden" onClick={onClose} aria-label="Back to all chats">
          <ArrowLeft aria-hidden />
        </Button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold">{nameOf(c)}</h2>
          {facts && <p className="text-sm text-ink-2 [overflow-wrap:anywhere]">{facts}</p>}
        </div>
        <Button size="icon" variant="ghost" disabled={remove.isPending} onClick={() => setConfirm(true)} aria-label="Delete this chat" title="Delete this chat">
          <Trash2 aria-hidden />
        </Button>
      </header>

      {messages.isError ? (
        <div className="p-4">
          <Alert>{explain(messages.error)}</Alert>
        </div>
      ) : !messages.data ? (
        <p className="px-4 py-10 text-center text-sm text-ink-2">Loading messages…</p>
      ) : (
        <ol className="max-h-[24rem] min-h-40 space-y-3 overflow-y-auto px-4 py-4 text-sm" aria-label="Messages" tabIndex={0}>
          {messages.data.map((m) => (
            <li key={m.id} className={cn('flex flex-col', m.from_me ? 'items-end' : 'items-start')}>
              <p className={cn('max-w-[85%] whitespace-pre-line rounded-md border border-line px-3 py-2 [overflow-wrap:anywhere]', m.from_me ? 'bg-surface' : 'bg-surface-2')}>{m.body}</p>
              <p className="mt-1 text-xs text-ink-2">
                {m.from_me ? (m.sent_by ? `Sent by ${m.sent_by}` : 'Sent from this number') : 'Them'}, {when(m.at)}
              </p>
            </li>
          ))}
          <li ref={end} aria-hidden />
        </ol>
      )}

      <form
        className="space-y-3 border-t border-line px-4 py-4"
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(text.trim());
        }}
      >
        {auto && !c.muted && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm text-ink-2">
            <p>{c.taken_over ? 'AI only drafts here, because someone replied by hand.' : 'AI answers here by itself. It stops when you reply.'}</p>
            {c.taken_over && (
              <Button type="button" disabled={change.isPending} onClick={() => change.mutate('handover')}>
                Let AI answer again
              </Button>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <label htmlFor="desk-reply" className="field-label">
            {c.draft && typed === null ? 'Drafted reply' : 'Your reply'}
          </label>
          {writing && (
            <p role="status" className="flex items-center gap-2 text-sm text-ink-2">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Writing a draft…
            </p>
          )}
        </div>
        {c.check_reason && c.waiting && <p className="text-sm text-warn-ink">Check first: {c.check_reason}</p>}
        {c.draft_error && c.waiting && <p className="text-sm text-danger">{c.draft_error}</p>}
        <textarea id="desk-reply" className="field min-h-28 py-2" rows={5} maxLength={3500} value={text} onChange={(e) => setTyped(e.target.value)} />
        {problem && <Alert>{explain(problem)}</Alert>}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary" disabled={!text.trim() || send.isPending || !shown || messages.isPlaceholderData}>
            {send.isPending ? <Loader2 className="animate-spin" /> : <Send aria-hidden />} Send
          </Button>
          {drafting && !c.last_from_me && !c.muted && !writing && (
            <Button type="button" disabled={change.isPending} onClick={() => change.mutate('redraft')}>
              <RotateCw aria-hidden /> Draft again
            </Button>
          )}
          {c.waiting && (
            <Button type="button" disabled={change.isPending} onClick={() => change.mutate('done')}>
              <Check aria-hidden /> No reply needed
            </Button>
          )}
          {(drafting || c.muted) && (
            <Button type="button" variant="ghost" disabled={change.isPending} onClick={() => change.mutate(c.muted ? 'unmute' : 'mute')}>
              {c.muted ? 'Draft replies again' : 'Stop drafting here'}
            </Button>
          )}
        </div>
      </form>
      <ConfirmDialog
        tone="day"
        open={confirm}
        onOpenChange={setConfirm}
        title={`Delete the chat with ${nameOf(c)}?`}
        body="Its messages and details are erased from this app. The chat stays in WhatsApp on your phone. If they write again, it starts fresh here."
        confirmLabel="Delete chat"
        onConfirm={() => remove.mutate()}
      />
    </div>
  );
}

/* ── Settings ───────────────────────────────────────────────────────────── */

const EXAMPLE = `Courses: RHCSA (8 weeks), RHCE (6 weeks)
Fees: …
Batches: weekdays 7–9 pm, weekends 10 am–1 pm
Next start dates: …
Mode: classroom and online. Address: …
Common questions: …`;

const fold = (title: string) => (
  <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 sm:px-5 [&::-webkit-details-marker]:hidden">
    <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-ink-2 transition-transform duration-150 group-open:rotate-90" />
    <h2 className="font-semibold">{title}</h2>
  </summary>
);

function ClassDetails({ saved }: { saved: string }) {
  const qc = useQueryClient();
  const [facts, setFacts] = useState(saved);
  const save = useMutation({ mutationFn: () => proxmoxApi.saveDeskFacts(facts), onSuccess: () => qc.invalidateQueries({ queryKey: ['desk'] }) });
  return (
    <details className={cn(panel, 'group')} open={!saved || undefined}>
      {fold('Class details')}
      <form
        className="space-y-4 border-t border-line px-4 py-4 sm:px-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div>
          <label htmlFor="desk-facts" className="field-label">
            What the AI may tell people
          </label>
          <textarea id="desk-facts" className="field min-h-48 py-2" rows={10} maxLength={20000} placeholder={EXAMPLE} value={facts} onChange={(e) => setFacts(e.target.value)} />
          <p className="mt-2 max-w-prose text-sm text-ink-2">About the class, drafts use only what you write here. For anything missing, the draft says you will confirm it.</p>
        </div>
        {save.isError && <Alert>{explain(save.error)}</Alert>}
        <div className="flex items-center gap-2">
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {save.isPending && <Loader2 className="animate-spin" />} Save details
          </Button>
          {save.isSuccess && facts.trim() === saved && (
            <p role="status" className="text-sm text-ok">
              Saved
            </p>
          )}
        </div>
      </form>
    </details>
  );
}

const STUDY_MODES = [
  { id: 'off', label: 'Off', text: 'Course questions wait for you.' },
  { id: 'draft', label: 'Draft an answer for me', text: 'You read it and press Send.' },
  { id: 'auto', label: 'Answer automatically', text: 'Only on numbers that send AI replies automatically. On others, you press Send.' },
] as const;

const STUDY_EXAMPLE = `Help with: RHCSA and RHCE topics (users, permissions, LVM, SELinux, systemd, networking, Ansible)
Teach on: RHEL 10
For practice exam tasks: give a hint and the man page to read, not the full solution
Don't help with: other subjects, other people's servers`;

function CourseHelp({ saved, autoNumbers }: { saved: StudyHelp; autoNumbers: string[] }) {
  const qc = useQueryClient();
  const [mode, setMode] = useState(saved.mode);
  const [rules, setRules] = useState(saved.rules);
  const save = useMutation({ mutationFn: () => proxmoxApi.saveStudyHelp({ mode, rules }), onSuccess: () => qc.invalidateQueries({ queryKey: ['desk'] }) });
  const isSaved = mode === saved.mode && rules.trim() === saved.rules;
  return (
    <details className={cn(panel, 'group')}>
      {fold(`Course help for students: ${STUDY_MODES.find((m) => m.id === saved.mode)?.label.toLowerCase()}`)}
      <form
        className="space-y-5 border-t border-line px-4 py-4 sm:px-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <fieldset className="space-y-2">
          <legend className="field-label">When a student asks about the course subject</legend>
          {STUDY_MODES.map((m) => (
            <label key={m.id} className="flex cursor-pointer items-start gap-2 text-sm">
              <input type="radio" name="study-mode" className="mt-1" checked={mode === m.id} onChange={() => setMode(m.id)} />
              <span>
                <span className="block font-medium">{m.label}</span>
                <span className="text-ink-2">{m.text}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {mode === 'auto' && autoNumbers.length === 0 && <p className="text-sm text-warn-ink">No number sends AI replies automatically yet, so these answers will wait for you.</p>}
        <div>
          <label htmlFor="study-rules" className="field-label">
            Courses and rules
          </label>
          <textarea id="study-rules" className="field min-h-32 py-2" rows={6} maxLength={20000} required={mode !== 'off'} placeholder={STUDY_EXAMPLE} value={rules} onChange={(e) => setRules(e.target.value)} />
          <p className="mt-2 max-w-prose text-sm text-ink-2">
            Only people whose WhatsApp number is saved under Students get course help. These answers come from the AI’s own knowledge, so they can be wrong. To stop it for one student, press “Stop drafting here” in their chat.
          </p>
        </div>
        {save.isError && <Alert>{explain(save.error)}</Alert>}
        <div className="flex items-center gap-2">
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {save.isPending && <Loader2 className="animate-spin" />} Save course help
          </Button>
          {save.isSuccess && isSaved && (
            <p role="status" className="text-sm text-ok">
              Saved
            </p>
          )}
        </div>
      </form>
    </details>
  );
}

function AiSettings({ desk }: { desk: DeskState }) {
  const [opened, setOpened] = useState(!desk.aiReady); // the form asks the provider for its models, so not before it is looked at
  const [id, setId] = useState(desk.provider);
  const p = desk.providers.find((x) => x.id === id) ?? desk.providers[0];
  const active = desk.providers.find((x) => x.id === desk.provider);
  return (
    <details className={cn(panel, 'group')} open={!desk.aiReady || undefined} onToggle={(e) => e.currentTarget.open && setOpened(true)}>
      {fold(desk.aiReady && active ? `AI: ${active.label}, ${active.model}` : 'AI provider')}
      <div className="space-y-5 border-t border-line px-4 py-4 sm:px-5">
        <div>
          <label htmlFor="ai-provider" className="field-label">
            Provider
          </label>
          <select id="ai-provider" className="field w-80 max-w-full" value={p.id} onChange={(e) => setId(e.target.value)}>
            {desk.providers.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
                {desk.aiReady && x.id === desk.provider ? ' (in use)' : x.keySaved ? ' (saved)' : ''}
              </option>
            ))}
          </select>
        </div>
        {opened && <ProviderForm key={p.id} p={p} types={desk.questionTypes} inUse={desk.aiReady && p.id === desk.provider} />}
      </div>
    </details>
  );
}

/** A menu once the provider's models are known, a text field until then. `none` names the empty choice. */
function ModelField({ id, value, models, none, onChange }: { id: string; value: string; models?: string[]; none?: string; onChange: (v: string) => void }) {
  if (!models?.length) return <input id={id} className="field data" required={!none} placeholder={none} autoComplete="off" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} />;
  return (
    <select id={id} className="field data" required={!none} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{none ?? 'Pick a model'}</option>
      {value && !models.includes(value) && <option value={value}>{value} (not offered)</option>}
      {models.map((m) => (
        <option key={m}>{m}</option>
      ))}
    </select>
  );
}

function ProviderForm({ p, types, inUse }: { p: AiProvider; types: DeskState['questionTypes']; inUse: boolean }) {
  const fieldId = useId();
  const qc = useQueryClient();
  const own = p.id === 'custom';
  const claude = p.id === 'anthropic';
  const [url, setUrl] = useState(p.url);
  const [key, setKey] = useState('');
  const [model, setModel] = useState(p.model);
  const [byType, setByType] = useState(p.models);
  const [confirm, setConfirm] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['desk'] });
  // As the server stores it, so an unchanged address is recognised. Anthropic's own is stored as none.
  const address = url.trim().replace(/\/+$/, '');
  const input = { provider: p.id, url: claude && /^https:\/\/api\.anthropic\.com(\/v1)?$/.test(address) ? '' : address, key: key.trim(), model: model.trim(), models: byType };
  const models = useMutation({ mutationFn: () => proxmoxApi.aiModels(input) });
  const save = useMutation({
    mutationFn: () => proxmoxApi.saveAi(input),
    onSuccess: () => {
      setKey('');
      return refresh();
    },
  });
  const forget = useMutation({
    mutationFn: () => proxmoxApi.forgetAi(p.id),
    onSuccess: () => {
      setUrl('');
      setKey('');
      setModel(p.id === 'anthropic' ? 'claude-opus-5-6' : '');
      setByType({});
      models.reset();
      save.reset();
      return refresh();
    },
  });
  const problem = save.error ?? models.error ?? forget.error;
  const canAsk = own ? input.url !== '' : (p.keySaved && input.url === p.url) || input.key !== '';
  // Load the list as soon as the address and key allow it, once for each pair.
  const loadedFor = useRef('');
  const load = () => {
    const now = `${input.url} ${input.key}`;
    if (!canAsk || loadedFor.current === now) return;
    loadedFor.current = now;
    models.mutate();
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for what is already saved
  useEffect(() => { if (p.keySaved || p.url) load(); }, []);
  const goesTo = own || input.url ? 'the server at this address' : p.label.replace(/ \(.*/, '');

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {(own || claude) && (
        <div>
          <label htmlFor="ai-url" className="field-label">
            {own ? 'Address' : 'API address (optional)'}
          </label>
          <input id="ai-url" className="field data max-w-xl" type="url" required={own} placeholder={own ? 'http://192.168.1.50:11434/v1' : 'https://api.anthropic.com'} value={url} onChange={(e) => setUrl(e.target.value)} onBlur={load} />
          <p className="mt-2 max-w-prose text-sm text-ink-2">
            {own
              ? 'Any service with an OpenAI-compatible API, such as Ollama, LM Studio, vLLM or Groq. The address often ends in /v1.'
              : 'Leave empty to use Anthropic directly. Set it only for a proxy or gateway that offers the Claude API. A new address needs its key entered again.'}
          </p>
        </div>
      )}
      <div>
        <label htmlFor="ai-key" className="field-label">
          API key{own && ' (if it needs one)'}
        </label>
        <input id="ai-key" type="password" autoComplete="off" className="field data max-w-xl" placeholder={p.keySaved && (own || input.url === p.url) ? 'Leave empty to keep the saved key' : undefined} value={key} onChange={(e) => setKey(e.target.value)} onBlur={load} />
      </div>
      <div>
        <label htmlFor="ai-model" className="field-label">
          Default model
        </label>
        <div className="flex max-w-xl flex-wrap gap-2">
          <div className="min-w-48 flex-1">
            <ModelField id="ai-model" value={model} models={models.data} onChange={setModel} />
          </div>
          <Button type="button" disabled={!canAsk || models.isPending} onClick={() => models.mutate()}>
            {models.isPending ? <Loader2 className="animate-spin" /> : <RotateCw aria-hidden />} {models.data ? 'Reload' : 'Load models'}
          </Button>
        </div>
        <p role="status" className="mt-2 max-w-prose text-sm text-ink-2">
          {models.isPending ? 'Loading models…' : models.data ? `${plural(models.data.length, 'model')} available. Pick one that writes text.` : `The list loads once the ${own ? 'address' : 'key'} is entered.`}
        </p>
      </div>
      <fieldset className="max-w-xl">
        <legend className="field-label">Models by question type</legend>
        <p className="mb-3 text-sm text-ink-2">Optional. For example, a small model for fees and a stronger one for complaints. To tell the types apart, the default model gets one extra short request for each draft.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          {types.map((k) => (
            <div key={k.id} className="min-w-0">
              <label htmlFor={fieldId + k.id} className="mb-1 block text-sm">
                {k.label}
              </label>
              <ModelField id={fieldId + k.id} value={byType[k.id] ?? ''} models={models.data} none="Default model" onChange={(v) => setByType({ ...byType, [k.id]: v })} />
            </div>
          ))}
        </div>
      </fieldset>
      <p className="max-w-prose text-sm text-ink-2">
        The conversation and your class details are sent to {goesTo}
        {claude && !input.url && ', and Claude Opus 5.6 needs them kept there for 30 days'}. Phone numbers and WhatsApp names aren’t added. {own ? 'Up to 200 drafts a day.' : 'Each draft is billed to this key’s account, up to 200 a day.'}
      </p>
      {problem && <Alert>{explain(problem)}</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending || !model.trim() || !canAsk}>
          {save.isPending && <Loader2 className="animate-spin" />}
          {inUse ? 'Save' : 'Save and use this one'}
        </Button>
        {(p.keySaved || (own && p.url)) && (
          <Button type="button" variant="ghost" disabled={forget.isPending} onClick={() => setConfirm(true)}>
            Remove
          </Button>
        )}
        {save.isSuccess && (
          <p role="status" className="text-sm text-ok">
            Saved
          </p>
        )}
      </div>
      <ConfirmDialog
        tone="day"
        open={confirm}
        onOpenChange={setConfirm}
        title={`Remove ${p.label}?`}
        body={`Its key and model are erased from this app.${inUse ? ' No more drafts are written until you set up a provider again. Chats still arrive, and you can write replies yourself.' : ''}`}
        confirmLabel="Remove"
        onConfirm={() => forget.mutate()}
      />
    </form>
  );
}
