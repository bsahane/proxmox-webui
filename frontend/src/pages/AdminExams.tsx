import { useQuery } from '@tanstack/react-query';
import { Alert, Loading } from '@/components/ui/feedback';
import { Meter } from '@/components/ui/meter';
import { attemptTime, describeMarks } from '@/lib/exam';
import { formatDuration, useNow } from '@/lib/lab';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { ExamAttempt } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const th = 'px-4 py-2.5 font-medium';
const td = 'px-4 py-3 align-top';
const student = (userid: string) => userid.replace(/@[^@]+$/, '');
const what = (a: ExamAttempt) => a.paper ?? a.course ?? (a.pool || 'Practice exam');

const useAllExams = () => useQuery({ queryKey: ['admin-exams'], queryFn: () => proxmoxApi.adminExams(), refetchInterval: 15_000 });

export default function AdminExams() {
  const exams = useAllExams();
  const now = useNow(15_000);
  if (exams.isLoadingError)
    return (
      <div className="mt-6">
        <Alert>{explain(exams.error)}</Alert>
      </div>
    );
  if (!exams.data) return <Loading>Loading exams…</Loading>;
  const past = exams.data.filter((a) => !attemptTime(a, now).live);

  return (
    <div className="mt-6 space-y-6">
      <p className="max-w-prose text-ink-2">
        Practice exams students time themselves. Task marks are their own, so treat them as a sign of progress and not as a grade.
      </p>
      <LiveExams />
      {past.length === 0 ? (
        <p className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>No finished exams yet. They appear here once a student ends one or its time runs out.</p>
      ) : (
        <section className={cn(panel, 'relative overflow-x-auto')} aria-label="Finished exams">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2">
              <tr>
                {['Student', 'Exam', 'Started', 'Time used', 'Tasks'].map((h) => (
                  <th key={h} scope="col" className={th}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {past.map((a) => (
                <tr key={a.id}>
                  <td className={cn(td, 'font-medium')}>{student(a.userid)}</td>
                  <td className={cn(td, 'min-w-44')}>
                    {what(a)}
                    {a.paper && a.course && <span className="block text-ink-2">{a.course}</span>}
                  </td>
                  <td className={cn(td, 'whitespace-nowrap text-ink-2')}>
                    {new Date(a.started_at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                  </td>
                  <td className={cn(td, 'whitespace-nowrap')}>
                    {formatDuration(attemptTime(a, now).usedSeconds)} <span className="text-ink-2">of {formatDuration(a.minutes * 60)}</span>
                  </td>
                  <td className={cn(td, 'text-ink-2')}>{describeMarks(a)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

/** Exams on the clock right now; nothing when there are none. */
export function LiveExams() {
  const now = useNow(15_000);
  const live = (useAllExams().data ?? []).filter((a) => attemptTime(a, now).live).sort((a, b) => Date.parse(a.ends_at) - Date.parse(b.ends_at));
  if (!live.length) return null;
  return (
    <section className={panel} aria-labelledby="live-exams">
      <h2 id="live-exams" className="border-b border-line px-4 py-3 font-semibold sm:px-6">
        Exams running now
      </h2>
      <ul className="divide-y divide-line text-sm">
        {live.map((a) => (
          <li key={a.id} className="grid gap-x-6 gap-y-1.5 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_12rem_7rem] sm:items-center sm:px-6">
            <p className="min-w-0">
              <span className="font-medium">{student(a.userid)}</span> <span className="text-ink-2">{what(a)}</span>
            </p>
            <div className="text-ink-2">
              {describeMarks(a)}
              {a.tasks_total > 0 && <Meter value={a.tasks_done / a.tasks_total} className="mt-1.5" />}
            </div>
            <p className="sm:text-right">{formatDuration((Date.parse(a.ends_at) - now) / 1000)} left</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
