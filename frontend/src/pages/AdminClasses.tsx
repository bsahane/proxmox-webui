import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, CalendarPlus, ExternalLink, Loader2, Pencil, Plus, Star, Trash2, Video } from 'lucide-react';
import { ConfirmDialog } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { Meter } from '@/components/ui/meter';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { MARK_LABEL, PACE_LABEL, attendanceTone, classDay, classSpan, fromLocalInput, toLocalInput } from '@/lib/academy';
import { pushToast } from '@/lib/ui-store';
import { formatDay, plural, useWhatsApp } from '@/lib/updates';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { AttendanceMark, BatchClasses, ClassAlerts, ClassSession, CohortSurvey, CourseLesson, LessonInput, SessionInput } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const thead = 'border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2';
const th = 'px-3 py-2.5 font-medium first:pl-5';
const td = 'px-3 py-3 first:pl-5';

type BatchView = 'timetable' | 'attendance' | 'syllabus' | 'lessons' | 'feedback';

/** Each batch's timetable, attendance register, syllabus progress, structured lessons & homework, and module feedback. */
export default function AdminClasses() {
  const cohorts = useQuery({ queryKey: ['cohorts'], queryFn: () => proxmoxApi.cohorts() });
  const [params, setParams] = useSearchParams();
  const cohort = params.get('batch') ?? '';
  const [view, setView] = useState<BatchView>('timetable');
  const [alertsOpen, setAlertsOpen] = useState(false);

  // Open the first batch by default, so the page is never empty when there is one.
  useEffect(() => {
    if (!cohort && cohorts.data?.length) setParams({ batch: cohorts.data[0].id }, { replace: true });
  }, [cohort, cohorts.data, setParams]);

  const batch = useBatch(cohort);
  const linkedCourseId = batch.data?.syllabus?.courseId ?? null;
  const activeView: BatchView = view === 'lessons' && !linkedCourseId ? 'syllabus' : view;

  if (cohorts.isLoadingError) return <Alert>{explain(cohorts.error)}</Alert>;
  if (!cohorts.data) return <Loading>Loading batches…</Loading>;
  if (cohorts.data.length === 0) return <p className="mt-6 max-w-prose text-ink-2">No batches yet. Create a cohort on the Students page first; each cohort is a batch with its own timetable.</p>;

  return (
    <div className="mt-6 space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="batch" className="field-label">
              Batch
            </label>
            <select id="batch" className="field w-56" value={cohort} onChange={(e) => setParams({ batch: e.target.value })}>
              {cohorts.data.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.id}
                  {c.comment ? ` · ${c.comment}` : ''}
                </option>
              ))}
            </select>
          </div>
          <SegmentedControl
            size="sm"
            ariaLabel="View"
            value={activeView}
            onChange={setView}
            options={[
              { value: 'timetable', label: 'Timetable' },
              { value: 'attendance', label: 'Attendance' },
              { value: 'syllabus', label: 'Syllabus' },
              ...(linkedCourseId ? [{ value: 'lessons' as const, label: 'Lessons & homework' }] : []),
              { value: 'feedback', label: 'Feedback' },
            ]}
          />
        </div>
        <Button size="sm" variant="secondary" onClick={() => setAlertsOpen(true)}>
          <BellRing aria-hidden /> WhatsApp alerts
        </Button>
      </div>
      {cohort && <Batch key={cohort} cohort={cohort} view={activeView} batch={batch} />}
      <Modal open={alertsOpen} onOpenChange={setAlertsOpen} title="Automatic WhatsApp class alerts">
        {alertsOpen && <ClassAlertsModal onDone={() => setAlertsOpen(false)} />}
      </Modal>
    </div>
  );
}

function useBatch(cohort: string) {
  return useQuery({ queryKey: ['classes', cohort], queryFn: () => proxmoxApi.batchClasses(cohort), enabled: Boolean(cohort) });
}

function Batch({ cohort, view, batch }: { cohort: string; view: BatchView; batch: ReturnType<typeof useBatch> }) {
  if (batch.isLoadingError) return <Alert>{explain(batch.error)}</Alert>;
  if (!batch.data) return <Loading>Loading the batch…</Loading>;
  if (view === 'timetable') return <Timetable cohort={cohort} data={batch.data} />;
  if (view === 'attendance') return <AttendanceTable data={batch.data} />;
  if (view === 'syllabus') return <SyllabusTracker cohort={cohort} data={batch.data} />;
  if (view === 'lessons' && batch.data.syllabus) {
    return <LessonsManager courseId={batch.data.syllabus.courseId} courseName={batch.data.syllabus.courseName} />;
  }
  return <FeedbackPanel cohort={cohort} data={batch.data} />;
}

