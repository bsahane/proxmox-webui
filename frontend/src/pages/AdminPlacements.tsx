import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Loader2, Plus, Search, Star, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { SegmentedControl } from '@/components/ui/segmented-control';
import {
  APP_STATUS_LABEL,
  APP_STATUS_ORDER,
  JOB_KIND_LABEL,
  JOB_MODE_LABEL,
  classDay,
  classSpan,
  fromLocalInput,
  plainDay,
  toLocalInput,
} from '@/lib/academy';
import { pushToast } from '@/lib/ui-store';
import { formatDay, plural } from '@/lib/updates';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type {
  AdminPlacementApplication,
  ApplicationStatus,
  InterviewBooking,
  InterviewBookingStatus,
  InterviewMode,
  InterviewSlot,
  InterviewTrackId,
  JobKind,
  JobMode,
  PlacementJob,
  StudentProfile,
} from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const thead = 'border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2';
const th = 'px-3 py-2.5 font-medium first:pl-5';
const td = 'px-3 py-3 first:pl-5 align-top';

type View = 'jobs' | 'applications' | 'talent' | 'interviews';

const TRACK_LABELS: Record<InterviewTrackId, string> = {
  linux: 'Linux (RHCSA)',
  ansible: 'Ansible (RHCE)',
  openshift: 'OpenShift',
  devops: 'DevOps',
};

