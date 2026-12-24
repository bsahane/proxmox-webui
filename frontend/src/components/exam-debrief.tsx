import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Check, Circle, Flag, Loader2, Power, RotateCw } from 'lucide-react';
import { ConfirmDialog } from '@/components/machine';
import { Masthead } from '@/components/masthead';
import { Button } from '@/components/ui/button';
import { attemptTime, describeMarks, examProgress, useMyExams, type ExamSession } from '@/lib/exam';
import type { ExamTask } from '@/lib/exam-tasks';
import { formatDuration, isUp, useBulkPower, useMyFleet, useNow } from '@/lib/lab';
import { plural } from '@/lib/updates';
import { cn } from '@/lib/utils';
import { explain } from '@/services/proxmox-api';

export interface FinishedExam {
  exam: ExamSession;
  endedAt: number;
  tasks: ExamTask[];
}

/** What just happened: time used, which tasks are left, and what to do next. The marks are the student's own. */
export function ExamDebrief({
  result: { exam, endedAt, tasks },
  save,
  onRetry,
  onAgain,
}: {
  result: FinishedExam;
  save: 'saving' | 'saved' | 'failed' | 'closed' | 'never';
  onRetry: () => void;
  onAgain: () => void;
}) {
  const used = Math.min(exam.minutes * 60, Math.max(0, (endedAt - (exam.endsAt - exam.minutes * 60_000)) / 1000));
  const { tasksTotal: total, tasksDone: done, tasksReview: review } = examProgress(exam, tasks.length);
  const open = total - done - review;
  // Marks made on another computer are known only as counts.
  const listed = tasks.length > 0 && !(exam.resumed && !exam.marks);

  return (
    <div className="night min-h-screen bg-night text-night-ink">
      <Masthead />
      <main className="mx-auto max-w-2xl px-4 pb-14 pt-6 sm:px-6 sm:pt-10">
        <h1 className="text-2xl font-semibold tracking-tight">{endedAt >= exam.endsAt ? 'Time’s up' : 'Exam finished'}</h1>
        <p className="mt-1.5 text-night-ink-2">
          You used <strong className="font-medium text-night-ink">{formatDuration(used)}</strong> of {formatDuration(exam.minutes * 60)}
          {total > 0 && (
            <>
              {' '}and marked <strong className="font-medium text-night-ink">{done} of {total} tasks</strong> done
            </>
          )}
          .
        </p>

        {listed && (
          <section className="mt-6 overflow-hidden rounded-lg border border-night-line bg-night-2" aria-label="Tasks">
            <p className="border-b border-night-line px-4 py-3 text-sm text-night-ink-2 sm:px-5">
              {done === total
                ? 'You marked every task done. Reboot the machines and check that your work is still there: the real exam is graded after a reboot.'
                : `${[review && `${review} to review`, open && `${open} not done`].filter(Boolean).join(', ')}. These are your own marks, not a grade.`}
            </p>
            <ol className="divide-y divide-night-line">
              {tasks.map((t, i) => {
                const mark = exam.marks?.[i];
                const Icon = mark === 'done' ? Check : mark === 'review' ? Flag : Circle;
                return (
                  <li key={t.line} className="flex items-start justify-between gap-4 px-4 py-2.5 text-sm sm:px-5">
                    <span className="min-w-0 [overflow-wrap:anywhere]">{t.title}</span>
                    <span
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1.5',
                        mark === 'done' ? 'text-ok' : mark === 'review' ? 'text-warn' : 'text-night-ink-2',
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" aria-hidden />
                      {mark === 'done' ? 'Done' : mark === 'review' ? 'To review' : 'Not done'}
                    </span>
                  </li>
                );
              })}
            </ol>
          </section>
        )}

        <p className="mt-4 flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-night-ink-2" role="status">
          {save === 'saving' && 'Saving this attempt…'}
          {save === 'saved' && 'Saved to your past exams.'}
          {save === 'never' && 'The server couldn’t be reached when you started, so this attempt isn’t in your past exams.'}
          {save === 'closed' && 'This attempt was already closed because another exam was started on your account. What was saved before that is in your past exams.'}
          {save === 'failed' && (
            <>
              This attempt’s result couldn’t be saved.
              <Button size="sm" variant="night" onClick={onRetry}>
                Try again
              </Button>
            </>
          )}
        </p>

        <div className="mt-4 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
          <Button variant="primary" onClick={onAgain}>
            <RotateCw /> Practice again
          </Button>
          <ShutDownLab pool={exam.pool} />
          <Button variant="night-ghost" asChild>
            <Link to="/dashboard">
              <ArrowLeft aria-hidden /> Back to the lab
            </Link>
          </Button>
        </div>
      </main>
    </div>
  );
}

function ShutDownLab({ pool }: { pool: string | undefined }) {
  const fleet = useMyFleet();
  const machines = pool ? (fleet.data?.machines ?? []).filter((m) => m.pool === pool) : [];
  const up = machines.filter(isUp);
  const bulk = useBulkPower(machines);
  const [confirm, setConfirm] = useState(false);
  if (!up.length && !bulk.isError) return null;
  return (
    <>
      <Button variant="night" disabled={bulk.isPending || !up.length} onClick={() => setConfirm(true)}>
        {bulk.isPending ? <Loader2 className="animate-spin" /> : <Power />} Shut down {plural(up.length, 'machine')}
      </Button>
      {bulk.isError && (
        <p role="alert" className="flex items-center gap-2 text-sm text-night-danger-ink">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden /> {explain(bulk.error)}
        </p>
      )}
      <ConfirmDialog
        tone="night"
        open={confirm}
        onOpenChange={setConfirm}
        title={`Shut down ${plural(up.length, 'machine')}?`}
        body="Each machine gets a clean shutdown. Your work on their disks stays."
        confirmLabel="Shut down"
        onConfirm={() => bulk.mutate('shutdown')}
      />
    </>
  );
}

const RECENT = 5;

/** Earlier attempts, to compare one run with the next. Nothing is shown until there is one. */
export function PastExams() {
  const exams = useMyExams();
  const now = useNow(60_000);
  const [all, setAll] = useState(false);
  const past = (exams.data ?? []).filter((a) => !attemptTime(a, now).live);
  if (!past.length) return null;
  return (
    <section className="mt-10" aria-labelledby="past-exams">
      <h2 id="past-exams" className="text-base font-semibold">
        Past exams
      </h2>
      <ul className="mt-3 divide-y divide-night-line border-y border-night-line text-sm">
        {(all ? past : past.slice(0, RECENT)).map((a) => (
          <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5 py-3">
            <div className="min-w-0 flex-1 basis-56">
              <p className="font-medium [overflow-wrap:anywhere]">{a.paper ?? a.course ?? (a.pool || 'Practice exam')}</p>
              <p className="mt-0.5 text-night-ink-2">
                {new Date(a.started_at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                {a.paper && a.course && ` · ${a.course}`}
              </p>
            </div>
            <div className="text-night-ink-2 sm:text-right">
              <p className="text-night-ink">{describeMarks(a)}</p>
              <p className="mt-0.5">
                {formatDuration(attemptTime(a, now).usedSeconds)} of {formatDuration(a.minutes * 60)}
              </p>
            </div>
          </li>
        ))}
      </ul>
      {past.length > RECENT && !all && (
        <Button size="sm" variant="night-ghost" className="mt-2" onClick={() => setAll(true)}>
          Show all {past.length}
        </Button>
      )}
    </section>
  );
}
