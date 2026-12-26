import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Loader2,
  MessageCircle,
  Plus,
  Printer,
  QrCode,
  RotateCcw,
  Search,
  Send,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { CreditNoteModal, InvoiceModal } from '@/components/invoice-sheet';
import { ConfirmDialog } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { Meter } from '@/components/ui/meter';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { waLink } from '@/lib/academy';
import { useOwner } from '@/lib/admin-nav';
import {
  buildClientUpiUri,
  day,
  METHOD_LABEL,
  receiptText,
  reminderTemplate,
  reminderText,
  requestKey,
  rupees,
  splitFee,
  typedAmount,
} from '@/lib/fees';
import { useInstituteName } from '@/lib/lab';
import { encodeQrMatrix, qrSvgPath } from '@/lib/qr';
import { pushToast } from '@/lib/ui-store';
import { formatDay, plural, useWhatsApp } from '@/lib/updates';
import { cn, copyText } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type {
  BillingSettingsView,
  BillingTaxMode,
  CouponKind,
  Course,
  CourseFaqItem,
  CourseMode,
  Enrolment,
  EnrolmentStatus,
  FeeAdjustment,
  FeeBook,
  FeeCoupon,
  Instalment,
  OwnerDigestData,
  OwnerState,
  Payment,
  PaymentMethod,
  PaymentOrder,
} from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const thead = 'border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2';
const th = 'px-3 py-2.5 font-medium first:pl-5';
const td = 'px-3 py-3 first:pl-5';

const STATUS_LABEL: Record<EnrolmentStatus, string> = { active: 'Active', completed: 'Completed', left: 'Left' };