function Timetable({ cohort, data }: { cohort: string; data: BatchClasses }) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ClassSession | null>(null);
  const [register, setRegister] = useState<ClassSession | null>(null);
  const [deleting, setDeleting] = useState<ClassSession | null>(null);
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['classes', cohort] });
  const del = useMutation({ mutationFn: (id: number) => proxmoxApi.deleteClass(id), onSuccess: () => pushToast({ title: 'Class deleted' }), onSettled: refresh });
  const toggle = useMutation({
    mutationFn: (s: ClassSession) => proxmoxApi.changeClass(s.id, { ...asInput(s), cancelled: !s.cancelled }),
    onSuccess: (_r, s) => pushToast({ title: s.cancelled ? 'Class back on' : 'Class cancelled', detail: s.cancelled ? undefined : 'Students see it as cancelled on their course page.' }),
    onSettled: refresh,
  });

  const now = Date.now();
  const upcoming = data.sessions.filter((s) => Date.parse(s.starts_at) + s.minutes * 60_000 > now);
  const past = data.sessions.filter((s) => Date.parse(s.starts_at) + s.minutes * 60_000 <= now).reverse();
  const unmarked = past.filter((s) => !s.cancelled && s.present + s.late + s.absent === 0).length;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-ink-2">
          {plural(data.roster.length, 'student')} in this batch. Students see their batch’s classes on their course page, with the link for online ones.
          {unmarked > 0 && <span className="text-warn-ink"> {plural(unmarked, 'past class', 'past classes')} still need the register taking.</span>}
        </p>
        <Button variant="primary" onClick={() => setAdding(true)}>
          <CalendarPlus aria-hidden /> Add classes
        </Button>
      </div>
      {(del.isError || toggle.isError) && <Alert>{explain(del.error ?? toggle.error)}</Alert>}
      <SessionList title="Coming up" empty="Nothing scheduled. Add the batch’s classes, once or repeating." sessions={upcoming} roster={data.roster.length} onRegister={setRegister} onEdit={setEditing} onToggle={(s) => toggle.mutate(s)} onDelete={setDeleting} />
      {past.length > 0 && <SessionList title="Earlier" sessions={past} roster={data.roster.length} onRegister={setRegister} onEdit={setEditing} onToggle={(s) => toggle.mutate(s)} onDelete={setDeleting} />}

      <Modal open={adding} onOpenChange={setAdding} title={`Add classes for ${cohort}`}>
        {adding && <SessionForm cohort={cohort} session={null} onDone={() => setAdding(false)} />}
      </Modal>
      <Modal open={editing !== null} onOpenChange={(o) => !o && setEditing(null)} title="Change class">
        {editing && <SessionForm cohort={cohort} session={editing} onDone={() => setEditing(null)} />}
      </Modal>
      <Modal open={register !== null} onOpenChange={(o) => !o && setRegister(null)} title={register ? `Register: ${register.topic}` : 'Register'}>
        {register && <Register session={register} roster={data.roster} onDone={() => setRegister(null)} />}
      </Modal>
      <ConfirmDialog
        tone="day"
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete “${deleting?.topic ?? ''}”?`}
        body={deleting && deleting.present + deleting.late + deleting.absent > 0 ? 'Its attendance register goes with it, and students’ attendance figures change. Cancel the class instead to keep the record.' : 'It disappears from the students’ timetable.'}
        confirmLabel="Delete class"
        onConfirm={() => {
          if (deleting) del.mutate(deleting.id);
          setDeleting(null);
        }}
      />
    </>
  );
}

const asInput = (s: ClassSession): SessionInput => ({
  cohort: s.cohort,
  topic: s.topic,
  startsAt: s.starts_at,
  minutes: s.minutes,
  mode: s.mode,
  link: s.link,
  recordingUrl: s.recording_url ?? '',
});

function SessionList({
  title, empty, sessions, roster, onRegister, onEdit, onToggle, onDelete,
}: {
  title: string;
  empty?: string;
  sessions: ClassSession[];
  roster: number;
  onRegister: (s: ClassSession) => void;
  onEdit: (s: ClassSession) => void;
  onToggle: (s: ClassSession) => void;
  onDelete: (s: ClassSession) => void;
}) {
  return (
    <section className={cn(panel, 'overflow-x-auto')} aria-label={title}>
      <h2 className="border-b border-line px-5 py-3 font-semibold">{title}</h2>
      {sessions.length === 0 ? (
        <p className="px-5 py-10 text-center text-ink-2">{empty}</p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className={thead}>
            <tr>
              <th scope="col" className={th}>When</th>
              <th scope="col" className={th}>Class</th>
              <th scope="col" className={th}>Attendance</th>
              <th scope="col" className={th}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {sessions.map((s) => {
              const marked = s.present + s.late + s.absent;
              const started = Date.parse(s.starts_at) <= Date.now();
              return (
                <tr key={s.id} className={cn(s.cancelled && 'text-ink-2')}>
                  <td className={cn(td, 'whitespace-nowrap')}>
                    <span className={cn('font-medium', s.cancelled && 'line-through')}>{classDay(s.starts_at)}</span>
                    <span className="block text-xs text-ink-2">{classSpan(s.starts_at, s.minutes)}</span>
                  </td>
                  <td className={cn(td, 'min-w-56')}>
                    <span className={cn(s.cancelled && 'line-through')}>{s.topic}</span>
                    <span className="block text-xs text-ink-2">
                      {s.cancelled ? 'Cancelled' : s.mode === 'online' ? 'Online' : 'Classroom'}
                      {s.mode === 'online' && s.link && !s.cancelled && (
                        <>
                          {' · '}
                          <a href={s.link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent-ink hover:underline">
                            meeting link <ExternalLink className="h-3 w-3" aria-hidden />
                          </a>
                        </>
                      )}
                      {s.recording_url && (
                        <>
                          {' · '}
                          <a href={s.recording_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent-ink hover:underline">
                            <Video className="h-3 w-3" aria-hidden /> recording <ExternalLink className="h-3 w-3" aria-hidden />
                          </a>
                        </>
                      )}
                    </span>
                  </td>
                  <td className={cn(td, 'whitespace-nowrap')}>
                    {s.cancelled ? '—' : marked === 0 ? (
                      <span className={started ? 'text-warn-ink' : 'text-ink-2'}>{started ? 'Not taken yet' : 'Not started'}</span>
                    ) : (
                      <>
                        {s.present + s.late} of {Math.max(roster, marked)} came
                        {s.late > 0 && <span className="block text-xs text-ink-2">{s.late} late</span>}
                      </>
                    )}
                  </td>
                  <td className={cn(td, 'whitespace-nowrap text-right')}>
                    {!s.cancelled && (
                      <Button size="sm" variant={started && marked === 0 ? 'primary' : 'secondary'} onClick={() => onRegister(s)}>
                        Register
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" className="ml-1" onClick={() => onEdit(s)}>
                      Edit
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => onToggle(s)}>
                      {s.cancelled ? 'Restore' : 'Cancel'}
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={`Delete ${s.topic} on ${classDay(s.starts_at)}`} onClick={() => onDelete(s)}>
                      <Trash2 aria-hidden />
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

function SessionForm({ cohort, session, onDone }: { cohort: string; session: ClassSession | null; onDone: () => void }) {
  const [f, setF] = useState({
    topic: session?.topic ?? '',
    start: session ? toLocalInput(session.starts_at) : '',
    minutes: session?.minutes ?? 120,
    mode: session?.mode ?? ('offline' as 'online' | 'offline'),
    link: session?.link ?? '',
    recordingUrl: session?.recording_url ?? '',
    repeat: 'none' as 'none' | 'weekly' | 'weekdays',
    count: 8,
  });
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: async () => {
      const s: SessionInput = {
        cohort,
        topic: f.topic,
        startsAt: fromLocalInput(f.start),
        minutes: f.minutes,
        mode: f.mode,
        link: f.mode === 'online' ? f.link : '',
        recordingUrl: f.recordingUrl.trim(),
      };
      if (session) {
        await proxmoxApi.changeClass(session.id, { ...s, cancelled: session.cancelled });
        return 1;
      }
      return proxmoxApi.addClasses({ ...s, repeat: f.repeat, count: f.count });
    },
    onSuccess: (n) => {
      pushToast({ title: session ? 'Class changed' : `${plural(n, 'class', 'classes')} added` });
      onDone();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['classes', cohort] }),
  });
  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate();
      }}
    >
      <div>
        <label htmlFor="cls-topic" className="field-label">
          Topic
        </label>
        <input id="cls-topic" className="field" autoFocus maxLength={160} placeholder="Managing storage with LVM" value={f.topic} onChange={(e) => setF({ ...f, topic: e.target.value })} required />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="cls-start" className="field-label">
            Starts (India time)
          </label>
          <input id="cls-start" type="datetime-local" className="field" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} required />
        </div>
        <div>
          <label htmlFor="cls-minutes" className="field-label">
            Length in minutes
          </label>
          <input id="cls-minutes" type="number" min={15} max={600} step={15} className="field" value={f.minutes || ''} onChange={(e) => setF({ ...f, minutes: Number(e.target.value) })} required />
        </div>
      </div>
      <fieldset>
        <legend className="field-label">Where</legend>
        <div className="flex gap-4 text-sm">
          {(['offline', 'online'] as const).map((m) => (
            <label key={m} className="inline-flex items-center gap-2">
              <input type="radio" name="mode" checked={f.mode === m} onChange={() => setF({ ...f, mode: m })} /> {m === 'online' ? 'Online' : 'Classroom'}
            </label>
          ))}
        </div>
      </fieldset>
      {f.mode === 'online' && (
        <div>
          <label htmlFor="cls-link" className="field-label">
            Meeting link
          </label>
          <input id="cls-link" type="url" className="field" placeholder="https://meet.google.com/…" maxLength={300} value={f.link} onChange={(e) => setF({ ...f, link: e.target.value })} />
        </div>
      )}
      <div>
        <label htmlFor="cls-rec" className="field-label">
          Recording link <span className="font-normal text-ink-2">(optional, https://)</span>
        </label>
        <input
          id="cls-rec"
          type="url"
          className="field"
          placeholder="https://drive.google.com/… or YouTube unlisted link"
          maxLength={400}
          value={f.recordingUrl}
          onChange={(e) => setF({ ...f, recordingUrl: e.target.value })}
        />
      </div>
      {!session && (
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="cls-repeat" className="field-label">
              Repeat
            </label>
            <select id="cls-repeat" className="field" value={f.repeat} onChange={(e) => setF({ ...f, repeat: e.target.value as typeof f.repeat })}>
              <option value="none">Just once</option>
              <option value="weekdays">Every weekday (Mon–Fri)</option>
              <option value="weekly">Every week, same day</option>
            </select>
          </div>
          {f.repeat !== 'none' && (
            <div>
              <label htmlFor="cls-count" className="field-label">
                How many classes
              </label>
              <input id="cls-count" type="number" min={1} max={120} className="field" value={f.count || ''} onChange={(e) => setF({ ...f, count: Number(e.target.value) })} required />
            </div>
          )}
        </div>
      )}
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending || !f.topic.trim() || !f.start}>
          {save.isPending && <Loader2 className="animate-spin" />}
          {session ? 'Save class' : f.repeat === 'none' ? 'Add class' : `Add ${f.count || 0} classes`}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}

function Register({ session, roster, onDone }: { session: ClassSession; roster: BatchClasses['roster']; onDone: () => void }) {
  const marks = useQuery({ queryKey: ['marks', session.id], queryFn: () => proxmoxApi.classMarks(session.id) });
  const [set, setSet] = useState<Record<string, AttendanceMark | 'none'> | null>(null);
  const qc = useQueryClient();

  // Start from what was saved; students marked before they left the batch stay on the list.
  useEffect(() => {
    if (marks.data && set === null) setSet(Object.fromEntries([...roster.map((r) => [r.userid, 'none']), ...marks.data.map((m) => [m.userid, m.status])]));
  }, [marks.data, roster, set]);

  const save = useMutation({
    mutationFn: () => proxmoxApi.saveMarks(session.id, Object.entries(set ?? {}).map(([userid, status]) => ({ userid, status }))),
    onSuccess: (res) => {
      pushToast({
        title: 'Register saved',
        detail: res.alerted > 0 ? `Queued ${plural(res.alerted, 'WhatsApp absence check-in')} via the outbox.` : undefined,
      });
      onDone();
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['classes', session.cohort] });
      qc.invalidateQueries({ queryKey: ['marks', session.id] });
    },
  });

  if (marks.isError) return <Alert>{explain(marks.error)}</Alert>;
  if (!set) return <Loading>Loading the register…</Loading>;
  const names = new Map(roster.map((r) => [r.userid, r.name]));
  const people = Object.keys(set).sort((a, b) => (names.get(a) ?? a).localeCompare(names.get(b) ?? b));
  if (people.length === 0) return <p className="text-ink-2">Nobody is in this batch yet. Add students to the cohort on the Students page.</p>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-ink-2">
          {classDay(session.starts_at)}, {classSpan(session.starts_at, session.minutes)}
        </p>
        <Button size="sm" onClick={() => setSet(Object.fromEntries(people.map((u) => [u, set[u] === 'none' ? 'present' : set[u]])))}>
          Everyone else present
        </Button>
      </div>
      <ul className="divide-y divide-line rounded-md border border-line">
        {people.map((u) => (
          <li key={u} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span className="min-w-0">
              <span className="font-medium">{names.get(u) ?? u.replace(/@pve$/, '')}</span>
              <span className="data ml-2 text-xs text-ink-2">{u.replace(/@pve$/, '')}</span>
              {!names.has(u) && <span className="ml-2 text-xs text-ink-2">(no longer in this batch)</span>}
            </span>
            <SegmentedControl
              size="sm"
              ariaLabel={`Attendance for ${names.get(u) ?? u}`}
              value={set[u]}
              onChange={(v) => setSet({ ...set, [u]: v })}
              options={[
                { value: 'present', label: MARK_LABEL.present },
                { value: 'late', label: MARK_LABEL.late },
                { value: 'absent', label: MARK_LABEL.absent },
                { value: 'none', label: '–', ariaLabel: 'Not marked' },
              ]}
            />
          </li>
        ))}
      </ul>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button variant="primary" disabled={save.isPending} onClick={() => save.mutate()}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save register
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </div>
  );
}

function AttendanceTable({ data }: { data: BatchClasses }) {
  const held = data.sessions.filter((s) => !s.cancelled && s.present + s.late + s.absent > 0).length;
  const rows = data.roster
    .map((r) => ({ ...r, a: data.attendance[r.userid] ?? { held: 0, attended: 0, late: 0, absent: 0, percent: null } }))
    .sort((x, y) => (x.a.percent ?? 101) - (y.a.percent ?? 101));
  if (rows.length === 0) return <p className="text-ink-2">Nobody is in this batch yet.</p>;
  return (
    <>
      <p className="max-w-prose text-ink-2">
        From {plural(held, 'class', 'classes')} with a register. Late counts as attended. Lowest attendance first, so the students to call are at the top.
      </p>
      <section className={cn(panel, 'overflow-x-auto')} aria-label="Attendance by student">
        <table className="w-full text-left text-sm">
          <thead className={thead}>
            <tr>
              <th scope="col" className={th}>Student</th>
              <th scope="col" className={cn(th, 'w-64')}>Attendance</th>
              <th scope="col" className={cn(th, 'text-right')}>Came</th>
              <th scope="col" className={cn(th, 'text-right')}>Late</th>
              <th scope="col" className={cn(th, 'text-right')}>Absent</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.userid}>
                <td className={td}>
                  <span className="font-medium">{r.name}</span>
                  <span className="data block text-xs text-ink-2">{r.userid.replace(/@pve$/, '')}</span>
                </td>
                <td className={td}>
                  {r.a.percent === null ? (
                    <span className="text-ink-2">No register yet</span>
                  ) : (
                    <span className="flex items-center gap-3">
                      <span className={cn('data w-10 text-right font-medium', attendanceTone(r.a.percent) === 'danger' ? 'text-danger' : attendanceTone(r.a.percent) === 'warn' && 'text-warn-ink')}>{r.a.percent}%</span>
                      <Meter value={r.a.percent / 100} tone={attendanceTone(r.a.percent)} className="flex-1" />
                    </span>
                  )}
                </td>
                <td className={cn(td, 'text-right tabular-nums')}>{r.a.attended}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{r.a.late}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{r.a.absent}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}

function SyllabusTracker({ cohort, data }: { cohort: string; data: BatchClasses }) {
  const qc = useQueryClient();
  const courses = data.courses ?? [];
  const syl = data.syllabus ?? null;
  const refresh = () => qc.invalidateQueries({ queryKey: ['classes', cohort] });

  const linkCourse = useMutation({
    mutationFn: (courseId: number | null) => proxmoxApi.setBatchCourse(cohort, courseId),
    onSuccess: () => pushToast({ title: 'Batch course updated', tone: 'ok' }),
    onSettled: refresh,
  });

  const toggleItem = useMutation({
    mutationFn: ({ itemKey, covered }: { itemKey: string; covered: boolean }) =>
      proxmoxApi.toggleSyllabusItem(cohort, itemKey, covered),
    onSettled: refresh,
  });

  const groups: { module: string; items: NonNullable<BatchClasses['syllabus']>['items'] }[] = [];
  for (const item of syl?.items ?? []) {
    const last = groups[groups.length - 1];
    if (last && last.module === item.module) last.items.push(item);
    else groups.push({ module: item.module, items: [item] });
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-prose">
          <p className="text-ink-2">
            Link this batch to one of your courses to turn its Markdown syllabus into a live checklist. Students in <span className="data">{cohort}</span> see covered topics on their Course page.
          </p>
        </div>
        <div>
          <label htmlFor="syl-course" className="field-label">
            Course syllabus
          </label>
          <select
            id="syl-course"
            className="field w-64"
            value={syl?.courseId ?? ''}
            disabled={linkCourse.isPending}
            onChange={(e) => linkCourse.mutate(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">No course linked</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {(linkCourse.isError || toggleItem.isError) && <Alert>{explain(linkCourse.error ?? toggleItem.error)}</Alert>}

      {!syl ? (
        <p className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>
          Pick a course above to track its syllabus for this batch. Add courses and their Markdown syllabus under{' '}
          <Link to="/admin/courses" className="text-accent-ink underline underline-offset-2">
            Owner › Courses
          </Link>
          .
        </p>
      ) : syl.totalCount === 0 ? (
        <p className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>
          “{syl.courseName}” doesn’t have bullet items in its syllabus yet. Add bullet lines (`- Topic`) under Owner › Courses.
        </p>
      ) : (
        <>
          <section className={cn(panel, 'p-4 sm:px-5')} aria-label="Syllabus completion">
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span className="font-medium">{syl.courseName}</span>
              <span className="data text-ink-2">
                {syl.coveredCount} of {syl.totalCount} covered ({syl.percent ?? 0}%)
              </span>
            </div>
            <Meter value={(syl.percent ?? 0) / 100} tone="ok" className="mt-2" />
          </section>

          <div className="space-y-4">
            {groups.map((g, gi) => (
              <section key={`${g.module}-${gi}`} className={cn(panel, 'overflow-hidden')} aria-label={g.module || 'Topics'}>
                {g.module && <h2 className="border-b border-line bg-surface-2 px-5 py-2.5 text-sm font-semibold">{g.module}</h2>}
                <ul className="divide-y divide-line">
                  {g.items.map((item) => (
                    <li key={item.key}>
                      <label className="flex cursor-pointer items-center justify-between gap-3 px-5 py-3 text-sm transition-colors hover:bg-surface-2/60">
                        <span className="flex min-w-0 items-center gap-3">
                          <input
                            type="checkbox"
                            className="h-4 w-4 shrink-0"
                            checked={item.covered}
                            onChange={(e) => toggleItem.mutate({ itemKey: item.key, covered: e.target.checked })}
                          />
                          <span className={cn(item.covered && 'text-ink-2 line-through')}>{item.title}</span>
                        </span>
                        {item.covered_at && <span className="shrink-0 text-xs text-ink-2">{formatDay(item.covered_at)}</span>}
                      </label>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function LessonsManager({ courseId, courseName }: { courseId: number; courseName: string }) {
  const qc = useQueryClient();
  const lessons = useQuery({ queryKey: ['course-lessons', courseId], queryFn: () => proxmoxApi.courseLessons(courseId) });
  const adminNotes = useQuery({ queryKey: ['admin-notes'], queryFn: () => proxmoxApi.adminNotes() });
  const [editing, setEditing] = useState<CourseLesson | 'new' | null>(null);
  const [deleting, setDeleting] = useState<CourseLesson | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ['course-lessons', courseId] });

  const del = useMutation({
    mutationFn: (id: number) => proxmoxApi.deleteCourseLesson(id),
    onSuccess: () => pushToast({ title: 'Lesson deleted' }),
    onSettled: refresh,
  });

  if (lessons.isLoadingError) return <Alert>{explain(lessons.error)}</Alert>;
  if (!lessons.data) return <Loading>Loading lessons…</Loading>;

  const all = lessons.data;
  const groups: { module: string; items: CourseLesson[] }[] = [];
  for (const item of all) {
    const mod = item.module_title || 'Course lessons';
    const last = groups[groups.length - 1];
    if (last && last.module === mod) last.items.push(item);
    else groups.push({ module: mod, items: [item] });
  }
  const nextSort = all.length > 0 ? Math.max(...all.map((l) => l.sort_order)) + 10 : 10;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-ink-2">
          Structured modules, study notes, and homework for <strong className="font-medium text-ink">{courseName}</strong>. Lessons tagged with an exam objective auto-complete when a student passes that objective in an auto-graded exam.
        </p>
        <Button variant="primary" onClick={() => setEditing('new')}>
          <Plus aria-hidden /> Add lesson
        </Button>
      </div>

      {del.isError && <Alert>{explain(del.error)}</Alert>}

      {all.length === 0 ? (
        <p className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>
          No structured lessons on “{courseName}” yet. Add your first module lesson and homework task above.
        </p>
      ) : (
        <div className="space-y-4">
          {groups.map((g, gi) => (
            <section key={`${g.module}-${gi}`} className={cn(panel, 'overflow-hidden')} aria-label={g.module}>
              <h2 className="border-b border-line bg-surface-2 px-5 py-2.5 text-sm font-semibold">{g.module}</h2>
              <ul className="divide-y divide-line text-sm">
                {g.items.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium [overflow-wrap:anywhere]">{item.title}</span>
                        {item.objective_tag && (
                          <span className="data rounded-control border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink-2">
                            {item.objective_tag}
                          </span>
                        )}
                        {item.note_title && (
                          <span className="rounded-control border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink-2">
                            Note: {item.note_title}
                          </span>
                        )}
                        {item.due_days_offset !== null && (
                          <span className="data text-xs text-ink-2">Due day +{item.due_days_offset}</span>
                        )}
                      </div>
                      {item.homework && (
                        <p className="mt-1 whitespace-pre-line text-xs text-ink-2">{item.homework}</p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(item)}>
                        <Pencil aria-hidden /> Edit
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Delete ${item.title}`}
                        onClick={() => setDeleting(item)}
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      <Modal
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing === 'new' ? `Add lesson to ${courseName}` : 'Edit lesson'}
      >
        {editing !== null && (
          <LessonForm
            courseId={courseId}
            lesson={editing === 'new' ? null : editing}
            defaultSortOrder={nextSort}
            notes={adminNotes.data ?? []}
            onDone={() => {
              setEditing(null);
              refresh();
            }}
          />
        )}
      </Modal>

      <ConfirmDialog
        tone="day"
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete lesson “${deleting?.title ?? ''}”?`}
        body="This removes the lesson and any completion checkmarks students recorded for it."
        confirmLabel="Delete lesson"
        onConfirm={() => {
          if (deleting) del.mutate(deleting.id);
          setDeleting(null);
        }}
      />
    </div>
  );
}

function LessonForm({
  courseId,
  lesson,
  defaultSortOrder,
  notes,
  onDone,
}: {
  courseId: number;
  lesson: CourseLesson | null;
  defaultSortOrder: number;
  notes: { id: number; title: string; kind: string }[];
  onDone: () => void;
}) {
  const [f, setF] = useState({
    moduleTitle: lesson?.module_title ?? '',
    title: lesson?.title ?? '',
    sortOrder: lesson?.sort_order ?? defaultSortOrder,
    noteId: lesson?.note_id ?? (null as number | null),
    homework: lesson?.homework ?? '',
    dueDaysOffset: lesson?.due_days_offset !== null && lesson?.due_days_offset !== undefined ? String(lesson.due_days_offset) : '',
    objectiveTag: lesson?.objective_tag ?? '',
  });

  const save = useMutation({
    mutationFn: () => {
      const input: LessonInput = {
        moduleTitle: f.moduleTitle.trim(),
        title: f.title.trim(),
        sortOrder: Number.isInteger(Number(f.sortOrder)) ? Number(f.sortOrder) : 0,
        noteId: f.noteId,
        homework: f.homework.trim(),
        dueDaysOffset: f.dueDaysOffset.trim() === '' ? null : Number(f.dueDaysOffset),
        objectiveTag: f.objectiveTag.trim().toLowerCase(),
      };
      return lesson
        ? proxmoxApi.updateCourseLesson(lesson.id, input)
        : proxmoxApi.createCourseLesson(courseId, input);
    },
    onSuccess: () => {
      pushToast({ title: lesson ? 'Lesson updated' : 'Lesson added', tone: 'ok' });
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
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="lsn-mod" className="field-label">
            Module title <span className="font-normal text-ink-2">(optional)</span>
          </label>
          <input
            id="lsn-mod"
            className="field"
            maxLength={120}
            placeholder="Module 2: Storage & LVM"
            value={f.moduleTitle}
            onChange={(e) => setF({ ...f, moduleTitle: e.target.value })}
          />
        </div>
        <div>
          <label htmlFor="lsn-sort" className="field-label">
            Order
          </label>
          <input
            id="lsn-sort"
            type="number"
            min={-10000}
            max={10000}
            className="field data"
            value={f.sortOrder}
            onChange={(e) => setF({ ...f, sortOrder: Number(e.target.value) })}
          />
        </div>
      </div>

      <div>
        <label htmlFor="lsn-title" className="field-label">
          Lesson title
        </label>
        <input
          id="lsn-title"
          className="field"
          autoFocus
          maxLength={200}
          placeholder="Create and resize LVM logical volumes with XFS & ext4"
          value={f.title}
          onChange={(e) => setF({ ...f, title: e.target.value })}
          required
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="sm:col-span-1">
          <label htmlFor="lsn-note" className="field-label">
            Linked note / paper
          </label>
          <select
            id="lsn-note"
            className="field"
            value={f.noteId ?? ''}
            onChange={(e) => setF({ ...f, noteId: e.target.value ? Number(e.target.value) : null })}
          >
            <option value="">None</option>
            {notes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.title}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="lsn-obj" className="field-label">
            Objective tag
          </label>
          <input
            id="lsn-obj"
            className="field data"
            maxLength={40}
            pattern="[a-z0-9][a-z0-9_\-]{0,39}"
            placeholder="lvm"
            value={f.objectiveTag}
            onChange={(e) => setF({ ...f, objectiveTag: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '') })}
          />
        </div>
        <div>
          <label htmlFor="lsn-due" className="field-label">
            Due offset (days)
          </label>
          <input
            id="lsn-due"
            type="number"
            min={0}
            max={365}
            className="field data"
            placeholder="e.g. 7"
            value={f.dueDaysOffset}
            onChange={(e) => setF({ ...f, dueDaysOffset: e.target.value })}
          />
        </div>
      </div>

      <div>
        <label htmlFor="lsn-hw" className="field-label">
          Homework / lab exercise <span className="font-normal text-ink-2">(optional)</span>
        </label>
        <textarea
          id="lsn-hw"
          className="field min-h-24"
          maxLength={2000}
          placeholder="On servera, create vg_data and a 400 MiB lv_app mounted persistently at /srv/app."
          value={f.homework}
          onChange={(e) => setF({ ...f, homework: e.target.value })}
        />
      </div>

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending || !f.title.trim()}>
          {save.isPending && <Loader2 className="animate-spin" />}
          {lesson ? 'Save lesson' : 'Add lesson'}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}

function FeedbackPanel({ cohort, data }: { cohort: string; data: BatchClasses }) {
  const qc = useQueryClient();
  const surveys = data.surveys ?? [];
  const [title, setTitle] = useState('');
  const [deleting, setDeleting] = useState<CohortSurvey | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['classes', cohort] });

  const create = useMutation({
    mutationFn: () => proxmoxApi.createSurvey({ cohort, title }),
    onSuccess: () => {
      setTitle('');
      pushToast({ title: 'Feedback check-in opened', detail: 'Students in this batch see it on their Course page.', tone: 'ok' });
      refresh();
    },
  });

  const toggle = useMutation({
    mutationFn: ({ id, active }: { id: number; active: boolean }) => proxmoxApi.toggleSurvey(id, active),
    onSettled: refresh,
  });

  const del = useMutation({
    mutationFn: (id: number) => proxmoxApi.deleteSurvey(id),
    onSuccess: () => pushToast({ title: 'Survey deleted' }),
    onSettled: refresh,
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (title.trim()) create.mutate();
  };

  return (
    <div className="space-y-5">
      <form onSubmit={submit} className={cn(panel, 'flex flex-wrap items-end gap-3 p-4 sm:px-5')} aria-label="Launch a feedback survey">
        <div className="min-w-64 flex-1">
          <label htmlFor="survey-title" className="field-label">
            Open a module check-in for {cohort}
          </label>
          <input
            id="survey-title"
            className="field"
            maxLength={140}
            placeholder="Module 2: Storage, LVM & Stratis check-in"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
        </div>
        <Button type="submit" variant="primary" disabled={create.isPending || title.trim().length < 3}>
          {create.isPending ? <Loader2 className="animate-spin" /> : <Plus aria-hidden />}
          Launch check-in
        </Button>
      </form>

      {(create.isError || toggle.isError || del.isError) && (
        <Alert>{explain(create.error ?? toggle.error ?? del.error)}</Alert>
      )}

      {surveys.length === 0 ? (
        <p className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>
          No module surveys yet. Launch a quick check-in after each module to spot pacing issues early.
        </p>
      ) : (
        <div className="space-y-4">
          {surveys.map((s) => (
            <section key={s.id} className={cn(panel, 'overflow-hidden')} aria-label={s.title}>
              <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
                <div>
                  <h2 className="font-semibold">{s.title}</h2>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-ink-2">
                    <span>{s.active ? 'Open for responses' : 'Closed'}</span>
                    <span>{plural(s.responseCount, 'response')}</span>
                    {s.avgRating !== null && (
                      <span className="data inline-flex items-center gap-1 font-medium text-ink">
                        <Star className="h-3.5 w-3.5 text-warn-ink" aria-hidden /> {s.avgRating} / 5
                      </span>
                    )}
                    {s.responseCount > 0 && (
                      <span>
                        Pace: {s.pace.slow} {PACE_LABEL.slow.toLowerCase()} · {s.pace.right} {PACE_LABEL.right.toLowerCase()} · {s.pace.fast} {PACE_LABEL.fast.toLowerCase()}
                      </span>
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <Button size="sm" variant="secondary" onClick={() => toggle.mutate({ id: s.id, active: !s.active })}>
                    {s.active ? 'Close' : 'Reopen'}
                  </Button>
                  <Button size="icon" variant="ghost" aria-label={`Delete ${s.title}`} onClick={() => setDeleting(s)}>
                    <Trash2 aria-hidden />
                  </Button>
                </div>
              </header>
              {s.responses.length > 0 && (
                <ul className="divide-y divide-line text-sm">
                  {s.responses.map((r) => (
                    <li key={r.userid} className="px-5 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-2">
                        <span className="data font-medium text-ink">
                          {r.userid.replace(/@pve$/, '')} · {r.rating}/5 · {PACE_LABEL[r.pace]}
                        </span>
                        <span>{formatDay(r.created_at)}</span>
                      </div>
                      {r.liked && <p className="mt-1 text-sm">Helped: {r.liked}</p>}
                      {r.improve && <p className="mt-0.5 text-sm text-ink-2">Unclear / improve: {r.improve}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      )}

      <ConfirmDialog
        tone="day"
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete “${deleting?.title ?? ''}”?`}
        body="All student ratings and comments on this check-in will be permanently removed. Close it instead to keep the feedback."
        confirmLabel="Delete survey"
        onConfirm={() => {
          if (deleting) del.mutate(deleting.id);
          setDeleting(null);
        }}
      />
    </div>
  );
}

