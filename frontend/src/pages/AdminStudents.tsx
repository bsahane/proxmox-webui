import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Dialog from '@radix-ui/react-dialog';
import { AxiosError } from 'axios';
import { Copy, Download, KeyRound, Loader2, Plus, Trash2, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/machine';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { Alert, Loading } from '@/pages/Admin';
import type { Cohort, CreateStudentsResult, Credential, NewStudent, Student } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';

export default function AdminStudents() {
  const cohorts = useQuery({ queryKey: ['cohorts'], queryFn: () => proxmoxApi.cohorts() });
  const students = useQuery({ queryKey: ['students'], queryFn: () => proxmoxApi.students() });
  const [cohort, setCohort] = useState<string | null>(null); // null = all
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const error = cohorts.error ?? students.error;
  if (error)
    return (
      <div className="mt-6">
        <Alert>{explain(error)}</Alert>
      </div>
    );
  if (!cohorts.data || !students.data) return <Loading>Loading students…</Loading>;

  const shown = cohort ? students.data.filter((s) => s.cohort === cohort) : students.data;
  const count = (id: string) => students.data!.filter((s) => s.cohort === id).length;
  const visibleSelected = shown.filter((s) => selected.has(s.userid)).map((s) => s.userid);

  return (
    <div className="mt-6 space-y-4">
      <p className="text-ink-2">
        Students are Proxmox users in the <span className="data">pve</span> realm; cohorts are Proxmox groups. Students sign in with the
        username and password you hand them.
      </p>

      <CohortBar
        cohorts={cohorts.data}
        current={cohort}
        total={students.data.length}
        count={count}
        onPick={(c) => {
          setCohort(c);
          setSelected(new Set());
        }}
      />

      <div className="flex flex-wrap items-center gap-2">
        <AddStudents cohorts={cohorts.data} defaultCohort={cohort} />
        {visibleSelected.length > 0 && <BulkBar userids={visibleSelected} cohorts={cohorts.data} onDone={() => setSelected(new Set())} />}
      </div>

      <section className={cn(panel, 'overflow-x-auto')} aria-label="Students">
        {shown.length === 0 ? (
          <p className="px-5 py-10 text-center text-ink-2">
            {cohorts.data.length === 0 ? 'Create a cohort first, then add students to it.' : 'No students here yet.'}
          </p>
        ) : (
          <StudentTable students={shown} selected={selected} setSelected={setSelected} />
        )}
      </section>
    </div>
  );
}

/* ── Cohorts ────────────────────────────────────────────────────────────── */

function CohortBar({
  cohorts,
  current,
  total,
  count,
  onPick,
}: {
  cohorts: Cohort[];
  current: string | null;
  total: number;
  count: (id: string) => number;
  onPick: (id: string | null) => void;
}) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const del = useMutation({
    mutationFn: (id: string) => proxmoxApi.deleteCohort(id),
    onSuccess: () => {
      onPick(null);
      qc.invalidateQueries({ queryKey: ['cohorts'] });
    },
  });

  const chip = (active: boolean) =>
    cn(
      'h-8 rounded-full border px-3 text-sm transition-colors',
      active ? 'border-accent bg-accent-soft font-medium text-ink' : 'border-line bg-surface text-ink-2 hover:text-ink',
    );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by cohort">
        <button className={chip(current === null)} aria-pressed={current === null} onClick={() => onPick(null)}>
          All <span className="data">{total}</span>
        </button>
        {cohorts.map((c) => (
          <button key={c.id} className={chip(current === c.id)} aria-pressed={current === c.id} onClick={() => onPick(c.id)} title={c.comment || undefined}>
            {c.id} <span className="data">{count(c.id)}</span>
          </button>
        ))}
        <Button variant="ghost" size="sm" onClick={() => setAdding((a) => !a)} aria-expanded={adding}>
          <Plus aria-hidden /> New cohort
        </Button>
        {current && count(current) === 0 && (
          <Button variant="ghost" size="sm" disabled={del.isPending} onClick={() => setConfirmDelete(true)}>
            <Trash2 aria-hidden /> Delete “{current}”
          </Button>
        )}
      </div>
      {del.isError && <Alert>{explain(del.error)}</Alert>}
      {adding && (
        <NewCohortForm
          onDone={(id) => {
            setAdding(false);
            onPick(id);
          }}
        />
      )}
      {current && (
        <ConfirmDialog
          tone="day"
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={`Delete cohort “${current}”?`}
          body="It has no students. The Proxmox group is removed."
          confirmLabel="Delete cohort"
          onConfirm={() => del.mutate(current)}
        />
      )}
    </div>
  );
}

