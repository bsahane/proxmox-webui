import * as Dialog from '@radix-ui/react-dialog';
import { Printer, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { day, METHOD_LABEL, paiseRupees, rupees, standingAt } from '@/lib/fees';
import { usePublicCourses } from '@/lib/lab';
import { APP_NAME } from '@/lib/utils';
import type { Enrolment, FeeAdjustment, Institute, Payment, PaymentMethod } from '@/types/proxmox';

const PRINT_SHEET_CSS = `
  @media print {
    @page { size: A4 portrait; margin: 12mm; }
    body { background: #ffffff !important; color: #111827 !important; }
    #root, [data-voucher-hide-print] { display: none !important; }
    [data-voucher-dialog] {
      position: static !important;
      transform: none !important;
      max-height: none !important;
      width: 100% !important;
      max-width: none !important;
      overflow: visible !important;
      border: 0 !important;
      box-shadow: none !important;
      padding: 0 !important;
      background: #ffffff !important;
    }
  }
`;

export interface InvoiceEnrolmentSummary
  extends Pick<Enrolment, 'id' | 'course' | 'batch' | 'fee' | 'plan' | 'payments'> {
  student: string;
  userid?: string;
  list_fee?: number;
  coupon_code?: string;
  discount_reason?: string;
  writeOffs?: number;
}

export function InvoiceModal({
  open,
  onOpenChange,
  payment,
  enrolment,
  institute,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  payment: Payment | null;
  enrolment: InvoiceEnrolmentSummary | null;
  institute?: Partial<Institute> | null;
}) {
  const pub = usePublicCourses(open && !institute);
  const inst = institute ?? pub.data?.institute;
  if (!payment || !enrolment) return null;

  const instName = inst?.name?.trim() || APP_NAME;
  const isGst = Boolean(payment.gst_enabled);
  const docTitle = isGst ? 'TAX INVOICE' : 'FEE RECEIPT';
  const invoiceNo = payment.invoice_no || `#${payment.id}`;
  const then = standingAt(enrolment, payment);
  const writeOffs = enrolment.writeOffs ?? 0;
  const remainingBalance = Math.max(0, then.balance - writeOffs);

  const taxablePaise = payment.taxable_paise ?? payment.amount * 100;
  const cgstPaise = payment.cgst_paise ?? 0;
  const sgstPaise = payment.sgst_paise ?? 0;
  const igstPaise = payment.igst_paise ?? 0;
  const totalPaise = isGst ? taxablePaise + cgstPaise + sgstPaise + igstPaise : payment.amount * 100;
  const gstRate = payment.gst_rate ?? 0;
  const isInter = payment.tax_mode === 'inter' || igstPaise > 0;
  const sacCode = payment.sac_code || '999293';

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay data-voucher-hide-print className="fixed inset-0 z-50 bg-scrim animate-fade" />
        <Dialog.Content
          data-voucher-dialog
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100vh-2rem)] w-[min(52rem,calc(100vw-1.5rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-line bg-surface p-4 text-ink shadow-pop animate-rise sm:p-6"
        >
          {open && <style>{PRINT_SHEET_CSS}</style>}

          <div
            data-voucher-hide-print
            className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3"
          >
            <div>
              <Dialog.Title className="text-lg font-semibold">
                {isGst ? 'Tax invoice' : 'Fee receipt'} <span className="data">{invoiceNo}</span>
              </Dialog.Title>
              <p className="text-xs text-ink-2">Formatted for A4 printing or saving as PDF.</p>
            </div>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="primary" onClick={() => window.print()}>
                <Printer aria-hidden /> Print / Save as PDF
              </Button>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close invoice preview"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </Dialog.Close>
            </div>
          </div>

          <article
            aria-label={`${docTitle} ${invoiceNo}`}
            className="mx-auto rounded-md border border-neutral-300 bg-white p-5 text-neutral-900 sm:p-9 print:border-0 print:p-0"
          >
            <header className="flex flex-wrap items-start justify-between gap-6 border-b-2 border-neutral-900 pb-5">
              <div className="min-w-0 max-w-md space-y-1">
                <h1 className="font-display text-xl font-bold tracking-tight text-neutral-950 sm:text-2xl">
                  {instName}
                </h1>
                {inst?.tagline && <p className="text-xs font-medium text-neutral-600">{inst.tagline}</p>}
                {inst?.address && <p className="whitespace-pre-line text-xs text-neutral-600">{inst.address}</p>}
                {(inst?.phone || inst?.email) && (
                  <p className="text-xs text-neutral-600">
                    {[inst.phone && `Tel: ${inst.phone}`, inst.email && `Email: ${inst.email}`]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
                {isGst && payment.gstin && (
                  <p className="pt-1 font-mono text-xs font-semibold text-neutral-900">GSTIN: {payment.gstin}</p>
                )}
              </div>

              <div className="text-left sm:text-right">
                <p className="inline-block rounded border border-neutral-900 px-2.5 py-1 text-xs font-bold uppercase tracking-[0.18em] text-neutral-950">
                  {docTitle}
                </p>
                <dl className="mt-2.5 space-y-1 text-xs">
                  <div className="flex justify-between gap-4 sm:justify-end">
                    <dt className="text-neutral-500">{isGst ? 'Invoice No.' : 'Receipt No.'}</dt>
                    <dd className="font-mono font-bold text-neutral-950">{invoiceNo}</dd>
                  </div>
                  <div className="flex justify-between gap-4 sm:justify-end">
                    <dt className="text-neutral-500">Payment Date</dt>
                    <dd className="font-medium text-neutral-900">{day(payment.paid_on)}</dd>
                  </div>
                </dl>
                {payment.voided_at && (
                  <p className="mt-2 inline-block rounded border border-red-700 bg-red-50 px-2 py-0.5 text-xs font-bold uppercase text-red-800">
                    CANCELLED{payment.void_reason ? ` — ${payment.void_reason}` : ''}
                  </p>
                )}
              </div>
            </header>

            <section className="mt-5 grid gap-4 border-b border-neutral-200 pb-5 text-sm sm:grid-cols-2">
              <div className="space-y-1">
                <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">Received From</p>
                <p className="text-base font-semibold text-neutral-950">{enrolment.student}</p>
                <p className="text-xs text-neutral-600">
                  {[
                    enrolment.batch && `Batch: ${enrolment.batch}`,
                    enrolment.userid && `Student ID: ${enrolment.userid.replace(/@pve$/, '')}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <div className="space-y-1 sm:text-right">
                <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">Payment Details</p>
                <p className="text-sm font-medium text-neutral-900">
                  Mode: {METHOD_LABEL[payment.method]}
                  {payment.gateway ? ` (${payment.gateway})` : ''}
                </p>
                <p className="text-xs text-neutral-600">
                  Reference: <span className="font-mono text-neutral-800">{payment.reference || '—'}</span>
                </p>
                <p className="text-xs text-neutral-600">Enrolment #{enrolment.id}</p>
              </div>
            </section>

            <section className="mt-5">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-y border-neutral-300 bg-neutral-100 text-xs uppercase tracking-wider text-neutral-600">
                      <th className="px-3 py-2.5 font-semibold">Description</th>
                      {isGst && <th className="px-3 py-2.5 font-semibold">SAC</th>}
                      <th className="px-3 py-2.5 text-right font-semibold">Amount (₹)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200">
                    <tr>
                      <td className="px-3 py-3">
                        <p className="font-semibold text-neutral-900">{enrolment.course}</p>
                        <p className="text-xs text-neutral-600">
                          {isGst ? 'Technical training & lab fee (Taxable value)' : 'Course tuition & lab training fee'}
                        </p>
                      </td>
                      {isGst && <td className="px-3 py-3 font-mono text-xs text-neutral-700">SAC {sacCode}</td>}
                      <td className="px-3 py-3 text-right font-mono tabular-nums text-neutral-900">
                        {isGst ? paiseRupees(taxablePaise) : rupees(payment.amount)}
                      </td>
                    </tr>

                    {isGst && !isInter && (
                      <>
                        <tr>
                          <td className="px-3 py-2 text-xs text-neutral-600" colSpan={2}>
                            CGST @ {gstRate / 2}% (Intra-state)
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-xs tabular-nums text-neutral-800">
                            {paiseRupees(cgstPaise)}
                          </td>
                        </tr>
                        <tr>
                          <td className="px-3 py-2 text-xs text-neutral-600" colSpan={2}>
                            SGST @ {gstRate / 2}% (Intra-state)
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-xs tabular-nums text-neutral-800">
                            {paiseRupees(sgstPaise)}
                          </td>
                        </tr>
                      </>
                    )}

                    {isGst && isInter && (
                      <tr>
                        <td className="px-3 py-2 text-xs text-neutral-600" colSpan={2}>
                          IGST @ {gstRate}% (Inter-state)
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-xs tabular-nums text-neutral-800">
                          {paiseRupees(igstPaise)}
                        </td>
                      </tr>
                    )}
                  </tbody>
                  <tfoot>
                    <tr className="border-y-2 border-neutral-900 bg-neutral-50 font-bold text-neutral-950">
                      <td className="px-3 py-3" colSpan={isGst ? 2 : 1}>
                        Total Received
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-base tabular-nums">
                        {isGst ? paiseRupees(totalPaise) : rupees(payment.amount)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </section>

            <section className="mt-6 rounded border border-neutral-200 bg-neutral-50 p-4 text-xs sm:text-sm">
              <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-neutral-500">
                Course Fee Standing (as of this receipt)
              </p>
              <dl className="grid grid-cols-2 gap-y-1.5 sm:grid-cols-4 sm:gap-4">
                <div>
                  <dt className="text-xs text-neutral-500">Agreed Fee</dt>
                  <dd className="font-mono font-semibold tabular-nums text-neutral-900">
                    {rupees(enrolment.fee)}
                  </dd>
                  {enrolment.list_fee !== undefined && enrolment.list_fee > enrolment.fee && (
                    <dd className="text-[11px] text-neutral-500">
                      List {rupees(enrolment.list_fee)}
                      {enrolment.coupon_code ? ` (${enrolment.coupon_code})` : ''}
                    </dd>
                  )}
                </div>
                <div>
                  <dt className="text-xs text-neutral-500">Paid as of Receipt</dt>
                  <dd className="font-mono font-semibold tabular-nums text-neutral-900">{rupees(then.paid)}</dd>
                </div>
                {writeOffs > 0 && (
                  <div>
                    <dt className="text-xs text-neutral-500">Scholarship / Waiver</dt>
                    <dd className="font-mono font-semibold tabular-nums text-neutral-900">{rupees(writeOffs)}</dd>
                  </div>
                )}
                <div>
                  <dt className="text-xs text-neutral-500">Remaining Balance</dt>
                  <dd className="font-mono font-semibold tabular-nums text-neutral-950">
                    {rupees(remainingBalance)}
                  </dd>
                  {then.next && remainingBalance > 0 && (
                    <dd className="text-[11px] text-neutral-600">
                      Next: {rupees(Math.min(then.next.amount, remainingBalance))} by {day(then.next.due)}
                    </dd>
                  )}
                </div>
              </dl>
            </section>

            <footer className="mt-10 flex flex-wrap items-end justify-between gap-6 border-t border-neutral-200 pt-6 text-xs text-neutral-600">
              <div className="max-w-xs space-y-1">
                <p>Subject to institute fee and batch policies.</p>
                <p className="text-[11px] text-neutral-500">Computer-generated voucher — valid with verified payment reference.</p>
              </div>
              <div className="ml-auto text-right">
                <div className="mb-1.5 ml-auto h-10 w-44 border-b border-neutral-400" aria-hidden />
                <p className="font-semibold text-neutral-900">{inst?.signatory || 'Authorised Signatory'}</p>
                <p className="text-neutral-500">For {instName}</p>
              </div>
            </footer>
          </article>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export interface CreditNoteEnrolmentSummary {
  id: number;
  student: string;
  userid?: string;
  batch: string;
  course: string;
  fee: number;
  paid: number;
  refunded?: number;
  netPaid?: number;
}

export function CreditNoteModal({
  open,
  onOpenChange,
  adjustment,
  enrolment,
  institute,
  gstin,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  adjustment: FeeAdjustment | null;
  enrolment: CreditNoteEnrolmentSummary | null;
  institute?: Partial<Institute> | null;
  gstin?: string;
}) {
  const pub = usePublicCourses(open && !institute);
  const inst = institute ?? pub.data?.institute;
  if (!adjustment || !enrolment) return null;

  const instName = inst?.name?.trim() || APP_NAME;
  const noteNo = adjustment.credit_note_no || `CN-#${adjustment.id}`;
  const methodLabel =
    adjustment.method && adjustment.method in METHOD_LABEL
      ? METHOD_LABEL[adjustment.method as PaymentMethod]
      : 'Bank / UPI';
  const totalRefunded = enrolment.refunded ?? adjustment.amount;
  const netRetained = enrolment.netPaid ?? Math.max(0, enrolment.paid - totalRefunded);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay data-voucher-hide-print className="fixed inset-0 z-50 bg-scrim animate-fade" />
        <Dialog.Content
          data-voucher-dialog
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100vh-2rem)] w-[min(52rem,calc(100vw-1.5rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-line bg-surface p-4 text-ink shadow-pop animate-rise sm:p-6"
        >
          {open && <style>{PRINT_SHEET_CSS}</style>}

          <div
            data-voucher-hide-print
            className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3"
          >
            <div>
              <Dialog.Title className="text-lg font-semibold">
                Credit note <span className="data">{noteNo}</span>
              </Dialog.Title>
              <p className="text-xs text-ink-2">Fee refund credit note formatted for A4 printing or PDF export.</p>
            </div>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="primary" onClick={() => window.print()}>
                <Printer aria-hidden /> Print / Save as PDF
              </Button>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close credit note preview"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </Dialog.Close>
            </div>
          </div>

          <article
            aria-label={`CREDIT NOTE ${noteNo}`}
            className="mx-auto rounded-md border border-neutral-300 bg-white p-5 text-neutral-900 sm:p-9 print:border-0 print:p-0"
          >
            <header className="flex flex-wrap items-start justify-between gap-6 border-b-2 border-neutral-900 pb-5">
              <div className="min-w-0 max-w-md space-y-1">
                <h1 className="font-display text-xl font-bold tracking-tight text-neutral-950 sm:text-2xl">
                  {instName}
                </h1>
                {inst?.tagline && <p className="text-xs font-medium text-neutral-600">{inst.tagline}</p>}
                {inst?.address && <p className="whitespace-pre-line text-xs text-neutral-600">{inst.address}</p>}
                {(inst?.phone || inst?.email) && (
                  <p className="text-xs text-neutral-600">
                    {[inst.phone && `Tel: ${inst.phone}`, inst.email && `Email: ${inst.email}`]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
                {gstin && <p className="pt-1 font-mono text-xs font-semibold text-neutral-900">GSTIN: {gstin}</p>}
              </div>

              <div className="text-left sm:text-right">
                <p className="inline-block rounded border border-neutral-900 px-2.5 py-1 text-xs font-bold uppercase tracking-[0.18em] text-neutral-950">
                  CREDIT NOTE
                </p>
                <dl className="mt-2.5 space-y-1 text-xs">
                  <div className="flex justify-between gap-4 sm:justify-end">
                    <dt className="text-neutral-500">Credit Note No.</dt>
                    <dd className="font-mono font-bold text-neutral-950">{noteNo}</dd>
                  </div>
                  <div className="flex justify-between gap-4 sm:justify-end">
                    <dt className="text-neutral-500">Refund Date</dt>
                    <dd className="font-medium text-neutral-900">{day(adjustment.adjusted_on)}</dd>
                  </div>
                </dl>
              </div>
            </header>

            <section className="mt-5 grid gap-4 border-b border-neutral-200 pb-5 text-sm sm:grid-cols-2">
              <div className="space-y-1">
                <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">Issued To</p>
                <p className="text-base font-semibold text-neutral-950">{enrolment.student}</p>
                <p className="text-xs text-neutral-600">
                  {[
                    enrolment.batch && `Batch: ${enrolment.batch}`,
                    enrolment.userid && `Student ID: ${enrolment.userid.replace(/@pve$/, '')}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <div className="space-y-1 sm:text-right">
                <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">Refund Details</p>
                <p className="text-sm font-medium text-neutral-900">Refunded via: {methodLabel}</p>
                <p className="text-xs text-neutral-600">
                  Reference: <span className="font-mono text-neutral-800">{adjustment.reference || '—'}</span>
                </p>
                <p className="text-xs text-neutral-600">Enrolment #{enrolment.id}</p>
              </div>
            </section>

            <section className="mt-5">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-y border-neutral-300 bg-neutral-100 text-xs uppercase tracking-wider text-neutral-600">
                    <th className="px-3 py-2.5 font-semibold">Particulars & Reason</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Refund Amount (₹)</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="px-3 py-3.5">
                      <p className="font-semibold text-neutral-900">Course fee refund — {enrolment.course}</p>
                      <p className="mt-0.5 text-xs text-neutral-600">Reason: {adjustment.reason}</p>
                    </td>
                    <td className="px-3 py-3.5 text-right font-mono tabular-nums text-neutral-900">
                      {rupees(adjustment.amount)}
                    </td>
                  </tr>
                </tbody>
                <tfoot>
                  <tr className="border-y-2 border-neutral-900 bg-neutral-50 font-bold text-neutral-950">
                    <td className="px-3 py-3">Total Refunded</td>
                    <td className="px-3 py-3 text-right font-mono text-base tabular-nums">
                      {rupees(adjustment.amount)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </section>

            <section className="mt-6 rounded border border-neutral-200 bg-neutral-50 p-4 text-xs sm:text-sm">
              <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-neutral-500">
                Account Summary
              </p>
              <dl className="grid grid-cols-3 gap-4">
                <div>
                  <dt className="text-xs text-neutral-500">Gross Paid</dt>
                  <dd className="font-mono font-semibold tabular-nums text-neutral-900">{rupees(enrolment.paid)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-neutral-500">Total Refunded</dt>
                  <dd className="font-mono font-semibold tabular-nums text-neutral-900">{rupees(totalRefunded)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-neutral-500">Net Retained</dt>
                  <dd className="font-mono font-semibold tabular-nums text-neutral-950">{rupees(netRetained)}</dd>
                </div>
              </dl>
            </section>

            <footer className="mt-10 flex flex-wrap items-end justify-between gap-6 border-t border-neutral-200 pt-6 text-xs text-neutral-600">
              <div className="max-w-xs space-y-1">
                <p>Fee refund voucher recorded against enrolment #{enrolment.id}.</p>
              </div>
              <div className="ml-auto text-right">
                <div className="mb-1.5 ml-auto h-10 w-44 border-b border-neutral-400" aria-hidden />
                <p className="font-semibold text-neutral-900">{inst?.signatory || 'Authorised Signatory'}</p>
                <p className="text-neutral-500">For {instName}</p>
              </div>
            </footer>
          </article>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
