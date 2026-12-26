import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { MarkdownEditor, UploadButton } from '@/components/markdown-editor';
import { NoteIcon } from '@/components/notes';
import { NOTE_KIND, readMarkdownFile } from '@/lib/notes';
import { ConfirmDialog } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { pushToast } from '@/lib/ui-store';
import { cn } from '@/lib/utils';
import { Alert, Loading } from '@/components/ui/feedback';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { AdminNote, Blueprint, Lab, NoteInput } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const shortName = (l: Lab) => l.username.replace(/@pve$/, '');
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

type Draft = NoteInput & { id: number | null };

export default function AdminNotes() {
  const notes = useQuery({ queryKey: ['admin-notes'], queryFn: () => proxmoxApi.adminNotes() });
  const courses = useQuery({ queryKey: ['blueprints'], queryFn: () => proxmoxApi.blueprints() });
  const labs = useQuery({ queryKey: ['labs'], queryFn: () => proxmoxApi.labs() });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const edit = useMutation({
    mutationFn: async (n: AdminNote): Promise<Draft> => {
      const detail = await proxmoxApi.adminNoteDetail(n.id);
      return {
        id: n.id,
        blueprintId: n.blueprint_id,
        kind: n.kind,
        title: n.title,
        everyone: n.everyone,
        labIds: n.lab_ids,
        body: detail.body,
        checks: detail.checks,
        isDrill: detail.is_drill,
        drillMinutes: detail.drill_minutes,
        objectiveTag: detail.objective_tag,
      };
    },
    onSuccess: setDraft,
  });

  const error = notes.error ?? courses.error ?? labs.error;
  if (error)
    return (
      <div className="mt-6">
        <Alert>{explain(error)}</Alert>
      </div>
    );
  if (!notes.data || !courses.data || !labs.data) return <Loading>Loading notes…</Loading>;

  if (draft) return <NoteEditor initial={draft} courses={courses.data} labs={labs.data} onClose={() => setDraft(null)} />;

  if (!courses.data.length)
    return (
      <p className={cn(panel, 'mt-6 px-5 py-10 text-center text-ink-2')}>
        Notes belong to a course.{' '}
        <Link to="/admin/blueprints" className="text-accent-ink underline underline-offset-2">
          Create a blueprint
        </Link>{' '}
        first.
      </p>
    );

  // Nothing is shared until the admin says so.
  const blank: Draft = {
    id: null,
    blueprintId: courses.data.length === 1 ? courses.data[0].id : 0,
    kind: 'notes',
    title: '',
    body: '',
    everyone: false,
    labIds: [],
    checks: '',
    isDrill: false,
    drillMinutes: 15,
    objectiveTag: '',
  };
  const upload = async (f: File) => {
    try {
      const read = await readMarkdownFile(f);
      setFileError(null);
      setDraft({ ...blank, ...read });
    } catch (e) {
      setFileError((e as Error).message);
    }
  };

  return (
    <div className="mt-6 space-y-4">
      <p className="max-w-prose text-ink-2">
        Notes and question papers in Markdown. You choose which students on a course can read each one, on their Lab page and beside the console.
      </p>
      <div className="flex flex-wrap gap-2">
        <UploadButton label="Upload Markdown" variant="primary" onFile={upload} />
        <Button onClick={() => setDraft(blank)}>
          <Plus aria-hidden /> Write one here
        </Button>
      </div>
      {(fileError || edit.isError) && <Alert>{fileError ?? explain(edit.error)}</Alert>}

      {notes.data.length === 0 ? (
        <p className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>No documents yet. Upload a Markdown file, then pick who can see it.</p>
      ) : (
        courses.data
          .map((c) => ({ c, docs: notes.data.filter((n) => n.blueprint_id === c.id) }))
          .filter(({ docs }) => docs.length)
          .map(({ c, docs }) => (
            <section key={c.id} className={cn(panel, 'overflow-hidden')} aria-labelledby={`course-${c.id}`}>
              <h2 id={`course-${c.id}`} className="border-b border-line bg-surface-2 px-4 py-2.5 text-sm font-semibold sm:px-5">
                {c.name}
              </h2>
              <ul className="divide-y divide-line">
                {docs.map((n) => (
                  <NoteRow
                    key={n.id}
                    n={n}
                    labs={labs.data.filter((l) => l.blueprint_id === c.id)}
                    opening={edit.isPending && edit.variables?.id === n.id}
                    onEdit={() => edit.mutate(n)}
                  />
                ))}
              </ul>
            </section>
          ))
      )}
    </div>
  );
}