function NewCohortForm({ onDone }: { onDone: (id: string) => void }) {
  const qc = useQueryClient();
  const [id, setId] = useState('');
  const [comment, setComment] = useState('');
  const save = useMutation({
    mutationFn: () => proxmoxApi.createCohort(id.trim(), comment.trim()),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['cohorts'] });
      onDone(id.trim());
    },
  });
  return (
    <form
      className={cn(panel, 'flex flex-wrap items-end gap-3 p-4')}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div>
        <label htmlFor="cohort-id" className="field-label">
          Cohort name
        </label>
        <input
          id="cohort-id"
          className="field data w-56"
          placeholder="rhcsa-2027-jan"
          pattern="[a-z0-9][a-z0-9_\-]{0,39}"
          title="Lowercase letters, digits, - and _"
          value={id}
          onChange={(e) => setId(e.target.value.toLowerCase())}
          required
          autoFocus
        />
      </div>
      <div className="min-w-48 flex-1">
        <label htmlFor="cohort-comment" className="field-label">
          Description (optional)
        </label>
        <input id="cohort-comment" className="field" placeholder="RHCSA evening class, January" value={comment} onChange={(e) => setComment(e.target.value)} />
      </div>
      <Button type="submit" variant="primary" disabled={save.isPending}>
        {save.isPending && <Loader2 className="animate-spin" />}
        Create cohort
      </Button>
      {save.isError && (
        <div className="basis-full">
          <Alert>{explain(save.error)}</Alert>
        </div>
      )}
    </form>
  );
}

/* ── Table ──────────────────────────────────────────────────────────────── */

const th = 'px-3 py-2.5 font-medium';
const td = 'px-3 py-2.5';

function statusOf(s: Student, now = Date.now()) {
  if (!s.enabled) return { label: 'Disabled', tone: 'text-ink-2' };
  if (s.expire && s.expire * 1000 < now) return { label: 'Expired', tone: 'text-warn-ink' };
  return { label: 'Active', tone: 'text-ok' };
}

