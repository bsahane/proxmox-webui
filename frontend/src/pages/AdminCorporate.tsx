import { useState, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Copy,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Loader2,
  Plus,
  Printer,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { ConfirmDialog } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { Meter } from '@/components/ui/meter';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { attendanceTone, plainDay } from '@/lib/academy';
import { rupees, typedAmount } from '@/lib/fees';
import { usePublicCourses } from '@/lib/lab';
import { pushToast } from '@/lib/ui-store';
import { formatDay, plural } from '@/lib/updates';
import { APP_NAME, cn, copyText } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type {
  CorporateClient,
  CorporateProposal,
  CorporateReport,
  Institute,
  ProposalStatus,
} from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const thead = 'border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2';
const th = 'px-3 py-2.5 font-medium first:pl-5';
const td = 'px-3 py-3 first:pl-5 align-top';

const portalUrl = (code: string) => `${location.origin}/corporate/${code}`;

type CorpTab = 'clients' | 'proposals';

const PROPOSAL_STATUS_LABEL: Record<ProposalStatus, string> = {
  draft: 'Draft',
  sent: 'Sent',
  accepted: 'Accepted',
  declined: 'Declined',
};

const PRINT_PROPOSAL_CSS = `
  @media print {
    @page { size: A4 portrait; margin: 12mm; }
    body { background: #ffffff !important; color: #111827 !important; }
    #root, [data-proposal-hide-print] { display: none !important; }
    [data-proposal-dialog] {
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

/** Corporate training clients, contracts & B2B proposals (`SKY-Q-YYYY-NNN`). */
export default function AdminCorporate() {
  const [tab, setTab] = useState<CorpTab>('clients');
  const clients = useQuery({ queryKey: ['corporate-clients'], queryFn: () => proxmoxApi.corporateClients() });
  const proposals = useQuery({
    queryKey: ['corporate-proposals'],
    queryFn: () => proxmoxApi.corporateProposals(),
  });
  const cohorts = useQuery({ queryKey: ['cohorts'], queryFn: () => proxmoxApi.cohorts() });
  const pub = usePublicCourses();

  const [editingClient, setEditingClient] = useState<CorporateClient | 'new' | null>(null);
  const [deletingClient, setDeletingClient] = useState<CorporateClient | null>(null);
  const [reportId, setReportId] = useState<number | null>(null);

  const [editingProposal, setEditingProposal] = useState<CorporateProposal | 'new' | null>(null);
  const [deletingProposal, setDeletingProposal] = useState<CorporateProposal | null>(null);
  const [printingProposal, setPrintingProposal] = useState<CorporateProposal | null>(null);

  const qc = useQueryClient();

  const delClient = useMutation({
    mutationFn: (id: number) => proxmoxApi.deleteCorporateClient(id),
    onSuccess: () => pushToast({ title: 'Corporate client deleted' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['corporate-clients'] }),
  });

  const rotate = useMutation({
    mutationFn: (id: number) => proxmoxApi.rotateCorporateCode(id),
    onSuccess: async (code) => {
      const copied = await copyText(portalUrl(code));
      pushToast({
        title: 'New report link generated',
        detail: copied ? 'Copied to clipboard. The old link no longer works.' : 'The old link no longer works.',
      });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['corporate-clients'] }),
  });

  const delProposal = useMutation({
    mutationFn: (id: number) => proxmoxApi.deleteCorporateProposal(id),
    onSuccess: () => pushToast({ title: 'Proposal deleted' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['corporate-proposals'] }),
  });

  if (clients.isLoadingError) return <Alert>{explain(clients.error)}</Alert>;
  if (!clients.data) return <Loading>Loading corporate batches…</Loading>;

  const proposalCount = proposals.data?.length ?? 0;

  return (
    <div className="mt-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-64 max-w-prose flex-1 text-ink-2">
          Manage enterprise training contracts, PO numbers, GST billing and shareable HR reports, or prepare printable B2B training proposals and quotes.
        </p>
        {tab === 'clients' ? (
          <Button variant="primary" onClick={() => setEditingClient('new')}>
            <Plus aria-hidden /> Add corporate client
          </Button>
        ) : (
          <Button variant="primary" onClick={() => setEditingProposal('new')}>
            <Plus aria-hidden /> Create proposal / quote
          </Button>
        )}
      </div>

      <div className="max-w-full overflow-x-auto">
        <SegmentedControl
          size="sm"
          ariaLabel="Corporate section"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'clients', label: `Clients & contracts (${clients.data.length})` },
            { value: 'proposals', label: `Proposals & quotes (${proposalCount})` },
          ]}
        />
      </div>

      {(delClient.isError || rotate.isError || delProposal.isError) && (
        <Alert>{explain(delClient.error ?? rotate.error ?? delProposal.error)}</Alert>
      )}

      {tab === 'clients' ? (
        <>
          {clients.data.length === 0 ? (
            <p className={cn(panel, 'px-5 py-12 text-center text-ink-2')}>
              No corporate clients yet. Create a cohort on the Students page for the company’s batch, then link it here.
            </p>
          ) : (
            <section className={cn(panel, 'overflow-x-auto')} aria-label="Corporate clients">
              <table className="w-full text-left text-sm">
                <thead className={thead}>
                  <tr>
                    <th scope="col" className={th}>Company & contact</th>
                    <th scope="col" className={th}>Contract & billing</th>
                    <th scope="col" className={th}>Batches</th>
                    <th scope="col" className={th}>HR report link</th>
                    <th scope="col" className={th}>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {clients.data.map((c) => {
                    const contractVal = c.contract_value ?? 0;
                    const invoiced = c.invoiced_amount ?? 0;
                    const paid = c.paid_amount ?? 0;
                    const hasContract =
                      contractVal > 0 ||
                      invoiced > 0 ||
                      paid > 0 ||
                      Boolean(c.po_number) ||
                      (c.headcount ?? 0) > 0 ||
                      Boolean(c.starts_on || c.ends_on);

                    return (
                      <tr key={c.id}>
                        <td className={td}>
                          <span className="font-medium">{c.company}</span>
                          <span className="block text-xs text-ink-2">
                            {[c.contact_name, c.email, c.phone].filter(Boolean).join(' · ') || 'No HR contact details'}
                          </span>
                          {c.billing_gstin && (
                            <span className="data mt-0.5 block text-xs text-ink-2">GSTIN: {c.billing_gstin}</span>
                          )}
                          {(c.note || c.notes) && (
                            <span className="mt-1 block max-w-sm text-xs text-ink-2">
                              {[c.note, c.notes].filter(Boolean).join(' · ')}
                            </span>
                          )}
                        </td>
                        <td className={td}>
                          {!hasContract ? (
                            <span className="text-xs text-ink-2">—</span>
                          ) : (
                            <div className="space-y-0.5 text-xs">
                              {contractVal > 0 && (
                                <p className="data font-medium text-ink">
                                  Contract: {rupees(contractVal)}
                                  {(c.headcount ?? 0) > 0 && ` · ${c.headcount} learners`}
                                </p>
                              )}
                              {contractVal === 0 && (c.headcount ?? 0) > 0 && (
                                <p className="data text-ink">{c.headcount} learners</p>
                              )}
                              {(invoiced > 0 || paid > 0) && (
                                <p className="data text-ink-2">
                                  Invoiced {rupees(invoiced)} · Paid{' '}
                                  <span className={cn(paid >= invoiced && invoiced > 0 && 'text-ok')}>
                                    {rupees(paid)}
                                  </span>
                                </p>
                              )}
                              {c.po_number && <p className="data text-ink-2">PO: {c.po_number}</p>}
                              {(c.starts_on || c.ends_on) && (
                                <p className="text-ink-2">
                                  {[c.starts_on && plainDay(c.starts_on), c.ends_on && plainDay(c.ends_on)]
                                    .filter(Boolean)
                                    .join(' – ')}
                                </p>
                              )}
                            </div>
                          )}
                        </td>
                        <td className={td}>
                          <span className="data text-xs">{c.cohorts.join(', ')}</span>
                        </td>
                        <td className={td}>
                          {c.portal_enabled ? (
                            <div className="space-y-1.5">
                              <div className="flex flex-wrap items-center gap-1">
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={async () =>
                                    pushToast({
                                      title: (await copyText(portalUrl(c.portal_code)))
                                        ? 'HR report link copied'
                                        : 'Couldn’t copy link',
                                    })
                                  }
                                >
                                  <Copy aria-hidden /> Copy link
                                </Button>
                                <Button size="icon" variant="ghost" asChild>
                                  <a
                                    href={`/corporate/${c.portal_code}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    aria-label={`Open HR report for ${c.company}`}
                                  >
                                    <ExternalLink aria-hidden />
                                  </a>
                                </Button>
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  title="Rotate report link (invalidates the current link)"
                                  aria-label={`Rotate report link for ${c.company}`}
                                  disabled={rotate.isPending}
                                  onClick={() => rotate.mutate(c.id)}
                                >
                                  <RefreshCw aria-hidden />
                                </Button>
                              </div>
                              <p className="text-xs text-ink-2">
                                <span>
                                  {c.views_count > 0
                                    ? `${plural(c.views_count, 'view')}${c.last_viewed_at ? ` · last ${formatDay(c.last_viewed_at)}` : ''}`
                                    : 'No views yet'}
                                </span>
                                {c.expires_at && (
                                  <>
                                    {' · '}
                                    <span className={cn(Date.parse(c.expires_at) < Date.now() && 'font-medium text-danger')}>
                                      {Date.parse(c.expires_at) < Date.now()
                                        ? `Expired ${formatDay(c.expires_at)}`
                                        : `Expires ${formatDay(c.expires_at)}`}
                                    </span>
                                  </>
                                )}
                              </p>
                            </div>
                          ) : (
                            <span className="text-xs text-ink-2">Link disabled</span>
                          )}
                        </td>
                        <td className={cn(td, 'whitespace-nowrap text-right')}>
                          <Button size="sm" variant="primary" onClick={() => setReportId(c.id)}>
                            <FileSpreadsheet aria-hidden /> Report
                          </Button>
                          <Button size="sm" variant="ghost" className="ml-1" onClick={() => setEditingClient(c)}>
                            Edit
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`Delete ${c.company}`}
                            onClick={() => setDeletingClient(c)}
                          >
                            <Trash2 aria-hidden />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          )}

          {reportId !== null && <InlineCorporateReport id={reportId} onClose={() => setReportId(null)} />}
        </>
      ) : (
        <ProposalsTable
          proposals={proposals.data}
          error={proposals.error}
          isError={proposals.isError}
          onPrint={setPrintingProposal}
          onEdit={setEditingProposal}
          onDelete={setDeletingProposal}
        />
      )}

      <Modal
        open={editingClient !== null}
        onOpenChange={(o) => !o && setEditingClient(null)}
        title={editingClient === 'new' ? 'Add corporate client' : 'Edit corporate client'}
      >
        {editingClient && (
          <CorporateForm
            client={editingClient === 'new' ? null : editingClient}
            cohorts={cohorts.data?.map((c) => c.id) ?? []}
            onDone={() => setEditingClient(null)}
          />
        )}
      </Modal>

      <Modal
        open={editingProposal !== null}
        onOpenChange={(o) => !o && setEditingProposal(null)}
        title={
          editingProposal === 'new'
            ? 'Create corporate proposal / quote'
            : `Edit quote ${editingProposal?.quote_no ?? ''}`
        }
      >
        {editingProposal && (
          <ProposalForm
            proposal={editingProposal === 'new' ? null : editingProposal}
            clients={clients.data}
            onDone={() => setEditingProposal(null)}
          />
        )}
      </Modal>

      <ProposalPrintModal
        proposal={printingProposal}
        institute={pub.data?.institute}
        onClose={() => setPrintingProposal(null)}
      />

      <ConfirmDialog
        tone="day"
        open={deletingClient !== null}
        onOpenChange={(o) => !o && setDeletingClient(null)}
        title={`Remove ${deletingClient?.company ?? ''}?`}
        body="This deletes the corporate client profile and invalidates its HR report link. The cohorts, students, labs and certificates themselves are untouched."
        confirmLabel="Remove client"
        onConfirm={() => {
          if (deletingClient) delClient.mutate(deletingClient.id);
          setDeletingClient(null);
        }}
      />

      <ConfirmDialog
        tone="day"
        open={deletingProposal !== null}
        onOpenChange={(o) => !o && setDeletingProposal(null)}
        title={`Delete quote ${deletingProposal?.quote_no ?? ''}?`}
        body={`This permanently deletes the proposal for ${deletingProposal?.company ?? 'this client'}.`}
        confirmLabel="Delete quote"
        onConfirm={() => {
          if (deletingProposal) delProposal.mutate(deletingProposal.id);
          setDeletingProposal(null);
        }}
      />
    </div>
  );
}

