import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { Alert, Loading } from '@/components/ui/feedback';
import { day, rupees } from '@/lib/fees';
import { glance, type Flag, type GlanceRow } from '@/lib/glance';
import { hasStaffRole } from '@/lib/lab';
import { cn } from '@/lib/utils';
import { OwnerOnly, Stat } from '@/pages/AdminFees';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { FeeBook, Lab } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const th = 'px-3 py-2.5 font-medium first:pl-5';
const td = 'px-3 py-3 align-top first:pl-5';
const link = 'underline-offset-2 hover:underline';

const FILTERS: { id: Flag | null; label: string; help: string }[] = [
  { id: null, label: 'Everyone', help: '' },
  { id: 'overdue', label: 'Overdue', help: 'An instalment is past its date.' },
  { id: 'noLab', label: 'Missing their lab', help: 'On a course that comes with a lab, but they don’t have it. Assign it on the Labs page.' },
  { id: 'notEnrolled', label: 'Not enrolled', help: 'They can sign in, but there is no course or fee record for them. Enrol them on the Fees page.' },
  { id: 'spareLab', label: 'Lab to clear up', help: 'They have finished or left, or their account no longer works, but they still have a lab. Delete it on the Labs page if they are done.' },
];

const labNote = (l: Lab) => (l.status === 'ready' ? null : l.status === 'assigned' ? 'Not launched' : l.status === 'failed' ? 'Failed to build' : 'Being prepared or removed');

/** Students, fees, labs and machines on one page. Only reads; every change happens on the page a row links to. */
export default function AdminGlance() {
  return <OwnerOnly>{(book) => <Glance book={book} />}</OwnerOnly>;
}