function access(n: Pick<AdminNote, 'everyone' | 'lab_ids'>, labs: Lab[]) {
  if (n.everyone) return { label: 'Whole course', who: plural(labs.length, 'student') };
  const names = labs.filter((l) => n.lab_ids.includes(l.id)).map(shortName);
  if (!names.length) return { label: 'Hidden', who: 'nobody can see it yet' };
  return { label: `${names.length} of ${plural(labs.length, 'student')}`, who: names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '') };
}

function NoteRow({ n, labs, opening, onEdit }: { n: AdminNote; labs: Lab[]; opening: boolean; onEdit: () => void }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const remove = useMutation({
    mutationFn: () => proxmoxApi.deleteNote(n.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-notes'] });
      qc.invalidateQueries({ queryKey: ['notes'] });
    },
  });
  const a = access(n, labs);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_15rem_auto] sm:px-5">
      <div className="flex min-w-0 items-start gap-2.5">
        <NoteIcon kind={n.kind} className="mt-0.5 text-ink-2" />
        <div className="min-w-0">
          <p className="font-medium [overflow-wrap:anywhere]">{n.title}</p>
          <p className="text-xs text-ink-2">
            {NOTE_KIND[n.kind]}
            {n.is_drill && ` · Mini-drill (${n.drill_minutes ?? 15}m)`}
            {n.objective_tag && ` · [${n.objective_tag}]`}
            {n.gradable && ' · Auto-graded'}, updated {new Date(n.updated_at).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })} by {n.updated_by}
          </p>
        </div>
      </div>
      <div className="col-start-1 row-start-2 min-w-0 pl-[1.625rem] sm:col-start-2 sm:row-start-1 sm:pl-0">
        <p className={cn('font-medium', a.label === 'Hidden' && 'text-warn-ink')}>{a.label}</p>
        <p className="truncate text-xs text-ink-2">{a.who}</p>
      </div>
      <div className="col-start-2 row-start-1 flex gap-1 sm:col-start-3">
        <Button size="sm" disabled={opening} onClick={onEdit} aria-label={`Edit ${n.title} and who can see it`}>
          {opening ? <Loader2 className="animate-spin" /> : <Pencil aria-hidden />}
          Edit
        </Button>
        <Button size="icon" variant="ghost" disabled={remove.isPending} onClick={() => setConfirm(true)} aria-label={`Delete ${n.title}`} title="Delete">
          <Trash2 aria-hidden />
        </Button>
      </div>
      {remove.isError && (
        <p role="alert" className="col-span-full text-danger">
          {explain(remove.error)}
        </p>
      )}
      <ConfirmDialog
        tone="day"
        open={confirm}
        onOpenChange={setConfirm}
        title={`Delete “${n.title}”?`}
        body="The document is erased for every student, and this can’t be undone. To hide it but keep it, choose Edit and untick the students."
        confirmLabel="Delete"
        onConfirm={() => remove.mutate()}
      />
    </li>
  );
}

