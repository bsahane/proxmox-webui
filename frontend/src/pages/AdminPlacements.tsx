import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Loader2, Plus, Search, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { APP_STATUS_LABEL, APP_STATUS_ORDER, JOB_KIND_LABEL, JOB_MODE_LABEL, plainDay } from '@/lib/academy';
import { pushToast } from '@/lib/ui-store';
import { formatDay, plural } from '@/lib/updates';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { AdminPlacementApplication, ApplicationStatus, JobKind, JobMode, PlacementJob, StudentProfile } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const thead = 'border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2';
const th = 'px-3 py-2.5 font-medium first:pl-5';
const td = 'px-3 py-3 first:pl-5 align-top';

type View = 'jobs' | 'applications' | 'talent';

/** Placement and internship board: openings, student applications with transparent stages, and the open-to-work talent pool. */
export default function AdminPlacements() {
  const data = useQuery({ queryKey: ['admin-placements'], queryFn: () => proxmoxApi.adminPlacements() });
  const cohorts = useQuery({ queryKey: ['cohorts'], queryFn: () => proxmoxApi.cohorts() });
  const [view, setView] = useState<View>('jobs');
  const [find, setFind] = useState('');
  const [editing, setEditing] = useState<PlacementJob | 'new' | null>(null);
  const [deleting, setDeleting] = useState<PlacementJob | null>(null);
  const [reviewing, setReviewing] = useState<AdminPlacementApplication | null>(null);
  const qc = useQueryClient();

  const del = useMutation({
    mutationFn: (id: number) => proxmoxApi.deletePlacementJob(id),
    onSuccess: () => pushToast({ title: 'Opening deleted' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin-placements'] }),
  });

  if (data.isLoadingError) return <Alert>{explain(data.error)}</Alert>;
  if (!data.data) return <Loading>Loading placements…</Loading>;

  const { jobs, applications, profiles } = data.data;
  const openProfiles = profiles.filter((p) => p.open_to_work);

  return (
    <div className="mt-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-64 max-w-prose flex-1 text-ink-2">
          Post job and internship openings for your batches, review student resumes, and update application stages so every student sees transparent placement progress on their Course page.
        </p>
        <Button variant="primary" onClick={() => setEditing('new')}>
          <Plus aria-hidden /> Post an opening
        </Button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          size="sm"
          ariaLabel="Placement view"
          value={view}
          onChange={setView}
          options={[
            { value: 'jobs', label: `Openings (${jobs.length})` },
            { value: 'applications', label: `Applications (${applications.length})` },
            { value: 'talent', label: `Talent pool (${openProfiles.length})` },
          ]}
        />
        <search>
          <label className="relative block">
            <span className="sr-only">Search placements</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
            <input
              type="search"
              className="field w-64 pl-8"
              placeholder="Role, company, student, skill…"
              value={find}
              onChange={(e) => setFind(e.target.value)}
            />
          </label>
        </search>
      </div>

      {del.isError && <Alert>{explain(del.error)}</Alert>}

      {view === 'jobs' && (
        <JobsTable
          jobs={jobs}
          applications={applications}
          query={find}
          onEdit={setEditing}
          onDelete={setDeleting}
        />
      )}
      {view === 'applications' && (
        <ApplicationsTable
          jobs={jobs}
          applications={applications}
          query={find}
          onReview={setReviewing}
        />
      )}
      {view === 'talent' && <TalentTable profiles={openProfiles} query={find} />}

      <Modal
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing === 'new' ? 'Post an opening' : 'Edit opening'}
      >
        {editing && (
          <JobForm
            job={editing === 'new' ? null : editing}
            cohorts={cohorts.data?.map((c) => c.id) ?? []}
            onDone={() => setEditing(null)}
          />
        )}
      </Modal>

      <Modal
        open={reviewing !== null}
        onOpenChange={(o) => !o && setReviewing(null)}
        title={reviewing ? `Application: ${reviewing.student}` : 'Application'}
      >
        {reviewing && <ApplicationEditor app={reviewing} onDone={() => setReviewing(null)} />}
      </Modal>

      <ConfirmDialog
        tone="day"
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete “${deleting?.title ?? ''}” at ${deleting?.company ?? ''}?`}
        body="Student applications attached to this opening are deleted with it. Close the opening to new applicants instead if you want to keep the history."
        confirmLabel="Delete opening"
        onConfirm={() => {
          if (deleting) del.mutate(deleting.id);
          setDeleting(null);
        }}
      />
    </div>
  );
}

function JobsTable({
  jobs,
  applications,
  query,
  onEdit,
  onDelete,
}: {
  jobs: PlacementJob[];
  applications: AdminPlacementApplication[];
  query: string;
  onEdit: (j: PlacementJob) => void;
  onDelete: (j: PlacementJob) => void;
}) {
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return jobs.filter((j) => !q || [j.title, j.company, j.location, j.skills, j.ctc].some((v) => v.toLowerCase().includes(q)));
  }, [jobs, query]);

  if (shown.length === 0) {
    return (
      <p className={cn(panel, 'px-5 py-12 text-center text-ink-2')}>
        {jobs.length === 0 ? 'No openings posted yet. Post a job or internship so students can apply with their profile.' : 'No openings match.'}
      </p>
    );
  }

  return (
    <section className={cn(panel, 'overflow-x-auto')} aria-label="Openings">
      <table className="w-full text-left text-sm">
        <thead className={thead}>
          <tr>
            <th scope="col" className={th}>Role & company</th>
            <th scope="col" className={th}>Type & package</th>
            <th scope="col" className={th}>Batches</th>
            <th scope="col" className={cn(th, 'text-right')}>Applicants</th>
            <th scope="col" className={th}><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {shown.map((j) => {
            const count = applications.filter((a) => a.job_id === j.id).length;
            return (
              <tr key={j.id} className={cn(j.active === false && 'text-ink-2')}>
                <td className={td}>
                  <span className="font-medium text-ink">{j.title}</span>
                  <span className="block text-xs text-ink-2">
                    {j.company}
                    {j.location && ` · ${j.location}`}
                    {j.active === false && ' · Closed'}
                  </span>
                  {j.skills && <span className="mt-1 block text-xs text-ink-2">Skills: {j.skills}</span>}
                </td>
                <td className={td}>
                  <span>{JOB_KIND_LABEL[j.kind]} · {JOB_MODE_LABEL[j.mode]}</span>
                  <span className="block text-xs text-ink-2">
                    {[j.ctc, j.apply_by && `Apply by ${plainDay(j.apply_by)}`].filter(Boolean).join(' · ') || '—'}
                  </span>
                </td>
                <td className={td}>{j.cohorts?.length ? j.cohorts.join(', ') : 'All students'}</td>
                <td className={cn(td, 'data text-right')}>{count}</td>
                <td className={cn(td, 'whitespace-nowrap text-right')}>
                  <Button size="sm" onClick={() => onEdit(j)}>
                    Edit
                  </Button>
                  <Button size="icon" variant="ghost" className="ml-1" aria-label={`Delete ${j.title}`} onClick={() => onDelete(j)}>
                    <Trash2 aria-hidden />
                  </Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function ApplicationsTable({
  jobs,
  applications,
  query,
  onReview,
}: {
  jobs: PlacementJob[];
  applications: AdminPlacementApplication[];
  query: string;
  onReview: (a: AdminPlacementApplication) => void;
}) {
  const jobById = useMemo(() => new Map(jobs.map((j) => [j.id, j])), [jobs]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return applications.filter((a) => {
      const j = jobById.get(a.job_id);
      return (
        !q ||
        [a.student, a.userid, a.cohort, a.profile_skills ?? '', j?.title ?? '', j?.company ?? '', APP_STATUS_LABEL[a.status]].some((v) =>
          v.toLowerCase().includes(q),
        )
      );
    });
  }, [applications, jobById, query]);

  if (shown.length === 0) {
    return <p className={cn(panel, 'px-5 py-12 text-center text-ink-2')}>No applications yet.</p>;
  }

  return (
    <section className={cn(panel, 'overflow-x-auto')} aria-label="Applications">
      <table className="w-full text-left text-sm">
        <thead className={thead}>
          <tr>
            <th scope="col" className={th}>Student</th>
            <th scope="col" className={th}>Opening</th>
            <th scope="col" className={th}>Profile & links</th>
            <th scope="col" className={th}>Stage</th>
            <th scope="col" className={th}><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {shown.map((a) => {
            const j = jobById.get(a.job_id);
            return (
              <tr key={a.id}>
                <td className={td}>
                  <span className="font-medium">{a.student}</span>
                  <span className="data block text-xs text-ink-2">
                    {a.userid.replace(/@pve$/, '')}
                    {a.cohort && ` · ${a.cohort}`}
                  </span>
                  <span className="block text-xs text-ink-2">Applied {formatDay(a.created_at)}</span>
                </td>
                <td className={td}>
                  <span className="font-medium">{j?.title ?? 'Opening'}</span>
                  <span className="block text-xs text-ink-2">{j?.company}</span>
                  {a.note && <span className="mt-1 block max-w-xs text-xs text-ink-2">“{a.note}”</span>}
                </td>
                <td className={td}>
                  {a.profile_skills && <span className="block max-w-xs text-xs">{a.profile_skills}</span>}
                  <span className="mt-1 flex flex-wrap gap-2 text-xs">
                    {a.resume_url && (
                      <a href={a.resume_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent-ink underline">
                        Resume <ExternalLink className="h-3 w-3" aria-hidden />
                      </a>
                    )}
                    {a.github_url && (
                      <a href={a.github_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent-ink underline">
                        GitHub <ExternalLink className="h-3 w-3" aria-hidden />
                      </a>
                    )}
                    {a.linkedin_url && (
                      <a href={a.linkedin_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent-ink underline">
                        LinkedIn <ExternalLink className="h-3 w-3" aria-hidden />
                      </a>
                    )}
                    {!a.resume_url && !a.github_url && !a.linkedin_url && !a.profile_skills && <span className="text-ink-2">No profile links yet</span>}
                  </span>
                </td>
                <td className={td}>
                  <span
                    className={cn(
                      'inline-flex h-6 items-center rounded-control border px-2 text-xs font-medium',
                      a.status === 'placed' || a.status === 'offered'
                        ? 'border-ok/40 text-ok'
                        : a.status === 'rejected'
                          ? 'border-line text-ink-2'
                          : 'border-accent text-accent-ink',
                    )}
                  >
                    {APP_STATUS_LABEL[a.status]}
                  </span>
                  {a.admin_note && <span className="mt-1 block max-w-xs text-xs text-ink-2">{a.admin_note}</span>}
                </td>
                <td className={cn(td, 'whitespace-nowrap text-right')}>
                  <Button size="sm" onClick={() => onReview(a)}>
                    Update stage
                  </Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function TalentTable({ profiles, query }: { profiles: StudentProfile[]; query: string }) {
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return profiles.filter((p) => !q || [p.userid, p.headline, p.skills, p.experience].some((v) => v.toLowerCase().includes(q)));
  }, [profiles, query]);

  if (shown.length === 0) {
    return (
      <p className={cn(panel, 'px-5 py-12 text-center text-ink-2')}>
        No open-to-work profiles match. Students fill in their skills and resume link under Course › Placements.
      </p>
    );
  }

  return (
    <section className={cn(panel, 'overflow-x-auto')} aria-label="Open-to-work talent pool">
      <table className="w-full text-left text-sm">
        <thead className={thead}>
          <tr>
            <th scope="col" className={th}>Student</th>
            <th scope="col" className={th}>Headline & experience</th>
            <th scope="col" className={th}>Skills</th>
            <th scope="col" className={th}>Links</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {shown.map((p) => (
            <tr key={p.userid}>
              <td className={cn(td, 'data font-medium')}>{p.userid.replace(/@pve$/, '')}</td>
              <td className={td}>
                <span className="font-medium">{p.headline || '—'}</span>
                {p.experience && <span className="mt-0.5 block max-w-md text-xs text-ink-2">{p.experience}</span>}
              </td>
              <td className={cn(td, 'max-w-xs text-xs')}>{p.skills || '—'}</td>
              <td className={cn(td, 'whitespace-nowrap text-xs')}>
                <div className="flex flex-wrap gap-2.5">
                  {p.resume_url && (
                    <a href={p.resume_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent-ink underline">
                      Resume <ExternalLink className="h-3 w-3" aria-hidden />
                    </a>
                  )}
                  {p.github_url && (
                    <a href={p.github_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent-ink underline">
                      GitHub <ExternalLink className="h-3 w-3" aria-hidden />
                    </a>
                  )}
                  {p.linkedin_url && (
                    <a href={p.linkedin_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent-ink underline">
                      LinkedIn <ExternalLink className="h-3 w-3" aria-hidden />
                    </a>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function JobForm({ job, cohorts, onDone }: { job: PlacementJob | null; cohorts: string[]; onDone: () => void }) {
  const [f, setF] = useState({
    title: job?.title ?? '',
    company: job?.company ?? '',
    location: job?.location ?? '',
    kind: (job?.kind ?? 'job') as JobKind,
    mode: (job?.mode ?? 'onsite') as JobMode,
    ctc: job?.ctc ?? '',
    skills: job?.skills ?? '',
    description: job?.description ?? '',
    applyBy: job?.apply_by ?? '',
    cohorts: job?.cohorts ?? [],
    active: job?.active !== false,
  });
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.savePlacementJob(job?.id ?? null, {
        ...f,
        applyBy: f.applyBy || null,
      }),
    onSuccess: () => {
      pushToast({ title: job ? 'Opening updated' : 'Opening posted', tone: 'ok' });
      onDone();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin-placements'] }),
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="job-title" className="field-label">Role title</label>
          <input id="job-title" className="field" autoFocus maxLength={120} placeholder="Junior Linux Administrator" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required />
        </div>
        <div>
          <label htmlFor="job-company" className="field-label">Company</label>
          <input id="job-company" className="field" maxLength={120} placeholder="Acme Cloud Solutions" value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })} required />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <fieldset>
          <legend className="field-label">Type</legend>
          <div className="flex gap-4 text-sm">
            {(['job', 'internship'] as const).map((k) => (
              <label key={k} className="inline-flex items-center gap-2">
                <input type="radio" name="job-kind" checked={f.kind === k} onChange={() => setF({ ...f, kind: k })} />
                {JOB_KIND_LABEL[k]}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="field-label">Work mode</legend>
          <div className="flex gap-4 text-sm">
            {(['onsite', 'hybrid', 'remote'] as const).map((m) => (
              <label key={m} className="inline-flex items-center gap-2">
                <input type="radio" name="job-mode" checked={f.mode === m} onChange={() => setF({ ...f, mode: m })} />
                {JOB_MODE_LABEL[m]}
              </label>
            ))}
          </div>
        </fieldset>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor="job-loc" className="field-label">Location</label>
          <input id="job-loc" className="field" maxLength={120} placeholder="Nashik / Pune" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} />
        </div>
        <div>
          <label htmlFor="job-ctc" className="field-label">{f.kind === 'internship' ? 'Stipend' : 'CTC / salary'}</label>
          <input id="job-ctc" className="field" maxLength={80} placeholder={f.kind === 'internship' ? '₹12,000 / month' : '3.6 – 5 LPA'} value={f.ctc} onChange={(e) => setF({ ...f, ctc: e.target.value })} />
        </div>
        <div>
          <label htmlFor="job-apply" className="field-label">Apply by</label>
          <input id="job-apply" type="date" className="field" value={f.applyBy} onChange={(e) => setF({ ...f, applyBy: e.target.value })} />
        </div>
      </div>

      <div>
        <label htmlFor="job-skills" className="field-label">Required skills</label>
        <input id="job-skills" className="field" maxLength={400} placeholder="RHEL 9, LVM, SELinux, Ansible, AWS EC2" value={f.skills} onChange={(e) => setF({ ...f, skills: e.target.value })} />
      </div>

      <div>
        <label htmlFor="job-desc" className="field-label">Role details</label>
        <textarea id="job-desc" className="field min-h-24" maxLength={4000} placeholder="Responsibilities, shift timings, certification preference…" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
      </div>

      {cohorts.length > 0 && (
        <fieldset>
          <legend className="field-label">Visible to batches ({f.cohorts.length === 0 ? 'all students' : plural(f.cohorts.length, 'batch', 'batches')})</legend>
          <div className="flex max-h-28 flex-wrap gap-2 overflow-y-auto rounded-md border border-line p-2.5 text-xs">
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
        </fieldset>
      )}

      {job && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />
          Accepting new applications
        </label>
      )}

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending || !f.title.trim() || !f.company.trim()}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save opening
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}

function ApplicationEditor({ app, onDone }: { app: AdminPlacementApplication; onDone: () => void }) {
  const [status, setStatus] = useState<ApplicationStatus>(app.status);
  const [adminNote, setAdminNote] = useState(app.admin_note);
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => proxmoxApi.updatePlacementApplication(app.id, { status, adminNote }),
    onSuccess: () => {
      pushToast({ title: 'Application stage updated', tone: 'ok' });
      onDone();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin-placements'] }),
  });

  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate();
      }}
    >
      <fieldset>
        <legend className="field-label">Stage (shown to {app.student})</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {APP_STATUS_ORDER.map((s) => (
            <label
              key={s}
              className={cn(
                'flex cursor-pointer items-center gap-2 rounded-control border px-3 py-2 text-sm',
                status === s ? 'border-accent bg-accent-soft/40' : 'border-line',
              )}
            >
              <input type="radio" name="app-stage" checked={status === s} onChange={() => setStatus(s)} />
              {APP_STATUS_LABEL[s]}
            </label>
          ))}
        </div>
      </fieldset>
      <div>
        <label htmlFor="app-note" className="field-label">Note for the student (interview slot, feedback, next step)</label>
        <textarea
          id="app-note"
          className="field min-h-24"
          maxLength={1000}
          placeholder="Technical interview scheduled on Friday at 3:00 PM."
          value={adminNote}
          onChange={(e) => setAdminNote(e.target.value)}
        />
      </div>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}
