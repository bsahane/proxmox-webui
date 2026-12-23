import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Play, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusDot } from '@/components/machine';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { Alert, Loading } from '@/pages/Admin';
import type { Job, JobStatus } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';

const STATUS: Record<JobStatus, { label: string; tone: string; dot: string }> = {
  queued: { label: 'Queued', tone: 'text-ink-2', dot: 'bg-idle' },
  running: { label: 'Running', tone: 'text-warn-ink', dot: 'bg-warn' },
  waiting_for_admin: { label: 'Paused', tone: 'text-warn-ink', dot: 'bg-warn' },
  done: { label: 'Done', tone: 'text-ok', dot: 'bg-ok' },
  failed: { label: 'Failed', tone: 'text-danger', dot: 'bg-danger' },
  cancelled: { label: 'Cancelled', tone: 'text-ink-2', dot: 'bg-idle' },
};

const active = (j: Job) => j.status === 'queued' || j.status === 'running';
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export default function AdminJobs() {
  const jobs = useQuery({
    queryKey: ['jobs'],
    queryFn: () => proxmoxApi.jobs(),
    refetchInterval: (q) => (q.state.data?.some(active) ? 2000 : 15_000),
  });

  if (jobs.isError)
    return (
      <div className="mt-6">
        <Alert>{explain(jobs.error)}</Alert>
      </div>
    );
  if (!jobs.data) return <Loading>Loading jobs…</Loading>;

  return (
    <div className="mt-6 space-y-4">
      <p className="text-ink-2">Long-running work runs here as the admin who started it. You can leave this page; it keeps going.</p>
      {jobs.data.length === 0 ? (
        <p className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>No jobs yet. Assigning a blueprint under Labs starts one.</p>
      ) : (
        <ul className="space-y-3">
          {jobs.data.map((j) => (
            <JobCard key={j.id} j={j} />
          ))}
        </ul>
      )}
    </div>
  );
}

function JobCard({ j }: { j: Job }) {
  const qc = useQueryClient();
  const done = () => {
    qc.invalidateQueries({ queryKey: ['jobs'] });
    qc.invalidateQueries({ queryKey: ['labs'] });
  };
  const resume = useMutation({ mutationFn: () => proxmoxApi.resumeJob(j.id), onSuccess: done });
  const cancel = useMutation({ mutationFn: () => proxmoxApi.cancelJob(j.id), onSuccess: done });

  const st = STATUS[j.status];
  const finished = j.steps.filter((s) => s.status === 'done').length;
  const current = j.steps.find((s) => s.status === 'running');
  const failed = j.steps.filter((s) => s.status === 'failed');
  const canResume = j.status === 'waiting_for_admin' || j.status === 'failed';
  // Never started: Resume is the admin's confirmation, so it says what it does.
  const proposed = j.payload.proposed === true && j.steps.length === 0;
  const canCancel = j.status !== 'done' && j.status !== 'cancelled';
  const error = resume.error ?? cancel.error;

  return (
    <li className={cn(panel, 'p-5')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">{j.payload.summary ?? j.kind}</h2>
          <p className="text-sm text-ink-2">
            {j.created_by} · {when(j.created_at)}
            {j.finished_at && ` · finished ${when(j.finished_at)}`}
          </p>
        </div>
        <span className={cn('inline-flex items-center gap-2 text-sm font-medium', st.tone)}>
          <StatusDot className={st.dot} busy={active(j)} />
          {st.label}
          {j.steps.length > 0 && <span className="data font-normal text-ink-2">· {finished} / {j.steps.length}</span>}
        </span>
      </div>

      {j.steps.length > 0 && (
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={j.steps.length}
          aria-valuenow={finished}
          aria-label="Job step completion"
          className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
        >
          <div
            className={cn(
              'h-full transition-[width] duration-200',
              j.status === 'failed' ? 'bg-danger' : j.status === 'done' ? 'bg-ok' : 'bg-accent',
            )}
            style={{ width: `${Math.round((finished / j.steps.length) * 100)}%` }}
          />
        </div>
      )}

      {current && active(j) && (
        <p className="mt-3 flex items-center gap-2 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-ink-2" aria-hidden /> {current.label}
        </p>
      )}
      {j.status === 'waiting_for_admin' && proposed && (
        <div className="mt-3 space-y-1 text-sm">
          <p>
            These labs passed their end date over {j.payload.graceDays ?? 7} days ago. Nothing has been deleted yet. <strong>Delete labs</strong> removes
            students’ access and deletes the machines, their disks, the pools and the lab networks in Proxmox; this can’t be undone. Cancel keeps them (change
            their end date under Labs).
          </p>
          {j.payload.pools && <p className="data text-ink-2">{j.payload.pools.join(', ')}</p>}
        </div>
      )}
      {j.status === 'waiting_for_admin' && !proposed && (
        <p className="mt-3 text-sm">The server restarted while this ran, so it lost the admin session it was using. Resume hands it yours; finished steps are skipped.</p>
      )}
      {failed.length > 0 && (
        <ul className="mt-3 space-y-1 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
          {failed.map((s) => (
            <li key={s.label}>
              <span className="font-medium">{s.label}:</span> {s.error}
            </li>
          ))}
        </ul>
      )}
      {j.error && !failed.length && <p className="mt-3 text-sm text-danger">{j.error}</p>}

      {j.steps.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-ink-2 hover:text-ink">All steps</summary>
          <ol className="mt-2 space-y-0.5">
            {j.steps.map((s) => (
              <li key={s.label} className="flex items-center gap-2">
                <StatusDot className={s.status === 'done' ? 'bg-ok' : s.status === 'failed' ? 'bg-danger' : 'bg-warn'} busy={s.status === 'running' && active(j)} />
                <span className={cn(s.status === 'done' && 'text-ink-2')}>{s.label}</span>
              </li>
            ))}
          </ol>
        </details>
      )}

      {(canResume || canCancel) && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {canResume && (
            <Button size="sm" variant={proposed ? 'danger' : 'primary'} disabled={resume.isPending} onClick={() => resume.mutate()}>
              {resume.isPending ? <Loader2 className="animate-spin" /> : <Play aria-hidden />}
              {j.status === 'failed' ? 'Retry' : proposed ? 'Delete labs' : 'Resume'}
            </Button>
          )}
          {canCancel && (
            <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
              <X aria-hidden /> Cancel
            </Button>
          )}
          {j.status === 'running' && <span className="text-xs text-ink-2">Cancel stops it after the current step.</span>}
          {error && <span className="w-full text-sm text-danger">{explain(error)}</span>}
        </div>
      )}
    </li>
  );
}
