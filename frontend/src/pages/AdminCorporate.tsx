import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, ExternalLink, FileSpreadsheet, Loader2, Plus, Printer, RefreshCw, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { Meter } from '@/components/ui/meter';
import { attendanceTone } from '@/lib/academy';
import { pushToast } from '@/lib/ui-store';
import { formatDay, plural } from '@/lib/updates';
import { cn, copyText } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { CorporateClient, CorporateReport } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const thead = 'border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2';
const th = 'px-3 py-2.5 font-medium first:pl-5';
const td = 'px-3 py-3 first:pl-5 align-top';

const portalUrl = (code: string) => `${location.origin}/corporate/${code}`;

/** Corporate training clients: link cohorts to a client company and share a live read-only HR training report. */
export default function AdminCorporate() {
  const clients = useQuery({ queryKey: ['corporate-clients'], queryFn: () => proxmoxApi.corporateClients() });
  const cohorts = useQuery({ queryKey: ['cohorts'], queryFn: () => proxmoxApi.cohorts() });
  const [editing, setEditing] = useState<CorporateClient | 'new' | null>(null);
  const [deleting, setDeleting] = useState<CorporateClient | null>(null);
  const [reportId, setReportId] = useState<number | null>(null);
  const qc = useQueryClient();

  const del = useMutation({
    mutationFn: (id: number) => proxmoxApi.deleteCorporateClient(id),
    onSuccess: () => pushToast({ title: 'Corporate client deleted' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['corporate-clients'] }),
  });

  const rotate = useMutation({
    mutationFn: (id: number) => proxmoxApi.rotateCorporateCode(id),
    onSuccess: async (code) => {
      const copied = await copyText(portalUrl(code));
      pushToast({ title: 'New report link generated', detail: copied ? 'Copied to clipboard. The old link no longer works.' : 'The old link no longer works.' });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['corporate-clients'] }),
  });

  if (clients.isLoadingError) return <Alert>{explain(clients.error)}</Alert>;
  if (!clients.data) return <Loading>Loading corporate batches…</Loading>;

  return (
    <div className="mt-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-64 max-w-prose flex-1 text-ink-2">
          Group one or more cohorts under a corporate client to generate a live attendance, syllabus, lab-hours and certification report for their HR or engineering lead.
        </p>
        <Button variant="primary" onClick={() => setEditing('new')}>
          <Plus aria-hidden /> Add corporate client
        </Button>
      </div>

      {(del.isError || rotate.isError) && <Alert>{explain(del.error ?? rotate.error)}</Alert>}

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
                <th scope="col" className={th}>Batches</th>
                <th scope="col" className={th}>HR report link</th>
                <th scope="col" className={th}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {clients.data.map((c) => (
                <tr key={c.id}>
                  <td className={td}>
                    <span className="font-medium">{c.company}</span>
                    <span className="block text-xs text-ink-2">
                      {[c.contact_name, c.email, c.phone].filter(Boolean).join(' · ') || 'No HR contact details'}
                    </span>
                    {c.note && <span className="mt-1 block max-w-sm text-xs text-ink-2">{c.note}</span>}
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
                              pushToast({ title: (await copyText(portalUrl(c.portal_code))) ? 'HR report link copied' : 'Couldn’t copy link' })
                            }
                          >
                            <Copy aria-hidden /> Copy link
                          </Button>
                          <Button size="icon" variant="ghost" asChild>
                            <a href={`/corporate/${c.portal_code}`} target="_blank" rel="noreferrer" aria-label={`Open HR report for ${c.company}`}>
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
                    <Button size="sm" variant="ghost" className="ml-1" onClick={() => setEditing(c)}>
                      Edit
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={`Delete ${c.company}`} onClick={() => setDeleting(c)}>
                      <Trash2 aria-hidden />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {reportId !== null && <InlineCorporateReport id={reportId} onClose={() => setReportId(null)} />}

      <Modal
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing === 'new' ? 'Add corporate client' : 'Edit corporate client'}
      >
        {editing && (
          <CorporateForm
            client={editing === 'new' ? null : editing}
            cohorts={cohorts.data?.map((c) => c.id) ?? []}
            onDone={() => setEditing(null)}
          />
        )}
      </Modal>

      <ConfirmDialog
        tone="day"
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Remove ${deleting?.company ?? ''}?`}
        body="This deletes the corporate client profile and invalidates its HR report link. The cohorts, students, labs and certificates themselves are untouched."
        confirmLabel="Remove client"
        onConfirm={() => {
          if (deleting) del.mutate(deleting.id);
          setDeleting(null);
        }}
      />
    </div>
  );
}

function toIstDateValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
}

function CorporateForm({ client, cohorts, onDone }: { client: CorporateClient | null; cohorts: string[]; onDone: () => void }) {
  const [f, setF] = useState({
    company: client?.company ?? '',
    contactName: client?.contact_name ?? '',
    email: client?.email ?? '',
    phone: client?.phone ?? '',
    cohorts: client?.cohorts ?? [],
    portalEnabled: client?.portal_enabled !== false,
    expiresAt: toIstDateValue(client?.expires_at),
    note: client?.note ?? '',
  });
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.saveCorporateClient(client?.id ?? null, {
        ...f,
        expiresAt: f.expiresAt ? f.expiresAt : null,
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
          <input id="corp-company" className="field" autoFocus maxLength={120} placeholder="Acme FinTech Pvt Ltd" value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })} required />
        </div>
        <div>
          <label htmlFor="corp-contact" className="field-label">L&D / HR contact</label>
          <input id="corp-contact" className="field" maxLength={100} placeholder="Meera Joshi" value={f.contactName} onChange={(e) => setF({ ...f, contactName: e.target.value })} />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="corp-email" className="field-label">Email</label>
          <input id="corp-email" type="email" className="field" maxLength={200} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        </div>
        <div>
          <label htmlFor="corp-phone" className="field-label">Phone</label>
          <input id="corp-phone" type="tel" className="field" maxLength={40} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        </div>
      </div>

      <fieldset>
        <legend className="field-label">Assigned cohorts (select at least one)</legend>
        {cohorts.length === 0 ? (
          <p className="text-xs text-warn-ink">Create a cohort on the Students page first.</p>
        ) : (
          <div className="flex max-h-36 flex-wrap gap-2 overflow-y-auto rounded-md border border-line p-2.5 text-xs">
            {cohorts.map((c) => {
              const on = f.cohorts.includes(c);
              return (
                <label key={c} className="inline-flex cursor-pointer items-center gap-1.5 rounded-control border border-line px-2 py-1">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(e) => setF({ ...f, cohorts: e.target.checked ? [...f.cohorts, c] : f.cohorts.filter((x) => x !== c) })}
                  />
                  {c}
                </label>
              );
            })}
          </div>
        )}
      </fieldset>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={f.portalEnabled} onChange={(e) => setF({ ...f, portalEnabled: e.target.checked })} />
        Enable read-only shareable HR report link (no fees or passwords shown)
      </label>

      {f.portalEnabled && (
        <div>
          <label htmlFor="corp-expires" className="field-label">Expires on (optional)</label>
          <input
            id="corp-expires"
            type="date"
            className="field max-w-52"
            value={f.expiresAt}
            onChange={(e) => setF({ ...f, expiresAt: e.target.value })}
          />
          <p className="mt-1 text-xs text-ink-2">Leave empty to keep the link active until you disable or rotate it.</p>
        </div>
      )}

      <div>
        <label htmlFor="corp-note" className="field-label">Internal note (PO, schedule, SLA)</label>
        <textarea id="corp-note" className="field min-h-20" maxLength={1000} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
      </div>

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending || !f.company.trim() || f.cohorts.length === 0}>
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
                        <Meter value={l.attendance.percent / 100} tone={attendanceTone(l.attendance.percent)} className="flex-1" />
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
