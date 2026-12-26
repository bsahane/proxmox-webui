import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Loader2, MessageCircle, Plus, Search, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { useOwner } from '@/lib/admin-nav';
import { day, METHOD_LABEL, receiptText, reminderTemplate, reminderText, requestKey, rupees, splitFee, typedAmount } from '@/lib/fees';
import { useInstituteName } from '@/lib/lab';
import { pushToast } from '@/lib/ui-store';
import { formatDay, plural, useWhatsApp } from '@/lib/updates';
import { cn, copyText } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { Course, CourseFaqItem, CourseMode, Enrolment, EnrolmentStatus, FeeBook, Instalment, OwnerState, Payment, PaymentMethod } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const thead = 'border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2';
const th = 'px-3 py-2.5 font-medium first:pl-5';
const td = 'px-3 py-3 first:pl-5';

const STATUS_LABEL: Record<EnrolmentStatus, string> = { active: 'Active', completed: 'Completed', left: 'Left' };

/** Every change here moves balances, so all of them refresh the whole book, even after an error. */
function useFeeChange<V, R>(mutationFn: (v: V) => Promise<R>, onSuccess: (r: R) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess,
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['fees'] });
      qc.invalidateQueries({ queryKey: ['public-home'] });
      qc.invalidateQueries({ queryKey: ['public-courses'] });
      qc.invalidateQueries({ queryKey: ['public-course'] });
    },
  });
}

/** Lets owners (and accountants on fee views) through with the fee book; everyone else gets the reason they can't see it. */
export function OwnerOnly({
  allowAccountant = true,
  children,
}: {
  allowAccountant?: boolean;
  children: (book: FeeBook, owner: OwnerState) => ReactNode;
}) {
  const username = useAuthStore((s) => s.username);
  const roles = useAuthStore((s) => s.roles);
  const hasPveAdmin = useAuthStore((s) => s.hasPveAdmin);
  const owner = useOwner();
  const isAccountant = allowAccountant && roles.includes('accountant');
  const canReadBook = owner.data?.owner === true || isAccountant;
  const book = useQuery({ queryKey: ['fees', username], queryFn: () => proxmoxApi.feeBook(), enabled: canReadBook });
  if (owner.isError) return <Alert>{explain(owner.error)}</Alert>;
  if (!owner.data) return <Loading>Loading…</Loading>;
  if (!owner.data.claimed && !canReadBook) {
    return hasPveAdmin ? <Claim me={owner.data.me} /> : <p className="mt-6 max-w-prose text-ink-2">No institute owner has been set up yet.</p>;
  }
  if (!canReadBook) {
    return (
      <p className="mt-6 max-w-prose text-ink-2">
        {allowAccountant ? 'Only the owner or accountant can see fees.' : 'Only the owner can manage courses.'} Ask the owner to grant access to {owner.data.me}.
      </p>
    );
  }
  if (!book.data) return book.isError ? <Alert>{explain(book.error)}</Alert> : <Loading>Loading courses and fees…</Loading>;
  return (
    <div className="mt-6">
      {book.isError && <Alert>Couldn’t refresh, so these figures may be old. {explain(book.error)}</Alert>}
      {children(book.data, owner.data)}
    </div>
  );
}

function Claim({ me }: { me: string }) {
  const qc = useQueryClient();
  const claim = useMutation({ mutationFn: () => proxmoxApi.setOwners(), onSettled: () => qc.invalidateQueries({ queryKey: ['owner'] }) });
  return (
    <section className={cn(panel, 'mt-6 max-w-2xl p-6')}>
      <h2 className="font-semibold">Set the owner first</h2>
      <p className="mt-2 text-ink-2">
        Courses and fees are private to the owner. Other admins and students won’t see them. You’re signed in as{' '}
        <span className="data font-medium text-ink">{me}</span>, and you can add more owners later.
      </p>
      {claim.isError && <Alert>{explain(claim.error)}</Alert>}
      <Button variant="primary" className="mt-5" disabled={claim.isPending} onClick={() => claim.mutate()}>
        {claim.isPending && <Loader2 className="animate-spin" />}
        Make {me} the owner
      </Button>
    </section>
  );
}

/* ── Fees ───────────────────────────────────────────────────────────────── */

const FILTERS: { id: string; label: string; match: (e: Enrolment) => boolean }[] = [
  { id: 'all', label: 'All', match: () => true },
  { id: 'overdue', label: 'Overdue', match: (e) => e.overdue > 0 },
  { id: 'owing', label: 'Owing', match: (e) => e.balance > 0 },
  { id: 'paid', label: 'Fully paid', match: (e) => e.balance === 0 && e.status !== 'left' },
  { id: 'left', label: 'Left', match: (e) => e.status === 'left' },
];

type Mode = 'view' | 'pay' | 'edit';

export default function AdminFees() {
  return <OwnerOnly>{(book, owner) => <Fees book={book} owner={owner} />}</OwnerOnly>;
}