const INTERVIEW_STATUS_LABEL: Record<InterviewBookingStatus, string> = {
  booked: 'Booked',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

/** Placement and internship board: openings, student applications with transparent stages, and the open-to-work talent pool. */
export default function AdminPlacements() {
  const data = useQuery({ queryKey: ['admin-placements'], queryFn: () => proxmoxApi.adminPlacements() });
  const interviews = useQuery({ queryKey: ['admin-interviews'], queryFn: () => proxmoxApi.adminInterviews() });
  const cohorts = useQuery({ queryKey: ['cohorts'], queryFn: () => proxmoxApi.cohorts() });
  const [view, setView] = useState<View>('jobs');
  const [find, setFind] = useState('');
  const [editing, setEditing] = useState<PlacementJob | 'new' | null>(null);
  const [deleting, setDeleting] = useState<PlacementJob | null>(null);
  const [reviewing, setReviewing] = useState<AdminPlacementApplication | null>(null);
  const [editingSlot, setEditingSlot] = useState<InterviewSlot | 'new' | null>(null);
  const [deletingSlot, setDeletingSlot] = useState<InterviewSlot | null>(null);
  const [gradingBooking, setGradingBooking] = useState<InterviewBooking | null>(null);
  const qc = useQueryClient();

  const del = useMutation({
    mutationFn: (id: number) => proxmoxApi.deletePlacementJob(id),
    onSuccess: () => pushToast({ title: 'Opening deleted' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin-placements'] }),
  });

  const delSlot = useMutation({
    mutationFn: (id: number) => proxmoxApi.deleteInterviewSlot(id),
    onSuccess: () => pushToast({ title: 'Mock interview slot deleted' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin-interviews'] }),
  });

  if (data.isLoadingError) return <Alert>{explain(data.error)}</Alert>;
  if (!data.data) return <Loading>Loading placements…</Loading>;

  const { jobs, applications, profiles } = data.data;
  const openProfiles = profiles.filter((p) => p.open_to_work);
  const slotsCount = interviews.data?.slots.length ?? 0;

  return (
    <div className="mt-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-64 max-w-prose flex-1 text-ink-2">
          Post job and internship openings for your batches, run 1:1 mock technical interviews with ratings and feedback, and update application stages transparently.
        </p>
        {view === 'interviews' ? (
          <Button variant="primary" onClick={() => setEditingSlot('new')}>
            <Plus aria-hidden /> Add interview slot
          </Button>
        ) : (
          <Button variant="primary" onClick={() => setEditing('new')}>
            <Plus aria-hidden /> Post an opening
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="max-w-full overflow-x-auto">
          <SegmentedControl
            size="sm"
            ariaLabel="Placement view"
            value={view}
            onChange={setView}
            options={[
              { value: 'jobs', label: `Openings (${jobs.length})` },
              { value: 'applications', label: `Applications (${applications.length})` },
              { value: 'talent', label: `Talent pool (${openProfiles.length})` },
              { value: 'interviews', label: `Mock interviews (${slotsCount})` },
            ]}
          />
        </div>
        <search>
          <label className="relative block">
            <span className="sr-only">Search placements</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
            <input
              type="search"
              className="field w-64 max-w-full pl-8"
              placeholder="Role, company, student, skill…"
              value={find}
              onChange={(e) => setFind(e.target.value)}
            />
          </label>
        </search>
      </div>

      {(del.isError || delSlot.isError) && <Alert>{explain(del.error ?? delSlot.error)}</Alert>}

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
      {view === 'interviews' && (
        <MockInterviewsSection
          slots={interviews.data?.slots}
          bookings={interviews.data?.bookings}
          isError={interviews.isError}
          error={interviews.error}
          query={find}
          onEditSlot={setEditingSlot}
          onDeleteSlot={setDeletingSlot}
          onGradeBooking={setGradingBooking}
        />
      )}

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

      <Modal
        open={editingSlot !== null}
        onOpenChange={(o) => !o && setEditingSlot(null)}
        title={editingSlot === 'new' ? 'Add 1:1 mock interview slot' : 'Edit mock interview slot'}
      >
        {editingSlot && (
          <InterviewSlotForm
            slot={editingSlot === 'new' ? null : editingSlot}
            onDone={() => setEditingSlot(null)}
          />
        )}
      </Modal>

      <Modal
        open={gradingBooking !== null}
        onOpenChange={(o) => !o && setGradingBooking(null)}
        title={gradingBooking ? `Mock interview feedback — ${gradingBooking.student ?? ''}` : 'Mock interview feedback'}
      >
        {gradingBooking && (
          <InterviewFeedbackEditor
            booking={gradingBooking}
            onDone={() => setGradingBooking(null)}
          />
        )}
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

      <ConfirmDialog
        tone="day"
        open={deletingSlot !== null}
        onOpenChange={(o) => !o && setDeletingSlot(null)}
        title={`Delete mock interview slot “${deletingSlot?.title ?? ''}”?`}
        body="Any student bookings attached to this slot will be removed with it. Untick “Open for booking” instead if you want to keep completed feedback history."
        confirmLabel="Delete slot"
        onConfirm={() => {
          if (deletingSlot) delSlot.mutate(deletingSlot.id);
          setDeletingSlot(null);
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

/* ── 4. Mock Technical Interviews & Feedback ──────────────────────────── */

function MockInterviewsSection({
  slots,
  bookings,
  isError,
  error,
  query,
  onEditSlot,
  onDeleteSlot,
  onGradeBooking,
}: {
  slots: InterviewSlot[] | undefined;
  bookings: InterviewBooking[] | undefined;
  isError: boolean;
  error: unknown;
  query: string;
  onEditSlot: (s: InterviewSlot) => void;
  onDeleteSlot: (s: InterviewSlot) => void;
  onGradeBooking: (b: InterviewBooking) => void;
}) {
  if (isError) return <Alert>{explain(error)}</Alert>;
  if (!slots || !bookings) return <Loading>Loading mock interviews…</Loading>;

  const q = query.trim().toLowerCase();
  const shownSlots = slots.filter(
    (s) =>
      !q ||
      [s.title, s.track, TRACK_LABELS[s.track], s.interviewer].some((v) =>
        v.toLowerCase().includes(q),
      ),
  );
  const shownBookings = bookings.filter(
    (b) =>
      !q ||
      [
        b.student ?? '',
        b.userid ?? '',
        b.slot_title ?? b.title ?? '',
        b.track,
        b.interviewer,
        b.feedback,
      ].some((v) => v.toLowerCase().includes(q)),
  );

  return (
    <div className="space-y-6">
      <section className={cn(panel, 'overflow-x-auto')} aria-label="Mock interview slots">
        <div className="border-b border-line px-5 py-3">
          <h2 className="font-semibold">1:1 Mock interview slots ({shownSlots.length})</h2>
        </div>
        {shownSlots.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-ink-2">
            {slots.length === 0
              ? 'No mock interview slots created yet. Use “Add interview slot” above to open 1:1 sessions across Linux, Ansible, OpenShift, or DevOps.'
              : 'No interview slots match your search.'}
          </p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className={thead}>
              <tr>
                <th scope="col" className={th}>Slot & track</th>
                <th scope="col" className={th}>Schedule (IST)</th>
                <th scope="col" className={th}>Interviewer & mode</th>
                <th scope="col" className={cn(th, 'text-right')}>Booked</th>
                <th scope="col" className={th}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shownSlots.map((s) => (
                <tr key={s.id} className={cn(s.active === false && 'text-ink-2')}>
                  <td className={td}>
                    <span className="font-medium text-ink">{s.title}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="rounded-control border border-line bg-surface-2 px-2 py-0.5 font-medium text-ink-2">
                        {TRACK_LABELS[s.track] ?? s.track}
                      </span>
                      {s.active === false && <span className="text-ink-2">· Closed</span>}
                    </span>
                  </td>
                  <td className={td}>
                    <span>{classDay(s.starts_at)}</span>
                    <span className="block text-xs text-ink-2">
                      {classSpan(s.starts_at, s.duration_minutes)} ({s.duration_minutes} min)
                    </span>
                  </td>
                  <td className={td}>
                    <span>{s.interviewer || 'Trainer'}</span>
                    <span className="block text-xs text-ink-2">
                      {s.mode === 'online' ? 'Online' : 'In person'}
                      {s.meeting_link && (
                        <>
                          {' · '}
                          <a
                            href={s.meeting_link}
                            target="_blank"
                            rel="noreferrer"
                            className="text-accent-ink underline"
                          >
                            Link
                          </a>
                        </>
                      )}
                    </span>
                  </td>
                  <td className={cn(td, 'data text-right')}>
                    {s.booked ?? 0} / {s.seats}
                  </td>
                  <td className={cn(td, 'whitespace-nowrap text-right')}>
                    <Button size="sm" onClick={() => onEditSlot(s)}>
                      Edit
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="ml-1"
                      aria-label={`Delete ${s.title}`}
                      onClick={() => onDeleteSlot(s)}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className={cn(panel, 'overflow-x-auto')} aria-label="Mock interview student bookings">
        <div className="border-b border-line px-5 py-3">
          <h2 className="font-semibold">Student bookings & ratings ({shownBookings.length})</h2>
        </div>
        {shownBookings.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-ink-2">
            No student mock interview bookings yet.
          </p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className={thead}>
              <tr>
                <th scope="col" className={th}>Student</th>
                <th scope="col" className={th}>Slot & track</th>
                <th scope="col" className={th}>Status & rating</th>
                <th scope="col" className={th}>Feedback</th>
                <th scope="col" className={th}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shownBookings.map((b) => (
                <tr key={b.id}>
                  <td className={td}>
                    <span className="font-medium text-ink">{b.student || 'Student'}</span>
                    {b.userid && (
                      <span className="data block text-xs text-ink-2">
                        {b.userid.replace(/@pve$/, '')}
                      </span>
                    )}
                  </td>
                  <td className={td}>
                    <span className="font-medium">{b.slot_title || b.title || 'Mock interview'}</span>
                    <span className="block text-xs text-ink-2">
                      {TRACK_LABELS[b.track] ?? b.track} · {classDay(b.starts_at)}
                    </span>
                  </td>
                  <td className={td}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          'inline-flex h-6 items-center rounded-control border px-2 text-xs font-medium',
                          b.status === 'completed'
                            ? 'border-ok/40 text-ok'
                            : b.status === 'cancelled'
                              ? 'border-line text-ink-2'
                              : 'border-accent text-accent-ink',
                        )}
                      >
                        {INTERVIEW_STATUS_LABEL[b.status]}
                      </span>
                      {b.rating !== null && (
                        <span className="data inline-flex items-center gap-0.5 text-xs font-semibold text-warn-ink">
                          {b.rating}
                          <Star className="h-3.5 w-3.5 fill-current" aria-hidden />
                        </span>
                      )}
                    </div>
                  </td>
                  <td className={cn(td, 'max-w-sm text-xs text-ink-2')}>
                    {b.feedback ? (
                      <span className="whitespace-pre-line text-ink">{b.feedback}</span>
                    ) : (
                      'No feedback recorded yet'
                    )}
                  </td>
                  <td className={cn(td, 'whitespace-nowrap text-right')}>
                    <Button
                      size="sm"
                      variant={b.status === 'booked' ? 'primary' : 'secondary'}
                      onClick={() => onGradeBooking(b)}
                    >
                      {b.status === 'completed' ? 'Edit feedback' : 'Record feedback'}
                    </Button>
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

function defaultTomorrowLocal(): string {
  return toLocalInput(new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString());
}

function InterviewSlotForm({
  slot,
  onDone,
}: {
  slot: InterviewSlot | null;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [f, setF] = useState({
    title: slot?.title ?? '1:1 Mock Technical Interview',
    track: (slot?.track ?? 'linux') as InterviewTrackId,
    interviewer: slot?.interviewer ?? '',
    startsAtLocal: slot ? toLocalInput(slot.starts_at) : defaultTomorrowLocal(),
    durationMinutes: String(slot?.duration_minutes ?? 30),
    mode: (slot?.mode ?? 'online') as InterviewMode,
    meetingLink: slot?.meeting_link ?? '',
    seats: String(slot?.seats ?? 1),
    active: slot?.active !== false,
  });

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        title: f.title.trim(),
        track: f.track,
        interviewer: f.interviewer.trim(),
        startsAt: fromLocalInput(f.startsAtLocal),
        durationMinutes: Number(f.durationMinutes) || 30,
        mode: f.mode,
        meetingLink: f.meetingLink.trim(),
        seats: Number(f.seats) || 1,
        active: f.active,
      };
      return slot
        ? proxmoxApi.updateInterviewSlot(slot.id, payload)
        : proxmoxApi.createInterviewSlot(payload);
    },
    onSuccess: () => {
      pushToast({ title: slot ? 'Interview slot updated' : 'Interview slot added', tone: 'ok' });
      qc.invalidateQueries({ queryKey: ['admin-interviews'] });
      onDone();
    },
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="iv-track" className="field-label">Technical track</label>
          <select
            id="iv-track"
            className="field"
            value={f.track}
            onChange={(e) => setF({ ...f, track: e.target.value as InterviewTrackId })}
          >
            {(Object.keys(TRACK_LABELS) as InterviewTrackId[]).map((t) => (
              <option key={t} value={t}>
                {TRACK_LABELS[t]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="iv-interviewer" className="field-label">Interviewer</label>
          <input
            id="iv-interviewer"
            className="field"
            maxLength={120}
            placeholder="Senior Linux Trainer"
            value={f.interviewer}
            onChange={(e) => setF({ ...f, interviewer: e.target.value })}
          />
        </div>
      </div>

      <div>
        <label htmlFor="iv-title" className="field-label">Slot title</label>
        <input
          id="iv-title"
          className="field"
          autoFocus
          maxLength={160}
          placeholder="RHCSA 1:1 Mock Technical Interview"
          value={f.title}
          onChange={(e) => setF({ ...f, title: e.target.value })}
          required
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label htmlFor="iv-starts" className="field-label">Date & time (IST)</label>
          <input
            id="iv-starts"
            type="datetime-local"
            className="field data"
            value={f.startsAtLocal}
            onChange={(e) => setF({ ...f, startsAtLocal: e.target.value })}
            required
          />
        </div>
        <div>
          <label htmlFor="iv-dur" className="field-label">Duration (min)</label>
          <input
            id="iv-dur"
            type="number"
            min={15}
            max={180}
            className="field data"
            value={f.durationMinutes}
            onChange={(e) => setF({ ...f, durationMinutes: e.target.value })}
            required
          />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <fieldset>
          <legend className="field-label">Mode</legend>
          <div className="flex gap-4 pt-1 text-sm">
            {(['online', 'offline'] as const).map((m) => (
              <label key={m} className="inline-flex items-center gap-2">
                <input
                  type="radio"
                  name="iv-mode"
                  checked={f.mode === m}
                  onChange={() => setF({ ...f, mode: m })}
                />
                {m === 'online' ? 'Online' : 'In person'}
              </label>
            ))}
          </div>
        </fieldset>
        <div>
          <label htmlFor="iv-seats" className="field-label">Seats</label>
          <input
            id="iv-seats"
            type="number"
            min={1}
            max={50}
            className="field data"
            value={f.seats}
            onChange={(e) => setF({ ...f, seats: e.target.value })}
            required
          />
        </div>
      </div>

      <div>
        <label htmlFor="iv-link" className="field-label">Meeting link (optional)</label>
        <input
          id="iv-link"
          type="url"
          className="field"
          maxLength={300}
          placeholder="https://meet.google.com/…"
          value={f.meetingLink}
          onChange={(e) => setF({ ...f, meetingLink: e.target.value })}
        />
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={f.active}
          onChange={(e) => setF({ ...f, active: e.target.checked })}
        />
        Open for student bookings
      </label>

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending || !f.title.trim() || !f.startsAtLocal}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save slot
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}

function InterviewFeedbackEditor({
  booking,
  onDone,
}: {
  booking: InterviewBooking;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<InterviewBookingStatus>(
    booking.status === 'booked' ? 'completed' : booking.status,
  );
  const [rating, setRating] = useState<number | null>(booking.rating ?? 4);
  const [feedback, setFeedback] = useState(booking.feedback ?? '');

  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.updateInterviewBooking(booking.id, {
        status,
        rating: status === 'completed' ? rating : null,
        feedback: feedback.trim(),
      }),
    onSuccess: () => {
      pushToast({ title: 'Mock interview feedback saved', tone: 'ok' });
      qc.invalidateQueries({ queryKey: ['admin-interviews'] });
      onDone();
    },
  });

  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate();
      }}
    >
      <p className="text-sm text-ink-2">
        {booking.slot_title || booking.title || 'Mock interview'} ({TRACK_LABELS[booking.track] ?? booking.track})
      </p>

      <fieldset>
        <legend className="field-label">Status</legend>
        <div className="grid grid-cols-3 gap-2">
          {(['completed', 'booked', 'cancelled'] as const).map((st) => (
            <label
              key={st}
              className={cn(
                'flex cursor-pointer items-center gap-2 rounded-control border px-3 py-2 text-sm',
                status === st ? 'border-accent bg-accent-soft/40' : 'border-line',
              )}
            >
              <input
                type="radio"
                name="iv-bk-status"
                checked={status === st}
                onChange={() => setStatus(st)}
              />
              {INTERVIEW_STATUS_LABEL[st]}
            </label>
          ))}
        </div>
      </fieldset>

      {status === 'completed' && (
        <fieldset>
          <legend className="field-label">Technical readiness rating (1–5★)</legend>
          <div className="flex flex-wrap gap-1.5">
            {[1, 2, 3, 4, 5].map((n) => (
              <label
                key={n}
                className={cn(
                  'data flex h-9 w-11 cursor-pointer items-center justify-center rounded-control border text-sm font-medium transition-colors',
                  rating === n ? 'border-accent bg-accent-soft/45 text-ink' : 'border-line hover:bg-surface-2',
                )}
              >
                <input
                  type="radio"
                  name="iv-rating"
                  className="sr-only"
                  checked={rating === n}
                  onChange={() => setRating(n)}
                />
                {n}★
              </label>
            ))}
            {rating !== null && (
              <Button type="button" size="sm" variant="ghost" onClick={() => setRating(null)}>
                Clear
              </Button>
            )}
          </div>
        </fieldset>
      )}

      <div>
        <label htmlFor="iv-feedback" className="field-label">
          Feedback & topics to brush up (visible to student)
        </label>
        <textarea
          id="iv-feedback"
          className="field min-h-28 py-2"
          maxLength={2000}
          placeholder="Strong LVM and systemd troubleshooting. Practise SELinux port labelling and emergency boot recovery speed."
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
        />
      </div>

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save feedback
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}
