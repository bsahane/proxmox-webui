import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Loader2, Plus, RotateCw, Trash2, X } from 'lucide-react';
import { ConfirmDialog } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { Meter } from '@/components/ui/meter';
import { SegmentedControl } from '@/components/ui/segmented-control';
import {
  BOOKING_RESULT_LABEL, BOOKING_STATUS_LABEL, classDay, classSpan, fromLocalInput, toLocalInput,
} from '@/lib/academy';
import { attemptTime, describeMarks } from '@/lib/exam';
import { formatDuration, useNow } from '@/lib/lab';
import { pushToast } from '@/lib/ui-store';
import { cn, copyText } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { AdminExamBooking, BookingResult, BookingStatus, ExamAttempt, ExamSlot } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const thead = 'border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2';
const th = 'px-4 py-2.5 font-medium';
const td = 'px-4 py-3 align-top';
const student = (userid: string) => userid.replace(/@[^@]+$/, '');
const what = (a: ExamAttempt) => a.paper ?? a.course ?? (a.pool || 'Practice exam');

const useAllExams = () =>
  useQuery({
    queryKey: ['admin-exams'],
    queryFn: () => proxmoxApi.adminExams(),
    refetchInterval: (q) =>
      q.state.data?.some((a) => a.grade_state === 'queued' || a.grade_state === 'running') ? 5000 : 15_000,
  });

export default function AdminExams() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'centre' ? 'centre' : 'practice';
  const centre = useQuery({ queryKey: ['admin-exam-centre'], queryFn: () => proxmoxApi.adminExamCentre(), refetchInterval: 30_000 });
  const requestedCount = centre.data?.bookings.filter((b) => b.status === 'requested').length ?? 0;

  return (
    <div className="mt-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          size="sm"
          ariaLabel="Exams view"
          value={tab}
          onChange={(v) => setParams(v === 'centre' ? { tab: 'centre' } : {}, { replace: true })}
          options={[
            { value: 'practice', label: 'Practice exams' },
            { value: 'centre', label: `Exam centre${requestedCount ? ` (${requestedCount})` : ''}` },
          ]}
        />
      </div>

      {tab === 'practice' ? <PracticeExamsView /> : <ExamCentreView centre={centre} />}
    </div>
  );
}