/** Default report start date: 1st of 11 months before `toDay` (12-month window). */
function defaultReportFrom(toDay: string): string {
  const [y, m] = toDay.split('-').map(Number);
  const total = y * 12 + (m - 1) - 11;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}-01`;
}

/** Every change here moves balances, so all of them refresh the whole book, even after an error. */
function useFeeChange<V, R>(mutationFn: (v: V) => Promise<R>, onSuccess: (r: R) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess,
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['fees'] });
      qc.invalidateQueries({ queryKey: ['fee-orders'] });
      qc.invalidateQueries({ queryKey: ['fee-reports'] });
      qc.invalidateQueries({ queryKey: ['fee-coupons'] });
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

/* ── Fees Workspace (4 Tabs) ───────────────────────────────────────────── */

const FILTERS: { id: string; label: string; match: (e: Enrolment) => boolean }[] = [
  { id: 'all', label: 'All', match: () => true },
  { id: 'overdue', label: 'Overdue', match: (e) => e.overdue > 0 },
  { id: 'owing', label: 'Owing', match: (e) => e.balance > 0 },
  { id: 'paid', label: 'Fully paid', match: (e) => e.balance === 0 && e.status !== 'left' },
  { id: 'left', label: 'Left', match: (e) => e.status === 'left' },
];

type WorkspaceTab = 'enrolments' | 'orders' | 'reports' | 'billing';
type DetailMode = 'view' | 'pay' | 'edit' | 'refund' | 'writeoff' | 'link' | 'upi' | 'coupon';

export default function AdminFees() {
  return <OwnerOnly>{(book, owner) => <FeesWorkspace book={book} owner={owner} />}</OwnerOnly>;
}

function FeesWorkspace({ book, owner }: { book: FeeBook; owner: OwnerState }) {
  const [params, setParams] = useSearchParams();
  const rawTab = params.get('tab');
  const tab: WorkspaceTab =
    rawTab === 'orders' || rawTab === 'reports' || rawTab === 'billing' ? rawTab : 'enrolments';

  const setTab = (next: WorkspaceTab) => {
    const nextParams = new URLSearchParams(params);
    if (next === 'enrolments') nextParams.delete('tab');
    else nextParams.set('tab', next);
    setParams(nextParams, { replace: true });
  };

  const ordersQuery = useQuery({
    queryKey: ['fee-orders'],
    queryFn: () => proxmoxApi.paymentOrders(),
    staleTime: 30_000,
  });

  const submittedCount = useMemo(() => {
    if (ordersQuery.data) return ordersQuery.data.filter((o) => o.status === 'submitted').length;
    return book.enrolments.reduce(
      (acc, e) => acc + (e.orders ?? []).filter((o) => o.status === 'submitted').length,
      0,
    );
  }, [ordersQuery.data, book.enrolments]);

  const tabOptions: SegmentedOption<WorkspaceTab>[] = [
    { value: 'enrolments', label: 'Enrolments' },
    {
      value: 'orders',
      label: (
        <>
          Online & UPI
          {submittedCount > 0 && (
            <span className="data ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-control bg-accent px-1.5 text-[11px] font-semibold text-on-accent">
              {submittedCount}
            </span>
          )}
        </>
      ),
    },
    { value: 'reports', label: 'Reports & exports' },
    { value: 'billing', label: 'Coupons & billing' },
  ];

  return (
    <div className="space-y-6">
      <div className="overflow-x-auto pb-1">
        <SegmentedControl
          ariaLabel="Money workspace"
          value={tab}
          onChange={setTab}
          options={tabOptions}
        />
      </div>

      {tab === 'enrolments' && (
        <EnrolmentsTab
          book={book}
          owner={owner}
          submittedCount={submittedCount}
          onOpenOrders={() => setTab('orders')}
        />
      )}
      {tab === 'orders' && <OrdersTab orders={ordersQuery.data} isLoading={ordersQuery.isLoading} error={ordersQuery.error} />}
      {tab === 'reports' && <ReportsTab today={book.today} />}
      {tab === 'billing' && <CouponsAndBillingTab book={book} isOwner={owner.owner} />}
    </div>
  );
}

/* ── Tab 1: Enrolments ─────────────────────────────────────────────────── */

function EnrolmentsTab({
  book,
  owner,
  submittedCount,
  onOpenOrders,
}: {
  book: FeeBook;
  owner: OwnerState;
  submittedCount: number;
  onOpenOrders: () => void;
}) {
  const [filter, setFilter] = useState(FILTERS[0]);
  const [params] = useSearchParams();
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [enrolling, setEnrolling] = useState(false);
  const [reminding, setReminding] = useState(false);
  const [open, setOpen] = useState<{ id: number; mode: DetailMode } | null>(null);
  const [invoiceTarget, setInvoiceTarget] = useState<{ enrolment: Enrolment; payment: Payment } | null>(null);
  const [creditTarget, setCreditTarget] = useState<{ enrolment: Enrolment; adjustment: FeeAdjustment } | null>(null);

  const q = query.trim().toLowerCase();
  const shown = book.enrolments.filter(
    (e) =>
      filter.match(e) &&
      (!q || `${e.student} ${e.userid} ${e.course} ${e.batch} ${e.coupon_code ?? ''}`.toLowerCase().includes(q)),
  );
  const current = open && book.enrolments.find((e) => e.id === open.id);
  const total = (k: 'balance' | 'overdue') => book.enrolments.reduce((a, e) => a + e[k], 0);
  const month = new Date(`${book.today}T00:00:00`).toLocaleDateString('en-IN', { month: 'long' });
  const openCourses = book.courses.filter((c) => c.active);

  return (
    <>
      {submittedCount > 0 && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warn/40 bg-warn-soft px-4 py-3 text-sm text-warn-ink"
        >
          <span className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
            {plural(submittedCount, 'UPI UTR payment claim')} waiting for verification.
          </span>
          <Button size="sm" variant="secondary" onClick={onOpenOrders}>
            Verify in Online & UPI
          </Button>
        </div>
      )}

      <dl className={cn(panel, 'grid grid-cols-2 gap-x-6 gap-y-4 p-5 sm:grid-cols-4')}>
        <Stat label={`Received in ${month}`} value={rupees(book.collected)} />
        <Stat label="Still owed" value={rupees(total('balance'))} />
        <Stat label="Overdue" value={rupees(total('overdue'))} warn={total('overdue') > 0} />
        <Stat label="Active enrolments" value={String(book.enrolments.filter((e) => e.status === 'active').length)} />
      </dl>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-2">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
          <input
            type="search"
            aria-label="Search enrolments"
            placeholder="Student, course or batch"
            className="field w-64 pl-8"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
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
              filter === f
                ? 'border-accent bg-accent-soft text-ink'
                : 'border-line bg-surface text-ink-2 hover:bg-surface-2 hover:text-ink',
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
                    <button
                      type="button"
                      className="whitespace-nowrap text-left font-medium text-ink underline-offset-2 hover:underline"
                      onClick={() => setOpen({ id: e.id, mode: 'view' })}
                    >
                      {e.student}
                    </button>
                    <span className="data block whitespace-nowrap text-xs text-ink-2">{e.batch}</span>
                  </td>
                  <td className={td}>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>{e.course}</span>
                      {e.coupon_code && (
                        <span className="data rounded-control border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink-2">
                          {e.coupon_code}
                        </span>
                      )}
                    </div>
                    {e.status !== 'active' && <span className="block text-xs text-ink-2">{STATUS_LABEL[e.status]}</span>}
                  </td>
                  <td className={cn(td, 'text-right tabular-nums')}>{rupees(e.fee)}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>
                    {rupees(e.paid)}
                    {(e.refunded ?? 0) > 0 && (
                      <span className="block text-[11px] text-ink-2">net {rupees(e.netPaid ?? e.paid)}</span>
                    )}
                  </td>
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

      <Modal
        open={!!current}
        onOpenChange={(o) => !o && setOpen(null)}
        title={current ? `${current.student}, ${current.course}` : ''}
      >
        {current && open && (
          <Detail
            key={current.id}
            e={current}
            book={book}
            isOwner={owner.owner}
            mode={open.mode}
            setMode={(mode) => setOpen({ id: current.id, mode })}
            onOpenInvoice={(payment) => setInvoiceTarget({ enrolment: current, payment })}
            onOpenCreditNote={(adjustment, enrolOverride) =>
              setCreditTarget({ enrolment: enrolOverride ?? current, adjustment })
            }
          />
        )}
      </Modal>

      <InvoiceModal
        open={invoiceTarget !== null}
        onOpenChange={(o) => !o && setInvoiceTarget(null)}
        payment={invoiceTarget?.payment ?? null}
        enrolment={invoiceTarget?.enrolment ?? null}
      />

      <CreditNoteModal
        open={creditTarget !== null}
        onOpenChange={(o) => !o && setCreditTarget(null)}
        adjustment={creditTarget?.adjustment ?? null}
        enrolment={creditTarget?.enrolment ?? null}
        gstin={book.billing?.gstEnabled ? book.billing.gstin : undefined}
      />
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
      <span className={cn('block tabular-nums', e.overdue > 0 && 'font-medium text-warn-ink')}>
        {e.overdue > 0 ? `${rupees(e.overdue)} overdue` : rupees(e.next.amount)}
      </span>
      <span className="block text-xs text-ink-2">
        {e.overdue > 0 ? 'since' : 'by'} {day(e.next.due)}
      </span>
    </>
  );
}

function Detail({
  e,
  book,
  isOwner,
  mode,
  setMode,
  onOpenInvoice,
  onOpenCreditNote,
}: {
  e: Enrolment;
  book: FeeBook;
  isOwner: boolean;
  mode: DetailMode;
  setMode: (m: DetailMode) => void;
  onOpenInvoice: (p: Payment) => void;
  onOpenCreditNote: (a: FeeAdjustment, enrolOverride?: Enrolment) => void;
}) {
  const today = book.today;
  if (mode === 'pay') return <PayForm e={e} today={today} onDone={() => setMode('view')} />;
  if (mode === 'edit') return <EditForm e={e} today={today} onDone={() => setMode('view')} />;
  if (mode === 'refund') {
    return (
      <RefundForm
        e={e}
        today={today}
        onDone={() => setMode('view')}
        onIssued={(adj) => {
          setMode('view');
          onOpenCreditNote(adj, {
            ...e,
            refunded: (e.refunded ?? 0) + adj.amount,
            netPaid: Math.max(0, (e.netPaid ?? e.paid) - adj.amount),
          });
        }}
      />
    );
  }
  if (mode === 'writeoff') return <WriteOffForm e={e} today={today} onDone={() => setMode('view')} />;
  if (mode === 'link') return <StaffPaymentLinkPanel e={e} onDone={() => setMode('view')} />;
  if (mode === 'upi' && book.upiPay?.enabled) {
    return <StaffUpiQrPanel e={e} upiPay={book.upiPay} onDone={() => setMode('view')} />;
  }
  if (mode === 'coupon') {
    return <ApplyCouponForm e={e} coupons={book.coupons ?? []} onDone={() => setMode('view')} />;
  }

  const netPaid = e.netPaid ?? Math.max(0, e.paid - (e.refunded ?? 0));
  const writeOffs = e.writeOffs ?? 0;
  let covered = e.paid + writeOffs;
  const adjustments = e.adjustments ?? [];
  const activeCoupons = (book.coupons ?? []).filter((c) => c.active);

  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-3 gap-4">
        <Stat label="Agreed fee" value={rupees(e.fee)} />
        <div>
          <dt className="text-sm text-ink-2">Paid</dt>
          <dd className="mt-0.5 text-xl font-semibold tabular-nums">{rupees(e.paid)}</dd>
          {(e.refunded ?? 0) > 0 && (
            <dd className="text-xs text-ink-2">Net {rupees(netPaid)} after refund</dd>
          )}
        </div>
        <div>
          <dt className="text-sm text-ink-2">Balance</dt>
          <dd className={cn('mt-0.5 text-xl font-semibold tabular-nums', e.overdue > 0 && 'text-warn-ink')}>
            {rupees(e.balance)}
          </dd>
          {writeOffs > 0 && <dd className="text-xs text-ink-2">{rupees(writeOffs)} waived / written off</dd>}
        </div>
      </dl>

      <div className="space-y-1 text-sm text-ink-2">
        <p>
          <span className="data">{e.userid}</span>, batch {e.batch}. {STATUS_LABEL[e.status]}.
          {e.fee !== e.list_fee && ` List fee ${rupees(e.list_fee)}.`}
          {e.reminded && ` Last reminded on ${formatDay(e.reminded)}.`}
        </p>
        {(e.coupon_code || e.discount_reason) && (
          <p className="text-xs">
            {e.coupon_code && (
              <span className="data mr-2 inline-flex items-center rounded-control border border-line bg-surface-2 px-1.5 py-0.5 font-medium text-ink">
                Coupon: {e.coupon_code}
              </span>
            )}
            {e.discount_reason && <span>Discount reason: {e.discount_reason}</span>}
          </p>
        )}
      </div>

      {e.note && <p className="whitespace-pre-wrap text-sm">{e.note}</p>}

      <div className="flex flex-wrap gap-2">
        {e.balance > 0 && (
          <>
            <Button variant="primary" size="sm" onClick={() => setMode('pay')}>
              Record payment
            </Button>
            {book.billing?.razorpayEnabled && (
              <Button size="sm" variant="secondary" onClick={() => setMode('link')}>
                <CreditCard aria-hidden /> Razorpay link
              </Button>
            )}
            {book.upiPay?.enabled && (
              <Button size="sm" variant="secondary" onClick={() => setMode('upi')}>
                <QrCode aria-hidden /> UPI QR
              </Button>
            )}
          </>
        )}
        <Button size="sm" onClick={() => setMode('edit')}>
          Change fee or status
        </Button>
        {!e.coupon_code && e.status === 'active' && e.balance > 0 && activeCoupons.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setMode('coupon')}>
            <Tag aria-hidden /> Apply coupon
          </Button>
        )}
        {isOwner && netPaid > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setMode('refund')}>
            <RotateCcw aria-hidden /> Refund (Credit note)
          </Button>
        )}
        {isOwner && e.balance > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setMode('writeoff')}>
            Write-off / Scholarship
          </Button>
        )}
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
              <PaymentRow key={p.id} e={e} p={p} onOpenInvoice={() => onOpenInvoice(p)} />
            ))}
          </ul>
        )}
      </section>

      {adjustments.length > 0 && (
        <section>
          <h3 className="font-medium">Adjustments & credit notes</h3>
          <ul className="mt-2 divide-y divide-line text-sm">
            {adjustments.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {a.kind === 'refund'
                      ? `Refund ${rupees(a.amount)}`
                      : a.kind === 'scholarship'
                        ? `Scholarship ${rupees(a.amount)}`
                        : `Write-off ${rupees(a.amount)}`}{' '}
                    on {day(a.adjusted_on)}
                  </p>
                  <p className="text-xs text-ink-2">
                    {[
                      a.credit_note_no && `Credit note ${a.credit_note_no}`,
                      a.method && a.method in METHOD_LABEL && METHOD_LABEL[a.method as PaymentMethod],
                      a.reference && `Ref ${a.reference}`,
                      a.reason,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                {a.kind === 'refund' && (
                  <Button size="sm" variant="secondary" onClick={() => onOpenCreditNote(a)}>
                    <Printer aria-hidden /> Print credit note
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function PaymentRow({
  e,
  p,
  onOpenInvoice,
}: {
  e: Enrolment;
  p: Payment;
  onOpenInvoice: () => void;
}) {
  const org = useInstituteName();
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const refLabel = p.invoice_no || `Receipt #${p.id}`;
  const cancel = useFeeChange(
    () => proxmoxApi.voidPayment(p.id, reason),
    () => {
      setCancelling(false);
      pushToast({ title: `${refLabel} cancelled` });
    },
  );
  return (
    <li className="py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <div className="min-w-0 flex-1">
          <p className={cn('font-medium', p.voided_at && 'text-ink-2 line-through')}>
            {rupees(p.amount)} on {day(p.paid_on)}{' '}
            <span className="data ml-1 text-xs font-normal text-ink-2">{refLabel}</span>
          </p>
          <p className="text-xs text-ink-2">
            {METHOD_LABEL[p.method]}
            {p.gateway ? ` (${p.gateway})` : ''}
            {p.reference && ` · Ref ${p.reference}`}
            {p.gst_enabled && ' · GST invoice'}
            {p.created_by && `, by ${p.created_by}`}
          </p>
          {p.voided_at && <p className="text-xs text-warn-ink">Cancelled: {p.void_reason}</p>}
        </div>
        {!p.voided_at && !cancelling && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="secondary" onClick={onOpenInvoice}>
              <Printer aria-hidden /> Invoice / PDF
            </Button>
            <Button
              size="sm"
              onClick={async () => {
                const ok = await copyText(receiptText(org, e, p));
                pushToast(ok ? { title: `${refLabel} copied` } : { title: 'Couldn’t copy the receipt', tone: 'danger' });
              }}
            >
              <Copy aria-hidden /> Copy
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setCancelling(true)}>
              Cancel
            </Button>
          </div>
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
            <input
              id={`void-${p.id}`}
              className="field"
              autoFocus
              maxLength={200}
              placeholder="Wrong amount typed"
              value={reason}
              onChange={(ev) => setReason(ev.target.value)}
              required
            />
            <p className="mt-1 text-xs text-ink-2">
              It stays in the list, crossed out, and {rupees(p.amount)} goes back on the balance.
            </p>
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

function StaffPaymentLinkPanel({ e, onDone }: { e: Enrolment; onDone: () => void }) {
  const org = useInstituteName();
  const contacts = useQuery({ queryKey: ['contacts'], queryFn: () => proxmoxApi.contacts(), staleTime: 60_000 });
  const defaultAmt = e.overdue > 0 ? e.overdue : (e.next?.amount ?? e.balance);
  const [amount, setAmount] = useState(String(defaultAmt));
  const [created, setCreated] = useState<{ shortUrl: string; amount: number } | null>(null);

  const create = useFeeChange(
    () => proxmoxApi.createStaffPaymentLink(e.id, Number(amount)),
    (res) => {
      setCreated({ shortUrl: res.shortUrl, amount: res.amount });
      pushToast({ title: 'Razorpay payment link created', tone: 'ok' });
    },
  );

  const phone = contacts.data?.[e.userid]?.phone ?? '';
  const shareText = created
    ? `Hello ${e.student.split(' ')[0]}, here is your ${org || 'course'} payment link of ${rupees(created.amount)} for ${e.course}: ${created.shortUrl}`
    : '';
  const whatsappHref = created
    ? phone
      ? waLink(phone, shareText)
      : `https://wa.me/?text=${encodeURIComponent(shareText)}`
    : '';

  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-2">
        Generate a Razorpay Payment Link for {e.student}. When paid, the webhook automatically records a numbered receipt.
      </p>
      <form
        className="space-y-4"
        onSubmit={(ev) => {
          ev.preventDefault();
          create.mutate(undefined);
        }}
      >
        <Field id="plink-amt" label={`Amount in rupees (balance ${rupees(e.balance)})`}>
          <input
            id="plink-amt"
            className="field data"
            inputMode="numeric"
            pattern="[0-9]+"
            value={amount}
            onChange={(ev) => setAmount(typedAmount(ev.target.value))}
            required
          />
        </Field>
        {create.isError && <Alert>{explain(create.error)}</Alert>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={create.isPending || !Number(amount) || Number(amount) > e.balance}>
            {create.isPending && <Loader2 className="animate-spin" />}
            Generate link
          </Button>
          <Button type="button" variant="ghost" onClick={onDone}>
            Back
          </Button>
        </div>
      </form>

      {created && (
        <div className="space-y-3 rounded-md border border-line bg-surface-2 p-3.5 text-sm">
          <p className="font-medium text-ok">Link ready for {rupees(created.amount)}</p>
          <p className="data break-all text-xs text-ink">{created.shortUrl}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                const ok = await copyText(created.shortUrl);
                pushToast({ title: ok ? 'Payment link copied' : 'Couldn’t copy link' });
              }}
            >
              <Copy aria-hidden /> Copy link
            </Button>
            <Button size="sm" variant="secondary" asChild>
              <a href={whatsappHref} target="_blank" rel="noreferrer">
                <MessageCircle aria-hidden /> Share on WhatsApp
              </a>
            </Button>
            <Button size="sm" variant="ghost" asChild>
              <a href={created.shortUrl} target="_blank" rel="noreferrer">
                Open <ExternalLink aria-hidden />
              </a>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function StaffUpiQrPanel({
  e,
  upiPay,
  onDone,
}: {
  e: Enrolment;
  upiPay: { enabled: boolean; vpa: string; payeeName: string };
  onDone: () => void;
}) {
  const defaultAmt = e.overdue > 0 ? e.overdue : (e.next?.amount ?? e.balance);
  const [amountStr, setAmountStr] = useState(String(defaultAmt));
  const amountNum = Number(amountStr);
  const valid = Number.isInteger(amountNum) && amountNum > 0 && amountNum <= e.balance;

  const upiUri = useMemo(
    () =>
      valid
        ? buildClientUpiUri({
            vpa: upiPay.vpa,
            payeeName: upiPay.payeeName,
            amount: amountNum,
            invoiceRef: `${e.course.slice(0, 14)} #${e.id}`,
          })
        : '',
    [upiPay.vpa, upiPay.payeeName, valid, amountNum, e.course, e.id],
  );

  const qr = useMemo(() => {
    if (!upiUri) return null;
    const matrix = encodeQrMatrix(upiUri);
    return matrix.length > 0 ? { size: matrix.length, path: qrSvgPath(matrix) } : null;
  }, [upiUri]);

  return (
    <div className="space-y-4">
      <Field id="staff-upi-amt" label={`Amount in rupees (balance ${rupees(e.balance)})`}>
        <input
          id="staff-upi-amt"
          className="field data"
          inputMode="numeric"
          pattern="[0-9]+"
          value={amountStr}
          onChange={(ev) => setAmountStr(typedAmount(ev.target.value))}
        />
      </Field>

      {valid && qr ? (
        <div className="flex flex-col items-center gap-3 rounded-md border border-line bg-surface-2 p-4 text-center">
          <div className="h-44 w-44 rounded-md border border-neutral-300 bg-white p-2.5 shadow-sm">
            <svg
              viewBox={`0 0 ${qr.size} ${qr.size}`}
              shapeRendering="crispEdges"
              role="img"
              aria-label={`UPI QR code for ${rupees(amountNum)}`}
              className="h-full w-full"
            >
              <rect width={qr.size} height={qr.size} fill="#ffffff" />
              <path d={qr.path} fill="#111827" />
            </svg>
          </div>
          <div className="space-y-0.5 text-xs">
            <p className="font-semibold text-ink">
              {rupees(amountNum)} to <span className="data">{upiPay.vpa}</span>
            </p>
            <p className="text-ink-2">Let {e.student} scan at the front desk, then record the UTR or approve their claim.</p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                const ok = await copyText(upiUri);
                pushToast({ title: ok ? 'UPI payment URI copied' : 'Couldn’t copy URI' });
              }}
            >
              <Copy aria-hidden /> Copy UPI link
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-warn-ink">Enter a whole-rupee amount between ₹1 and {rupees(e.balance)}.</p>
      )}

      <div>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </div>
  );
}

function RefundForm({
  e,
  today,
  onDone,
  onIssued,
}: {
  e: Enrolment;
  today: string;
  onDone: () => void;
  onIssued: (adj: FeeAdjustment) => void;
}) {
  const maxRefund = e.netPaid ?? Math.max(0, e.paid - (e.refunded ?? 0));
  const [amount, setAmount] = useState(String(maxRefund));
  const [method, setMethod] = useState<PaymentMethod>('upi');
  const [reference, setReference] = useState('');
  const [adjustedOn, setAdjustedOn] = useState(today);
  const [reason, setReason] = useState('');

  const save = useFeeChange(
    () =>
      proxmoxApi.recordFeeRefund(e.id, {
        amount: Number(amount),
        method,
        reference,
        adjustedOn,
        reason,
      }),
    (res) => {
      pushToast({
        title: `Refund ${rupees(res.amount)} recorded`,
        detail: `Credit note ${res.creditNoteNo}`,
        tone: 'ok',
      });
      onIssued({
        id: res.id,
        enrolment_id: e.id,
        kind: 'refund',
        amount: res.amount,
        reason: reason.trim(),
        credit_note_no: res.creditNoteNo,
        method,
        reference: reference.trim(),
        adjusted_on: adjustedOn,
      });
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
        Issues a numbered Indian Financial Year Credit Note. Up to {rupees(maxRefund)} in net payments can be refunded.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="ref-amount" label="Refund amount in rupees">
          <input
            id="ref-amount"
            className="field data"
            inputMode="numeric"
            pattern="[0-9]+"
            autoFocus
            value={amount}
            onChange={(ev) => setAmount(typedAmount(ev.target.value))}
            required
          />
        </Field>
        <Field id="ref-date" label="Refund date">
          <input
            id="ref-date"
            type="date"
            className="field"
            max={today}
            value={adjustedOn}
            onChange={(ev) => setAdjustedOn(ev.target.value)}
            required
          />
        </Field>
        <Field id="ref-method" label="Refunded via">
          <select id="ref-method" className="field" value={method} onChange={(ev) => setMethod(ev.target.value as PaymentMethod)}>
            {Object.entries(METHOD_LABEL).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field id="ref-utr" label="Reference / UTR (optional)">
          <input
            id="ref-utr"
            className="field"
            maxLength={80}
            placeholder="Bank / UPI reference"
            value={reference}
            onChange={(ev) => setReference(ev.target.value)}
          />
        </Field>
      </div>
      <Field id="ref-reason" label="Reason for refund">
        <input
          id="ref-reason"
          className="field"
          maxLength={300}
          placeholder="Batch timing change / medical withdrawal"
          value={reason}
          onChange={(ev) => setReason(ev.target.value)}
          required
        />
      </Field>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <Submit
        pending={save.isPending}
        disabled={!Number(amount) || Number(amount) > maxRefund || !reason.trim()}
        label="Issue credit note & refund"
        onCancel={onDone}
      />
    </form>
  );
}

function WriteOffForm({ e, today, onDone }: { e: Enrolment; today: string; onDone: () => void }) {
  const [kind, setKind] = useState<'scholarship' | 'write_off'>('scholarship');
  const [amount, setAmount] = useState(String(e.balance));
  const [adjustedOn, setAdjustedOn] = useState(today);
  const [reason, setReason] = useState('');

  const save = useFeeChange(
    () =>
      proxmoxApi.recordFeeWriteOff(e.id, {
        kind,
        amount: Number(amount),
        adjustedOn,
        reason,
      }),
    (res) => {
      pushToast({
        title: `${kind === 'scholarship' ? 'Scholarship' : 'Write-off'} of ${rupees(res.amount)} recorded`,
        detail: `Remaining balance: ${rupees(res.balanceAfter)}`,
        tone: 'ok',
      });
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
        Reduces the unpaid balance ({rupees(e.balance)}) without recording cash received.
      </p>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="wo-kind" label="Adjustment type">
          <select
            id="wo-kind"
            className="field"
            value={kind}
            onChange={(ev) => setKind(ev.target.value as 'scholarship' | 'write_off')}
          >
            <option value="scholarship">Scholarship / waiver</option>
            <option value="write_off">Bad-debt write-off</option>
          </select>
        </Field>
        <Field id="wo-amount" label="Amount in rupees">
          <input
            id="wo-amount"
            className="field data"
            inputMode="numeric"
            pattern="[0-9]+"
            value={amount}
            onChange={(ev) => setAmount(typedAmount(ev.target.value))}
            required
          />
        </Field>
        <Field id="wo-date" label="Date">
          <input
            id="wo-date"
            type="date"
            className="field"
            max={today}
            value={adjustedOn}
            onChange={(ev) => setAdjustedOn(ev.target.value)}
            required
          />
        </Field>
      </div>
      <Field id="wo-reason" label="Reason (audited)">
        <input
          id="wo-reason"
          className="field"
          maxLength={300}
          placeholder="Merit scholarship / unable to continue batch"
          value={reason}
          onChange={(ev) => setReason(ev.target.value)}
          required
        />
      </Field>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <Submit
        pending={save.isPending}
        disabled={!Number(amount) || Number(amount) > e.balance || !reason.trim()}
        label="Save adjustment"
        onCancel={onDone}
      />
    </form>
  );
}

function ApplyCouponForm({
  e,
  coupons,
  onDone,
}: {
  e: Enrolment;
  coupons: FeeCoupon[];
  onDone: () => void;
}) {
  const activeCoupons = coupons.filter((c) => c.active);
  const [couponCode, setCouponCode] = useState(activeCoupons[0]?.code ?? '');
  const [discountReason, setDiscountReason] = useState('');

  const apply = useFeeChange(
    () =>
      proxmoxApi.applyEnrolmentCoupon(e.id, {
        couponCode: couponCode.trim().toUpperCase(),
        ...(discountReason.trim() ? { discountReason: discountReason.trim() } : {}),
      }),
    (res) => {
      pushToast({
        title: `Coupon ${res.couponCode} applied`,
        detail: `Saved ${rupees(res.discount)} — new agreed fee ${rupees(res.fee)}`,
        tone: 'ok',
      });
      onDone();
    },
  );

  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        apply.mutate(undefined);
      }}
    >
      <Field id="apply-coupon" label="Coupon code">
        <select
          id="apply-coupon"
          className="field data"
          value={couponCode}
          onChange={(ev) => setCouponCode(ev.target.value)}
          required
        >
          {activeCoupons.map((c) => (
            <option key={c.id} value={c.code}>
              {c.code} — {c.kind === 'percent' ? `${c.value}% off` : `${rupees(c.value)} off`}
            </option>
          ))}
        </select>
      </Field>
      <Field id="apply-coupon-reason" label="Discount reason (optional)">
        <input
          id="apply-coupon-reason"
          className="field"
          maxLength={240}
          placeholder="Approved discount reason"
          value={discountReason}
          onChange={(ev) => setDiscountReason(ev.target.value)}
        />
      </Field>
      {apply.isError && <Alert>{explain(apply.error)}</Alert>}
      <Submit pending={apply.isPending} disabled={!couponCode.trim()} label="Apply coupon" onCancel={onDone} />
    </form>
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
      pushToast({ title: `${rupees(Number(amount))} recorded`, detail: `Receipt #${receipt} for ${e.student}` });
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
          <input
            id="pay-amount"
            className="field"
            inputMode="numeric"
            pattern="[0-9]+"
            title="Whole rupees, without paise"
            autoFocus
            value={amount}
            onChange={(ev) => setAmount(typedAmount(ev.target.value))}
            required
          />
        </Field>
        <Field id="pay-date" label="Date paid">
          <input
            id="pay-date"
            type="date"
            className="field"
            max={today}
            value={paidOn}
            onChange={(ev) => setPaidOn(ev.target.value)}
            required
          />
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
          <input
            id="pay-ref"
            className="field"
            maxLength={80}
            placeholder="UPI or cheque number"
            value={reference}
            onChange={(ev) => setReference(ev.target.value)}
          />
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
            inputMode="numeric"
            pattern="[0-9]+"
            title="Whole rupees, without paise"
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
          <select
            id="terms-count"
            className="field"
            value={count}
            onChange={(ev) => {
              const n = Number(ev.target.value);
              setCount(n);
              onChange({ ...value, plan: splitFee(fee, n, first) });
            }}
          >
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
                <input
                  type="date"
                  aria-label={`Instalment ${n + 1} due date`}
                  className="field"
                  value={i.due}
                  onChange={(ev) => row(n, { due: ev.target.value })}
                  required
                />
                <input
                  aria-label={`Instalment ${n + 1} amount in rupees`}
                  className="field"
                  inputMode="numeric"
                  pattern="[0-9]+"
                  title="Whole rupees, without paise"
                  value={i.amount || ''}
                  onChange={(ev) => row(n, { amount: Number(ev.target.value.replace(/\D/g, '').slice(0, 8)) })}
                  required
                />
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
        <textarea
          id="terms-note"
          className="field min-h-16"
          maxLength={500}
          placeholder="Who pays or instalment remarks"
          value={value.note}
          onChange={(ev) => onChange({ ...value, note: ev.target.value })}
        />
      </Field>
    </>
  );
}

const termsReady = (t: Terms) => t.fee !== '' && (Number(t.fee) === 0 || t.plan.reduce((a, i) => a + i.amount, 0) === Number(t.fee));
const termsBody = (t: Terms) => ({ fee: Number(t.fee), plan: Number(t.fee) === 0 ? [] : t.plan, note: t.note });

function EnrolForm({ book, courses, onDone }: { book: FeeBook; courses: Course[]; onDone: () => void }) {
  const qc = useQueryClient();
  const students = useQuery({ queryKey: ['students'], queryFn: () => proxmoxApi.students() });
  const activeCoupons = (book.coupons ?? []).filter((c) => c.active && (!c.expires_on || c.expires_on >= book.today));

  const computeFeeForCoupon = (c: Course, code: string): number => {
    const matched = activeCoupons.find((cp) => cp.code === code.trim().toUpperCase());
    if (!matched) return c.fee;
    const disc = matched.kind === 'percent' ? Math.round((c.fee * matched.value) / 100) : matched.value;
    return Math.max(0, c.fee - disc);
  };

  const start = (c: Course, code = ''): Terms => {
    const fee = computeFeeForCoupon(c, code);
    return { fee: String(fee), plan: splitFee(fee, c.instalments, book.today), note: '' };
  };

  const [userid, setUserid] = useState('');
  const [course, setCourse] = useState(courses[0]);
  const [couponCode, setCouponCode] = useState('');
  const [discountReason, setDiscountReason] = useState('');
  const [terms, setTerms] = useState<Terms>(() => start(courses[0]));
  const [lab, setLab] = useState(true);

  const save = useFeeChange(
    async () => {
      await proxmoxApi.enrol({
        userid,
        courseId: course.id,
        ...termsBody(terms),
        ...(couponCode.trim() ? { couponCode: couponCode.trim().toUpperCase() } : {}),
        ...(discountReason.trim() ? { discountReason: discountReason.trim() } : {}),
      });
      if (!lab || !course.blueprint_id) return { title: 'Student enrolled' };
      try {
        const r = await proxmoxApi.assignLabs({ blueprintId: course.blueprint_id, users: [userid] });
        qc.invalidateQueries({ queryKey: ['labs'] });
        return {
          title: 'Student enrolled',
          detail: r.created > 0 ? `${course.blueprint_name} lab assigned` : 'They already have this lab',
        };
      } catch (e) {
        return {
          title: 'Enrolled, but the lab wasn’t assigned. Try it from the Labs page.',
          detail: explain(e),
          tone: 'danger' as const,
          durationMs: 12_000,
        };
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
            setTerms(start(c, couponCode));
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
              {`${s.firstname} ${s.lastname}`.trim() || s.username} ({s.username}, {s.cohort})
              {taken.has(s.userid) ? ' – already enrolled' : ''}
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

      <div className="grid gap-4 rounded-md border border-line bg-surface-2 p-3 sm:grid-cols-2">
        <Field id="enrol-coupon" label="Coupon code (optional)">
          <input
            id="enrol-coupon"
            list="enrol-coupons-list"
            className="field data bg-surface uppercase"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={32}
            placeholder="EARLYBIRD10"
            value={couponCode}
            onChange={(ev) => {
              const nextCode = ev.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
              setCouponCode(nextCode);
              setTerms(start(course, nextCode));
            }}
          />
          {activeCoupons.length > 0 && (
            <datalist id="enrol-coupons-list">
              {activeCoupons.map((cp) => (
                <option
                  key={cp.id}
                  value={cp.code}
                  label={cp.kind === 'percent' ? `${cp.value}% off` : `${rupees(cp.value)} off`}
                />
              ))}
            </datalist>
          )}
        </Field>
        <Field id="enrol-discount-reason" label="Discount reason (optional)">
          <input
            id="enrol-discount-reason"
            className="field bg-surface"
            maxLength={240}
            placeholder="Early bird, alumni referral, scholarship"
            value={discountReason}
            onChange={(ev) => setDiscountReason(ev.target.value)}
          />
        </Field>
      </div>

      <TermsFields key={`${course.id}-${couponCode}`} value={terms} onChange={setTerms} today={book.today} resplit />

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
          {status === 'left'
            ? 'What they still owe is written off and no longer counted. Their lab is not touched.'
            : 'This doesn’t change their lab or their account.'}
        </p>
      </Field>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <Submit pending={save.isPending} disabled={!termsReady(terms)} label="Save changes" onCancel={onDone} />
    </form>
  );
}

/* ── Tab 2: Online Payment Links & Student UPI UTR Verification ────────── */

type OrderFilter = 'submitted' | 'pending' | 'paid' | 'all';

function OrdersTab({
  orders,
  isLoading,
  error,
}: {
  orders: PaymentOrder[] | undefined;
  isLoading: boolean;
  error: unknown;
}) {
  const [filter, setFilter] = useState<OrderFilter>('submitted');
  const [rejecting, setRejecting] = useState<PaymentOrder | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const approve = useFeeChange(
    (orderId: number) => proxmoxApi.approvePaymentOrder(orderId),
    (res) => {
      pushToast({
        title: `Approved ${rupees(res.amount)}`,
        detail: `Issued invoice ${res.invoiceNo}`,
        tone: 'ok',
      });
    },
  );

  const reject = useFeeChange(
    () => proxmoxApi.rejectPaymentOrder(rejecting!.id, rejectReason),
    () => {
      pushToast({ title: 'UPI claim rejected' });
      setRejecting(null);
      setRejectReason('');
    },
  );

  if (error) return <Alert>{explain(error)}</Alert>;
  if (isLoading || !orders) return <Loading>Loading payment orders…</Loading>;

  const counts = {
    submitted: orders.filter((o) => o.status === 'submitted').length,
    pending: orders.filter((o) => o.status === 'pending').length,
    paid: orders.filter((o) => o.status === 'paid').length,
    all: orders.length,
  };

  const shown = filter === 'all' ? orders : orders.filter((o) => o.status === filter);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-sm text-ink-2">
          Verify 12-character student UPI UTR claims with one click to issue gap-free receipts, or track Razorpay payment links.
        </p>
        <div className="overflow-x-auto pb-0.5">
          <SegmentedControl
            size="sm"
            ariaLabel="Filter online payment orders"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'submitted', label: `Submitted UTRs (${counts.submitted})` },
              { value: 'pending', label: `Pending links (${counts.pending})` },
              { value: 'paid', label: `Paid (${counts.paid})` },
              { value: 'all', label: `All (${counts.all})` },
            ]}
          />
        </div>
      </div>

      {approve.isError && <Alert>{explain(approve.error)}</Alert>}

      <section className={cn(panel, 'overflow-x-auto')} aria-label="Online & UPI orders">
        {shown.length === 0 ? (
          <p className="px-5 py-12 text-center text-ink-2">
            {filter === 'submitted'
              ? 'No student UPI UTR claims are waiting for verification.'
              : 'No payment orders in this view.'}
          </p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className={thead}>
              <tr>
                <th scope="col" className={th}>Student</th>
                <th scope="col" className={th}>Course</th>
                <th scope="col" className={th}>Channel & UTR / Link</th>
                <th scope="col" className={cn(th, 'text-right')}>Amount</th>
                <th scope="col" className={th}>Status</th>
                <th scope="col" className={cn(th, 'text-right')}>Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((o) => {
                const approvingThis = approve.isPending && approve.variables === o.id;
                return (
                  <tr key={o.id}>
                    <td className={td}>
                      <span className="font-medium">{o.student || o.userid}</span>
                      <span className="data block text-xs text-ink-2">
                        {[o.batch, formatDay(o.created_at)].filter(Boolean).join(' · ')}
                      </span>
                    </td>
                    <td className={td}>{o.course || `Enrolment #${o.enrolment_id}`}</td>
                    <td className={td}>
                      <span className="font-medium">
                        {o.provider === 'upi_qr' ? 'Direct UPI QR' : 'Razorpay Link'}
                      </span>
                      {o.utr_reference && (
                        <span className="data block text-xs text-ink">UTR: {o.utr_reference}</span>
                      )}
                      {o.short_url && (
                        <a
                          href={o.short_url}
                          target="_blank"
                          rel="noreferrer"
                          className="data inline-flex items-center gap-1 text-xs text-accent-ink underline underline-offset-2"
                        >
                          {o.short_url.replace(/^https?:\/\//, '')} <ExternalLink className="h-3 w-3" aria-hidden />
                        </a>
                      )}
                      {o.note && <span className="block text-xs text-ink-2">{o.note}</span>}
                    </td>
                    <td className={cn(td, 'text-right font-medium tabular-nums')}>{rupees(o.amount)}</td>
                    <td className={td}>
                      <span
                        className={cn(
                          'inline-flex items-center rounded-control border px-2 py-0.5 text-xs font-medium',
                          o.status === 'submitted'
                            ? 'border-warn/40 bg-warn-soft text-warn-ink'
                            : o.status === 'paid'
                              ? 'border-ok/40 text-ok'
                              : o.status === 'cancelled' || o.status === 'expired'
                                ? 'border-line text-ink-2'
                                : 'border-accent/40 text-accent-ink',
                        )}
                      >
                        {o.status}
                      </span>
                      {o.invoice_no && <span className="data block pt-0.5 text-xs text-ink-2">{o.invoice_no}</span>}
                    </td>
                    <td className={cn(td, 'whitespace-nowrap text-right')}>
                      {o.status === 'submitted' && (
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={approvingThis}
                            onClick={() => approve.mutate(o.id)}
                          >
                            {approvingThis ? <Loader2 className="animate-spin" /> : <Check aria-hidden />}
                            Approve & issue receipt
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={approvingThis}
                            onClick={() => {
                              setRejecting(o);
                              setRejectReason('');
                            }}
                          >
                            <X aria-hidden /> Reject
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <Modal
        open={rejecting !== null}
        onOpenChange={(o) => !o && setRejecting(null)}
        title={rejecting ? `Reject UTR claim from ${rejecting.student ?? 'student'}?` : 'Reject claim'}
      >
        {rejecting && (
          <form
            className="space-y-4"
            onSubmit={(ev) => {
              ev.preventDefault();
              reject.mutate(undefined);
            }}
          >
            <p className="text-sm text-ink-2">
              Tell {rejecting.student ?? 'the student'} why UTR <span className="data">{rejecting.utr_reference}</span> ({rupees(rejecting.amount)}) couldn’t be verified. They’ll receive an in-app notice so they can correct it.
            </p>
            <Field id="reject-utr-note" label="Reason">
              <input
                id="reject-utr-note"
                className="field"
                autoFocus
                maxLength={300}
                placeholder="UTR not found in bank statement / amount mismatch"
                value={rejectReason}
                onChange={(ev) => setRejectReason(ev.target.value)}
                required
              />
            </Field>
            {reject.isError && <Alert>{explain(reject.error)}</Alert>}
            <div className="flex gap-2">
              <Button type="submit" variant="danger" disabled={reject.isPending || !rejectReason.trim()}>
                {reject.isPending && <Loader2 className="animate-spin" />}
                Reject claim
              </Button>
              <Button type="button" variant="ghost" onClick={() => setRejecting(null)}>
                Cancel
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}

/* ── Tab 3: Financial Reports, Unit Economics & CSV / Tally Exports ────── */

function ReportsTab({ today }: { today: string }) {
  const [from, setFrom] = useState(() => defaultReportFrom(today));
  const [to, setTo] = useState(today);
  const validRange = Boolean(from && to && from <= to);

  const reports = useQuery({
    queryKey: ['fee-reports', from, to],
    queryFn: () => proxmoxApi.feeReports({ from, to }),
    enabled: validRange,
  });

  const exportCsv = useMutation({
    mutationFn: () => proxmoxApi.downloadFeesCsv({ from, to }),
    onSuccess: () => pushToast({ title: 'CSV export downloaded', tone: 'ok' }),
    onError: (err) => pushToast({ title: 'CSV export failed', detail: explain(err), tone: 'danger' }),
  });

  const exportTally = useMutation({
    mutationFn: () => proxmoxApi.downloadFeesTallyXml({ from, to }),
    onSuccess: () => pushToast({ title: 'Tally Prime XML downloaded', tone: 'ok' }),
    onError: (err) => pushToast({ title: 'Tally XML export failed', detail: explain(err), tone: 'danger' }),
  });

  const data = reports.data;
  const maxTrend = useMemo(
    () => Math.max(1, ...(data?.monthlyTrend.map((m) => Math.max(m.grossCollected, m.netCollected)) ?? [1])),
    [data?.monthlyTrend],
  );

  return (
    <div className="space-y-6">
      <div className={cn(panel, 'flex flex-wrap items-end justify-between gap-4 p-4 sm:px-5')}>
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="rep-from" className="field-label">From</label>
            <input
              id="rep-from"
              type="date"
              className="field"
              max={to}
              value={from}
              onChange={(ev) => setFrom(ev.target.value)}
            />
          </div>
          <div>
            <label htmlFor="rep-to" className="field-label">To</label>
            <input
              id="rep-to"
              type="date"
              className="field"
              min={from}
              max={today}
              value={to}
              onChange={(ev) => setTo(ev.target.value)}
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={!validRange || exportCsv.isPending}
            onClick={() => exportCsv.mutate()}
          >
            {exportCsv.isPending ? <Loader2 className="animate-spin" /> : <FileSpreadsheet aria-hidden />}
            Export CSV (Excel)
          </Button>
          <Button
            variant="secondary"
            disabled={!validRange || exportTally.isPending}
            onClick={() => exportTally.mutate()}
          >
            {exportTally.isPending ? <Loader2 className="animate-spin" /> : <Download aria-hidden />}
            Export Tally Prime XML
          </Button>
        </div>
      </div>

      {!validRange ? (
        <Alert>The start date cannot be after the end date.</Alert>
      ) : reports.isError ? (
        <Alert>{explain(reports.error)}</Alert>
      ) : !data ? (
        <Loading>Computing financial reports…</Loading>
      ) : (
        <>
          {/* Forecast & Overdue Ageing */}
          <div className="grid gap-4 lg:grid-cols-2">
            <section className={cn(panel, 'p-5')} aria-label="Instalment collection forecast">
              <h2 className="text-sm font-semibold">30 / 60 / 90-day instalment forecast</h2>
              <p className="mt-0.5 text-xs text-ink-2">Scheduled active instalments falling due over the next 3 months.</p>
              <dl className="mt-4 grid grid-cols-3 gap-4">
                <Stat label="Next 30 days" value={rupees(data.forecast.next30)} />
                <Stat label="Next 60 days" value={rupees(data.forecast.next60)} />
                <Stat label="Next 90 days" value={rupees(data.forecast.next90)} />
              </dl>
            </section>

            <section className={cn(panel, 'p-5')} aria-label="Overdue ageing buckets">
              <h2 className="text-sm font-semibold">Overdue ageing</h2>
              <p className="mt-0.5 text-xs text-ink-2">Past-due instalments grouped by days overdue.</p>
              <dl className="mt-4 grid grid-cols-3 gap-4">
                <div>
                  <dt className="text-sm text-ink-2">1–30d</dt>
                  <dd className={cn('mt-0.5 text-xl font-semibold tabular-nums', data.ageing.bucket_1_30.amount > 0 && 'text-warn-ink')}>
                    {rupees(data.ageing.bucket_1_30.amount)}
                  </dd>
                  <dd className="text-xs text-ink-2">{plural(data.ageing.bucket_1_30.students, 'student')}</dd>
                </div>
                <div>
                  <dt className="text-sm text-ink-2">31–60d</dt>
                  <dd className={cn('mt-0.5 text-xl font-semibold tabular-nums', data.ageing.bucket_31_60.amount > 0 && 'text-warn-ink')}>
                    {rupees(data.ageing.bucket_31_60.amount)}
                  </dd>
                  <dd className="text-xs text-ink-2">{plural(data.ageing.bucket_31_60.students, 'student')}</dd>
                </div>
                <div>
                  <dt className="text-sm text-ink-2">61+d</dt>
                  <dd className={cn('mt-0.5 text-xl font-semibold tabular-nums', data.ageing.bucket_61_plus.amount > 0 && 'text-danger')}>
                    {rupees(data.ageing.bucket_61_plus.amount)}
                  </dd>
                  <dd className="text-xs text-ink-2">{plural(data.ageing.bucket_61_plus.students, 'student')}</dd>
                </div>
              </dl>
            </section>
          </div>

          {/* Unit Economics */}
          <section className={cn(panel, 'p-5')} aria-label="Infrastructure unit economics">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold">Lab infrastructure unit economics (30-day rolling)</h2>
              <Link to="/admin/nodes" className="text-xs text-accent-ink underline underline-offset-2">
                Configure node costs & power
              </Link>
            </div>
            <dl className="mt-4 grid gap-4 sm:grid-cols-3">
              <div>
                <dt className="text-sm text-ink-2">Monthly server fixed + est. electricity</dt>
                <dd className="mt-0.5 text-xl font-semibold tabular-nums">
                  {rupees(data.unitEconomics.totalMonthlyInfraInr)}
                </dd>
                <dd className="text-xs text-ink-2">
                  {rupees(data.unitEconomics.monthlyNodeFixedInr)} fixed + {rupees(data.unitEconomics.monthlyPowerEstInr)} est. power
                </dd>
              </div>
              <div>
                <dt className="text-sm text-ink-2">Lab hours delivered (30d)</dt>
                <dd className="data mt-0.5 text-xl font-semibold tabular-nums">
                  {data.unitEconomics.monthlyLabHours} hrs
                </dd>
              </div>
              <div>
                <dt className="text-sm text-ink-2">Cost per lab-hour</dt>
                <dd className="data mt-0.5 text-xl font-semibold tabular-nums">
                  ₹{data.unitEconomics.costPerLabHourInr.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / hr
                </dd>
              </div>
            </dl>
          </section>

          {/* 12-Month Collections Trend */}
          <section className={cn(panel, 'overflow-x-auto')} aria-label="12-month collections trend">
            <div className="border-b border-line px-5 py-3">
              <h2 className="font-semibold">12-month collections trend</h2>
            </div>
            <table className="w-full text-left text-sm">
              <thead className={thead}>
                <tr>
                  <th scope="col" className={th}>Month</th>
                  <th scope="col" className={cn(th, 'w-44')}>Volume</th>
                  <th scope="col" className={cn(th, 'text-right')}>Gross</th>
                  <th scope="col" className={cn(th, 'text-right')}>Refunded</th>
                  <th scope="col" className={cn(th, 'text-right')}>Net collected</th>
                  <th scope="col" className={cn(th, 'text-right')}>Write-offs</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.monthlyTrend.map((m) => (
                  <tr key={m.month}>
                    <td className={cn(td, 'data whitespace-nowrap font-medium')}>{m.month}</td>
                    <td className={td}>
                      <Meter
                        value={Math.max(0, m.netCollected) / maxTrend}
                        tone={m.netCollected > 0 ? 'ok' : 'calm'}
                        className="w-36"
                      />
                    </td>
                    <td className={cn(td, 'text-right tabular-nums')}>{rupees(m.grossCollected)}</td>
                    <td className={cn(td, 'text-right tabular-nums text-ink-2')}>
                      {m.refunded > 0 ? `−${rupees(m.refunded)}` : '₹0'}
                    </td>
                    <td className={cn(td, 'text-right font-semibold tabular-nums')}>{rupees(m.netCollected)}</td>
                    <td className={cn(td, 'text-right tabular-nums text-ink-2')}>{rupees(m.writeOffs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* Course Revenue & Infra Margin */}
          <section className={cn(panel, 'overflow-x-auto')} aria-label="Course revenue and infrastructure margin">
            <div className="border-b border-line px-5 py-3">
              <h2 className="font-semibold">Course revenue & infra margin ({from} to {to})</h2>
            </div>
            <table className="w-full text-left text-sm">
              <thead className={thead}>
                <tr>
                  <th scope="col" className={th}>Course</th>
                  <th scope="col" className={cn(th, 'text-right')}>Enrolments</th>
                  <th scope="col" className={cn(th, 'text-right')}>Agreed</th>
                  <th scope="col" className={cn(th, 'text-right')}>Collected</th>
                  <th scope="col" className={cn(th, 'text-right')}>Overdue</th>
                  <th scope="col" className={cn(th, 'text-right')}>Lab hrs</th>
                  <th scope="col" className={cn(th, 'text-right')}>Est. infra cost</th>
                  <th scope="col" className={cn(th, 'text-right')}>Est. net margin</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.byCourse.map((c) => (
                  <tr key={c.courseId}>
                    <td className={cn(td, 'font-medium')}>{c.course}</td>
                    <td className={cn(td, 'text-right tabular-nums')}>{c.enrolments}</td>
                    <td className={cn(td, 'text-right tabular-nums')}>{rupees(c.agreed)}</td>
                    <td className={cn(td, 'text-right tabular-nums')}>{rupees(c.collected)}</td>
                    <td className={cn(td, 'text-right tabular-nums', c.overdue > 0 && 'text-warn-ink')}>
                      {rupees(c.overdue)}
                    </td>
                    <td className={cn(td, 'data text-right tabular-nums')}>{c.labHours}</td>
                    <td className={cn(td, 'text-right tabular-nums text-ink-2')}>{rupees(c.estInfraCost)}</td>
                    <td
                      className={cn(
                        td,
                        'text-right font-semibold tabular-nums',
                        c.estNetMargin < 0 ? 'text-danger' : c.estNetMargin > 0 && 'text-ok',
                      )}
                    >
                      {c.estNetMargin < 0 ? `−${rupees(Math.abs(c.estNetMargin))}` : rupees(c.estNetMargin)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* By Payment Method */}
          <section className={cn(panel, 'p-5')} aria-label="Collections by payment method">
            <h2 className="font-semibold">By payment method ({from} to {to})</h2>
            {data.byMethod.length === 0 ? (
              <p className="mt-2 text-sm text-ink-2">No payments recorded in this date range.</p>
            ) : (
              <dl className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-5">
                {data.byMethod.map((m) => (
                  <div key={m.method} className="rounded-md border border-line bg-surface-2 p-3">
                    <dt className="text-xs uppercase tracking-wide text-ink-2">
                      {METHOD_LABEL[m.method as PaymentMethod] ?? m.method}
                    </dt>
                    <dd className="mt-1 text-lg font-semibold tabular-nums">{rupees(m.amount)}</dd>
                    <dd className="text-xs text-ink-2">{plural(m.count, 'payment')}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
        </>
      )}
    </div>
  );
}

/* ── Tab 4: Coupons & Billing / GST / Gateway / 9 PM Digest Settings ───── */

function CouponsAndBillingTab({ book, isOwner }: { book: FeeBook; isOwner: boolean }) {
  const couponsQuery = useQuery({
    queryKey: ['fee-coupons'],
    queryFn: () => proxmoxApi.feeCoupons(),
    initialData: book.coupons,
  });
  const [editingCoupon, setEditingCoupon] = useState<FeeCoupon | 'new' | null>(null);
  const [deletingCoupon, setDeletingCoupon] = useState<FeeCoupon | null>(null);

  const delCoupon = useFeeChange(
    (id: number) => proxmoxApi.deleteFeeCoupon(id),
    () => pushToast({ title: 'Coupon deleted' }),
  );

  const coupons = couponsQuery.data ?? [];

  return (
    <div className="space-y-8">
      {/* Coupons section */}
      <section className="space-y-4" aria-label="Fee coupons">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold">Fee coupons</h2>
            <p className="text-sm text-ink-2">
              {isOwner
                ? 'Percentage or flat-rupee discount codes with optional expiry date and usage cap.'
                : 'Active discount coupons (only the institute owner can create or edit coupons and billing settings).'}
            </p>
          </div>
          {isOwner && (
            <Button variant="primary" size="sm" onClick={() => setEditingCoupon('new')}>
              <Plus aria-hidden /> Add coupon
            </Button>
          )}
        </div>

        {delCoupon.isError && <Alert>{explain(delCoupon.error)}</Alert>}

        <div className={cn(panel, 'overflow-x-auto')}>
          {coupons.length === 0 ? (
            <p className="px-5 py-10 text-center text-ink-2">No coupons created yet.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className={thead}>
                <tr>
                  <th scope="col" className={th}>Code</th>
                  <th scope="col" className={th}>Discount</th>
                  <th scope="col" className={th}>Uses</th>
                  <th scope="col" className={th}>Expires</th>
                  <th scope="col" className={th}>Status</th>
                  {isOwner && (
                    <th scope="col" className={cn(th, 'text-right')}>
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {coupons.map((c) => (
                  <tr key={c.id}>
                    <td className={td}>
                      <span className="data font-semibold">{c.code}</span>
                      {c.note && <span className="block text-xs text-ink-2">{c.note}</span>}
                    </td>
                    <td className={cn(td, 'tabular-nums')}>
                      {c.kind === 'percent' ? `${c.value}%` : rupees(c.value)}
                    </td>
                    <td className={cn(td, 'data tabular-nums')}>
                      {c.used_count} / {c.max_uses > 0 ? c.max_uses : '∞'}
                    </td>
                    <td className={td}>{c.expires_on ? day(c.expires_on) : 'No expiry'}</td>
                    <td className={td}>
                      <span
                        className={cn(
                          'inline-flex items-center rounded-control border px-2 py-0.5 text-xs font-medium',
                          c.active ? 'border-ok/40 text-ok' : 'border-line text-ink-2',
                        )}
                      >
                        {c.active ? 'Active' : 'Disabled'}
                      </span>
                    </td>
                    {isOwner && (
                      <td className={cn(td, 'whitespace-nowrap text-right')}>
                        <Button size="sm" onClick={() => setEditingCoupon(c)}>
                          Edit
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="ml-1"
                          aria-label={`Delete coupon ${c.code}`}
                          onClick={() => setDeletingCoupon(c)}
                        >
                          <Trash2 aria-hidden />
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {isOwner && <BillingSettingsForm initial={book.billing} />}

      <Modal
        open={editingCoupon !== null}
        onOpenChange={(o) => !o && setEditingCoupon(null)}
        title={editingCoupon === 'new' ? 'Create coupon' : `Edit coupon ${editingCoupon?.code ?? ''}`}
      >
        {editingCoupon !== null && (
          <CouponFormModal
            existing={editingCoupon === 'new' ? null : editingCoupon}
            onDone={() => setEditingCoupon(null)}
          />
        )}
      </Modal>

      <ConfirmDialog
        tone="day"
        open={deletingCoupon !== null}
        onOpenChange={(o) => !o && setDeletingCoupon(null)}
        title={`Delete coupon ${deletingCoupon?.code ?? ''}?`}
        body="Existing enrolments that already redeemed this coupon keep their agreed fee and coupon code record."
        confirmLabel="Delete coupon"
        onConfirm={() => {
          if (deletingCoupon) delCoupon.mutate(deletingCoupon.id);
          setDeletingCoupon(null);
        }}
      />
    </div>
  );
}

function CouponFormModal({ existing, onDone }: { existing: FeeCoupon | null; onDone: () => void }) {
  const [code, setCode] = useState(existing?.code ?? '');
  const [kind, setKind] = useState<CouponKind>(existing?.kind ?? 'percent');
  const [value, setValue] = useState(existing ? String(existing.value) : '10');
  const [maxUses, setMaxUses] = useState(existing ? String(existing.max_uses) : '0');
  const [expiresOn, setExpiresOn] = useState(existing?.expires_on ?? '');
  const [active, setActive] = useState(existing?.active ?? true);
  const [note, setNote] = useState(existing?.note ?? '');

  const save = useFeeChange(
    () => {
      const payload = {
        code: code.trim().toUpperCase(),
        kind,
        value: Number(value),
        maxUses: Number(maxUses || 0),
        expiresOn: expiresOn || null,
        active,
        note: note.trim(),
      };
      return existing ? proxmoxApi.updateFeeCoupon(existing.id, payload) : proxmoxApi.createFeeCoupon(payload);
    },
    (res) => {
      pushToast({ title: `Coupon ${res.code} saved`, tone: 'ok' });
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
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="cp-code" label="Coupon code">
          <input
            id="cp-code"
            className="field data uppercase"
            autoFocus
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={32}
            placeholder="EARLYBIRD10"
            value={code}
            onChange={(ev) => setCode(ev.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))}
            required
          />
        </Field>
        <Field id="cp-kind" label="Discount type">
          <select id="cp-kind" className="field" value={kind} onChange={(ev) => setKind(ev.target.value as CouponKind)}>
            <option value="percent">Percentage (%)</option>
            <option value="flat">Flat amount (₹)</option>
          </select>
        </Field>
        <Field id="cp-val" label={kind === 'percent' ? 'Discount % (1–100)' : 'Discount amount (₹)'}>
          <input
            id="cp-val"
            className="field data"
            inputMode="numeric"
            pattern="[0-9]+"
            value={value}
            onChange={(ev) => setValue(typedAmount(ev.target.value))}
            required
          />
        </Field>
        <Field id="cp-max" label="Max uses (0 = unlimited)">
          <input
            id="cp-max"
            type="number"
            min={0}
            max={1000000}
            className="field data"
            value={maxUses}
            onChange={(ev) => setMaxUses(ev.target.value)}
            required
          />
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="cp-exp" label="Expiry date (optional)">
          <input
            id="cp-exp"
            type="date"
            className="field"
            value={expiresOn}
            onChange={(ev) => setExpiresOn(ev.target.value)}
          />
        </Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" checked={active} onChange={(ev) => setActive(ev.target.checked)} />
          Coupon active
        </label>
      </div>

      <Field id="cp-note" label="Internal note (optional)">
        <input
          id="cp-note"
          className="field"
          maxLength={240}
          placeholder="New Year RHCSA campaign"
          value={note}
          onChange={(ev) => setNote(ev.target.value)}
        />
      </Field>

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <Submit pending={save.isPending} disabled={code.trim().length < 2 || !Number(value)} label="Save coupon" onCancel={onDone} />
    </form>
  );
}

function BillingSettingsForm({ initial }: { initial?: BillingSettingsView }) {
  const qc = useQueryClient();
  const billingQuery = useQuery({
    queryKey: ['billing-settings'],
    queryFn: () => proxmoxApi.billingSettings(),
    initialData: initial,
  });

  const [invoicePrefix, setInvoicePrefix] = useState(initial?.invoicePrefix ?? 'SKY');
  const [gstEnabled, setGstEnabled] = useState(initial?.gstEnabled ?? false);
  const [gstin, setGstin] = useState(initial?.gstin ?? '');
  const [sacCode, setSacCode] = useState(initial?.sacCode ?? '999293');
  const [gstRate, setGstRate] = useState(String(initial?.gstRate ?? 18));
  const [taxMode, setTaxMode] = useState<BillingTaxMode>(initial?.taxMode ?? 'intra');
  const [gstInclusive, setGstInclusive] = useState(initial?.gstInclusive ?? true);
  const [upiVpa, setUpiVpa] = useState(initial?.upiVpa ?? '');
  const [upiPayeeName, setUpiPayeeName] = useState(initial?.upiPayeeName ?? '');
  const [razorpayKeyId, setRazorpayKeyId] = useState(initial?.razorpayKeyId ?? '');
  const [razorpayKeySecret, setRazorpayKeySecret] = useState('');
  const [clearRazorpaySecret, setClearRazorpaySecret] = useState(false);
  const [razorpayWebhookSecret, setRazorpayWebhookSecret] = useState('');
  const [clearWebhookSecret, setClearWebhookSecret] = useState(false);
  const [ownerDigestEnabled, setOwnerDigestEnabled] = useState(initial?.ownerDigestEnabled ?? false);
  const [ownerDigestHourIst, setOwnerDigestHourIst] = useState(String(initial?.ownerDigestHourIst ?? 21));
  const [digestPreview, setDigestPreview] = useState<{ sent: number; digest?: OwnerDigestData } | null>(null);

  useEffect(() => {
    const b = billingQuery.data;
    if (!b) return;
    setInvoicePrefix(b.invoicePrefix);
    setGstEnabled(b.gstEnabled);
    setGstin(b.gstin);
    setSacCode(b.sacCode);
    setGstRate(String(b.gstRate));
    setTaxMode(b.taxMode);
    setGstInclusive(b.gstInclusive);
    setUpiVpa(b.upiVpa);
    setUpiPayeeName(b.upiPayeeName);
    setRazorpayKeyId(b.razorpayKeyId);
    setOwnerDigestEnabled(b.ownerDigestEnabled);
    setOwnerDigestHourIst(String(b.ownerDigestHourIst));
  }, [billingQuery.data]);

  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.saveBillingSettings({
        invoicePrefix: invoicePrefix.trim().toUpperCase(),
        gstEnabled,
        gstin: gstin.trim().toUpperCase(),
        sacCode: sacCode.trim(),
        gstRate: Number(gstRate),
        taxMode,
        gstInclusive,
        upiVpa: upiVpa.trim(),
        upiPayeeName: upiPayeeName.trim(),
        razorpayKeyId: razorpayKeyId.trim(),
        ...(clearRazorpaySecret
          ? { clearRazorpaySecret: true }
          : razorpayKeySecret.trim()
            ? { razorpayKeySecret: razorpayKeySecret.trim() }
            : {}),
        ...(clearWebhookSecret
          ? { clearWebhookSecret: true }
          : razorpayWebhookSecret.trim()
            ? { razorpayWebhookSecret: razorpayWebhookSecret.trim() }
            : {}),
        ownerDigestEnabled,
        ownerDigestHourIst: Number(ownerDigestHourIst),
      }),
    onSuccess: (updated) => {
      setRazorpayKeySecret('');
      setRazorpayWebhookSecret('');
      setClearRazorpaySecret(false);
      setClearWebhookSecret(false);
      qc.setQueryData(['billing-settings'], updated);
      qc.invalidateQueries({ queryKey: ['fees'] });
      pushToast({ title: 'Billing, gateway & digest settings saved', tone: 'ok' });
    },
  });

  const sendDigest = useMutation({
    mutationFn: () => proxmoxApi.sendOwnerDigestNow(),
    onSuccess: (res) => {
      setDigestPreview(res);
      pushToast({
        title: res.sent > 0 ? `Owner digest sent to ${plural(res.sent, 'recipient')}` : 'Digest preview generated (no owner/staff WhatsApp phones configured)',
        tone: 'ok',
      });
    },
  });

  const webhookUrl = `${window.location.origin}/api/public/webhooks/razorpay`;
  const cur = billingQuery.data;

  return (
    <form
      className={cn(panel, 'space-y-6 p-5 sm:p-6')}
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate();
      }}
    >
      <div>
        <h2 className="font-semibold">Billing, GST, payment gateways & 9 PM owner digest</h2>
        <p className="mt-1 text-sm text-ink-2">
          Controls Indian FY numbering (<span className="data">{invoicePrefix || 'SKY'}/26-27/0001</span>), GST tax breakup on new receipts, online payment options on student pages, and the daily WhatsApp summary.
        </p>
      </div>

      {/* 1. Invoices & GST */}
      <fieldset className="space-y-4 rounded-md border border-line p-4">
        <legend className="px-1 text-sm font-medium">1. Invoice numbering & GST</legend>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="bil-prefix" label="Invoice prefix">
            <input
              id="bil-prefix"
              className="field data uppercase"
              maxLength={12}
              placeholder="SKY"
              value={invoicePrefix}
              onChange={(ev) => setInvoicePrefix(ev.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''))}
              required
            />
          </Field>
          <Field id="bil-sac" label="SAC code">
            <input
              id="bil-sac"
              className="field data"
              maxLength={8}
              placeholder="999293"
              value={sacCode}
              onChange={(ev) => setSacCode(ev.target.value.replace(/\D/g, ''))}
              required
            />
          </Field>
          <label className="flex items-center gap-2 self-end pb-2 text-sm font-medium">
            <input type="checkbox" checked={gstEnabled} onChange={(ev) => setGstEnabled(ev.target.checked)} />
            Issue GST tax invoices
          </label>
        </div>

        {gstEnabled && (
          <div className="grid gap-4 border-t border-line pt-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field id="bil-gstin" label="15-char GSTIN">
              <input
                id="bil-gstin"
                className="field data uppercase"
                maxLength={15}
                placeholder="27AABCU9603R1ZM"
                value={gstin}
                onChange={(ev) => setGstin(ev.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                required
              />
            </Field>
            <Field id="bil-gstrate" label="GST %">
              <input
                id="bil-gstrate"
                type="number"
                min={0}
                max={50}
                step="0.5"
                className="field data"
                value={gstRate}
                onChange={(ev) => setGstRate(ev.target.value)}
                required
              />
            </Field>
            <Field id="bil-taxmode" label="Supply mode">
              <select
                id="bil-taxmode"
                className="field"
                value={taxMode}
                onChange={(ev) => setTaxMode(ev.target.value as BillingTaxMode)}
              >
                <option value="intra">Intra-state (CGST + SGST)</option>
                <option value="inter">Inter-state (IGST)</option>
              </select>
            </Field>
            <label className="flex items-center gap-2 self-end pb-2 text-sm">
              <input type="checkbox" checked={gstInclusive} onChange={(ev) => setGstInclusive(ev.target.checked)} />
              Fees are GST-inclusive
            </label>
          </div>
        )}
      </fieldset>

      {/* 2. Direct UPI QR */}
      <fieldset className="space-y-4 rounded-md border border-line p-4">
        <legend className="px-1 text-sm font-medium">2. Direct UPI QR (0% gateway fee)</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="bil-vpa" label="Institute UPI ID / VPA">
            <input
              id="bil-vpa"
              className="field data"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={120}
              placeholder="skynet@icici"
              value={upiVpa}
              onChange={(ev) => setUpiVpa(ev.target.value)}
            />
          </Field>
          <Field id="bil-payee" label="Payee display name">
            <input
              id="bil-payee"
              className="field"
              maxLength={120}
              placeholder="Skynet Linux Training"
              value={upiPayeeName}
              onChange={(ev) => setUpiPayeeName(ev.target.value)}
            />
          </Field>
        </div>
      </fieldset>

      {/* 3. Razorpay Payment Links */}
      <fieldset className="space-y-4 rounded-md border border-line p-4">
        <legend className="px-1 text-sm font-medium">3. Razorpay Payment Links & webhook</legend>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="bil-rzp-id" label="Key ID">
            <input
              id="bil-rzp-id"
              className="field data"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={80}
              placeholder="rzp_live_..."
              value={razorpayKeyId}
              onChange={(ev) => setRazorpayKeyId(ev.target.value)}
            />
          </Field>

          <div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="bil-rzp-sec" className="field-label">Key Secret</label>
              {cur?.hasRazorpaySecret && !clearRazorpaySecret && (
                <span className="rounded-control border border-ok/40 px-1.5 py-0.5 text-[11px] font-medium text-ok">
                  Saved
                </span>
              )}
            </div>
            <input
              id="bil-rzp-sec"
              type="password"
              autoComplete="new-password"
              className="field data"
              placeholder={cur?.hasRazorpaySecret ? 'Leave blank to keep saved' : 'Enter Key Secret'}
              value={razorpayKeySecret}
              onChange={(ev) => {
                setRazorpayKeySecret(ev.target.value);
                if (ev.target.value) setClearRazorpaySecret(false);
              }}
            />
            {cur?.hasRazorpaySecret && (
              <label className="mt-1 flex items-center gap-1.5 text-xs text-ink-2">
                <input
                  type="checkbox"
                  checked={clearRazorpaySecret}
                  onChange={(ev) => setClearRazorpaySecret(ev.target.checked)}
                />
                Clear saved Key Secret
              </label>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="bil-rzp-wh" className="field-label">Webhook Secret</label>
              {cur?.hasWebhookSecret && !clearWebhookSecret && (
                <span className="rounded-control border border-ok/40 px-1.5 py-0.5 text-[11px] font-medium text-ok">
                  Saved
                </span>
              )}
            </div>
            <input
              id="bil-rzp-wh"
              type="password"
              autoComplete="new-password"
              className="field data"
              placeholder={cur?.hasWebhookSecret ? 'Leave blank to keep saved' : 'Enter Webhook Secret'}
              value={razorpayWebhookSecret}
              onChange={(ev) => {
                setRazorpayWebhookSecret(ev.target.value);
                if (ev.target.value) setClearWebhookSecret(false);
              }}
            />
            {cur?.hasWebhookSecret && (
              <label className="mt-1 flex items-center gap-1.5 text-xs text-ink-2">
                <input
                  type="checkbox"
                  checked={clearWebhookSecret}
                  onChange={(ev) => setClearWebhookSecret(ev.target.checked)}
                />
                Clear saved Webhook Secret
              </label>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface-2 px-3 py-2 text-xs">
          <span className="min-w-0 break-all text-ink-2">
            Webhook endpoint (<span className="data">payment_link.paid</span>):{' '}
            <span className="data font-medium text-ink">{webhookUrl}</span>
          </span>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="h-7 px-2 text-xs"
            onClick={async () => {
              const ok = await copyText(webhookUrl);
              pushToast({ title: ok ? 'Webhook URL copied' : 'Couldn’t copy URL' });
            }}
          >
            <Copy aria-hidden /> Copy URL
          </Button>
        </div>
      </fieldset>

      {/* 4. 9 PM Daily Owner WhatsApp Digest */}
      <fieldset className="space-y-4 rounded-md border border-line p-4">
        <legend className="px-1 text-sm font-medium">4. Daily owner WhatsApp digest</legend>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-end gap-4">
            <label className="flex items-center gap-2 pb-2 text-sm font-medium">
              <input
                type="checkbox"
                checked={ownerDigestEnabled}
                onChange={(ev) => setOwnerDigestEnabled(ev.target.checked)}
              />
              Send daily owner WhatsApp digest
            </label>
            <div className="w-40">
              <label htmlFor="bil-digest-hr" className="field-label">IST hour (0–23)</label>
              <input
                id="bil-digest-hr"
                type="number"
                min={0}
                max={23}
                className="field data"
                value={ownerDigestHourIst}
                onChange={(ev) => setOwnerDigestHourIst(ev.target.value)}
                required
              />
            </div>
          </div>

          <Button
            type="button"
            variant="secondary"
            disabled={sendDigest.isPending}
            onClick={() => sendDigest.mutate()}
          >
            {sendDigest.isPending ? <Loader2 className="animate-spin" /> : <Send aria-hidden />}
            Send digest now
          </Button>
        </div>

        <p className="text-xs text-ink-2">
          21 = 9:00 PM IST. Sends today’s collections, pending UPI claims, enquiries, tomorrow’s demos, absentees, overdue total, backup health, and offline nodes to owner & staff alert phones.
        </p>

        {sendDigest.isError && <Alert>{explain(sendDigest.error)}</Alert>}
        {digestPreview?.digest && (
          <div className="space-y-1.5 rounded-md border border-line bg-surface-2 p-3 text-xs">
            <p className="font-medium text-ink">
              Digest preview ({digestPreview.digest.todayIst} · queued to {plural(digestPreview.sent, 'phone')})
            </p>
            <pre className="whitespace-pre-wrap font-mono text-ink-2">{digestPreview.digest.text}</pre>
          </div>
        )}
      </fieldset>

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex items-center gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save billing settings
        </Button>
      </div>
    </form>
  );
}

/* ── WhatsApp Overdue Reminders & Owners List ──────────────────────────── */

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
        <textarea
          id="remind-text"
          className="field min-h-28 resize-y"
          maxLength={1000}
          required
          value={text}
          onChange={(ev) => setText(ev.target.value)}
        />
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
                <input
                  type="checkbox"
                  className="mt-1"
                  disabled={!!blocked}
                  checked={on}
                  onChange={(ev) => setChanged({ ...changed, [e.id]: ev.target.checked })}
                />
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{e.student}</span>, {e.course}
                  {(blocked || days !== null) && (
                    <span className="block text-xs text-ink-2">
                      {blocked ?? `Reminded ${days === 1 ? 'yesterday' : `${days} days ago`}`}
                    </span>
                  )}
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
          <p className="whitespace-pre-line rounded-md bg-surface-2 px-3 py-2 text-sm [overflow-wrap:anywhere]">
            {reminderText(text, chosen[0].e)}
          </p>
        </div>
      )}
      {send.isError && <Alert>{explain(send.error)}</Alert>}
      <Submit
        pending={send.isPending}
        disabled={!chosen.length || !text.trim()}
        label={chosen.length ? `Send ${plural(chosen.length, 'reminder')}` : 'Nobody selected'}
        onCancel={onDone}
      />
    </form>
  );
}

/** Whole days between a moment and today, both as dates in India like the server's. */
const daysAgo = (iso: string, today: string) =>
  Math.round(
    (Date.parse(today) - Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(iso)))) /
      86_400_000,
  );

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
      <summary className="cursor-pointer font-medium text-ink-2 hover:text-ink">
        Who can see courses and fees ({owner.owners.length})
      </summary>
      <ul className="mt-3 divide-y divide-line">
        {owner.owners.map((o) => (
          <li key={o} className="flex min-h-10 items-center justify-between gap-3">
            <span className="data">{o}</span>
            {o === owner.me ? (
              <span className="text-ink-2">You</span>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                disabled={save.isPending}
                aria-label={`Remove ${o}`}
                onClick={() => save.mutate(owner.owners.filter((x) => x !== o))}
              >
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
          <input
            id="owner-add"
            className="field data"
            placeholder="name@pam"
            autoCapitalize="none"
            spellCheck={false}
            value={add}
            onChange={(ev) => setAdd(ev.target.value)}
            required
          />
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
        <p className="min-w-64 max-w-prose flex-1 text-ink-2">
          Changing a fee here affects new enrolments only. Students already enrolled keep the fee they agreed.
        </p>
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
                    <span className="block text-xs text-ink-2">
                      {[c.duration, !c.active && 'Closed to new students', c.listed && c.active && 'On the course page']
                        .filter(Boolean)
                        .join(', ')}
                    </span>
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
                      <Button
                        size="icon"
                        variant="ghost"
                        className="ml-1"
                        aria-label={`Delete ${c.name}`}
                        onClick={() => setDeleting(c)}
                      >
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
        <input
          id="course-name"
          className="field"
          autoFocus
          maxLength={80}
          placeholder="RHCSA"
          value={f.name}
          onChange={(ev) => setF({ ...f, name: ev.target.value })}
          required
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="course-duration" label="Duration">
          <input
            id="course-duration"
            className="field"
            maxLength={40}
            placeholder="3 months"
            value={f.duration}
            onChange={(ev) => setF({ ...f, duration: ev.target.value })}
          />
        </Field>
        <Field id="course-fee" label="Fee in rupees">
          <input
            id="course-fee"
            className="field"
            inputMode="numeric"
            pattern="[0-9]+"
            title="Whole rupees, without paise"
            value={f.fee}
            onChange={(ev) => setF({ ...f, fee: typedAmount(ev.target.value) })}
            required
          />
        </Field>
        <Field id="course-inst" label="Instalments">
          <input
            id="course-inst"
            type="number"
            min={1}
            max={24}
            className="field"
            value={f.instalments || ''}
            onChange={(ev) => setF({ ...f, instalments: Number(ev.target.value) })}
            required
          />
        </Field>
      </div>
      <Field id="course-lab" label="Lab that comes with it">
        <select
          id="course-lab"
          className="field"
          value={f.blueprintId ?? ''}
          onChange={(ev) => setF({ ...f, blueprintId: ev.target.value ? Number(ev.target.value) : null })}
        >
          <option value="">No lab</option>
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
            {f.listed && !f.active && (
              <span className="block text-xs text-warn-ink">It stays hidden while the course is closed to new students.</span>
            )}
          </span>
        </label>
        {f.listed && (
          <>
            <Field id="course-summary" label="One-line summary">
              <input
                id="course-summary"
                className="field"
                maxLength={400}
                placeholder="Hands-on Red Hat system administration, ready for the EX200 exam"
                value={f.summary}
                onChange={(ev) => setF({ ...f, summary: ev.target.value })}
              />
            </Field>
            <Field id="course-syllabus" label="Syllabus (Markdown, one topic per line)">
              <textarea
                id="course-syllabus"
                className="field min-h-32 font-mono text-xs"
                maxLength={20000}
                placeholder={'- Access the command line\n- Manage users and groups\n- Manage storage with LVM'}
                value={f.syllabus}
                onChange={(ev) => setF({ ...f, syllabus: ev.target.value })}
              />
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
                  onChange={(ev) => setF({ ...f, slug: ev.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })}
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
                <select
                  id="course-modes"
                  className="field"
                  value={f.modes}
                  onChange={(ev) => setF({ ...f, modes: ev.target.value as CourseMode })}
                >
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
