import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Award, Copy, ExternalLink, Loader2, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { plainDay } from '@/lib/academy';
import { pushToast } from '@/lib/ui-store';
import { cn, copyText } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { Certificate } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const thead = 'border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2';
const th = 'px-3 py-2.5 font-medium first:pl-5';
const td = 'px-3 py-3 first:pl-5';
const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const verifyUrl = (code: string) => `${location.origin}/verify/${code}`;

/** Course certificates: issued here, checked by anyone at /verify, revoked (never deleted) when wrong. */
export default function AdminCertificates() {
  const certs = useQuery({ queryKey: ['certificates'], queryFn: () => proxmoxApi.certificates() });
  const [issuing, setIssuing] = useState(false);
  const [revoking, setRevoking] = useState<Certificate | null>(null);
  const [find, setFind] = useState('');
  const shown = useMemo(() => {
    const q = find.trim().toLowerCase();
    return (certs.data ?? []).filter((c) => !q || [c.student, c.userid, c.course, c.cohort, c.code].some((v) => v.toLowerCase().includes(q)));
  }, [certs.data, find]);

  return (
    <div className="mt-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-64 max-w-prose flex-1 text-ink-2">
          Each certificate has a code that anyone, such as an employer, can check at <span className="data">/verify</span>. Students find theirs on their course page and print it from there.
          The institute name and signatory come from Settings › Institute.
        </p>
        <Button variant="primary" onClick={() => setIssuing(true)}>
          <Award aria-hidden /> Issue a certificate
        </Button>
      </div>
      {certs.isLoadingError ? (
        <Alert>{explain(certs.error)}</Alert>
      ) : !certs.data ? (
        <Loading>Loading certificates…</Loading>
      ) : certs.data.length === 0 ? (
        <p className={cn(panel, 'px-5 py-12 text-center text-ink-2')}>No certificates yet. Issue one when a student completes a course.</p>
      ) : (
        <>
          <label className="relative block w-fit">
            <span className="sr-only">Search certificates</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
            <input className="field w-72 pl-8" placeholder="Student, course, batch or code" value={find} onChange={(e) => setFind(e.target.value)} />
          </label>
          <section className={cn(panel, 'overflow-x-auto')} aria-label="Certificates">
            <table className="w-full text-left text-sm">
              <thead className={thead}>
                <tr>
                  <th scope="col" className={th}>Student</th>
                  <th scope="col" className={th}>Course</th>
                  <th scope="col" className={th}>Issued</th>
                  <th scope="col" className={th}>Code</th>
                  <th scope="col" className={th}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((c) => (
                  <tr key={c.id} className={cn(c.revoked_at && 'text-ink-2')}>
                    <td className={td}>
                      <span className="font-medium">{c.student}</span>
                      <span className="data block text-xs text-ink-2">{c.userid.replace(/@pve$/, '')}{c.cohort && ` · ${c.cohort}`}</span>
                    </td>
                    <td className={td}>
                      {c.course}
                      {c.remark && <span className="block text-xs text-ink-2">{c.remark}</span>}
                    </td>
                    <td className={cn(td, 'whitespace-nowrap')}>
                      {plainDay(c.issued_on)}
                      {c.revoked_at && <span className="block text-xs text-danger">Revoked: {c.revoke_reason}</span>}
                    </td>
                    <td className={cn(td, 'data whitespace-nowrap', c.revoked_at && 'line-through')}>{c.code}</td>
                    <td className={cn(td, 'whitespace-nowrap text-right')}>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Copy the check link for ${c.student}`}
                        onClick={async () => pushToast({ title: (await copyText(verifyUrl(c.code))) ? 'Link copied' : 'Couldn’t copy the link' })}
                      >
                        <Copy aria-hidden />
                      </Button>
                      <Button size="icon" variant="ghost" asChild>
                        <a href={`/verify/${c.code}`} target="_blank" rel="noreferrer" aria-label={`Open ${c.student}’s certificate`}>
                          <ExternalLink aria-hidden />
                        </a>
                      </Button>
                      {!c.revoked_at && (
                        <Button size="sm" variant="ghost" onClick={() => setRevoking(c)}>
                          Revoke
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
      <Modal open={issuing} onOpenChange={setIssuing} title="Issue a certificate">
        {issuing && <IssueForm onDone={() => setIssuing(false)} />}
      </Modal>
      <Modal open={revoking !== null} onOpenChange={(o) => !o && setRevoking(null)} title={`Revoke ${revoking?.student ?? ''}’s certificate?`}>
        {revoking && <RevokeForm c={revoking} onDone={() => setRevoking(null)} />}
      </Modal>
    </div>
  );
}

function IssueForm({ onDone }: { onDone: () => void }) {
  const students = useQuery({ queryKey: ['students'], queryFn: () => proxmoxApi.students() });
  const names = useQuery({ queryKey: ['course-names'], queryFn: () => proxmoxApi.courseNames() });
  const [f, setF] = useState({ userid: '', course: '', issuedOn: todayIST(), remark: '' });
  const qc = useQueryClient();
  const issue = useMutation({
    mutationFn: () => proxmoxApi.issueCertificate(f),
    onSuccess: (r) => {
      pushToast({ title: 'Certificate issued', detail: `Code ${r.code}. The student sees it on their course page.` });
      onDone();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['certificates'] }),
  });
  const sorted = [...(students.data ?? [])].sort((a, b) => a.cohort.localeCompare(b.cohort) || a.username.localeCompare(b.username));
  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        issue.mutate();
      }}
    >
      <div>
        <label htmlFor="cert-student" className="field-label">
          Student
        </label>
        <select id="cert-student" className="field" value={f.userid} onChange={(e) => setF({ ...f, userid: e.target.value })} required>
          <option value="">{students.data ? 'Pick a student' : 'Loading students…'}</option>
          {sorted.map((s) => (
            <option key={s.userid} value={s.userid}>
              {`${s.firstname} ${s.lastname}`.trim() || s.username} ({s.username}, {s.cohort})
            </option>
          ))}
        </select>
        {students.isError && <p className="mt-1 text-xs text-warn-ink">{explain(students.error)}</p>}
        <p className="mt-1 text-xs text-ink-2">The name printed is the one on their account. Fix it on the Students page first if needed.</p>
      </div>
      <div>
        <label htmlFor="cert-course" className="field-label">
          Course
        </label>
        <input id="cert-course" className="field" list="cert-courses" maxLength={120} placeholder="RHCSA (EX200) System Administration" value={f.course} onChange={(e) => setF({ ...f, course: e.target.value })} required />
        <datalist id="cert-courses">{names.data?.map((n) => <option key={n} value={n} />)}</datalist>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="cert-date" className="field-label">
            Date of issue
          </label>
          <input id="cert-date" type="date" className="field" max={todayIST()} value={f.issuedOn} onChange={(e) => setF({ ...f, issuedOn: e.target.value })} required />
        </div>
        <div>
          <label htmlFor="cert-remark" className="field-label">
            Remark (optional)
          </label>
          <input id="cert-remark" className="field" maxLength={160} placeholder="Grade A · 120 lab hours" value={f.remark} onChange={(e) => setF({ ...f, remark: e.target.value })} />
        </div>
      </div>
      {issue.isError && <Alert>{explain(issue.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={issue.isPending || !f.userid || !f.course.trim()}>
          {issue.isPending && <Loader2 className="animate-spin" />}
          Issue certificate
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}

function RevokeForm({ c, onDone }: { c: Certificate; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const qc = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => proxmoxApi.revokeCertificate(c.id, reason),
    onSuccess: () => {
      pushToast({ title: 'Certificate revoked' });
      onDone();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['certificates'] }),
  });
  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        revoke.mutate();
      }}
    >
      <p className="text-sm text-ink-2">
        Anyone checking code <span className="data">{c.code}</span> will be told it is no longer valid, and it leaves {c.student}’s course page. This can’t be undone; issue a new one if needed.
      </p>
      <div>
        <label htmlFor="revoke-reason" className="field-label">
          Reason (kept on record)
        </label>
        <input id="revoke-reason" className="field" autoFocus maxLength={300} placeholder="Issued with the wrong course name" value={reason} onChange={(e) => setReason(e.target.value)} required />
      </div>
      {revoke.isError && <Alert>{explain(revoke.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="danger" disabled={revoke.isPending || !reason.trim()}>
          {revoke.isPending && <Loader2 className="animate-spin" />}
          Revoke certificate
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}