/* ── Proposals & Quotes Tab ───────────────────────────────────────────── */

function ProposalsTable({
  proposals,
  error,
  isError,
  onPrint,
  onEdit,
  onDelete,
}: {
  proposals: CorporateProposal[] | undefined;
  error: unknown;
  isError: boolean;
  onPrint: (p: CorporateProposal) => void;
  onEdit: (p: CorporateProposal) => void;
  onDelete: (p: CorporateProposal) => void;
}) {
  if (isError) return <Alert>{explain(error)}</Alert>;
  if (!proposals) return <Loading>Loading proposals & quotes…</Loading>;

  if (proposals.length === 0) {
    return (
      <p className={cn(panel, 'px-5 py-12 text-center text-ink-2')}>
        No corporate training proposals yet. Use “Create proposal / quote” to generate an official SKY-Q-YYYY-NNN quote ready to print or save as A4 PDF.
      </p>
    );
  }

  return (
    <section className={cn(panel, 'overflow-x-auto')} aria-label="Corporate proposals and quotes">
      <table className="w-full text-left text-sm">
        <thead className={thead}>
          <tr>
            <th scope="col" className={th}>Quote No.</th>
            <th scope="col" className={th}>Company & contact</th>
            <th scope="col" className={th}>Program & headcount</th>
            <th scope="col" className={cn(th, 'text-right')}>Fee + GST</th>
            <th scope="col" className={th}>Status & validity</th>
            <th scope="col" className={th}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {proposals.map((p) => (
            <tr key={p.id}>
              <td className={td}>
                <span className="data font-semibold text-ink">{p.quote_no}</span>
                <span className="block text-xs text-ink-2">{formatDay(p.created_at)}</span>
              </td>
              <td className={td}>
                <span className="font-medium text-ink">{p.company}</span>
                <span className="block text-xs text-ink-2">
                  {[p.contact_name, p.contact_email, p.contact_phone].filter(Boolean).join(' · ') || '—'}
                </span>
              </td>
              <td className={td}>
                <span className="font-medium text-ink">{p.title}</span>
                <span className="block text-xs text-ink-2">{plural(p.headcount, 'learner')}</span>
              </td>
              <td className={cn(td, 'text-right')}>
                <span className="data font-semibold text-ink">{rupees(p.total_with_gst)}</span>
                <span className="data block text-xs text-ink-2">
                  {rupees(p.amount)} + {p.gst_rate}% GST
                </span>
              </td>
              <td className={td}>
                <span
                  className={cn(
                    'inline-flex h-6 items-center rounded-control border px-2 text-xs font-medium',
                    p.status === 'accepted'
                      ? 'border-ok/40 text-ok'
                      : p.status === 'sent'
                        ? 'border-accent text-accent-ink'
                        : p.status === 'declined'
                          ? 'border-danger/30 text-danger'
                          : 'border-line text-ink-2',
                  )}
                >
                  {PROPOSAL_STATUS_LABEL[p.status]}
                </span>
                {p.valid_until && (
                  <span className="mt-1 block text-xs text-ink-2">Valid until {plainDay(p.valid_until)}</span>
                )}
              </td>
              <td className={cn(td, 'whitespace-nowrap text-right')}>
                <Button size="sm" variant="primary" onClick={() => onPrint(p)}>
                  <FileText aria-hidden /> Quote / PDF
                </Button>
                <Button size="sm" variant="ghost" className="ml-1" onClick={() => onEdit(p)}>
                  Edit
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Delete quote ${p.quote_no}`}
                  onClick={() => onDelete(p)}
                >
                  <Trash2 aria-hidden />
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function ProposalForm({
  proposal,
  clients,
  onDone,
}: {
  proposal: CorporateProposal | null;
  clients: CorporateClient[];
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [f, setF] = useState({
    clientId: proposal?.client_id ? String(proposal.client_id) : '',
    company: proposal?.company ?? '',
    contactName: proposal?.contact_name ?? '',
    contactEmail: proposal?.contact_email ?? '',
    contactPhone: proposal?.contact_phone ?? '',
    title: proposal?.title ?? '',
    headcount: String(proposal?.headcount ?? 15),
    amount: String(proposal?.amount ?? 0),
    gstRate: String(proposal?.gst_rate ?? 18),
    validUntil: proposal?.valid_until ?? '',
    status: (proposal?.status ?? 'draft') as ProposalStatus,
    deliverables:
      proposal?.deliverables ??
      '- Instructor-led hands-on training sessions\n- Dedicated multi-VM browser lab pods per engineer\n- Timed auto-graded practical assessments\n- Live HR & L&D attendance and lab-hour progress portal\n- QR-verifiable completion certificates',
  });

  const baseAmt = Number(f.amount) || 0;
  const gstPct = Number(f.gstRate) || 0;
  const gstAmt = Math.round((baseAmt * gstPct) / 100);
  const totalAmt = baseAmt + gstAmt;

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        clientId: f.clientId ? Number(f.clientId) : null,
        enquiryId: proposal?.enquiry_id ?? null,
        company: f.company.trim(),
        contactName: f.contactName.trim(),
        contactEmail: f.contactEmail.trim(),
        contactPhone: f.contactPhone.trim(),
        title: f.title.trim(),
        headcount: Number(f.headcount) || 1,
        amount: baseAmt,
        gstRate: gstPct,
        deliverables: f.deliverables.trim(),
        validUntil: f.validUntil || null,
        status: f.status,
      };
      return proposal
        ? proxmoxApi.updateCorporateProposal(proposal.id, payload)
        : proxmoxApi.createCorporateProposal(payload);
    },
    onSuccess: (res) => {
      pushToast({
        title: proposal ? `Updated ${res.quoteNo}` : `Created quote ${res.quoteNo}`,
        tone: 'ok',
      });
      qc.invalidateQueries({ queryKey: ['corporate-proposals'] });
      onDone();
    },
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      {clients.length > 0 && (
        <div>
          <label htmlFor="prop-client" className="field-label">
            Link existing corporate client (optional)
          </label>
          <select
            id="prop-client"
            className="field"
            value={f.clientId}
            onChange={(e) => {
              const cid = e.target.value;
              const match = clients.find((c) => String(c.id) === cid);
              setF((cur) => ({
                ...cur,
                clientId: cid,
                company: match && !cur.company ? match.company : cur.company,
                contactName: match && !cur.contactName ? match.contact_name : cur.contactName,
                contactEmail: match && !cur.contactEmail ? match.email : cur.contactEmail,
                contactPhone: match && !cur.contactPhone ? match.phone : cur.contactPhone,
              }));
            }}
          >
            <option value="">Standalone proposal</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.company}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="prop-company" className="field-label">Company name</label>
          <input
            id="prop-company"
            className="field"
            autoFocus
            maxLength={160}
            placeholder="Acme Cloud Systems Pvt Ltd"
            value={f.company}
            onChange={(e) => setF({ ...f, company: e.target.value })}
            required
          />
        </div>
        <div>
          <label htmlFor="prop-contact" className="field-label">Contact person</label>
          <input
            id="prop-contact"
            className="field"
            maxLength={120}
            placeholder="Meera Joshi"
            value={f.contactName}
            onChange={(e) => setF({ ...f, contactName: e.target.value })}
          />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="prop-email" className="field-label">Contact email</label>
          <input
            id="prop-email"
            type="email"
            className="field"
            maxLength={200}
            value={f.contactEmail}
            onChange={(e) => setF({ ...f, contactEmail: e.target.value })}
          />
        </div>
        <div>
          <label htmlFor="prop-phone" className="field-label">Contact phone</label>
          <input
            id="prop-phone"
            type="tel"
            className="field"
            maxLength={40}
            value={f.contactPhone}
            onChange={(e) => setF({ ...f, contactPhone: e.target.value })}
          />
        </div>
      </div>

      <div>
        <label htmlFor="prop-title" className="field-label">Proposal / program title</label>
        <input
          id="prop-title"
          className="field"
          maxLength={200}
          placeholder="RHCSA + Ansible Automation Corporate Batch (15 Engineers)"
          value={f.title}
          onChange={(e) => setF({ ...f, title: e.target.value })}
          required
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor="prop-headcount" className="field-label">Headcount</label>
          <input
            id="prop-headcount"
            type="number"
            min={1}
            max={100000}
            className="field data"
            value={f.headcount}
            onChange={(e) => setF({ ...f, headcount: e.target.value })}
            required
          />
        </div>
        <div>
          <label htmlFor="prop-amount" className="field-label">Base fee (₹)</label>
          <input
            id="prop-amount"
            className="field data"
            inputMode="numeric"
            value={f.amount}
            onChange={(e) => setF({ ...f, amount: typedAmount(e.target.value) })}
            required
          />
        </div>
        <div>
          <label htmlFor="prop-gst" className="field-label">GST rate (%)</label>
          <input
            id="prop-gst"
            type="number"
            min={0}
            max={50}
            step="0.01"
            className="field data"
            value={f.gstRate}
            onChange={(e) => setF({ ...f, gstRate: e.target.value })}
            required
          />
        </div>
      </div>

      <p className="rounded-md border border-line bg-surface-2 px-3 py-2 text-xs text-ink-2">
        Summary: <strong className="data text-ink">{rupees(baseAmt)}</strong> +{' '}
        <span className="data">{rupees(gstAmt)}</span> ({gstPct}% GST) ={' '}
        <strong className="data text-ink">{rupees(totalAmt)}</strong>
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="prop-valid" className="field-label">Quote valid until (optional)</label>
          <input
            id="prop-valid"
            type="date"
            className="field"
            value={f.validUntil}
            onChange={(e) => setF({ ...f, validUntil: e.target.value })}
          />
        </div>
        <div>
          <label htmlFor="prop-status" className="field-label">Status</label>
          <select
            id="prop-status"
            className="field"
            value={f.status}
            onChange={(e) => setF({ ...f, status: e.target.value as ProposalStatus })}
          >
            {(['draft', 'sent', 'accepted', 'declined'] as const).map((st) => (
              <option key={st} value={st}>
                {PROPOSAL_STATUS_LABEL[st]}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label htmlFor="prop-deliv" className="field-label">Deliverables, curriculum scope & commercial terms</label>
        <textarea
          id="prop-deliv"
          className="field min-h-28 py-2"
          maxLength={8000}
          value={f.deliverables}
          onChange={(e) => setF({ ...f, deliverables: e.target.value })}
        />
      </div>

      {save.isError && <Alert>{explain(save.error)}</Alert>}

      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending || !f.company.trim() || !f.title.trim()}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save proposal
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}

function ProposalPrintModal({
  proposal,
  institute,
  onClose,
}: {
  proposal: CorporateProposal | null;
  institute: Institute | undefined;
  onClose: () => void;
}) {
  if (!proposal) return null;
  const instName = institute?.name?.trim() || APP_NAME;
  const perLearner =
    proposal.headcount > 0 ? Math.round(proposal.amount / proposal.headcount) : proposal.amount;

  return (
    <Dialog.Root open={proposal !== null} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay data-proposal-hide-print className="fixed inset-0 z-50 bg-scrim animate-fade" />
        <Dialog.Content
          data-proposal-dialog
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100vh-2rem)] w-[min(52rem,calc(100vw-1.5rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-line bg-surface p-4 text-ink shadow-pop animate-rise sm:p-6"
        >
          <style>{PRINT_PROPOSAL_CSS}</style>

          <div
            data-proposal-hide-print
            className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3"
          >
            <div>
              <Dialog.Title className="text-lg font-semibold">
                Training Proposal / Quote <span className="data">{proposal.quote_no}</span>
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
                  aria-label="Close proposal preview"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </Dialog.Close>
            </div>
          </div>

          <article
            aria-label={`Training Proposal ${proposal.quote_no}`}
            className="mx-auto rounded-md border border-neutral-300 bg-white p-6 text-neutral-900 sm:p-9 print:border-0 print:p-0"
          >
            <header className="flex flex-wrap items-start justify-between gap-6 border-b-2 border-neutral-900 pb-5">
              <div className="min-w-0 max-w-md space-y-1">
                <h1 className="font-display text-xl font-bold tracking-tight text-neutral-950 sm:text-2xl">
                  {instName}
                </h1>
                {institute?.tagline && <p className="text-xs font-medium text-neutral-600">{institute.tagline}</p>}
                {institute?.address && (
                  <p className="whitespace-pre-line text-xs text-neutral-600">{institute.address}</p>
                )}
                {(institute?.phone || institute?.email) && (
                  <p className="text-xs text-neutral-600">
                    {[institute.phone, institute.email].filter(Boolean).join(' · ')}
                  </p>
                )}
              </div>
              <div className="text-right">
                <p className="text-xs font-bold uppercase tracking-widest text-neutral-500">
                  Training Proposal / Quote
                </p>
                <p className="mt-1 font-mono text-lg font-bold text-neutral-950">{proposal.quote_no}</p>
                <p className="mt-1 text-xs text-neutral-600">Date: {formatDay(proposal.created_at)}</p>
                {proposal.valid_until && (
                  <p className="text-xs font-medium text-neutral-700">
                    Valid until: {plainDay(proposal.valid_until)}
                  </p>
                )}
              </div>
            </header>

            <section className="mt-6 grid gap-4 border-b border-neutral-200 pb-5 sm:grid-cols-2">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-neutral-500">Prepared For</p>
                <p className="mt-1 text-base font-bold text-neutral-950">{proposal.company}</p>
                {proposal.contact_name && (
                  <p className="text-sm text-neutral-700">Attn: {proposal.contact_name}</p>
                )}
                {(proposal.contact_email || proposal.contact_phone) && (
                  <p className="text-xs text-neutral-600">
                    {[proposal.contact_email, proposal.contact_phone].filter(Boolean).join(' · ')}
                  </p>
                )}
              </div>
              <div className="sm:text-right">
                <p className="text-xs font-bold uppercase tracking-wider text-neutral-500">Program Overview</p>
                <p className="mt-1 text-sm font-semibold text-neutral-900">{proposal.title}</p>
                <p className="mt-0.5 text-xs text-neutral-600">
                  Cohort size: <strong>{plural(proposal.headcount, 'engineer')}</strong>
                </p>
              </div>
            </section>

            {proposal.deliverables && (
              <section className="mt-6">
                <h2 className="text-xs font-bold uppercase tracking-wider text-neutral-500">
                  Scope of Training & Deliverables
                </h2>
                <div className="mt-2 whitespace-pre-line rounded border border-neutral-200 bg-neutral-50 p-4 text-sm leading-relaxed text-neutral-800">
                  {proposal.deliverables}
                </div>
              </section>
            )}

            <section className="mt-6">
              <h2 className="text-xs font-bold uppercase tracking-wider text-neutral-500">
                Commercial Summary (INR)
              </h2>
              <table className="mt-2 w-full border-collapse border border-neutral-300 text-sm">
                <thead>
                  <tr className="bg-neutral-100 text-left text-xs uppercase tracking-wider text-neutral-600">
                    <th className="border border-neutral-300 px-3 py-2">Description</th>
                    <th className="border border-neutral-300 px-3 py-2 text-right">Learners</th>
                    <th className="border border-neutral-300 px-3 py-2 text-right">Per Learner (approx.)</th>
                    <th className="border border-neutral-300 px-3 py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="border border-neutral-300 px-3 py-2.5 font-medium text-neutral-900">
                      {proposal.title}
                      <span className="block text-xs font-normal text-neutral-500">
                        SAC 999293 — Commercial & technical IT training services
                      </span>
                    </td>
                    <td className="border border-neutral-300 px-3 py-2.5 text-right font-mono">
                      {proposal.headcount}
                    </td>
                    <td className="border border-neutral-300 px-3 py-2.5 text-right font-mono">
                      {rupees(perLearner)}
                    </td>
                    <td className="border border-neutral-300 px-3 py-2.5 text-right font-mono font-medium">
                      {rupees(proposal.amount)}
                    </td>
                  </tr>
                  <tr>
                    <td colSpan={3} className="border border-neutral-300 px-3 py-2 text-right text-neutral-600">
                      GST ({proposal.gst_rate}%)
                    </td>
                    <td className="border border-neutral-300 px-3 py-2 text-right font-mono">
                      {rupees(proposal.gst_amount)}
                    </td>
                  </tr>
                  <tr className="bg-neutral-100 font-bold text-neutral-950">
                    <td colSpan={3} className="border border-neutral-300 px-3 py-2.5 text-right">
                      Total Payable (incl. GST)
                    </td>
                    <td className="border border-neutral-300 px-3 py-2.5 text-right font-mono text-base">
                      {rupees(proposal.total_with_gst)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </section>

            <footer className="mt-10 flex flex-wrap items-end justify-between gap-6 border-t border-neutral-200 pt-6 text-xs text-neutral-600">
              <div className="max-w-sm space-y-1">
                {proposal.valid_until && (
                  <p>This quotation is valid until {plainDay(proposal.valid_until)}.</p>
                )}
                <p>Kindly reference quote number {proposal.quote_no} on your Purchase Order.</p>
              </div>
              <div className="text-right">
                <p className="font-semibold text-neutral-900">For {instName}</p>
                <p className="mt-6 border-t border-neutral-400 pt-1 text-neutral-700">
                  {institute?.signatory?.trim() || 'Authorised Signatory'}
                </p>
              </div>
            </footer>
          </article>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/* ── Corporate Client & Contract Modal ────────────────────────────────── */

function toIstDateValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
}

function CorporateForm({
  client,
  cohorts,
  onDone,
}: {
  client: CorporateClient | null;
  cohorts: string[];
  onDone: () => void;
}) {
  const [f, setF] = useState({
    company: client?.company ?? '',
    contactName: client?.contact_name ?? '',
    email: client?.email ?? '',
    phone: client?.phone ?? '',
    cohorts: client?.cohorts ?? [],
    portalEnabled: client?.portal_enabled !== false,
    expiresAt: toIstDateValue(client?.expires_at),
    note: client?.note ?? '',
    contractValue: client?.contract_value ? String(client.contract_value) : '',
    poNumber: client?.po_number ?? '',
    headcount: client?.headcount ? String(client.headcount) : '',
    startsOn: client?.starts_on ?? '',
    endsOn: client?.ends_on ?? '',
    invoicedAmount: client?.invoiced_amount ? String(client.invoiced_amount) : '',
    paidAmount: client?.paid_amount ? String(client.paid_amount) : '',
    billingGstin: client?.billing_gstin ?? '',
    notes: client?.notes ?? '',
  });
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.saveCorporateClient(client?.id ?? null, {
        company: f.company,
        contactName: f.contactName,
        email: f.email,
        phone: f.phone,
        cohorts: f.cohorts,
        portalEnabled: f.portalEnabled,
        expiresAt: f.expiresAt ? f.expiresAt : null,
        note: f.note,
        contractValue: f.contractValue ? Number(f.contractValue) : 0,
        poNumber: f.poNumber.trim(),
        headcount: f.headcount ? Number(f.headcount) : 0,
        startsOn: f.startsOn || null,
        endsOn: f.endsOn || null,
        invoicedAmount: f.invoicedAmount ? Number(f.invoicedAmount) : 0,
        paidAmount: f.paidAmount ? Number(f.paidAmount) : 0,
        billingGstin: f.billingGstin.trim().toUpperCase(),
        notes: f.notes,
      }),
    onSuccess: () => {
      pushToast({ title: client ? 'Corporate client updated' : 'Corporate client added', tone: 'ok' });
      onDone();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['corporate-clients'] }),
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="corp-company" className="field-label">Company name</label>
          <input
            id="corp-company"
            className="field"
            autoFocus
            maxLength={120}
            placeholder="Acme FinTech Pvt Ltd"
            value={f.company}
            onChange={(e) => setF({ ...f, company: e.target.value })}
            required
          />
        </div>
        <div>
          <label htmlFor="corp-contact" className="field-label">L&D / HR contact</label>
          <input
            id="corp-contact"
            className="field"
            maxLength={100}
            placeholder="Meera Joshi"
            value={f.contactName}
            onChange={(e) => setF({ ...f, contactName: e.target.value })}
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="corp-email" className="field-label">Email</label>
          <input
            id="corp-email"
            type="email"
            className="field"
            maxLength={200}
            value={f.email}
            onChange={(e) => setF({ ...f, email: e.target.value })}
          />
        </div>
        <div>
          <label htmlFor="corp-phone" className="field-label">Phone</label>
          <input
            id="corp-phone"
            type="tel"
            className="field"
            maxLength={40}
            value={f.phone}
            onChange={(e) => setF({ ...f, phone: e.target.value })}
          />
        </div>
      </div>

      <fieldset>
        <legend className="field-label">Assigned cohorts (select at least one)</legend>
        {cohorts.length === 0 ? (
          <p className="text-xs text-warn-ink">Create a cohort on the Students page first.</p>
        ) : (
          <div className="flex max-h-32 flex-wrap gap-2 overflow-y-auto rounded-md border border-line p-2.5 text-xs">
            {cohorts.map((c) => {
              const on = f.cohorts.includes(c);
              return (
                <label
                  key={c}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-control border border-line px-2 py-1"
                >
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(e) =>
                      setF({
                        ...f,
                        cohorts: e.target.checked ? [...f.cohorts, c] : f.cohorts.filter((x) => x !== c),
                      })
                    }
                  />
                  {c}
                </label>
              );
            })}
          </div>
        )}
      </fieldset>

      <div className="space-y-3 rounded-md border border-line bg-surface-2/40 p-3.5">
        <p className="text-xs font-semibold uppercase tracking-wide text-ink-2">
          Contract, PO & billing details
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor="corp-po" className="field-label">PO number</label>
            <input
              id="corp-po"
              className="field data"
              maxLength={80}
              placeholder="PO-2027-0041"
              value={f.poNumber}
              onChange={(e) => setF({ ...f, poNumber: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="corp-gstin" className="field-label">Client GSTIN</label>
            <input
              id="corp-gstin"
              className="field data uppercase"
              maxLength={15}
              placeholder="27AABCU9603R1ZM"
              value={f.billingGstin}
              onChange={(e) => setF({ ...f, billingGstin: e.target.value.toUpperCase() })}
            />
          </div>
          <div>
            <label htmlFor="corp-hc" className="field-label">Headcount</label>
            <input
              id="corp-hc"
              type="number"
              min={0}
              max={100000}
              className="field data"
              placeholder="20"
              value={f.headcount}
              onChange={(e) => setF({ ...f, headcount: e.target.value })}
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor="corp-val" className="field-label">Contract value (₹)</label>
            <input
              id="corp-val"
              className="field data"
              inputMode="numeric"
              placeholder="0"
              value={f.contractValue}
              onChange={(e) => setF({ ...f, contractValue: typedAmount(e.target.value) })}
            />
          </div>
          <div>
            <label htmlFor="corp-inv" className="field-label">Invoiced (₹)</label>
            <input
              id="corp-inv"
              className="field data"
              inputMode="numeric"
              placeholder="0"
              value={f.invoicedAmount}
              onChange={(e) => setF({ ...f, invoicedAmount: typedAmount(e.target.value) })}
            />
          </div>
          <div>
            <label htmlFor="corp-paid" className="field-label">Paid (₹)</label>
            <input
              id="corp-paid"
              className="field data"
              inputMode="numeric"
              placeholder="0"
              value={f.paidAmount}
              onChange={(e) => setF({ ...f, paidAmount: typedAmount(e.target.value) })}
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="corp-start" className="field-label">Contract starts on</label>
            <input
              id="corp-start"
              type="date"
              className="field"
              value={f.startsOn}
              onChange={(e) => setF({ ...f, startsOn: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="corp-end" className="field-label">Contract ends on</label>
            <input
              id="corp-end"
              type="date"
              className="field"
              value={f.endsOn}
              onChange={(e) => setF({ ...f, endsOn: e.target.value })}
            />
          </div>
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={f.portalEnabled}
          onChange={(e) => setF({ ...f, portalEnabled: e.target.checked })}
        />
        Enable read-only shareable HR report link (no fees or passwords shown)
      </label>

      {f.portalEnabled && (
        <div>
          <label htmlFor="corp-expires" className="field-label">Report link expires on (optional)</label>
          <input
            id="corp-expires"
            type="date"
            className="field max-w-52"
            value={f.expiresAt}
            onChange={(e) => setF({ ...f, expiresAt: e.target.value })}
          />
          <p className="mt-1 text-xs text-ink-2">
            Leave empty to keep the link active until you disable or rotate it.
          </p>
        </div>
      )}

      <div>
        <label htmlFor="corp-notes" className="field-label">Contract & delivery notes (SLA, billing milestones, schedule)</label>
        <textarea
          id="corp-notes"
          className="field min-h-20"
          maxLength={4000}
          value={f.notes}
          onChange={(e) => setF({ ...f, notes: e.target.value })}
        />
      </div>

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button
          type="submit"
          variant="primary"
          disabled={save.isPending || !f.company.trim() || f.cohorts.length === 0}
        >
          {save.isPending && <Loader2 className="animate-spin" />}
          Save client
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}

function InlineCorporateReport({ id, onClose }: { id: number; onClose: () => void }) {
  const report = useQuery({ queryKey: ['corporate-report', id], queryFn: () => proxmoxApi.corporateReport(id) });
  if (report.isError) return <Alert>{explain(report.error)}</Alert>;
  if (!report.data) return <Loading>Building corporate report…</Loading>;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <h2 className="text-lg font-semibold">Training report: {report.data.company}</h2>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => window.print()}>
            <Printer aria-hidden /> Print / PDF
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose}>
            Close report
          </Button>
        </div>
      </div>
      <CorporateReportSheet report={report.data} />
    </div>
  );
}

/** Shared report table used both inside Admin › Corporate and on the public /corporate/:code page. */
export function CorporateReportSheet({ report }: { report: CorporateReport }) {
  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        {report.batches.map((b) => (
          <section key={b.cohort} className={cn(panel, 'p-4')} aria-label={`Batch ${b.cohort}`}>
            <div className="flex items-baseline justify-between gap-2">
              <p className="font-semibold">Batch {b.cohort}</p>
              <span className="text-xs text-ink-2">{b.courseName ?? 'Custom track'}</span>
            </div>
            <p className="mt-1 text-sm text-ink-2">
              {b.sessionsHeld} of {plural(b.sessionsScheduled, 'scheduled session')} delivered
            </p>
            {b.syllabusPercent !== null && (
              <div className="mt-3">
                <div className="flex justify-between text-xs text-ink-2">
                  <span>Syllabus covered ({b.syllabusCovered} / {b.syllabusTotal} topics)</span>
                  <span className="data font-medium text-ink">{b.syllabusPercent}%</span>
                </div>
                <Meter value={b.syllabusPercent / 100} tone="ok" className="mt-1.5" />
              </div>
            )}
          </section>
        ))}
      </div>

      <section className={cn(panel, 'overflow-x-auto')} aria-label="Participant progress">
        {report.learners.length === 0 ? (
          <p className="px-5 py-10 text-center text-ink-2">No participants recorded in these batches yet.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className={thead}>
              <tr>
                <th scope="col" className={th}>Participant</th>
                <th scope="col" className={th}>Batch</th>
                <th scope="col" className={cn(th, 'w-48')}>Attendance</th>
                <th scope="col" className={cn(th, 'text-right')}>Lab hours</th>
                <th scope="col" className={th}>Practice exams</th>
                <th scope="col" className={th}>Certificates</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {report.learners.map((l, idx) => (
                <tr key={l.username || `${l.cohort}-${l.name}-${idx}`}>
                  <td className={td}>
                    <span className="font-medium">{l.name}</span>
                    {l.username && <span className="data block text-xs text-ink-2">{l.username}</span>}
                  </td>
                  <td className={cn(td, 'data text-xs')}>{l.cohort}</td>
                  <td className={td}>
                    {l.attendance.percent === null ? (
                      <span className="text-ink-2">No register yet</span>
                    ) : (
                      <span className="flex items-center gap-2.5">
                        <span className="data w-10 text-right font-medium">{l.attendance.percent}%</span>
                        <Meter
                          value={l.attendance.percent / 100}
                          tone={attendanceTone(l.attendance.percent)}
                          className="flex-1"
                        />
                      </span>
                    )}
                  </td>
                  <td className={cn(td, 'data text-right')}>{l.labHours} h</td>
                  <td className={td}>
                    {l.examRuns === 0 ? (
                      <span className="text-ink-2">—</span>
                    ) : l.bestScore !== null && l.maxScore !== null ? (
                      <span className="data">
                        Best {l.bestScore} / {l.maxScore} ({plural(l.examRuns, 'run')})
                      </span>
                    ) : (
                      <span>{plural(l.examRuns, 'practice run')}</span>
                    )}
                  </td>
                  <td className={td}>
                    {l.certificates.length === 0 ? (
                      <span className="text-ink-2">In progress</span>
                    ) : (
                      <div className="space-y-1 text-xs">
                        {l.certificates.map((c) => (
                          <a
                            key={c.code}
                            href={`/verify/${c.code}`}
                            target="_blank"
                            rel="noreferrer"
                            className="block text-accent-ink underline underline-offset-2"
                          >
                            {c.course} (<span className="data">{c.code}</span>)
                          </a>
                        ))}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