function ClassAlertsModal({ onDone }: { onDone: () => void }) {
  const current = useQuery({ queryKey: ['class-alerts'], queryFn: () => proxmoxApi.classAlerts() });
  const wa = useWhatsApp();
  const [f, setF] = useState<ClassAlerts | null>(null);
  const qc = useQueryClient();

  useEffect(() => {
    if (current.data && f === null) setF(current.data);
  }, [current.data, f]);

  const save = useMutation({
    mutationFn: () => proxmoxApi.saveClassAlerts(f!),
    onSuccess: (saved) => {
      qc.setQueryData(['class-alerts'], saved);
      pushToast({ title: saved.enabled ? 'WhatsApp class alerts enabled' : 'WhatsApp class alerts turned off', tone: 'ok' });
      onDone();
    },
  });

  if (current.isError) return <Alert>{explain(current.error)}</Alert>;
  if (!f) return <Loading>Loading alert settings…</Loading>;

  const numbers = (wa.data?.numbers ?? []).filter((n) => n.on);

  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate();
      }}
    >
      <p className="text-sm text-ink-2">
        Reuses your linked WhatsApp outbox to remind students before a scheduled class (with the online meeting link) and send one supportive check-in when someone is marked absent. Students who opted out are never messaged.
      </p>

      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />
        Send automatic WhatsApp class alerts
      </label>

      {f.enabled && (
        <>
          <div>
            <label htmlFor="ca-number" className="field-label">
              Send from WhatsApp number
            </label>
            <select
              id="ca-number"
              className="field"
              value={f.numberId}
              onChange={(e) => setF({ ...f, numberId: e.target.value })}
              required
            >
              <option value="">Pick a linked number</option>
              {numbers.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name} ({n.status})
                </option>
              ))}
            </select>
            {numbers.length === 0 && (
              <p className="mt-1 text-xs text-warn-ink">
                No active WhatsApp numbers linked yet. Link one under{' '}
                <Link to="/admin/whatsapp" className="underline">
                  Messages › WhatsApp
                </Link>
                .
              </p>
            )}
          </div>

          <div>
            <label htmlFor="ca-mins" className="field-label">
              Class reminder lead time (minutes before start, 0 = off)
            </label>
            <input
              id="ca-mins"
              type="number"
              min={0}
              max={1440}
              step={15}
              className="field max-w-40"
              value={f.remindMinutesBefore}
              onChange={(e) => setF({ ...f, remindMinutesBefore: Number(e.target.value) })}
              required
            />
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={f.absenceAlert} onChange={(e) => setF({ ...f, absenceAlert: e.target.checked })} />
            Send a check-in when an instructor marks a student absent on the register
          </label>
        </>
      )}

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending || (f.enabled && !f.numberId)}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save alerts
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}