function Fees({ book, owner }: { book: FeeBook; owner: OwnerState }) {
  const [filter, setFilter] = useState(FILTERS[0]);
  const [params] = useSearchParams();
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [enrolling, setEnrolling] = useState(false);
  const [reminding, setReminding] = useState(false);
  const [open, setOpen] = useState<{ id: number; mode: Mode } | null>(null);

  const q = query.trim().toLowerCase();
  const shown = book.enrolments.filter((e) => filter.match(e) && (!q || `${e.student} ${e.userid} ${e.course} ${e.batch}`.toLowerCase().includes(q)));
  const current = open && book.enrolments.find((e) => e.id === open.id);
  const total = (k: 'balance' | 'overdue') => book.enrolments.reduce((a, e) => a + e[k], 0);
  const month = new Date(`${book.today}T00:00:00`).toLocaleDateString('en-IN', { month: 'long' });
  const openCourses = book.courses.filter((c) => c.active);

  return (
    <>
      <dl className={cn(panel, 'grid grid-cols-2 gap-x-6 gap-y-4 p-5 sm:grid-cols-4')}>
        <Stat label={`Received in ${month}`} value={rupees(book.collected)} />
        <Stat label="Still owed" value={rupees(total('balance'))} />
        <Stat label="Overdue" value={rupees(total('overdue'))} warn={total('overdue') > 0} />
        <Stat label="Active enrolments" value={String(book.enrolments.filter((e) => e.status === 'active').length)} />
      </dl>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-2">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
          <input type="search" aria-label="Search enrolments" placeholder="Student, course or batch" className="field w-64 pl-8" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="flex flex-wrap gap-2">
          {total('overdue') > 0 && (
            <Button onClick={() => setReminding(true)}>
              <MessageCircle aria-hidden /> Remind overdue
            </Button>
          )}
          <Button variant="primary" disabled={openCourses.length === 0} onClick={() => setEnrolling(true)}>
            <Plus aria-hidden /> Enrol a student
          </Button>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Filter enrolments">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
            className={cn(
              'h-8 rounded-control border px-3 text-sm font-medium transition-colors',
              filter === f ? 'border-accent bg-accent-soft text-ink' : 'border-line bg-surface text-ink-2 hover:bg-surface-2 hover:text-ink',
            )}
          >
            {f.label} <span className="tabular-nums">{book.enrolments.filter(f.match).length}</span>
          </button>
        ))}
      </div>

      <section className={cn(panel, 'mt-3 overflow-x-auto')} aria-label="Enrolments">
        {shown.length === 0 ? (
          <p className="px-5 py-12 text-center text-ink-2">
            {book.enrolments.length > 0 ? (
              'No enrolments match.'
            ) : openCourses.length > 0 ? (
              'No enrolments yet. Enrol a student to start their fee record.'
            ) : (
              <>
                Add a course and its fee first, on the{' '}
                <Link to="/admin/courses" className="text-accent-ink underline underline-offset-2">
                  Courses page
                </Link>
                .
              </>
            )}
          </p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className={thead}>
              <tr>
                <th scope="col" className={th}>Student</th>
                <th scope="col" className={th}>Course</th>
                <th scope="col" className={cn(th, 'text-right')}>Fee</th>
                <th scope="col" className={cn(th, 'text-right')}>Paid</th>
                <th scope="col" className={cn(th, 'text-right')}>Balance</th>
                <th scope="col" className={th}>Next due</th>
                <th scope="col" className={th}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((e) => (
                <tr key={e.id}>
                  <td className={td}>
                    <button type="button" className="whitespace-nowrap text-left font-medium text-ink underline-offset-2 hover:underline" onClick={() => setOpen({ id: e.id, mode: 'view' })}>
                      {e.student}
                    </button>
                    <span className="data block whitespace-nowrap text-xs text-ink-2">{e.batch}</span>
                  </td>
                  <td className={td}>
                    {e.course}
                    {e.status !== 'active' && <span className="block text-xs text-ink-2">{STATUS_LABEL[e.status]}</span>}
                  </td>
                  <td className={cn(td, 'text-right tabular-nums')}>{rupees(e.fee)}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>{rupees(e.paid)}</td>
                  <td className={cn(td, 'text-right font-medium tabular-nums')}>{rupees(e.balance)}</td>
                  <td className={cn(td, 'whitespace-nowrap')}>
                    <Due e={e} />
                  </td>
                  <td className={cn(td, 'text-right')}>
                    {e.balance > 0 && (
                      <Button size="sm" className="whitespace-nowrap" onClick={() => setOpen({ id: e.id, mode: 'pay' })}>
                        Record payment
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <Backup at={book.lastBackup} />
      {owner.owner && <Owners owner={owner} />}

      <Modal open={enrolling} onOpenChange={setEnrolling} title="Enrol a student">
        <EnrolForm book={book} courses={openCourses} onDone={() => setEnrolling(false)} />
      </Modal>
      <Modal open={reminding} onOpenChange={setReminding} title="Remind students on WhatsApp">
        <RemindForm book={book} onDone={() => setReminding(false)} />
      </Modal>
      <Modal open={!!current} onOpenChange={(o) => !o && setOpen(null)} title={current ? `${current.student}, ${current.course}` : ''}>
        {current && open && <Detail key={current.id} e={current} today={book.today} mode={open.mode} setMode={(mode) => setOpen({ id: current.id, mode })} />}
      </Modal>
    </>
  );
}

/** Says when these records were last backed up, and says so loudly once a night has been missed. */
function Backup({ at }: { at: string | null }) {
  const when = at && new Date(at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  if (at && Date.now() - new Date(at).getTime() < 36 * 3600_000) return <p className="mt-4 text-sm text-ink-2">Last backup: {when}</p>;
  return (
    <p className="mt-4 text-sm font-medium text-warn-ink">
      {at ? `The last backup was on ${when}. Nightly backups have stopped.` : 'These records have never been backed up.'} Check the backup service on the server.
    </p>
  );
}

export function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div>
      <dt className="text-sm text-ink-2">{label}</dt>
      <dd className={cn('mt-0.5 text-xl font-semibold tabular-nums', warn && 'text-warn-ink')}>{value}</dd>
    </div>
  );
}

function Due({ e }: { e: Enrolment }) {
  if (!e.next) return <span className="text-ink-2">{e.status === 'left' ? 'Left the course' : 'Fully paid'}</span>;
  return (
    <>
      <span className={cn('block tabular-nums', e.overdue > 0 && 'font-medium text-warn-ink')}>{e.overdue > 0 ? `${rupees(e.overdue)} overdue` : rupees(e.next.amount)}</span>
      <span className="block text-xs text-ink-2">
        {e.overdue > 0 ? 'since' : 'by'} {day(e.next.due)}
      </span>
    </>
  );
}

function Detail({ e, today, mode, setMode }: { e: Enrolment; today: string; mode: Mode; setMode: (m: Mode) => void }) {
  if (mode === 'pay') return <PayForm e={e} today={today} onDone={() => setMode('view')} />;
  if (mode === 'edit') return <EditForm e={e} today={today} onDone={() => setMode('view')} />;
  let covered = e.paid;
  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-3 gap-4">
        <Stat label="Agreed fee" value={rupees(e.fee)} />
        <Stat label="Paid" value={rupees(e.paid)} />
        <Stat label="Balance" value={rupees(e.balance)} />
      </dl>
      <p className="text-sm text-ink-2">
        <span className="data">{e.userid}</span>, batch {e.batch}. {STATUS_LABEL[e.status]}.
        {e.fee !== e.list_fee && ` The usual fee was ${rupees(e.list_fee)}.`}
        {e.reminded && ` Last reminded on ${formatDay(e.reminded)}.`}
      </p>
      {e.note && <p className="whitespace-pre-wrap text-sm">{e.note}</p>}
      <div className="flex gap-2">
        {e.balance > 0 && (
          <Button variant="primary" onClick={() => setMode('pay')}>
            Record payment
          </Button>
        )}
        <Button onClick={() => setMode('edit')}>Change fee or status</Button>
      </div>

      {e.plan.length > 0 && (
        <section>
          <h3 className="font-medium">Instalments</h3>
          <ul className="mt-2 divide-y divide-line text-sm">
            {e.plan.map((i, n) => {
              const open = i.amount - Math.min(covered, i.amount);
              covered -= i.amount - open;
              const late = open > 0 && e.status !== 'left' && i.due < today;
              return (
                <li key={n} className="flex justify-between gap-4 py-2">
                  <span>
                    {rupees(i.amount)} by {day(i.due)}
                  </span>
                  <span className={late ? 'font-medium text-warn-ink' : 'text-ink-2'}>
                    {open === 0 ? 'Paid' : `${open < i.amount ? `${rupees(open)} left` : 'Not paid'}${late ? ', overdue' : ''}`}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section>
        <h3 className="font-medium">Payments</h3>
        {e.payments.length === 0 ? (
          <p className="mt-2 text-sm text-ink-2">Nothing paid yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-line text-sm">
            {e.payments.map((p) => (
              <PaymentRow key={p.id} e={e} p={p} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function PaymentRow({ e, p }: { e: Enrolment; p: Payment }) {
  const org = useInstituteName();
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const cancel = useFeeChange(
    () => proxmoxApi.voidPayment(p.id, reason),
    () => {
      setCancelling(false);
      pushToast({ title: `Receipt ${p.id} cancelled` });
    },
  );
  return (
    <li className="py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1">
          <p className={cn('font-medium', p.voided_at && 'text-ink-2 line-through')}>
            {rupees(p.amount)} on {day(p.paid_on)}
          </p>
          <p className="text-xs text-ink-2">
            Receipt {p.id}, {METHOD_LABEL[p.method]}
            {p.reference && ` (${p.reference})`}, recorded by {p.created_by}
          </p>
          {p.voided_at && <p className="text-xs text-warn-ink">Cancelled: {p.void_reason}</p>}
        </div>
        {!p.voided_at && !cancelling && (
          <>
            <Button
              size="sm"
              onClick={async () => {
                const ok = await copyText(receiptText(org, e, p));
                pushToast(ok ? { title: `Receipt ${p.id} copied` } : { title: 'Couldn’t copy the receipt', tone: 'danger' });
              }}
            >
              <Copy aria-hidden /> Copy receipt
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setCancelling(true)}>
              Cancel payment
            </Button>
          </>
        )}
      </div>
      {cancelling && (
        <form
          className="mt-3 space-y-3"
          onSubmit={(ev) => {
            ev.preventDefault();
            cancel.mutate(undefined);
          }}
        >
          <div>
            <label htmlFor={`void-${p.id}`} className="field-label">
              Why is this payment being cancelled?
            </label>
            <input id={`void-${p.id}`} className="field" autoFocus maxLength={200} placeholder="Wrong amount typed" value={reason} onChange={(ev) => setReason(ev.target.value)} required />
            <p className="mt-1 text-xs text-ink-2">It stays in the list, crossed out, and {rupees(p.amount)} goes back on the balance.</p>
          </div>
          {cancel.isError && <Alert>{explain(cancel.error)}</Alert>}
          <div className="flex gap-2">
            <Button type="submit" size="sm" variant="danger" disabled={cancel.isPending || !reason.trim()}>
              Cancel this payment
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setCancelling(false)}>
              Keep it
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}

function PayForm({ e, today, onDone }: { e: Enrolment; today: string; onDone: () => void }) {
  // One key per opened form: pressing Save again after a lost reply can't record the money twice.
  const [key] = useState(requestKey);
  const [amount, setAmount] = useState(String(e.next?.amount ?? e.balance));
  const [method, setMethod] = useState<PaymentMethod>('upi');
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(today);
  const save = useFeeChange(
    () => proxmoxApi.recordPayment(e.id, { key, amount: Number(amount), method, reference, paidOn }),
    (receipt) => {
      pushToast({ title: `${rupees(Number(amount))} recorded`, detail: `Receipt ${receipt} for ${e.student}` });
      onDone();
    },
  );
  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate(undefined);
      }}
    >
      <p className="text-sm text-ink-2">
        {rupees(e.balance)} of {rupees(e.fee)} is still to pay.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="pay-amount" label="Amount in rupees">
          <input id="pay-amount" className="field" inputMode="numeric" pattern="[0-9]+" title="Whole rupees, without paise" autoFocus value={amount} onChange={(ev) => setAmount(typedAmount(ev.target.value))} required />
        </Field>
        <Field id="pay-date" label="Date paid">
          <input id="pay-date" type="date" className="field" max={today} value={paidOn} onChange={(ev) => setPaidOn(ev.target.value)} required />
        </Field>
        <Field id="pay-method" label="Paid by">
          <select id="pay-method" className="field" value={method} onChange={(ev) => setMethod(ev.target.value as PaymentMethod)}>
            {Object.entries(METHOD_LABEL).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field id="pay-ref" label="Reference (optional)">
          <input id="pay-ref" className="field" maxLength={80} placeholder="UPI or cheque number" value={reference} onChange={(ev) => setReference(ev.target.value)} />
        </Field>
      </div>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <Submit pending={save.isPending} disabled={!Number(amount)} label="Save payment" onCancel={onDone} />
    </form>
  );
}

/* ── Fee and instalments, for a new or an existing enrolment ────────────── */

interface Terms {
  fee: string;
  plan: Instalment[];
  note: string;
}

function TermsFields({ value, onChange, today, resplit }: { value: Terms; onChange: (t: Terms) => void; today: string; resplit: boolean }) {
  const fee = Number(value.fee);
  const first = value.plan[0]?.due || today;
  // Kept apart from the plan: a half-typed fee of ₹2 has only two instalments, but the owner still wants three.
  const [count, setCount] = useState(value.plan.length || 1);
  const sum = value.plan.reduce((a, i) => a + i.amount, 0);
  const row = (n: number, patch: Partial<Instalment>) => onChange({ ...value, plan: value.plan.map((i, k) => (k === n ? { ...i, ...patch } : i)) });
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="terms-fee" label="Agreed fee in rupees">
          <input
            id="terms-fee"
            className="field"
            inputMode="numeric" pattern="[0-9]+" title="Whole rupees, without paise"
            value={value.fee}
            onChange={(ev) => {
              const next = typedAmount(ev.target.value);
              // While enrolling the split follows the fee; on a running plan the dates and amounts are kept for the owner to adjust.
              onChange({ ...value, fee: next, plan: resplit && Number(next) ? splitFee(Number(next), count, first) : value.plan });
            }}
            required
          />
        </Field>
        <Field id="terms-count" label="Instalments">
          <select id="terms-count" className="field" value={count} onChange={(ev) => {
            const n = Number(ev.target.value);
            setCount(n);
            onChange({ ...value, plan: splitFee(fee, n, first) });
          }}>
            {Array.from({ length: 24 }, (_, i) => (
              <option key={i} value={i + 1}>
                {i === 0 ? 'Pay at once' : `${i + 1} monthly`}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {fee > 0 && (
        <fieldset>
          <legend className="field-label">When each instalment is due</legend>
          <div className="space-y-2">
            {value.plan.map((i, n) => (
              <div key={n} className="grid grid-cols-2 gap-3">
                <input type="date" aria-label={`Instalment ${n + 1} due date`} className="field" value={i.due} onChange={(ev) => row(n, { due: ev.target.value })} required />
                <input aria-label={`Instalment ${n + 1} amount in rupees`} className="field" inputMode="numeric" pattern="[0-9]+" title="Whole rupees, without paise" value={i.amount || ''} onChange={(ev) => row(n, { amount: Number(ev.target.value.replace(/\D/g, '').slice(0, 8)) })} required />
              </div>
            ))}
          </div>
          {sum !== fee && (
            <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-warn-ink" role="status">
              These add up to {rupees(sum)}, not {rupees(fee)}.
              <Button type="button" size="sm" onClick={() => onChange({ ...value, plan: splitFee(fee, count, first) })}>
                Split equally
              </Button>
            </p>
          )}
        </fieldset>
      )}
      <Field id="terms-note" label="Note (optional)">
        <textarea id="terms-note" className="field min-h-16" maxLength={500} placeholder="Discount reason, who pays" value={value.note} onChange={(ev) => onChange({ ...value, note: ev.target.value })} />
      </Field>
    </>
  );
}

const termsReady = (t: Terms) => t.fee !== '' && (Number(t.fee) === 0 || t.plan.reduce((a, i) => a + i.amount, 0) === Number(t.fee));
const termsBody = (t: Terms) => ({ fee: Number(t.fee), plan: Number(t.fee) === 0 ? [] : t.plan, note: t.note });

function EnrolForm({ book, courses, onDone }: { book: FeeBook; courses: Course[]; onDone: () => void }) {
  const qc = useQueryClient();
  const students = useQuery({ queryKey: ['students'], queryFn: () => proxmoxApi.students() });
  const start = (c: Course): Terms => ({ fee: String(c.fee), plan: splitFee(c.fee, c.instalments, book.today), note: '' });
  const [userid, setUserid] = useState('');
  const [course, setCourse] = useState(courses[0]);
  const [terms, setTerms] = useState<Terms>(() => start(courses[0]));
  const [lab, setLab] = useState(true);
  const save = useFeeChange(
    async () => {
      await proxmoxApi.enrol({ userid, courseId: course.id, ...termsBody(terms) });
      if (!lab || !course.blueprint_id) return { title: 'Student enrolled' };
      // The enrolment is saved by now, so a lab problem is reported without undoing it.
      try {
        const r = await proxmoxApi.assignLabs({ blueprintId: course.blueprint_id, users: [userid] });
        qc.invalidateQueries({ queryKey: ['labs'] });
        return { title: 'Student enrolled', detail: r.created > 0 ? `${course.blueprint_name} lab assigned` : 'They already have this lab' };
      } catch (e) {
        return { title: 'Enrolled, but the lab wasn’t assigned. Try it from the Labs page.', detail: explain(e), tone: 'danger' as const, durationMs: 12_000 };
      }
    },
    (toast) => {
      pushToast(toast);
      onDone();
    },
  );
  if (students.isError) return <Alert>{explain(students.error)}</Alert>;
  if (!students.data) return <Loading>Loading students…</Loading>;
  const taken = new Set(book.enrolments.filter((e) => e.course_id === course.id && e.status === 'active').map((e) => e.userid));
  return (
    <form
      className="space-y-4"
      onSubmit={(ev: FormEvent) => {
        ev.preventDefault();
        save.mutate(undefined);
      }}
    >
      <Field id="enrol-course" label="Course">
        <select
          id="enrol-course"
          className="field"
          value={course.id}
          onChange={(ev) => {
            const c = courses.find((x) => x.id === Number(ev.target.value))!;
            setCourse(c);
            setTerms(start(c));
          }}
        >
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({rupees(c.fee)})
            </option>
          ))}
        </select>
      </Field>
      <Field id="enrol-student" label="Student">
        <select id="enrol-student" className="field" value={userid} onChange={(ev) => setUserid(ev.target.value)} required>
          <option value="" disabled>
            Choose a student
          </option>
          {students.data.map((s) => (
            <option key={s.userid} value={s.userid} disabled={taken.has(s.userid)}>
              {`${s.firstname} ${s.lastname}`.trim() || s.username} ({s.username}, {s.cohort}){taken.has(s.userid) ? ' – already enrolled' : ''}
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-ink-2">
          Someone new? Make their account on the{' '}
          <Link to="/admin/students" className="text-accent-ink underline underline-offset-2">
            Students page
          </Link>{' '}
          first.
        </p>
      </Field>
      <TermsFields key={course.id} value={terms} onChange={setTerms} today={book.today} resplit />
      {course.blueprint_id && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={lab} onChange={(ev) => setLab(ev.target.checked)} />
          <span>
            Also give them the {course.blueprint_name} lab
            <span className="block text-xs text-ink-2">Its machines are created when the student first launches it.</span>
          </span>
        </label>
      )}
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <Submit pending={save.isPending} disabled={!userid || !termsReady(terms)} label="Enrol student" onCancel={onDone} />
    </form>
  );
}

function EditForm({ e, today, onDone }: { e: Enrolment; today: string; onDone: () => void }) {
  const [terms, setTerms] = useState<Terms>({ fee: String(e.fee), plan: e.plan, note: e.note });
  const [status, setStatus] = useState(e.status);
  const save = useFeeChange(
    () => proxmoxApi.changeEnrolment(e.id, { ...termsBody(terms), status }),
    () => {
      pushToast({ title: 'Enrolment saved' });
      onDone();
    },
  );
  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate(undefined);
      }}
    >
      <TermsFields value={terms} onChange={setTerms} today={today} resplit={false} />
      <Field id="edit-status" label="Status">
        <select id="edit-status" className="field" value={status} onChange={(ev) => setStatus(ev.target.value as EnrolmentStatus)}>
          {Object.entries(STATUS_LABEL).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-ink-2">
          {status === 'left' ? 'What they still owe is written off and no longer counted. Their lab is not touched.' : 'This doesn’t change their lab or their account.'}
        </p>
      </Field>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <Submit pending={save.isPending} disabled={!termsReady(terms)} label="Save changes" onCancel={onDone} />
    </form>
  );
}

/** Nothing is sent until the owner has seen who gets it and pressed Send. */
function RemindForm({ book, onDone }: { book: FeeBook; onDone: () => void }) {
  const wa = useWhatsApp();
  const contacts = useQuery({ queryKey: ['contacts'], queryFn: () => proxmoxApi.contacts() });
  const org = useInstituteName();
  const [typed, setText] = useState<string | null>(book.reminder || null);
  const text = typed ?? reminderTemplate(org); // follows the institute's name until the owner edits it
  const [picked, setPicked] = useState('');
  const [changed, setChanged] = useState<Record<number, boolean>>({});

  const ready = (wa.data?.numbers ?? []).filter((n) => n.status === 'ready' && n.on);
  const numberId = ready.some((n) => n.id === picked) ? picked : (ready[0]?.id ?? '');
  const rows = book.enrolments
    .filter((e) => e.overdue > 0)
    .sort((a, b) => a.next!.due.localeCompare(b.next!.due))
    .map((e) => {
      const c = contacts.data?.[e.userid];
      const days = e.reminded === null ? null : daysAgo(e.reminded, book.today);
      const blocked = !c?.phone ? (c?.opted_out ? 'Stopped WhatsApp messages' : 'No WhatsApp number') : days === 0 ? 'Reminded today' : null;
      // Someone reminded in the last few days starts unticked, so a weekly press doesn't nag them.
      return { e, blocked, days, on: !blocked && (changed[e.id] ?? (days === null || days > 3)) };
    });
  const chosen = rows.filter((r) => r.on);
  const send = useFeeChange(
    () => proxmoxApi.remindFees({ enrolments: chosen.map((r) => r.e.id), numberId, text }),
    (queued) => {
      pushToast({ title: `Sending ${plural(queued, 'reminder')}`, detail: 'Follow it under Admin, WhatsApp' });
      onDone();
    },
  );

  const error = wa.error ?? contacts.error;
  if (error) return <Alert>{explain(error)}</Alert>;
  if (!wa.data || !contacts.data) return <Loading>Loading numbers…</Loading>;
  if (!ready.length)
    return (
      <p className="text-sm text-ink-2">
        {wa.data.error ?? 'No WhatsApp number is connected.'}{' '}
        <Link to="/admin/whatsapp" className="text-accent-ink underline underline-offset-2">
          Open WhatsApp settings
        </Link>
      </p>
    );
  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        send.mutate(undefined);
      }}
    >
      <Field id="remind-from" label="Send from">
        <select id="remind-from" className="field" value={numberId} onChange={(ev) => setPicked(ev.target.value)}>
          {ready.map((n) => (
            <option key={n.id} value={n.id}>
              {n.name}
              {n.phone && ` (+${n.phone})`}
            </option>
          ))}
        </select>
      </Field>
      <Field id="remind-text" label="Message">
        <textarea id="remind-text" className="field min-h-28 resize-y" maxLength={1000} required value={text} onChange={(ev) => setText(ev.target.value)} />
        <p className="mt-1 text-xs text-ink-2">
          <span className="data">{'{name} {course} {amount} {date}'}</span> are filled in for each student. Your wording is kept for next time, so you can add your UPI ID.
        </p>
      </Field>
      <fieldset>
        <legend className="field-label">Who gets it</legend>
        <ul className="max-h-56 divide-y divide-line overflow-y-auto rounded-md border border-line text-sm">
          {rows.map(({ e, blocked, days, on }) => (
            <li key={e.id}>
              <label className={cn('flex items-start gap-3 px-3 py-2', blocked && 'text-ink-2')}>
                <input type="checkbox" className="mt-1" disabled={!!blocked} checked={on} onChange={(ev) => setChanged({ ...changed, [e.id]: ev.target.checked })} />
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{e.student}</span>, {e.course}
                  {(blocked || days !== null) && <span className="block text-xs text-ink-2">{blocked ?? `Reminded ${days === 1 ? 'yesterday' : `${days} days ago`}`}</span>}
                </span>
                <span className="text-right tabular-nums">
                  {rupees(e.overdue)}
                  <span className="block text-xs text-ink-2">since {day(e.next!.due)}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      {chosen.length > 0 && (
        <div>
          <p className="field-label">What {chosen[0].e.student} will get</p>
          <p className="whitespace-pre-line rounded-md bg-surface-2 px-3 py-2 text-sm [overflow-wrap:anywhere]">{reminderText(text, chosen[0].e)}</p>
        </div>
      )}
      {send.isError && <Alert>{explain(send.error)}</Alert>}
      <Submit pending={send.isPending} disabled={!chosen.length || !text.trim()} label={chosen.length ? `Send ${plural(chosen.length, 'reminder')}` : 'Nobody selected'} onCancel={onDone} />
    </form>
  );
}

/** Whole days between a moment and today, both as dates in India like the server's. */
const daysAgo = (iso: string, today: string) =>
  Math.round((Date.parse(today) - Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(iso)))) / 86_400_000);

function Owners({ owner }: { owner: OwnerState }) {
  const qc = useQueryClient();
  const [add, setAdd] = useState('');
  const save = useMutation({
    mutationFn: (owners: string[]) => proxmoxApi.setOwners(owners),
    onSuccess: () => setAdd(''),
    onSettled: () => qc.invalidateQueries({ queryKey: ['owner'] }),
  });
  return (
    <details className="mt-8 max-w-2xl text-sm">
      <summary className="cursor-pointer font-medium text-ink-2 hover:text-ink">Who can see courses and fees ({owner.owners.length})</summary>
      <ul className="mt-3 divide-y divide-line">
        {owner.owners.map((o) => (
          <li key={o} className="flex min-h-10 items-center justify-between gap-3">
            <span className="data">{o}</span>
            {o === owner.me ? (
              <span className="text-ink-2">You</span>
            ) : (
              <Button size="sm" variant="ghost" disabled={save.isPending} aria-label={`Remove ${o}`} onClick={() => save.mutate(owner.owners.filter((x) => x !== o))}>
                Remove
              </Button>
            )}
          </li>
        ))}
      </ul>
      <form
        className="mt-3 flex items-end gap-2"
        onSubmit={(ev) => {
          ev.preventDefault();
          save.mutate([...owner.owners, add.trim()]);
        }}
      >
        <div className="flex-1">
          <label htmlFor="owner-add" className="field-label">
            Add an admin account
          </label>
          <input id="owner-add" className="field data" placeholder="name@pam" autoCapitalize="none" spellCheck={false} value={add} onChange={(ev) => setAdd(ev.target.value)} required />
        </div>
        <Button type="submit" disabled={save.isPending || !add.trim()}>
          Add
        </Button>
      </form>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
    </details>
  );
}

/* ── Courses ────────────────────────────────────────────────────────────── */

export function AdminCourses() {
  return <OwnerOnly allowAccountant={false}>{(book) => <Courses courses={book.courses} />}</OwnerOnly>;
}

function Courses({ courses }: { courses: Course[] }) {
  const [editing, setEditing] = useState<Course | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Course | null>(null);
  const del = useFeeChange((id: number) => proxmoxApi.deleteCourse(id), () => pushToast({ title: 'Course deleted' }));
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-64 max-w-prose flex-1 text-ink-2">Changing a fee here affects new enrolments only. Students already enrolled keep the fee they agreed.</p>
        <Button variant="primary" onClick={() => setEditing('new')}>
          <Plus aria-hidden /> Add a course
        </Button>
      </div>
      {del.isError && <Alert>{explain(del.error)}</Alert>}
      <section className={cn(panel, 'mt-5 overflow-x-auto')} aria-label="Courses">
        {courses.length === 0 ? (
          <p className="px-5 py-12 text-center text-ink-2">No courses yet. Add the first one with its fee.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className={thead}>
              <tr>
                <th scope="col" className={th}>Course</th>
                <th scope="col" className={cn(th, 'text-right')}>Fee</th>
                <th scope="col" className={th}>Usually paid in</th>
                <th scope="col" className={th}>Lab</th>
                <th scope="col" className={cn(th, 'text-right')}>Active students</th>
                <th scope="col" className={th}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {courses.map((c) => (
                <tr key={c.id}>
                  <td className={td}>
                    <span className="font-medium">{c.name}</span>
                    <span className="block text-xs text-ink-2">{[c.duration, !c.active && 'Closed to new students', c.listed && c.active && 'On the course page'].filter(Boolean).join(', ')}</span>
                  </td>
                  <td className={cn(td, 'text-right tabular-nums')}>{rupees(c.fee)}</td>
                  <td className={td}>{c.instalments === 1 ? 'One payment' : plural(c.instalments, 'instalment')}</td>
                  <td className={cn(td, !c.blueprint_name && 'text-ink-2')}>{c.blueprint_name ?? 'None'}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>{c.students}</td>
                  <td className={cn(td, 'whitespace-nowrap text-right')}>
                    <Button size="sm" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c)}>
                      Edit
                    </Button>
                    {!c.used && (
                      <Button size="icon" variant="ghost" className="ml-1" aria-label={`Delete ${c.name}`} onClick={() => setDeleting(c)}>
                        <Trash2 aria-hidden />
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <Modal open={editing !== null} onOpenChange={(o) => !o && setEditing(null)} title={editing === 'new' ? 'Add a course' : 'Edit course'}>
        <CourseForm course={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
      </Modal>
      <ConfirmDialog
        tone="day"
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete ${deleting?.name ?? 'this course'}?`}
        body="Nobody has been enrolled on it, so no fee records are lost."
        confirmLabel="Delete course"
        onConfirm={() => {
          if (deleting) del.mutate(deleting.id);
          setDeleting(null);
        }}
      />
    </>
  );
}

function CourseForm({ course, onDone }: { course: Course | null; onDone: () => void }) {
  const blueprints = useQuery({ queryKey: ['blueprints'], queryFn: () => proxmoxApi.blueprints() });
  const [f, setF] = useState({
    name: course?.name ?? '',
    duration: course?.duration ?? '',
    fee: course ? String(course.fee) : '',
    instalments: course?.instalments ?? 1,
    blueprintId: course?.blueprint_id ?? null,
    active: course?.active ?? true,
    summary: course?.summary ?? '',
    syllabus: course?.syllabus ?? '',
    modes: course?.modes ?? ('both' as CourseMode),
    listed: course?.listed ?? false,
    showFee: course?.show_fee ?? false,
    slug: course?.slug ?? '',
    trainerName: course?.trainer_name ?? '',
    brochureUrl: course?.brochure_url ?? '',
    faq: (course?.faq ?? []).map((item) => ({ q: item.q, a: item.a })) as CourseFaqItem[],
  });
  const save = useFeeChange(
    () =>
      proxmoxApi.saveCourse(course?.id ?? null, {
        ...f,
        fee: Number(f.fee),
        slug: f.slug.trim() || undefined,
        faq: f.faq.filter((item) => item.q.trim() || item.a.trim()),
      }),
    () => {
      pushToast({ title: 'Course saved' });
      onDone();
    },
  );
  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate(undefined);
      }}
    >
      <Field id="course-name" label="Course name">
        <input id="course-name" className="field" autoFocus maxLength={80} placeholder="RHCSA" value={f.name} onChange={(ev) => setF({ ...f, name: ev.target.value })} required />
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="course-duration" label="Duration">
          <input id="course-duration" className="field" maxLength={40} placeholder="3 months" value={f.duration} onChange={(ev) => setF({ ...f, duration: ev.target.value })} />
        </Field>
        <Field id="course-fee" label="Fee in rupees">
          <input id="course-fee" className="field" inputMode="numeric" pattern="[0-9]+" title="Whole rupees, without paise" value={f.fee} onChange={(ev) => setF({ ...f, fee: typedAmount(ev.target.value) })} required />
        </Field>
        <Field id="course-inst" label="Instalments">
          <input id="course-inst" type="number" min={1} max={24} className="field" value={f.instalments || ''} onChange={(ev) => setF({ ...f, instalments: Number(ev.target.value) })} required />
        </Field>
      </div>
      <Field id="course-lab" label="Lab that comes with it">
        <select id="course-lab" className="field" value={f.blueprintId ?? ''} onChange={(ev) => setF({ ...f, blueprintId: ev.target.value ? Number(ev.target.value) : null })}>
          <option value="">No lab</option>
          {/* Keeps the saved lab selected while the list loads, or if it can't. */}
          {course?.blueprint_id && !blueprints.data && <option value={course.blueprint_id}>{course.blueprint_name}</option>}
          {blueprints.data?.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
        {blueprints.isError && <p className="mt-1 text-xs text-warn-ink">Couldn’t load the labs. {explain(blueprints.error)}</p>}
      </Field>
      {course && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.active} onChange={(ev) => setF({ ...f, active: ev.target.checked })} />
          Open to new students
        </label>
      )}
      <fieldset className="space-y-4 rounded-md border border-line p-4">
        <legend className="px-1 text-sm font-medium">Public course page</legend>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5" checked={f.listed} onChange={(ev) => setF({ ...f, listed: ev.target.checked })} />
          <span>
            Show on the course page at <span className="data">/courses</span>, where visitors can send an enquiry
            {f.listed && !f.active && <span className="block text-xs text-warn-ink">It stays hidden while the course is closed to new students.</span>}
          </span>
        </label>
        {f.listed && (
          <>
            <Field id="course-summary" label="One-line summary">
              <input id="course-summary" className="field" maxLength={400} placeholder="Hands-on Red Hat system administration, ready for the EX200 exam" value={f.summary} onChange={(ev) => setF({ ...f, summary: ev.target.value })} />
            </Field>
            <Field id="course-syllabus" label="Syllabus (Markdown, one topic per line)">
              <textarea id="course-syllabus" className="field min-h-32 font-mono text-xs" maxLength={20000} placeholder={'- Access the command line\n- Manage users and groups\n- Manage storage with LVM'} value={f.syllabus} onChange={(ev) => setF({ ...f, syllabus: ev.target.value })} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="course-slug" label="URL slug (optional)">
                <input
                  id="course-slug"
                  className="field data"
                  maxLength={64}
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="rhcsa-linux"
                  value={f.slug}
                  onChange={(ev) =>
                    setF({ ...f, slug: ev.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })
                  }
                />
              </Field>
              <Field id="course-trainer" label="Lead trainer (optional)">
                <input
                  id="course-trainer"
                  className="field"
                  maxLength={120}
                  placeholder="Kishor Ahire"
                  value={f.trainerName}
                  onChange={(ev) => setF({ ...f, trainerName: ev.target.value })}
                />
              </Field>
            </div>
            <Field id="course-brochure" label="Brochure / syllabus PDF URL (optional)">
              <input
                id="course-brochure"
                className="field"
                maxLength={400}
                placeholder="https://... or /brochures/rhcsa.pdf"
                value={f.brochureUrl}
                onChange={(ev) => setF({ ...f, brochureUrl: ev.target.value })}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="course-modes" label="Batches">
                <select id="course-modes" className="field" value={f.modes} onChange={(ev) => setF({ ...f, modes: ev.target.value as CourseMode })}>
                  <option value="both">Online and classroom</option>
                  <option value="offline">Classroom only</option>
                  <option value="online">Online only</option>
                </select>
              </Field>
              <label className="flex items-center gap-2 self-end pb-2 text-sm">
                <input type="checkbox" checked={f.showFee} onChange={(ev) => setF({ ...f, showFee: ev.target.checked })} />
                Show the fee to visitors
              </label>
            </div>
            <div className="space-y-2.5 border-t border-line pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="field-label mb-0">Course FAQs ({f.faq.length} / 15)</span>
                {f.faq.length < 15 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setF({ ...f, faq: [...f.faq, { q: '', a: '' }] })}
                  >
                    <Plus aria-hidden /> Add question
                  </Button>
                )}
              </div>
              {f.faq.length > 0 && (
                <div className="space-y-3">
                  {f.faq.map((item, idx) => (
                    <div key={idx} className="space-y-2 rounded-md border border-line bg-surface-2 p-3">
                      <div className="flex items-center gap-2">
                        <input
                          aria-label={`FAQ question ${idx + 1}`}
                          className="field flex-1"
                          maxLength={240}
                          placeholder="Question (e.g. Do I get dedicated practice lab VMs?)"
                          value={item.q}
                          onChange={(ev) =>
                            setF({
                              ...f,
                              faq: f.faq.map((row, k) => (k === idx ? { ...row, q: ev.target.value } : row)),
                            })
                          }
                        />
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-label={`Remove FAQ ${idx + 1}`}
                          onClick={() => setF({ ...f, faq: f.faq.filter((_, k) => k !== idx) })}
                        >
                          <Trash2 aria-hidden />
                        </Button>
                      </div>
                      <textarea
                        aria-label={`FAQ answer ${idx + 1}`}
                        className="field min-h-16 text-xs"
                        maxLength={2000}
                        placeholder="Answer shown on the course page and in Google FAQ rich results"
                        value={item.a}
                        onChange={(ev) =>
                          setF({
                            ...f,
                            faq: f.faq.map((row, k) => (k === idx ? { ...row, a: ev.target.value } : row)),
                          })
                        }
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </fieldset>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <Submit pending={save.isPending} disabled={!f.name.trim() || f.fee === ''} label="Save course" onCancel={onDone} />
    </form>
  );
}

/* ── Bits ───────────────────────────────────────────────────────────────── */

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      {children}
    </div>
  );
}

function Submit({ pending, disabled, label, onCancel }: { pending: boolean; disabled: boolean; label: string; onCancel: () => void }) {
  return (
    <div className="flex gap-2 pt-1">
      <Button type="submit" variant="primary" disabled={pending || disabled}>
        {pending && <Loader2 className="animate-spin" />}
        {label}
      </Button>
      <Button type="button" variant="ghost" onClick={onCancel}>
        Back
      </Button>
    </div>
  );
}