function Glance({ book }: { book: FeeBook }) {
  const roles = useAuthStore((s) => s.roles);
  const hasPveAdmin = useAuthStore((s) => s.hasPveAdmin);
  const canReadLabs = hasPveAdmin || hasStaffRole(roles, 'owner', 'trainer', 'lab_admin');
  const students = useQuery({ queryKey: ['students'], queryFn: () => proxmoxApi.students() });
  const labs = useQuery({ queryKey: ['labs'], queryFn: () => proxmoxApi.labs(), enabled: canReadLabs, refetchInterval: 15_000 });
  const [filter, setFilter] = useState(FILTERS[0]);
  const [query, setQuery] = useState('');
  if (students.isLoading || labs.isLoading) return <Loading>Putting it together…</Loading>;

  const rows = glance(students.data, labs.data, book.enrolments, book.courses);
  const q = query.trim().toLowerCase();
  const matches = (r: GlanceRow) => !q || `${r.name} ${r.userid} ${r.batch} ${r.enrolments.map((e) => e.course).join(' ')}`.toLowerCase().includes(q);
  const shown = rows.filter((r) => (!filter.id || r.flags.includes(filter.id)) && matches(r));
  const sum = (k: 'balance' | 'overdue' | 'on' | 'machines') => rows.reduce((a, r) => a + r[k], 0);
  const error = students.error ?? labs.error;
  const month = new Date(`${book.today}T00:00:00`).toLocaleDateString('en-IN', { month: 'long' });

  return (
    <>
      {error && <Alert>Students or labs couldn’t be refreshed, so part of this page may be missing or old. {explain(error)}</Alert>}
      <dl className={cn(panel, 'grid grid-cols-2 gap-x-6 gap-y-4 p-5 sm:grid-cols-3', error && 'mt-4')}>
        <Stat label="Students who can sign in" value={students.data ? String(rows.filter((r) => r.account === 'active').length) : '–'} />
        <Stat label="Labs" value={labs.data ? String(labs.data.length) : '–'} />
        <Stat label="Machines running" value={labs.data ? `${sum('on')} of ${sum('machines')}` : '–'} />
        <Stat label={`Received in ${month}`} value={rupees(book.collected)} />
        <Stat label="Still owed" value={rupees(sum('balance'))} />
        <Stat label="Overdue" value={rupees(sum('overdue'))} warn={sum('overdue') > 0} />
      </dl>

      <div className="relative mt-6 w-64">
        <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
        <input type="search" aria-label="Search students" placeholder="Student, course or batch" className="field pl-8" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Filter students">
        {FILTERS.map((f) => (
          <button
            key={f.label}
            type="button"
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
            className={cn(
              'h-8 rounded-control border px-3 text-sm font-medium transition-colors',
              filter === f ? 'border-accent bg-accent-soft text-ink' : 'border-line bg-surface text-ink-2 hover:bg-surface-2 hover:text-ink',
            )}
          >
            {f.label} <span className="tabular-nums">{f.id ? rows.filter((r) => r.flags.includes(f.id!)).length : rows.length}</span>
          </button>
        ))}
      </div>
      {filter.help && <p className="mt-3 max-w-prose text-sm text-ink-2">{filter.help}</p>}

      <section className={cn(panel, 'mt-3 overflow-x-auto')} aria-label="Students">
        {shown.length === 0 ? (
          <p className="px-5 py-12 text-center text-ink-2">{rows.length === 0 ? 'No students yet. Add them on the Students page.' : 'Nobody matches.'}</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2">
              <tr>
                <th scope="col" className={th}>Student</th>
                <th scope="col" className={th}>Course</th>
                <th scope="col" className={cn(th, 'text-right')}>Owes</th>
                <th scope="col" className={th}>Lab</th>
                <th scope="col" className={th}>Machines on</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((r) => (
                <Row key={r.userid} r={r} labsKnown={labs.data !== undefined} />
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}

function Row({ r, labsKnown }: { r: GlanceRow; labsKnown: boolean }) {
  const user = r.userid.replace(/@pve$/, '');
  const has = (f: Flag) => r.flags.includes(f);
  const since = r.enrolments.flatMap((e) => (e.overdue > 0 && e.next ? [e.next.due] : [])).sort()[0];
  const account = r.account === 'deleted' ? 'Account deleted' : r.account === 'off' ? 'Can’t sign in' : null;
  return (
    <tr>
      <td className={td}>
        {r.account === 'deleted' ? (
          <span className="font-medium">{r.name}</span>
        ) : (
          <Link to={`/admin/students?q=${encodeURIComponent(user)}`} className={cn(link, 'whitespace-nowrap font-medium')}>
            {r.name}
          </Link>
        )}
        <span className="data block whitespace-nowrap text-xs text-ink-2">{r.batch}</span>
        {account && <span className="block text-xs text-ink-2">{account}</span>}
      </td>
      <td className={td}>
        {r.enrolments.length === 0 ? (
          <span className={has('notEnrolled') ? 'text-warn-ink' : 'text-ink-2'}>Not enrolled</span>
        ) : (
          r.enrolments.map((e) => (
            <span key={e.id} className="block">
              {e.course}
              {e.status !== 'active' && <span className="text-ink-2"> ({e.status === 'left' ? 'left' : 'completed'})</span>}
            </span>
          ))
        )}
      </td>
      <td className={cn(td, 'whitespace-nowrap text-right tabular-nums')}>
        {r.enrolments.length > 0 && (
          <Link to={`/admin/fees?q=${encodeURIComponent(r.userid)}`} className={link}>
            {r.balance > 0 ? rupees(r.balance) : 'Nothing'}
            {since && (
              <span className="block text-xs font-medium text-warn-ink">
                {rupees(r.overdue)} since {day(since)}
              </span>
            )}
          </Link>
        )}
      </td>
      <td className={td}>
        {r.labs.map((l) => (
          <Link key={l.id} to={`/admin/labs?q=${encodeURIComponent(l.pool)}`} className={cn(link, 'block')}>
            {l.blueprint_name}
            {labNote(l) && <span className={cn('block text-xs', l.status === 'failed' ? 'text-danger' : 'text-ink-2')}>{labNote(l)}</span>}
          </Link>
        ))}
        {has('noLab') && <span className="block text-warn-ink">Missing</span>}
        {has('spareLab') && <span className="block text-xs text-warn-ink">Clear up?</span>}
        {labsKnown && !r.labs.length && !has('noLab') && <span className="text-ink-2">None</span>}
      </td>
      <td className={cn(td, 'whitespace-nowrap tabular-nums')}>
        {r.machines > 0 && (
          <span className={r.on ? '' : 'text-ink-2'}>
            {r.on} of {r.machines}
          </span>
        )}
      </td>
    </tr>
  );
}