const formatDate = (epoch: number) => (epoch ? new Date(epoch * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' }) : 'Never');

function StudentTable({
  students,
  selected,
  setSelected,
}: {
  students: Student[];
  selected: Set<string>;
  setSelected: (s: Set<string>) => void;
}) {
  const allOn = students.every((s) => selected.has(s.userid));
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  return (
    <table className="w-full text-left text-sm">
      <thead className="border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2">
        <tr>
          <th scope="col" className="w-10 py-2.5 pl-4">
            <input
              type="checkbox"
              aria-label="Select all shown students"
              checked={allOn}
              onChange={() => setSelected(allOn ? new Set() : new Set(students.map((s) => s.userid)))}
            />
          </th>
          <th scope="col" className={th}>Student</th>
          <th scope="col" className={cn(th, 'hidden md:table-cell')}>Email</th>
          <th scope="col" className={th}>Cohort</th>
          <th scope="col" className={th}>Status</th>
          <th scope="col" className={cn(th, 'hidden sm:table-cell')}>Expires</th>
          <th scope="col" className={th}>
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {students.map((s) => {
          const st = statusOf(s);
          const name = [s.firstname, s.lastname].filter(Boolean).join(' ');
          return (
            <tr key={s.userid} className={cn(selected.has(s.userid) && 'bg-accent-soft/40')}>
              <td className="py-2.5 pl-4">
                <input type="checkbox" aria-label={`Select ${s.username}`} checked={selected.has(s.userid)} onChange={() => toggle(s.userid)} />
              </td>
              <td className={td}>
                <span className="data font-medium">{s.username}</span>
                {name && <span className="block text-ink-2">{name}</span>}
              </td>
              <td className={cn(td, 'hidden text-ink-2 md:table-cell')}>{s.email || '–'}</td>
              <td className={cn(td, 'data')}>{s.cohort}</td>
              <td className={cn(td, st.tone)}>{st.label}</td>
              <td className={cn(td, 'hidden whitespace-nowrap sm:table-cell')}>{formatDate(s.expire)}</td>
              <td className={cn(td, 'whitespace-nowrap text-right')}>
                <ResetPassword s={s} />
                <DeleteStudent s={s} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/* ── Bulk actions ───────────────────────────────────────────────────────── */

/** End of the chosen day in the admin's time zone, as Proxmox epoch seconds; '' = never expires. */
const expireFromDate = (d: string) => (d ? Math.floor(new Date(`${d}T23:59:59`).getTime() / 1000) : 0);

function BulkBar({ userids, cohorts, onDone }: { userids: string[]; cohorts: Cohort[]; onDone: () => void }) {
  const qc = useQueryClient();
  const [expiry, setExpiry] = useState('');
  const [target, setTarget] = useState('');
  const run = useMutation({
    mutationFn: (change: { enable?: boolean; expire?: number; cohort?: string }) => proxmoxApi.updateStudents(userids, change),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['students'] });
      if (!r.failed.length) onDone();
    },
  });
  const failed = run.data?.failed ?? [];

  return (
    <div className={cn(panel, 'flex flex-1 flex-wrap items-center gap-2 px-3 py-2')} role="toolbar" aria-label="Selected students">
      <span className="mr-1 text-sm font-medium">{userids.length} selected</span>
      <Button size="sm" disabled={run.isPending} onClick={() => run.mutate({ enable: true })}>
        Enable
      </Button>
      <Button size="sm" disabled={run.isPending} onClick={() => run.mutate({ enable: false })}>
        Disable
      </Button>
      <span className="flex items-center gap-1">
        <label htmlFor="bulk-expiry" className="sr-only">
          Expiry date
        </label>
        <input id="bulk-expiry" type="date" className="field h-8 w-auto py-0" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
        <Button size="sm" disabled={run.isPending} onClick={() => run.mutate({ expire: expireFromDate(expiry) })}>
          {expiry ? 'Set expiry' : 'Never expire'}
        </Button>
      </span>
      <span className="flex items-center gap-1">
        <label htmlFor="bulk-cohort" className="sr-only">
          Move to cohort
        </label>
        <select id="bulk-cohort" className="field h-8 w-auto py-0" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">Move to…</option>
          {cohorts.map((c) => (
            <option key={c.id} value={c.id}>
              {c.id}
            </option>
          ))}
        </select>
        <Button size="sm" disabled={run.isPending || !target} onClick={() => run.mutate({ cohort: target })}>
          Move
        </Button>
      </span>
      {run.isPending && <Loader2 className="h-4 w-4 animate-spin text-ink-2" aria-label="Working" />}
      {run.isError && <Alert>{explain(run.error)}</Alert>}
      {failed.length > 0 && (
        <Alert>
          {failed.length} not changed: {failed.map((f) => `${f.userid} (${f.error})`).join(', ')}
        </Alert>
      )}
    </div>
  );
}

/* ── Add students ───────────────────────────────────────────────────────── */

/**
 * One student per line: username, first name, last name, email. A header row starting with
 * "username" is skipped. ponytail: plain comma split, no quoted fields; names with commas need a CSV parser.
 */
function parseStudents(text: string): NewStudent[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.split(',').map((c) => c.trim()))
    .filter((cells) => cells[0] && cells[0].toLowerCase() !== 'username')
    .map(([username, firstname = '', lastname = '', email = '']) => ({ username: username.toLowerCase(), firstname, lastname, email }));
}

function downloadCredentials(creds: Credential[], cohort: string) {
  const csv = ['username,password', ...creds.map((c) => `${c.userid},${c.password}`)].join('\n') + '\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `students-${cohort}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

type Problems = { row: number; username: string; problems: string[] }[];

function AddStudents({ cohorts, defaultCohort }: { cohorts: Cohort[]; defaultCohort: string | null }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [cohort, setCohort] = useState('');
  const [expiry, setExpiry] = useState('');
  const [text, setText] = useState('');
  const rows = useMemo(() => parseStudents(text), [text]);
  const create = useMutation({
    mutationFn: () => proxmoxApi.createStudents(cohort, expireFromDate(expiry), rows),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['students'] }),
  });
  const problems = (create.error as AxiosError<{ problems?: Problems }> | null)?.response?.data?.problems;

  const reset = (o: boolean) => {
    setOpen(o);
    if (o) {
      setCohort(defaultCohort ?? cohorts[0]?.id ?? '');
      setText('');
      setExpiry('');
      create.reset();
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <Modal
      open={open}
      onOpenChange={reset}
      trigger={
        <Button variant="primary" disabled={!cohorts.length} title={cohorts.length ? undefined : 'Create a cohort first'}>
          <UserPlus aria-hidden /> Add students
        </Button>
      }
      title={create.data ? 'Students created' : 'Add students'}
    >
      {create.data ? (
        <Created result={create.data} cohort={cohort} onClose={() => reset(false)} />
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="add-cohort" className="field-label">
                Cohort
              </label>
              <select id="add-cohort" className="field" value={cohort} onChange={(e) => setCohort(e.target.value)} required>
                {cohorts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.id}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="add-expiry" className="field-label">
                Account expires (optional)
              </label>
              <input id="add-expiry" type="date" className="field" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
            </div>
          </div>
          <div>
            <div className="flex items-baseline justify-between">
              <label htmlFor="add-rows" className="field-label">
                One per line: username, first name, last name, email
              </label>
              <label className="cursor-pointer text-sm text-accent hover:underline">
                Load CSV…
                <input
                  type="file"
                  accept=".csv,text/csv,text/plain"
                  className="sr-only"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) setText(await f.text());
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
            <textarea
              id="add-rows"
              className="field data h-40 resize-y py-2"
              placeholder={'alice, Alice, Smith, alice@example.com\nbob, Bob, Jones'}
              spellCheck={false}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <p className="mt-1 text-sm text-ink-2">
              {rows.length} student{rows.length === 1 ? '' : 's'} · each gets a generated password, shown once after creating.
            </p>
          </div>
          {create.isError && (
            <Alert>
              {explain(create.error)}
              {problems && (
                <ul className="mt-1 list-disc pl-4">
                  {problems.slice(0, 10).map((p) => (
                    <li key={p.row}>
                      Row {p.row} <span className="data">{p.username || '(empty)'}</span>: {p.problems.join('; ')}
                    </li>
                  ))}
                </ul>
              )}
            </Alert>
          )}
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button type="button">Cancel</Button>
            </Dialog.Close>
            <Button type="submit" variant="primary" disabled={create.isPending || !rows.length || !cohort}>
              {create.isPending && <Loader2 className="animate-spin" />}
              {create.isPending ? 'Creating…' : `Create ${rows.length || ''} student${rows.length === 1 ? '' : 's'}`}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function Created({ result, cohort, onClose }: { result: CreateStudentsResult; cohort: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const creds = result.created;
  return (
    <div className="space-y-4">
      {creds.length > 0 && (
        <>
          <p className="rounded-md bg-warn-soft px-3 py-2 text-sm text-warn-ink">
            These passwords are shown only now and aren’t stored anywhere. Download or copy them before closing.
          </p>
          <div className="max-h-64 overflow-y-auto rounded-md border border-line">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-surface-2 text-xs uppercase tracking-wide text-ink-2">
                <tr>
                  <th scope="col" className={th}>Username</th>
                  <th scope="col" className={th}>Password</th>
                </tr>
              </thead>
              <tbody className="data divide-y divide-line">
                {creds.map((c) => (
                  <tr key={c.userid}>
                    <td className={td}>{c.userid}</td>
                    <td className={td}>{c.password}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {result.failed.length > 0 && (
        <Alert>
          {result.failed.length} not created: {result.failed.map((f) => `${f.username} (${f.error})`).join(', ')}
        </Alert>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {creds.length > 0 && (
          <>
            <Button
              onClick={async () => {
                await navigator.clipboard.writeText(creds.map((c) => `${c.userid}\t${c.password}`).join('\n'));
                setCopied(true);
              }}
            >
              <Copy aria-hidden /> {copied ? 'Copied' : 'Copy all'}
            </Button>
            <Button onClick={() => downloadCredentials(creds, cohort)}>
              <Download aria-hidden /> Download CSV
            </Button>
          </>
        )}
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </div>
  );
}

/* ── Row actions ────────────────────────────────────────────────────────── */

function ResetPassword({ s }: { s: Student }) {
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const reset = useMutation({ mutationFn: () => proxmoxApi.resetPassword(s.userid, confirmation || undefined) });
  const needsConfirmation = Boolean((reset.error as AxiosError<{ needsConfirmation?: boolean }> | null)?.response?.data?.needsConfirmation);

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          reset.reset();
          setConfirmation('');
        }
      }}
      trigger={
        <Button variant="ghost" size="icon" aria-label={`Reset password for ${s.username}`} title="Reset password">
          <KeyRound aria-hidden />
        </Button>
      }
      title={reset.data ? `New password for ${s.username}` : `Reset password for ${s.username}?`}
    >
      {reset.data ? (
        <div className="space-y-4">
          <p className="text-sm text-ink-2">New password, shown only now:</p>
          <p className="data rounded-md border border-line bg-surface-2 px-3 py-2 text-base">{reset.data.password}</p>
          <div className="flex justify-end gap-2">
            <Button onClick={() => navigator.clipboard.writeText(reset.data!.password)}>
              <Copy aria-hidden /> Copy
            </Button>
            <Dialog.Close asChild>
              <Button variant="primary">Done</Button>
            </Dialog.Close>
          </div>
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            reset.mutate();
          }}
        >
          <p className="text-sm text-ink-2">A new password is generated and their current one stops working at once.</p>
          {needsConfirmation && (
            <div>
              <label htmlFor={`confirm-${s.userid}`} className="field-label">
                Your own Proxmox password
              </label>
              <input
                id={`confirm-${s.userid}`}
                type="password"
                className="field"
                autoComplete="current-password"
                value={confirmation}
                onChange={(e) => setConfirmation(e.target.value)}
                required
                autoFocus
              />
            </div>
          )}
          {reset.isError && <Alert>{explain(reset.error)}</Alert>}
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button type="button">Cancel</Button>
            </Dialog.Close>
            <Button type="submit" variant="danger" disabled={reset.isPending}>
              {reset.isPending && <Loader2 className="animate-spin" />}
              Reset password
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function DeleteStudent({ s }: { s: Student }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const del = useMutation({
    mutationFn: () => proxmoxApi.deleteStudent(s.userid),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['students'] }),
  });
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Delete ${s.username}`}
        title={del.isError ? explain(del.error) : 'Delete'}
        disabled={del.isPending}
        onClick={() => setOpen(true)}
      >
        {del.isPending ? <Loader2 className="animate-spin" /> : <Trash2 aria-hidden className={cn(del.isError && 'text-danger')} />}
      </Button>
      <ConfirmDialog
        tone="day"
        open={open}
        onOpenChange={setOpen}
        title={`Delete ${s.userid}?`}
        body="Their Proxmox account is removed and they can no longer sign in. Any lab machines they had stay until you remove them."
        confirmLabel="Delete student"
        onConfirm={() => del.mutate()}
      />
    </>
  );
}

/* ── Bits ───────────────────────────────────────────────────────────────── */

export function Modal({
  open,
  onOpenChange,
  trigger,
  title,
  children,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  trigger: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[oklch(0.15_0.01_255/0.45)] animate-fade" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100vh-2rem)] w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg bg-surface p-6 text-ink shadow-pop animate-rise"
        >
          <Dialog.Title className="mb-4 text-lg font-semibold leading-snug">{title}</Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