function NoteEditor({ initial, courses, labs, onClose }: { initial: Draft; courses: Blueprint[]; labs: Lab[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState(initial);
  const [find, setFind] = useState('');
  const [leaving, setLeaving] = useState(false);
  const set = (patch: Partial<Draft>) => setD((cur) => ({ ...cur, ...patch }));
  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.saveNote(d.id, {
        blueprintId: d.blueprintId,
        kind: d.kind,
        title: d.title.trim(),
        body: d.body,
        everyone: d.everyone,
        labIds: d.labIds,
        checks: d.kind === 'paper' ? (d.checks ?? '') : null,
        objectiveTag: (d.objectiveTag ?? '').trim().toLowerCase(),
        isDrill: d.kind === 'paper' ? Boolean(d.isDrill) : false,
        drillMinutes: d.kind === 'paper' && d.isDrill ? (d.drillMinutes ?? 15) : 15,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-notes'] });
      qc.invalidateQueries({ queryKey: ['notes'] });
      pushToast({ title: 'Document saved', detail: d.title.trim(), tone: 'ok' });
      onClose();
    },
  });

  const students = labs.filter((l) => l.blueprint_id === d.blueprintId);
  const ticked = students.filter((l) => d.labIds.includes(l.id)).length;
  const q = find.trim().toLowerCase();
  const shown = students.filter((l) => !q || l.username.includes(q) || (l.cohort ?? '').includes(q));
  const dirty = d.id === null ? Boolean(d.body.trim()) : JSON.stringify(d) !== JSON.stringify(initial);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="mt-6 space-y-6">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <section className={cn(panel, 'p-4 sm:p-5')} aria-label="Document">
          <label htmlFor="note-title" className="field-label">
            Title
          </label>
          <input id="note-title" className="field" maxLength={120} required value={d.title} onChange={(e) => set({ title: e.target.value })} />
          <MarkdownEditor body={d.body} title={d.title} onChange={set} />
          {d.kind === 'paper' && (
            <div className="mt-5 border-t border-line pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="note-checks" className="field-label mb-0">
                  Auto-grading checks (optional, admin-only — never shown to students)
                </label>
                <UploadButton
                  label="Load .checks file"
                  onFile={async (file) => {
                    const text = await file.text();
                    set({ checks: text });
                  }}
                />
              </div>
              <p className="mt-1 text-xs text-ink-2">
                Each check starts with <span className="data">## &lt;task&gt; &lt;machine&gt; &lt;points&gt; [objective] &lt;label&gt;</span> followed by root bash commands run after reboot. Optional top directives like <span className="data"># @param PORT 8081|8082</span> randomize <span className="data">{'{{PORT}}'}</span> per attempt.
              </p>
              <textarea
                id="note-checks"
                className="field data mt-2 min-h-40 text-xs"
                spellCheck={false}
                placeholder={'## 1 node1 10 node1: repositories are configured\ndnf -q repoquery httpd | grep -q ^httpd'}
                value={d.checks ?? ''}
                onChange={(e) => set({ checks: e.target.value })}
              />
            </div>
          )}
        </section>

        <section className={cn(panel, 'space-y-5 p-4 sm:p-5')} aria-label="Course and access">
          <div>
            <label htmlFor="note-course" className="field-label">
              Course
            </label>
            <select id="note-course" className="field" required value={d.blueprintId || ''} onChange={(e) => set({ blueprintId: Number(e.target.value), labIds: [] })}>
              <option value="" disabled>
                Pick a course
              </option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <p id="note-kind" className="field-label">
              Type
            </p>
            <SegmentedControl
              fullWidth
              ariaLabelledBy="note-kind"
              value={d.kind}
              onChange={(kind) => set({ kind })}
              options={[
                { value: 'notes', label: NOTE_KIND.notes },
                { value: 'paper', label: NOTE_KIND.paper },
              ]}
            />
          </div>
          <div>
            <label htmlFor="note-objective" className="field-label">
              Objective tag <span className="font-normal text-ink-2">(optional, e.g. selinux, lvm)</span>
            </label>
            <input
              id="note-objective"
              className="field data"
              maxLength={40}
              pattern="[a-z0-9][a-z0-9_\-]{0,39}"
              placeholder="selinux"
              value={d.objectiveTag ?? ''}
              onChange={(e) => set({ objectiveTag: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '') })}
            />
          </div>
          {d.kind === 'paper' && (
            <div className="space-y-2.5 rounded-md border border-line bg-surface-2/40 p-3">
              <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  className="h-4 w-4 shrink-0"
                  checked={Boolean(d.isDrill)}
                  onChange={(e) => set({ isDrill: e.target.checked, drillMinutes: d.drillMinutes || 15 })}
                />
                10–20 min mini-drill
              </label>
              {d.isDrill && (
                <div className="flex items-center gap-2 text-sm">
                  <label htmlFor="note-drill-min" className="text-ink-2">
                    Drill duration:
                  </label>
                  <input
                    id="note-drill-min"
                    type="number"
                    min={5}
                    max={120}
                    step={5}
                    className="field data h-8 w-20 py-0 text-center"
                    value={d.drillMinutes ?? 15}
                    onChange={(e) => set({ drillMinutes: Math.min(120, Math.max(5, Number(e.target.value) || 15)) })}
                  />
                  <span className="text-xs text-ink-2">minutes</span>
                </div>
              )}
            </div>
          )}
          <div>
            <p id="note-access" className="field-label">
              Who can see it
            </p>
            <SegmentedControl
              fullWidth
              ariaLabelledBy="note-access"
              value={d.everyone ? 'all' : 'some'}
              onChange={(v) => set({ everyone: v === 'all' })}
              options={[
                { value: 'some', label: 'Picked students' },
                { value: 'all', label: 'Whole course' },
              ]}
            />
            {!d.blueprintId ? (
              <p className="mt-3 text-sm text-ink-2">Pick a course to see its students.</p>
            ) : d.everyone ? (
              <p className="mt-3 text-sm text-ink-2">
                {students.length ? `All ${plural(students.length, 'student')} on this course, and anyone you assign to it later.` : 'Nobody is on this course yet. Students you assign to it later will see this.'}
              </p>
            ) : students.length === 0 ? (
              <p className="mt-3 text-sm text-ink-2">
                Nobody is on this course yet.{' '}
                <Link to="/admin/labs" className="text-accent-ink underline underline-offset-2">
                  Assign it under Labs
                </Link>
                .
              </p>
            ) : (
              <>
                <div className="mt-3 flex items-center justify-between gap-2 text-sm">
                  <span className="text-ink-2" aria-live="polite">
                    {ticked} of {students.length} ticked
                  </span>
                  <span className="flex">
                    <Button type="button" size="sm" variant="ghost" onClick={() => set({ labIds: [...new Set([...d.labIds, ...shown.map((l) => l.id)])] })}>
                      Tick all
                    </Button>
                    <Button type="button" size="sm" variant="ghost" disabled={!ticked} onClick={() => set({ labIds: d.labIds.filter((id) => !shown.some((l) => l.id === id)) })}>
                      Clear
                    </Button>
                  </span>
                </div>
                {students.length > 8 && (
                  <div className="relative mt-1">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
                    <input type="search" className="field h-9 py-0 pl-8 text-sm" placeholder="Find a student or cohort" aria-label="Find a student or cohort" value={find} onChange={(e) => setFind(e.target.value)} />
                  </div>
                )}
                <ul className="mt-2 max-h-72 divide-y divide-line overflow-y-auto rounded-md border border-line">
                  {shown.map((l) => (
                    <li key={l.id}>
                      <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm transition-colors hover:bg-surface-2">
                        <input
                          type="checkbox"
                          className="h-4 w-4 shrink-0"
                          checked={d.labIds.includes(l.id)}
                          onChange={(e) => set({ labIds: e.target.checked ? [...d.labIds, l.id] : d.labIds.filter((id) => id !== l.id) })}
                        />
                        <span className="data min-w-0 flex-1 truncate">{shortName(l)}</span>
                        {l.cohort && <span className="shrink-0 text-xs text-ink-2">{l.cohort}</span>}
                      </label>
                    </li>
                  ))}
                  {shown.length === 0 && <li className="px-3 py-3 text-sm text-ink-2">No student matches “{find}”.</li>}
                </ul>
              </>
            )}
          </div>
        </section>
      </div>

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending || !d.title.trim() || !d.body.trim() || !d.blueprintId}>
          {save.isPending && <Loader2 className="animate-spin" />}
          {d.everyone ? 'Save for the whole course' : ticked ? `Save for ${plural(ticked, 'student')}` : 'Save, hidden for now'}
        </Button>
        <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => (dirty ? setLeaving(true) : onClose())}>
          Cancel
        </Button>
      </div>
      <ConfirmDialog
        tone="day"
        open={leaving}
        onOpenChange={setLeaving}
        title="Discard your changes?"
        body="What you changed on this document since opening it will be lost."
        confirmLabel="Discard changes"
        onConfirm={onClose}
      />
    </form>
  );
}