function PracticeExamsView() {
  const exams = useAllExams();
  const now = useNow(15_000);
  const qc = useQueryClient();
  const [inspecting, setInspecting] = useState<ExamAttempt | null>(null);

  const regrade = useMutation({
    mutationFn: (id: number) => proxmoxApi.regradeExam(id),
    onSuccess: () => pushToast({ title: 'Queued for auto-grading', detail: 'Lab machines will reboot and run checks.', tone: 'ok' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin-exams'] }),
  });

  if (exams.isLoadingError) return <Alert>{explain(exams.error)}</Alert>;
  if (!exams.data) return <Loading>Loading exams…</Loading>;
  const past = exams.data.filter((a) => !attemptTime(a, now).live);

  return (
    <div className="space-y-6">
      <p className="max-w-prose text-ink-2">
        Timed practice attempts on students’ labs. Papers with auto-grading checks show the verified score out of 300; ungraded papers show the student’s own task marks.
      </p>
      {regrade.isError && <Alert>{explain(regrade.error)}</Alert>}
      <LiveExams />
      {past.length === 0 ? (
        <p className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>No finished exams yet. They appear here once a student ends one or its time runs out.</p>
      ) : (
        <section className={cn(panel, 'relative overflow-x-auto')} aria-label="Finished exams">
          <table className="w-full text-left text-sm">
            <thead className={thead}>
              <tr>
                {['Student', 'Exam', 'Started', 'Time used', 'Result', ''].map((h) => (
                  <th key={h || 'actions'} scope="col" className={th}>
                    {h || <span className="sr-only">Actions</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {past.map((a) => {
                const busy = a.grade_state === 'queued' || a.grade_state === 'running';
                return (
                  <tr key={a.id}>
                    <td className={cn(td, 'font-medium')}>{student(a.userid)}</td>
                    <td className={cn(td, 'min-w-44')}>
                      {what(a)}
                      {a.paper && a.course && <span className="block text-ink-2">{a.course}</span>}
                      {a.note_id && a.rebuilt === false && a.grade_state && (
                        <span className="block text-xs text-warn-ink">Not from a clean lab</span>
                      )}
                    </td>
                    <td className={cn(td, 'whitespace-nowrap text-ink-2')}>
                      {new Date(a.started_at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td className={cn(td, 'whitespace-nowrap')}>
                      {formatDuration(attemptTime(a, now).usedSeconds)} <span className="text-ink-2">of {formatDuration(a.minutes * 60)}</span>
                    </td>
                    <td className={td}>
                      <span
                        className={cn(
                          a.grade_state === 'done' && a.grade
                            ? a.grade.passed
                              ? 'data font-medium text-ok'
                              : 'data font-medium text-danger'
                            : a.grade_state === 'error'
                              ? 'text-warn-ink'
                              : 'text-ink-2',
                        )}
                      >
                        {describeMarks(a)}
                      </span>
                      {a.grade?.error && <span className="mt-0.5 block max-w-xs text-xs text-warn-ink">{a.grade.error}</span>}
                    </td>
                    <td className={cn(td, 'whitespace-nowrap text-right')}>
                      {a.grade_state === 'done' && a.grade && (
                        <Button size="sm" variant="ghost" onClick={() => setInspecting(a)}>
                          Checks
                        </Button>
                      )}
                      {a.note_id && a.pool && (
                        <Button
                          size="sm"
                          variant="secondary"
                          className="ml-1"
                          disabled={busy || regrade.isPending}
                          onClick={() => regrade.mutate(a.id)}
                        >
                          {busy ? <Loader2 className="animate-spin" /> : <RotateCw aria-hidden />}
                          {busy ? 'Grading…' : 'Grade again'}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}

      <Modal
        open={inspecting !== null}
        onOpenChange={(o) => !o && setInspecting(null)}
        title={inspecting ? `${student(inspecting.userid)}: ${what(inspecting)}` : 'Exam checks'}
      >
        {inspecting?.grade && (
          <div className="space-y-4 text-sm">
            <p className="flex items-center justify-between">
              <span>
                Score: <strong className="data">{inspecting.grade.score} / {inspecting.grade.maxScore}</strong> (pass {inspecting.grade.passScore})
              </span>
              <span className={cn('font-medium', inspecting.grade.passed ? 'text-ok' : 'text-danger')}>
                {inspecting.grade.passed ? 'Passed' : 'Did not pass'}
              </span>
            </p>
            {Object.values(inspecting.grade.machineNotes ?? {}).map((n) => (
              <Alert key={n}>{n}</Alert>
            ))}
            <ul className="max-h-96 divide-y divide-line overflow-y-auto rounded-md border border-line">
              {inspecting.grade.checks.map((c, idx) => (
                <li key={idx} className="flex items-start justify-between gap-3 px-3.5 py-2.5">
                  <span className="min-w-0">
                    <span className="data text-xs text-ink-2">Task {c.task} · {c.machine}</span>
                    <span className="block">{c.label}</span>
                  </span>
                  <span className={cn('data inline-flex shrink-0 items-center gap-1 text-xs font-medium', c.passed ? 'text-ok' : 'text-danger')}>
                    {c.passed ? <Check className="h-3.5 w-3.5" aria-hidden /> : <X className="h-3.5 w-3.5" aria-hidden />}
                    {c.earned}/{c.points}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Modal>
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

/* ── Official Red Hat Exam Centre Slots & Seat Bookings ───────────────── */

function ExamCentreView({ centre }: { centre: ReturnType<typeof useQuery<{ slots: ExamSlot[]; bookings: AdminExamBooking[] }>> }) {
  const [editingSlot, setEditingSlot] = useState<ExamSlot | 'new' | null>(null);
  const [deletingSlot, setDeletingSlot] = useState<ExamSlot | null>(null);
  const [editingBooking, setEditingBooking] = useState<AdminExamBooking | null>(null);
  const qc = useQueryClient();

  const delSlot = useMutation({
    mutationFn: (id: number) => proxmoxApi.deleteExamSlot(id),
    onSuccess: () => pushToast({ title: 'Exam slot deleted' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin-exam-centre'] }),
  });

  if (centre.isLoadingError) return <Alert>{explain(centre.error)}</Alert>;
  if (!centre.data) return <Loading>Loading exam centre schedule…</Loading>;

  const { slots, bookings } = centre.data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-64 max-w-prose flex-1 text-ink-2">
          Manage official Red Hat certification exam kiosk sessions (EX200, EX294, EX280) at your centre, confirm student seat requests with their Red Hat ID, and record official results.
        </p>
        <Button variant="primary" onClick={() => setEditingSlot('new')}>
          <Plus aria-hidden /> Add exam slot
        </Button>
      </div>

      {delSlot.isError && <Alert>{explain(delSlot.error)}</Alert>}

      <section className={cn(panel, 'overflow-x-auto')} aria-label="Exam centre slots">
        <h2 className="border-b border-line px-4 py-3 font-semibold">Scheduled centre slots</h2>
        {slots.length === 0 ? (
          <p className="px-5 py-10 text-center text-ink-2">No exam slots published yet. Add a slot so students can request a kiosk seat.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className={thead}>
              <tr>
                <th scope="col" className={th}>Exam</th>
                <th scope="col" className={th}>When (India time)</th>
                <th scope="col" className={th}>Room</th>
                <th scope="col" className={cn(th, 'text-right')}>Seats</th>
                <th scope="col" className={th}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {slots.map((s) => (
                <tr key={s.id} className={cn(s.active === false && 'text-ink-2')}>
                  <td className={td}>
                    <span className="data font-semibold text-ink">{s.exam_code}</span> · <span className="font-medium">{s.title}</span>
                    {s.note && <span className="block text-xs text-ink-2">{s.note}</span>}
                    {s.active === false && <span className="block text-xs text-warn-ink">Closed to new bookings</span>}
                  </td>
                  <td className={cn(td, 'whitespace-nowrap')}>
                    {classDay(s.starts_at)}
                    <span className="block text-xs text-ink-2">{classSpan(s.starts_at, s.minutes)}</span>
                  </td>
                  <td className={td}>{s.room || '—'}</td>
                  <td className={cn(td, 'data whitespace-nowrap text-right')}>
                    {s.booked ?? 0} / {s.seats}
                  </td>
                  <td className={cn(td, 'whitespace-nowrap text-right')}>
                    <Button size="sm" onClick={() => setEditingSlot(s)}>
                      Edit
                    </Button>
                    {(s.booked ?? 0) === 0 && (
                      <Button size="icon" variant="ghost" className="ml-1" aria-label={`Delete ${s.exam_code} slot`} onClick={() => setDeletingSlot(s)}>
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

      <section className={cn(panel, 'overflow-x-auto')} aria-label="Student bookings">
        <h2 className="border-b border-line px-4 py-3 font-semibold">Seat bookings & results</h2>
        {bookings.length === 0 ? (
          <p className="px-5 py-10 text-center text-ink-2">No student seat requests yet.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className={thead}>
              <tr>
                <th scope="col" className={th}>Student</th>
                <th scope="col" className={th}>Red Hat ID</th>
                <th scope="col" className={th}>Slot</th>
                <th scope="col" className={th}>Status & result</th>
                <th scope="col" className={th}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {bookings.map((b) => (
                <tr key={b.id}>
                  <td className={td}>
                    <span className="font-medium">{b.student}</span>
                    <span className="data block text-xs text-ink-2">
                      {student(b.userid)}
                      {b.cohort && ` · ${b.cohort}`}
                    </span>
                  </td>
                  <td className={td}>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="data text-xs">{b.redhat_id}</span>
                      <button
                        type="button"
                        aria-label={`Copy Red Hat ID for ${b.student}`}
                        className="rounded p-1 text-ink-2 hover:bg-surface-2 hover:text-ink"
                        onClick={async () =>
                          pushToast({ title: (await copyText(b.redhat_id)) ? 'Red Hat ID copied' : 'Couldn’t copy' })
                        }
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    </span>
                  </td>
                  <td className={cn(td, 'whitespace-nowrap')}>
                    <span className="data font-medium">{b.exam_code}</span> · {classDay(b.starts_at)}
                  </td>
                  <td className={td}>
                    <span
                      className={cn(
                        'inline-flex h-6 items-center rounded-control border px-2 text-xs font-medium',
                        b.status === 'requested'
                          ? 'border-warn text-warn-ink'
                          : b.status === 'confirmed'
                            ? 'border-accent text-accent-ink'
                            : b.status === 'completed'
                              ? 'border-ok/40 text-ok'
                              : 'border-line text-ink-2',
                      )}
                    >
                      {BOOKING_STATUS_LABEL[b.status]}
                    </span>
                    {(b.result !== 'pending' || b.score !== null) && (
                      <span className={cn('data ml-2 text-xs font-medium', b.result === 'pass' ? 'text-ok' : b.result === 'fail' ? 'text-danger' : 'text-ink-2')}>
                        {BOOKING_RESULT_LABEL[b.result]}
                        {b.score !== null && ` (${b.score}/300)`}
                      </span>
                    )}
                    {b.admin_note && <span className="mt-1 block max-w-xs text-xs text-ink-2">{b.admin_note}</span>}
                  </td>
                  <td className={cn(td, 'whitespace-nowrap text-right')}>
                    <Button size="sm" variant={b.status === 'requested' ? 'primary' : 'secondary'} onClick={() => setEditingBooking(b)}>
                      {b.status === 'requested' ? 'Confirm seat' : 'Update'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <Modal
        open={editingSlot !== null}
        onOpenChange={(o) => !o && setEditingSlot(null)}
        title={editingSlot === 'new' ? 'Add Red Hat exam slot' : 'Edit exam slot'}
      >
        {editingSlot && <SlotForm slot={editingSlot === 'new' ? null : editingSlot} onDone={() => setEditingSlot(null)} />}
      </Modal>

      <Modal
        open={editingBooking !== null}
        onOpenChange={(o) => !o && setEditingBooking(null)}
        title={editingBooking ? `${editingBooking.student} · ${editingBooking.exam_code}` : 'Booking'}
      >
        {editingBooking && <BookingForm booking={editingBooking} onDone={() => setEditingBooking(null)} />}
      </Modal>

      <ConfirmDialog
        tone="day"
        open={deletingSlot !== null}
        onOpenChange={(o) => !o && setDeletingSlot(null)}
        title={`Delete ${deletingSlot?.exam_code ?? ''} slot?`}
        body="Nobody has booked this slot yet, so no student bookings are affected."
        confirmLabel="Delete slot"
        onConfirm={() => {
          if (deletingSlot) delSlot.mutate(deletingSlot.id);
          setDeletingSlot(null);
        }}
      />
    </div>
  );
}

const PRESET_EXAMS: Record<string, string> = {
  EX200: 'Red Hat Certified System Administrator (RHCSA)',
  EX294: 'Red Hat Certified Engineer (RHCE — Ansible)',
  EX280: 'Red Hat Certified OpenShift Administrator',
  EX188: 'Red Hat Certified Specialist in Containers',
  EX374: 'Red Hat Certified Specialist in Developing Automation',
};

function SlotForm({ slot, onDone }: { slot: ExamSlot | null; onDone: () => void }) {
  const [f, setF] = useState({
    examCode: slot?.exam_code ?? 'EX200',
    title: slot?.title ?? PRESET_EXAMS.EX200,
    start: slot ? toLocalInput(slot.starts_at) : '',
    minutes: slot?.minutes ?? 180,
    seats: slot?.seats ?? 4,
    room: slot?.room ?? 'Kiosk Room 1',
    note: slot?.note ?? 'Bring original government photo ID and arrive 20 minutes early.',
    active: slot?.active !== false,
  });
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.saveExamSlot(slot?.id ?? null, {
        examCode: f.examCode,
        title: f.title,
        startsAt: fromLocalInput(f.start),
        minutes: f.minutes,
        seats: f.seats,
        room: f.room,
        note: f.note,
        active: f.active,
      }),
    onSuccess: () => {
      pushToast({ title: slot ? 'Slot updated' : 'Exam slot published', tone: 'ok' });
      onDone();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin-exam-centre'] }),
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-[9rem_minmax(0,1fr)]">
        <div>
          <label htmlFor="slot-code" className="field-label">Exam code</label>
          <input
            id="slot-code"
            list="redhat-codes"
            className="field data uppercase"
            maxLength={16}
            value={f.examCode}
            onChange={(e) => {
              const code = e.target.value.toUpperCase();
              setF({ ...f, examCode: code, title: PRESET_EXAMS[code] ?? f.title });
            }}
            required
          />
          <datalist id="redhat-codes">
            {Object.keys(PRESET_EXAMS).map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </div>
        <div>
          <label htmlFor="slot-title" className="field-label">Exam title</label>
          <input id="slot-title" className="field" maxLength={120} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label htmlFor="slot-start" className="field-label">Starts (India time)</label>
          <input id="slot-start" type="datetime-local" className="field" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} required />
        </div>
        <div>
          <label htmlFor="slot-mins" className="field-label">Duration (min)</label>
          <input id="slot-mins" type="number" min={30} max={600} step={15} className="field" value={f.minutes || ''} onChange={(e) => setF({ ...f, minutes: Number(e.target.value) })} required />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="slot-seats" className="field-label">Available kiosk seats</label>
          <input id="slot-seats" type="number" min={1} max={100} className="field" value={f.seats || ''} onChange={(e) => setF({ ...f, seats: Number(e.target.value) })} required />
        </div>
        <div>
          <label htmlFor="slot-room" className="field-label">Room / kiosk</label>
          <input id="slot-room" className="field" maxLength={120} value={f.room} onChange={(e) => setF({ ...f, room: e.target.value })} />
        </div>
      </div>

      <div>
        <label htmlFor="slot-note" className="field-label">Instructions for candidates</label>
        <input id="slot-note" className="field" maxLength={500} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
      </div>

      {slot && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />
          Open for student booking requests
        </label>
      )}

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending || !f.examCode.trim() || !f.title.trim() || !f.start}>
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

function BookingForm({ booking, onDone }: { booking: AdminExamBooking; onDone: () => void }) {
  const [status, setStatus] = useState<BookingStatus>(booking.status === 'requested' ? 'confirmed' : booking.status);
  const [result, setResult] = useState<BookingResult>(booking.result);
  const [score, setScore] = useState(booking.score !== null ? String(booking.score) : '');
  const [adminNote, setAdminNote] = useState(booking.admin_note);
  const qc = useQueryClient();

  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.updateExamBooking(booking.id, {
        status,
        result,
        score: score.trim() === '' ? null : Number(score),
        adminNote,
      }),
    onSuccess: () => {
      pushToast({ title: 'Exam booking updated', tone: 'ok' });
      onDone();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin-exam-centre'] }),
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
        Red Hat ID: <span className="data font-medium text-ink">{booking.redhat_id}</span> · {classDay(booking.starts_at)}
      </p>

      <fieldset>
        <legend className="field-label">Seat status</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(['requested', 'confirmed', 'completed', 'cancelled'] as const).map((s) => (
            <label key={s} className={cn('flex cursor-pointer items-center gap-2 rounded-control border px-3 py-2 text-sm', status === s ? 'border-accent bg-accent-soft/40' : 'border-line')}>
              <input type="radio" name="bk-status" checked={status === s} onChange={() => setStatus(s)} />
              {BOOKING_STATUS_LABEL[s]}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <fieldset>
          <legend className="field-label">Official result</legend>
          <div className="grid grid-cols-2 gap-2">
            {(['pending', 'pass', 'fail', 'noshow'] as const).map((r) => (
              <label key={r} className={cn('flex cursor-pointer items-center gap-2 rounded-control border px-3 py-1.5 text-sm', result === r ? 'border-accent bg-accent-soft/40' : 'border-line')}>
                <input type="radio" name="bk-result" checked={result === r} onChange={() => setResult(r)} />
                {BOOKING_RESULT_LABEL[r]}
              </label>
            ))}
          </div>
        </fieldset>
        <div>
          <label htmlFor="bk-score" className="field-label">Official score (0–300, optional)</label>
          <input
            id="bk-score"
            type="number"
            min={0}
            max={300}
            className="field data"
            placeholder="210+ to pass"
            value={score}
            onChange={(e) => setScore(e.target.value)}
          />
        </div>
      </div>

      <div>
        <label htmlFor="bk-note" className="field-label">Note for candidate (kiosk number, voucher or instructions)</label>
        <input id="bk-note" className="field" maxLength={500} placeholder="Confirmed on Kiosk #2 — report at 9:40 AM." value={adminNote} onChange={(e) => setAdminNote(e.target.value)} />
      </div>

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save booking
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}
