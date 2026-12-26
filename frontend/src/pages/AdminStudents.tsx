import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Dialog from '@radix-ui/react-dialog';
import { AxiosError } from 'axios';
import { Check, Coins, Copy, Download, KeyRound, Loader2, MessageCircle, Phone, Plus, Search, ShieldAlert, Trash2, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/machine';
import { PointsActivityPanel } from '@/components/points-history';
import { ComposeWhatsApp, type ComposeStart } from '@/components/whatsapp-compose';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { formatPoints, POINTS_PER_HOUR, useHasPveAdmin, useHasRole, usePublicSettings } from '@/lib/lab';
import { pushToast } from '@/lib/ui-store';
import { cn, copyText } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import type { Cohort, CreateStudentsResult, Credential, NewStudent, Student, WhatsAppContact } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';

export default function AdminStudents() {
  const hasPveAdmin = useHasPveAdmin();
  const isOwner = useHasRole('owner');
  const canAdmitWalkIn = useHasRole('owner', 'counsellor', 'accountant');
  const cohorts = useQuery({ queryKey: ['cohorts'], queryFn: () => proxmoxApi.cohorts() });
  const students = useQuery({ queryKey: ['students'], queryFn: () => proxmoxApi.students() });
  const [cohort, setCohort] = useState<string | null>(null); // null = all
  // A roster without phone numbers is still useful, so this one may fail quietly into the cells.
  const contacts = useQuery({ queryKey: ['contacts'], queryFn: () => proxmoxApi.contacts(), retry: false });
  const [params] = useSearchParams();
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (selected.size === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) {
        setSelected(new Set());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected.size]);

  const error = cohorts.error ?? students.error;
  if (error)
    return (
      <div className="mt-6">
        <Alert>{explain(error)}</Alert>
      </div>
    );
  if (!cohorts.data || !students.data) return <Loading>Loading students…</Loading>;

  const byCohort = cohort ? students.data.filter((s) => s.cohort === cohort) : students.data;
  const q = query.trim().toLowerCase();
  const shown = q
    ? byCohort.filter(
        (s) =>
          s.username.toLowerCase().includes(q) ||
          s.firstname.toLowerCase().includes(q) ||
          s.lastname.toLowerCase().includes(q) ||
          s.email.toLowerCase().includes(q) ||
          s.cohort.toLowerCase().includes(q),
      )
    : byCohort;
  const count = (id: string) => students.data!.filter((s) => s.cohort === id).length;
  const visibleSelected = shown.filter((s) => selected.has(s.userid)).map((s) => s.userid);
  const pick = (c: string | null) => {
    setCohort(c);
    setSelected(new Set());
  };

  return (
    <div className="mt-6">
      <p className="max-w-prose text-pretty text-ink-2">
        {hasPveAdmin ? (
          <>
            Students with labs are Proxmox users in the <span className="data">pve</span> realm; walk-in admissions can be enrolled in Fees right away and provisioned later.
          </>
        ) : (
          'Admit walk-in students into batches, keep WhatsApp numbers up to date, and enrol students in Fees before their lab machines are created.'
        )}
      </p>

      {/* The chips filter the panel below, so they sit tight to it and apart from the intro. */}
      <div className="mt-6 space-y-3">
        <CohortBar cohorts={cohorts.data} current={cohort} total={students.data.length} count={count} hasPveAdmin={hasPveAdmin} onPick={pick} />

        <section className={cn(panel, 'overflow-hidden')} aria-labelledby="roster-title">
          <RosterHeader
            cohort={cohorts.data.find((c) => c.id === cohort) ?? null}
            cohorts={cohorts.data}
            shown={shown.length}
            totalInScope={byCohort.length}
            query={query}
            hasPveAdmin={hasPveAdmin}
            canAdmitWalkIn={canAdmitWalkIn}
            onQuery={setQuery}
            onDeleted={() => pick(null)}
          />
          {visibleSelected.length > 0 && (
            <BulkBar userids={visibleSelected} cohorts={cohorts.data} hasPveAdmin={hasPveAdmin} onDone={() => setSelected(new Set())} />
          )}
          {shown.length === 0 ? (
            <p className="px-5 py-12 text-center text-ink-2">
              {q
                ? `No students match “${query}”.`
                : cohorts.data.length === 0
                  ? canAdmitWalkIn
                    ? 'No students yet. Use Admit walk-in to register your first student and batch.'
                    : hasPveAdmin
                      ? 'Create a cohort first, then add students to it.'
                      : 'No students yet.'
                  : cohort
                    ? 'No students in this batch yet.'
                    : 'No students yet.'}
            </p>
          ) : (
            <div className="relative overflow-x-auto">
              <StudentTable
                students={shown}
                contacts={contacts.data}
                selected={selected}
                setSelected={setSelected}
                showCohort={!cohort}
                hasPveAdmin={hasPveAdmin}
                isOwner={isOwner}
              />
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/* ── Cohorts ────────────────────────────────────────────────────────────── */

function CohortBar({
  cohorts,
  current,
  total,
  count,
  hasPveAdmin,
  onPick,
}: {
  cohorts: Cohort[];
  current: string | null;
  total: number;
  count: (id: string) => number;
  hasPveAdmin: boolean;
  onPick: (id: string | null) => void;
}) {
  const [adding, setAdding] = useState(false);

  const chip = (active: boolean) =>
    cn(
      'inline-flex h-8 items-center gap-2 rounded-control border pl-3 pr-1.5 text-sm transition-colors duration-150',
      active ? 'border-accent bg-accent-soft font-medium text-ink' : 'border-line bg-surface text-ink-2 hover:bg-surface-2 hover:text-ink',
    );
  const badge = (active: boolean) =>
    cn(
      'min-w-5 rounded-control px-1.5 text-center text-xs font-semibold leading-5 tabular-nums',
      active ? 'bg-accent text-on-accent' : 'bg-surface-2 text-ink-2',
    );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by cohort">
        <button className={chip(current === null)} aria-pressed={current === null} onClick={() => onPick(null)}>
          All students
          <span className={badge(current === null)} aria-label={plural(total, 'student')}>
            {total}
          </span>
        </button>
        {cohorts.map((c) => (
          <button key={c.id} className={chip(current === c.id)} aria-pressed={current === c.id} onClick={() => onPick(c.id)} title={c.comment || undefined}>
            {c.id}
            <span className={badge(current === c.id)} aria-label={plural(count(c.id), 'student')}>
              {count(c.id)}
            </span>
          </button>
        ))}
        {hasPveAdmin && (
          <>
            <span className="mx-1 h-5 w-px bg-line" aria-hidden />
            <Button variant="ghost" size="sm" onClick={() => setAdding((a) => !a)} aria-expanded={adding}>
              <Plus aria-hidden /> New cohort
            </Button>
          </>
        )}
      </div>
      {hasPveAdmin && adding && (
        <NewCohortForm
          onCancel={() => setAdding(false)}
          onDone={(id) => {
            setAdding(false);
            onPick(id);
          }}
        />
      )}
    </div>
  );
}

/** Title row of the roster panel: which cohort you're looking at, how big it is, and what you can do with it. */
function RosterHeader({
  cohort,
  cohorts,
  shown,
  totalInScope,
  query,
  hasPveAdmin,
  canAdmitWalkIn,
  onQuery,
  onDeleted,
}: {
  cohort: Cohort | null;
  cohorts: Cohort[];
  shown: number;
  totalInScope: number;
  query: string;
  hasPveAdmin: boolean;
  canAdmitWalkIn: boolean;
  onQuery: (q: string) => void;
  onDeleted: () => void;
}) {
  const qc = useQueryClient();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const del = useMutation({
    mutationFn: (id: string) => proxmoxApi.deleteCohort(id),
    onSuccess: () => {
      onDeleted();
      qc.invalidateQueries({ queryKey: ['cohorts'] });
    },
  });

  const countText = query.trim() ? `${shown} of ${totalInScope} students` : plural(shown, 'student');
  const facts = cohort
    ? [cohort.comment, countText]
    : [countText, `${plural(cohorts.length, 'cohort')}`];

  return (
    <header className="border-b border-line px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h2 id="roster-title" className="truncate text-lg font-semibold leading-tight">
            {cohort ? cohort.id : 'All students'}
          </h2>
          <p className="mt-1 text-sm text-ink-2">{facts.filter(Boolean).join(' · ')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {totalInScope > 4 && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
              <input
                type="search"
                className="field h-9 w-48 py-0 pl-8 text-sm sm:w-56"
                placeholder="Search students…"
                aria-label="Search students"
                value={query}
                onChange={(e) => onQuery(e.target.value)}
              />
            </div>
          )}
          {hasPveAdmin && cohort && totalInScope === 0 && (
            <Button variant="ghost" size="sm" disabled={del.isPending} onClick={() => setConfirmDelete(true)}>
              {del.isPending ? <Loader2 className="animate-spin" /> : <Trash2 aria-hidden />} Delete cohort
            </Button>
          )}
          {canAdmitWalkIn && (
            <AdmitWalkIn
              cohorts={cohorts}
              defaultCohort={cohort?.id ?? null}
              primary={!hasPveAdmin}
            />
          )}
          {hasPveAdmin && <AddStudents cohorts={cohorts} defaultCohort={cohort?.id ?? null} />}
        </div>
      </div>
      {del.isError && (
        <div className="mt-3">
          <Alert>{explain(del.error)}</Alert>
        </div>
      )}
      {cohort && (
        <ConfirmDialog
          tone="day"
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={`Delete cohort “${cohort.id}”?`}
          body="It has no students. The Proxmox group is removed."
          confirmLabel="Delete cohort"
          onConfirm={() => del.mutate(cohort.id)}
        />
      )}
    </header>
  );
}

function NewCohortForm({ onDone, onCancel }: { onDone: (id: string) => void; onCancel: () => void }) {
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
      <div className="flex gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Create cohort
        </Button>
      </div>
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
  contacts,
  selected,
  setSelected,
  showCohort,
  hasPveAdmin,
  isOwner,
}: {
  students: Student[];
  contacts: Record<string, WhatsAppContact> | undefined;
  selected: Set<string>;
  setSelected: (s: Set<string>) => void;
  showCohort: boolean;
  hasPveAdmin: boolean;
  isOwner: boolean;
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
      <thead className="border-b border-line bg-surface-2 text-xs font-medium uppercase tracking-[0.06em] text-ink-2">
        <tr>
          <th scope="col" className="w-10 py-2.5 pl-4 sm:pl-5">
            <input
              type="checkbox"
              aria-label="Select all shown students"
              checked={allOn}
              onChange={() => setSelected(allOn ? new Set() : new Set(students.map((s) => s.userid)))}
            />
          </th>
          <th scope="col" className={th}>Student</th>
          <th scope="col" className={cn(th, 'hidden md:table-cell')}>Email</th>
          <th scope="col" className={cn(th, 'hidden lg:table-cell')}>WhatsApp</th>
          {showCohort && (
            <th scope="col" className={cn(th, 'hidden sm:table-cell')}>
              Cohort
            </th>
          )}
          <th scope="col" className={th}>Points</th>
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
              <td className="py-2.5 pl-4 sm:pl-5">
                <input type="checkbox" aria-label={`Select ${s.username}`} checked={selected.has(s.userid)} onChange={() => toggle(s.userid)} />
              </td>
              <td className={td}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="data font-medium">{s.username}</span>
                  {s.has_pve_account === false && (
                    <span className="rounded-control border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-ink-2">
                      Walk-in (no lab yet)
                    </span>
                  )}
                </div>
                {name && <span className="block text-ink-2">{name}</span>}
                {/* Phones drop the Cohort column; keep the fact under the name instead. */}
                {showCohort && <span className="data block text-xs text-ink-2 sm:hidden">{s.cohort}</span>}
              </td>
              <td className={cn(td, 'hidden text-ink-2 md:table-cell')}>{s.email || '–'}</td>
              <td className={cn(td, 'hidden whitespace-nowrap text-ink-2 lg:table-cell')}>
                <ContactText c={contacts?.[s.userid]} fallbackPhone={s.phone} loaded={contacts !== undefined || s.phone !== undefined} />
              </td>
              {showCohort && <td className={cn(td, 'data hidden whitespace-nowrap text-ink-2 sm:table-cell')}>{s.cohort}</td>}
              <td className={cn(td, 'whitespace-nowrap')}>
                <span
                  className={cn(
                    'data font-medium',
                    (s.points?.balance_seconds ?? 1) <= 0
                      ? 'text-danger'
                      : (s.points?.balance_seconds ?? Infinity) <= 3600
                        ? 'text-warn-ink'
                        : 'text-ink',
                  )}
                >
                  {formatPoints(s.points?.points ?? 0)} pts
                </span>
                <span className="data block text-xs text-ink-2">
                  {s.points ? `${s.points.hours_remaining}h` : '–'}
                  {(s.points?.running_vms ?? 0) > 0 && (
                    <span className="text-accent-ink"> · {s.points!.running_vms} running</span>
                  )}
                </span>
              </td>
              <td className={cn(td, st.tone)}>{st.label}</td>
              <td className={cn(td, 'hidden whitespace-nowrap sm:table-cell')}>{formatDate(s.expire)}</td>
              <td className={cn(td, 'whitespace-nowrap pr-2 text-right sm:pr-3')}>
                {contacts && <EditContact s={s} c={contacts[s.userid]} />}
                {hasPveAdmin && <ManageStudentPoints s={s} />}
                {hasPveAdmin && s.has_pve_account !== false && <ResetPassword s={s} />}
                {isOwner && <ExportStudentDpdp s={s} />}
                {isOwner && <AnonymizeStudentDpdp s={s} />}
                {hasPveAdmin && <DeleteStudent s={s} />}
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

function BulkBar({
  userids,
  cohorts,
  hasPveAdmin,
  onDone,
}: {
  userids: string[];
  cohorts: Cohort[];
  hasPveAdmin: boolean;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [expiry, setExpiry] = useState('');
  const [renewPoints, setRenewPoints] = useState(false);
  const [target, setTarget] = useState('');
  const [message, setMessage] = useState<ComposeStart | null>(null);
  const run = useMutation({
    mutationFn: (change: { enable?: boolean; expire?: number; cohort?: string; renewPoints?: boolean }) =>
      proxmoxApi.updateStudents(userids, change),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['students'] });
      if ((r.renewedPoints?.length ?? 0) > 0) {
        pushToast({
          title: `Points reset for ${plural(r.renewedPoints!.length, 'student')}`,
          tone: 'ok',
        });
      }
      if (!r.failed.length) onDone();
    },
  });
  const failed = run.data?.failed ?? [];

  return (
    <div
      className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2 px-4 py-2 animate-fade sm:px-5"
      role="toolbar"
      aria-label="Selected students"
    >
      <span className="mr-1 inline-flex items-center gap-1.5 text-sm font-medium">
        <span className="data rounded-control bg-accent px-1.5 py-0.5 text-xs font-semibold text-on-accent">
          {userids.length}
        </span>
        selected
      </span>
      {hasPveAdmin && (
        <>
          <Button size="sm" disabled={run.isPending} onClick={() => run.mutate({ enable: true })}>
            Enable
          </Button>
          <Button size="sm" disabled={run.isPending} onClick={() => run.mutate({ enable: false })}>
            Disable
          </Button>
          <BulkPointsModal userids={userids} onDone={onDone} />
        </>
      )}
      <Button size="sm" onClick={() => setMessage({ text: '', audience: { everyone: false, cohorts: [], userids } })}>
        <MessageCircle aria-hidden /> Message…
      </Button>
      <ComposeWhatsApp start={message} onClose={() => setMessage(null)} onSent={onDone} />
      {hasPveAdmin && (
        <>
          <span className="flex flex-wrap items-center gap-1.5">
            <label htmlFor="bulk-expiry" className="sr-only">
              Expiry date
            </label>
            <input id="bulk-expiry" type="date" className="field h-8 w-auto py-0" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
            <label className="inline-flex cursor-pointer items-center gap-1.5 px-1 text-xs text-ink-2">
              <input
                type="checkbox"
                className="h-3.5 w-3.5"
                checked={renewPoints}
                onChange={(e) => setRenewPoints(e.target.checked)}
              />
              Reset unused points to fresh term allocation
            </label>
            <Button
              size="sm"
              disabled={run.isPending}
              onClick={() => run.mutate({ expire: expireFromDate(expiry), renewPoints })}
            >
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
        </>
      )}
      <button type="button" className="ml-auto text-sm text-ink-2 underline hover:text-ink" onClick={onDone}>
        Clear
      </button>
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

/* ── Walk-in admission (no Proxmox account required yet) ────────────────── */

const NEW_BATCH_VALUE = '__new__';

function AdmitWalkIn({
  cohorts,
  defaultCohort,
  primary,
}: {
  cohorts: Cohort[];
  defaultCohort: string | null;
  primary: boolean;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [username, setUsername] = useState('');
  const [firstname, setFirstname] = useState('');
  const [lastname, setLastname] = useState('');
  const [batchChoice, setBatchChoice] = useState('');
  const [newBatch, setNewBatch] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');

  const effectiveBatch = batchChoice === NEW_BATCH_VALUE || cohorts.length === 0 ? newBatch.trim().toLowerCase() : batchChoice;

  const admit = useMutation({
    mutationFn: () =>
      proxmoxApi.createWalkInStudent({
        username: username.trim().toLowerCase(),
        firstname: firstname.trim(),
        lastname: lastname.trim(),
        cohort: effectiveBatch,
        email: email.trim(),
        phone: phone.trim(),
      }),
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ['students'] });
      qc.invalidateQueries({ queryKey: ['cohorts'] });
      qc.invalidateQueries({ queryKey: ['contacts'] });
      setOpen(false);
      pushToast({
        title: `Admitted ${created.firstname || created.username}`,
        detail: `Batch ${created.cohort} · ready for fee enrolment`,
        tone: 'ok',
      });
    },
  });

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      setUsername('');
      setFirstname('');
      setLastname('');
      setBatchChoice(defaultCohort ?? cohorts[0]?.id ?? NEW_BATCH_VALUE);
      setNewBatch('');
      setEmail('');
      setPhone('');
      admit.reset();
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={handleOpenChange}
      trigger={
        <Button variant={primary ? 'primary' : 'secondary'}>
          <UserPlus aria-hidden /> Admit walk-in
        </Button>
      }
      title="Admit walk-in student"
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          admit.mutate();
        }}
      >
        <p className="text-sm text-ink-2">
          Registers the student in the institute roster right away so you can enrol them on a course and record fees before their Proxmox lab account is created.
        </p>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="walkin-username" className="field-label">
              Username
            </label>
            <input
              id="walkin-username"
              className="field data"
              placeholder="rahul"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value.toLowerCase())}
              required
            />
          </div>
          <div>
            <label htmlFor="walkin-batch" className="field-label">
              Batch / cohort
            </label>
            {cohorts.length > 0 ? (
              <select
                id="walkin-batch"
                className="field"
                value={batchChoice}
                onChange={(e) => setBatchChoice(e.target.value)}
              >
                {cohorts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.id}
                  </option>
                ))}
                <option value={NEW_BATCH_VALUE}>+ New batch…</option>
              </select>
            ) : (
              <input
                id="walkin-batch"
                className="field data"
                placeholder="rhcsa-2027-jan"
                pattern="[a-z0-9][a-z0-9_\-]{0,39}"
                title="Lowercase letters, digits, - and _"
                value={newBatch}
                onChange={(e) => setNewBatch(e.target.value.toLowerCase())}
                required
              />
            )}
          </div>
        </div>

        {cohorts.length > 0 && batchChoice === NEW_BATCH_VALUE && (
          <div>
            <label htmlFor="walkin-new-batch" className="field-label">
              New batch slug
            </label>
            <input
              id="walkin-new-batch"
              className="field data"
              placeholder="rhcsa-2027-jan"
              pattern="[a-z0-9][a-z0-9_\-]{0,39}"
              title="Lowercase letters, digits, - and _ (up to 40 characters)"
              value={newBatch}
              onChange={(e) => setNewBatch(e.target.value.toLowerCase())}
              required
            />
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="walkin-firstname" className="field-label">
              First name
            </label>
            <input
              id="walkin-firstname"
              className="field"
              placeholder="Rahul"
              value={firstname}
              onChange={(e) => setFirstname(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="walkin-lastname" className="field-label">
              Last name
            </label>
            <input
              id="walkin-lastname"
              className="field"
              placeholder="Patil"
              value={lastname}
              onChange={(e) => setLastname(e.target.value)}
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="walkin-email" className="field-label">
              Email <span className="font-normal text-ink-2">(optional)</span>
            </label>
            <input
              id="walkin-email"
              type="email"
              className="field"
              placeholder="rahul@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="walkin-phone" className="field-label">
              WhatsApp <span className="font-normal text-ink-2">(optional)</span>
            </label>
            <input
              id="walkin-phone"
              type="tel"
              className="field data"
              placeholder="+91 98000 00000"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </div>
        </div>

        {admit.isError && <Alert>{explain(admit.error)}</Alert>}

        <div className="flex justify-end gap-2">
          <Dialog.Close asChild>
            <Button type="button">Cancel</Button>
          </Dialog.Close>
          <Button
            type="submit"
            variant="primary"
            disabled={admit.isPending || !username.trim() || !effectiveBatch}
          >
            {admit.isPending && <Loader2 className="animate-spin" />}
            Admit student
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ── Add students ───────────────────────────────────────────────────────── */

/**
 * One student per line: username, first name, last name, email, WhatsApp number. A header row starting with
 * "username" is skipped. ponytail: plain comma split, no quoted fields; names with commas need a CSV parser.
 */
function parseStudents(text: string): NewStudent[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.split(',').map((c) => c.trim()))
    .filter((cells) => cells[0] && cells[0].toLowerCase() !== 'username')
    .map(([username, firstname = '', lastname = '', email = '', phone = '']) => ({ username: username.toLowerCase(), firstname, lastname, email, phone }));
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
  const pub = usePublicSettings();
  const defaultHours = pub.data?.defaultHoursPerVm ?? 300;
  const [open, setOpen] = useState(false);
  const [cohort, setCohort] = useState('');
  const [expiry, setExpiry] = useState('');
  const [startHours, setStartHours] = useState(String(defaultHours));
  const [text, setText] = useState('');
  const rows = useMemo(() => parseStudents(text), [text]);
  const startPoints = Math.max(0, Math.round((Number(startHours) || 0) * POINTS_PER_HOUR));
  const create = useMutation({
    mutationFn: () => proxmoxApi.createStudents(cohort, expireFromDate(expiry), rows, startPoints),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['students'] }),
  });
  const problems = (create.error as AxiosError<{ problems?: Problems }> | null)?.response?.data?.problems;

  const reset = (o: boolean) => {
    setOpen(o);
    if (o) {
      setCohort(defaultCohort ?? cohorts[0]?.id ?? '');
      setText('');
      setExpiry('');
      setStartHours(String(pub.data?.defaultHoursPerVm ?? 300));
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
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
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
              <label htmlFor="add-hours" className="field-label">
                Starting hours (1 VM)
              </label>
              <input
                id="add-hours"
                type="number"
                min={0}
                max={250000}
                className="field data"
                value={startHours}
                onChange={(e) => setStartHours(e.target.value)}
                required
              />
              <p className="mt-1 text-xs text-ink-2">= {startPoints.toLocaleString()} pts (1 pt = 15m)</p>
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
                One per line: username, first name, last name, email, WhatsApp number
              </label>
              <label className="cursor-pointer text-sm text-accent-ink hover:underline">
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
              placeholder={'alice, Alice, Smith, alice@example.com, +919800000000\nbob, Bob, Jones'}
              spellCheck={false}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <p className="mt-1 text-sm text-ink-2">
              {rows.length} student{rows.length === 1 ? '' : 's'} · only the username is required. Each gets a generated password, shown once after creating.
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
                const ok = await copyText(creds.map((c) => `${c.userid}\t${c.password}`).join('\n'));
                if (ok) {
                  setCopied(true);
                  pushToast({ title: `Copied ${creds.length} student credentials`, tone: 'ok' });
                }
              }}
            >
              {copied ? <Check className="text-ok motion-safe:animate-check-pop" aria-hidden /> : <Copy aria-hidden />}{' '}
              {copied ? 'Copied' : 'Copy all'}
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

/* ── WhatsApp ───────────────────────────────────────────────────────────── */

function ContactText({
  c,
  fallbackPhone,
  loaded,
}: {
  c: WhatsAppContact | undefined;
  fallbackPhone?: string | null;
  loaded: boolean;
}) {
  if (!loaded) return <>–</>;
  if (c?.opted_out) return <>Stopped by student</>;
  const phone = c?.phone ?? fallbackPhone ?? null;
  return phone ? <span className="data">+{phone}</span> : <>No number</>;
}

function EditContact({ s, c }: { s: Student; c: WhatsAppContact | undefined }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState('');
  const save = useMutation({
    mutationFn: () => proxmoxApi.saveContact(s.userid, phone.trim()),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['contacts'] });
      setOpen(false);
    },
  });
  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setPhone(c?.phone ? `+${c.phone}` : '');
          save.reset();
        }
      }}
      trigger={
        <Button variant="ghost" size="icon" aria-label={`WhatsApp number for ${s.username}`} title="WhatsApp number">
          <Phone aria-hidden />
        </Button>
      }
      title={`WhatsApp number for ${s.username}`}
    >
      {c?.opted_out ? (
        <div className="space-y-4">
          <p className="text-sm text-ink-2">This student stopped WhatsApp messages, and their number was erased. Only they can turn it on again, under Updates after signing in.</p>
          <div className="flex justify-end">
            <Dialog.Close asChild>
              <Button>Close</Button>
            </Dialog.Close>
          </div>
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div>
            <label htmlFor={`wa-${s.userid}`} className="field-label">
              Number with country code
            </label>
            <input id={`wa-${s.userid}`} type="tel" className="field data" placeholder="+91 98000 00000" autoFocus value={phone} onChange={(e) => setPhone(e.target.value)} />
            <p className="mt-1.5 text-sm text-ink-2">Add only students who agreed to be messaged. They can change it or stop messages themselves. Leave it empty to remove the number.</p>
          </div>
          {save.isError && <Alert>{explain(save.error)}</Alert>}
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button type="button">Cancel</Button>
            </Dialog.Close>
            <Button type="submit" variant="primary" disabled={save.isPending}>
              {save.isPending && <Loader2 className="animate-spin" />}
              Save number
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

/* ── Row actions ────────────────────────────────────────────────────────── */

const POINT_PRESETS = [
  { label: '+1h (4 pts)', pts: 4 },
  { label: '+10h (40 pts)', pts: 40 },
  { label: '+100h (400 pts)', pts: 400 },
  { label: '+300h (1,200 pts)', pts: 1200 },
];

function PointsFormFields({
  mode,
  setMode,
  pointsStr,
  setPointsStr,
  reason,
  setReason,
}: {
  mode: 'add' | 'deduct' | 'set';
  setMode: (m: 'add' | 'deduct' | 'set') => void;
  pointsStr: string;
  setPointsStr: (v: string) => void;
  reason: string;
  setReason: (v: string) => void;
}) {
  const ptsNum = Number(pointsStr);
  const hoursStr = Number.isFinite(ptsNum) && pointsStr !== '' ? String(Math.round((ptsNum / POINTS_PER_HOUR) * 100) / 100) : '';

  return (
    <div className="space-y-4">
      <SegmentedControl
        ariaLabel="Adjustment mode"
        value={mode}
        onChange={setMode}
        fullWidth
        size="sm"
        options={[
          { value: 'add', label: 'Add points (+)' },
          { value: 'deduct', label: 'Deduct (−)' },
          { value: 'set', label: 'Set exact (=)' },
        ]}
      />

      {mode === 'add' && (
        <div className="flex flex-wrap gap-1.5">
          {POINT_PRESETS.map((p) => (
            <Button key={p.pts} type="button" size="sm" variant="ghost" onClick={() => setPointsStr(String(p.pts))}>
              {p.label}
            </Button>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="pts-amount" className="field-label">
            Points <span className="font-normal text-ink-2">(1 pt = 15 min)</span>
          </label>
          <input
            id="pts-amount"
            type="number"
            min={mode === 'set' ? 0 : 0.25}
            max={1000000}
            step="any"
            className="field data"
            value={pointsStr}
            onChange={(e) => setPointsStr(e.target.value)}
            required
          />
        </div>
        <div>
          <label htmlFor="pts-hours" className="field-label">
            VM-hours <span className="font-normal text-ink-2">(1 h = 4 pts)</span>
          </label>
          <input
            id="pts-hours"
            type="number"
            min={0}
            max={250000}
            step="any"
            className="field data"
            value={hoursStr}
            onChange={(e) => {
              const h = e.target.value;
              if (h === '') setPointsStr('');
              else setPointsStr(String(Math.round((Number(h) || 0) * POINTS_PER_HOUR * 100) / 100));
            }}
          />
        </div>
      </div>

      <div>
        <label htmlFor="pts-reason" className="field-label">
          Note <span className="font-normal text-ink-2">(optional, saved in ledger & audit log)</span>
        </label>
        <input
          id="pts-reason"
          className="field"
          maxLength={200}
          placeholder="Extra lab practice hours"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
    </div>
  );
}

function BulkPointsModal({ userids, onDone }: { userids: string[]; onDone: () => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'add' | 'deduct' | 'set'>('add');
  const [pointsStr, setPointsStr] = useState('40');
  const [reason, setReason] = useState('');

  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.adjustStudentPoints(userids, {
        mode,
        points: Number(pointsStr),
        reason: reason.trim() || undefined,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['students'] });
      qc.invalidateQueries({ queryKey: ['labs'] });
      setOpen(false);
      onDone();
    },
  });

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setMode('add');
          setPointsStr('40');
          setReason('');
          save.reset();
        }
      }}
      trigger={
        <Button size="sm">
          <Coins aria-hidden /> Points…
        </Button>
      }
      title={`Adjust points for ${plural(userids.length, 'student')}`}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <PointsFormFields
          mode={mode}
          setMode={setMode}
          pointsStr={pointsStr}
          setPointsStr={setPointsStr}
          reason={reason}
          setReason={setReason}
        />
        {save.isError && <Alert>{explain(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Dialog.Close asChild>
            <Button type="button">Cancel</Button>
          </Dialog.Close>
          <Button type="submit" variant="primary" disabled={save.isPending || pointsStr === ''}>
            {save.isPending && <Loader2 className="animate-spin" />}
            Apply to {plural(userids.length, 'student')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ManageStudentPoints({ s }: { s: Student }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'add' | 'deduct' | 'set'>('add');
  const [pointsStr, setPointsStr] = useState('40');
  const [reason, setReason] = useState('');

  const detail = useQuery({
    queryKey: ['student-points', s.userid],
    queryFn: () => proxmoxApi.studentPoints(s.userid),
    enabled: open,
  });

  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.adjustStudentPoints([s.userid], {
        mode,
        points: Number(pointsStr),
        reason: reason.trim() || undefined,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['students'] });
      qc.invalidateQueries({ queryKey: ['student-points', s.userid] });
      qc.invalidateQueries({ queryKey: ['labs'] });
      setReason('');
    },
  });

  const cur = detail.data?.points ?? s.points;

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setMode('add');
          setPointsStr('40');
          setReason('');
          save.reset();
        }
      }}
      trigger={
        <Button variant="ghost" size="icon" aria-label={`Adjust points for ${s.username}`} title="Add or adjust points">
          <Coins aria-hidden />
        </Button>
      }
      title={`Points for ${s.username}`}
    >
      <div className="space-y-5">
        {cur && (
          <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-md border border-line bg-surface-2 px-3 py-2.5 text-sm">
            <div>
              <span className="text-ink-2">Balance: </span>
              <strong className="data text-base font-semibold text-ink">{formatPoints(cur.points)} pts</strong>
              <span className="data text-ink-2"> ({cur.hours_remaining} VM-hours)</span>
            </div>
            <span className="data text-xs text-ink-2">
              Used {formatPoints(Math.round((cur.total_used_seconds / 900) * 100) / 100)} pts
              {cur.running_vms > 0 && ` · ${cur.running_vms} VM running`}
            </span>
          </div>
        )}

        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <PointsFormFields
            mode={mode}
            setMode={setMode}
            pointsStr={pointsStr}
            setPointsStr={setPointsStr}
            reason={reason}
            setReason={setReason}
          />
          {save.isError && <Alert>{explain(save.error)}</Alert>}
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button type="button">Close</Button>
            </Dialog.Close>
            <Button type="submit" variant="primary" disabled={save.isPending || pointsStr === ''}>
              {save.isPending && <Loader2 className="animate-spin" />}
              {mode === 'add' ? 'Add points' : mode === 'deduct' ? 'Deduct points' : 'Set balance'}
            </Button>
          </div>
        </form>

        {detail.data && (detail.data.ledger.length > 0 || (detail.data.dailyUsage?.length ?? 0) > 0) && (
          <div>
            <h3 className="mb-2 text-sm font-medium">Points activity</h3>
            <PointsActivityPanel
              ledger={detail.data.ledger}
              dailyUsage={detail.data.dailyUsage}
              maxHeightClass="max-h-48"
            />
          </div>
        )}
      </div>
    </Modal>
  );
}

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
            <Button
              onClick={async () => {
                const ok = await copyText(reset.data!.password);
                if (ok) pushToast({ title: `Copied password for ${s.username}`, tone: 'ok' });
              }}
            >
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

function ExportStudentDpdp({ s }: { s: Student }) {
  const exp = useMutation({
    mutationFn: () => proxmoxApi.downloadStudentDataExport(s.userid),
    onSuccess: () =>
      pushToast({
        title: `Downloaded DPDP data export for ${s.username}`,
        tone: 'ok',
      }),
    onError: (err) => pushToast({ title: explain(err) }),
  });

  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={`Export data (DPDP) for ${s.username}`}
      title="Export data (DPDP)"
      disabled={exp.isPending}
      onClick={() => exp.mutate()}
    >
      {exp.isPending ? <Loader2 className="animate-spin" /> : <Download aria-hidden />}
    </Button>
  );
}

function AnonymizeStudentDpdp({ s }: { s: Student }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const anon = useMutation({
    mutationFn: () => proxmoxApi.anonymizeStudent(s.userid),
    onSuccess: (res) => {
      pushToast({
        title: `Anonymised ${s.username} under DPDP`,
        detail: `${plural(res.enrolmentsAnonymised, 'enrolment')} renamed to Anonymised Student; ${plural(res.sessionsRevoked, 'session')} revoked.`,
        tone: 'ok',
      });
      qc.invalidateQueries({ queryKey: ['students'] });
      qc.invalidateQueries({ queryKey: ['contacts'] });
      qc.invalidateQueries({ queryKey: ['fees'] });
    },
    onError: (err) => pushToast({ title: explain(err) }),
  });

  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Anonymise (DPDP) ${s.username}`}
        title="Anonymise (DPDP)"
        disabled={anon.isPending}
        onClick={() => setOpen(true)}
      >
        {anon.isPending ? <Loader2 className="animate-spin" /> : <ShieldAlert aria-hidden />}
      </Button>
      <ConfirmDialog
        tone="day"
        open={open}
        onOpenChange={setOpen}
        title={`Anonymise ${s.userid} (DPDP erasure)?`}
        body="This permanently erases their personal data — name, email, WhatsApp number, Desk chats, password, referral code, career profile, placement applications, doubt screenshots, notifications, and active sign-in sessions — and disables the account. Statutory tax invoices, GST breakups, and credit notes are retained under “Anonymised Student” as required for India’s 8-year tax record retention."
        confirmLabel="Anonymise personal data"
        onConfirm={() => anon.mutate()}
      />
    </>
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
