import { useId, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { inAudience, plural } from '@/lib/updates';
import type { Audience, Cohort, Student } from '@/types/proxmox';

const toggle = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((x) => x !== id));

function Row({ checked, disabled, onChange, children }: { checked: boolean; disabled?: boolean; onChange: (on: boolean) => void; children: ReactNode }) {
  return (
    <li>
      <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm transition-colors hover:bg-surface-2 has-[:disabled]:cursor-default">
        <input type="checkbox" className="h-4 w-4 shrink-0" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        {children}
      </label>
    </li>
  );
}

/** Everyone, or a mix of whole cohorts and single students. Ticking a cohort covers whoever joins it later. */
export function AudiencePicker({ label, value, onChange, cohorts, students }: { label: string; value: Audience; onChange: (a: Audience) => void; cohorts: Cohort[]; students: Student[] }) {
  const id = useId();
  const [find, setFind] = useState('');
  const q = find.trim().toLowerCase();
  const shown = students.filter((s) => !q || `${s.username} ${s.firstname} ${s.lastname} ${s.cohort}`.toLowerCase().includes(q));
  const reached = students.filter((s) => inAudience(value, s)).length;

  return (
    <div>
      <p id={id} className="field-label">
        {label}
      </p>
      <SegmentedControl
        fullWidth
        ariaLabelledBy={id}
        value={value.everyone ? 'all' : 'some'}
        onChange={(v) => onChange({ ...value, everyone: v === 'all' })}
        options={[
          { value: 'some', label: 'Selected' },
          { value: 'all', label: 'Everyone' },
        ]}
      />
      {value.everyone ? (
        <p className="mt-3 text-sm text-ink-2">All {plural(students.length, 'student')}, in every cohort.</p>
      ) : students.length + cohorts.length === 0 ? (
        <p className="mt-3 text-sm text-ink-2">There are no students yet.</p>
      ) : (
        <>
          <p className="mt-3 text-sm text-ink-2" aria-live="polite">
            {reached ? `Reaches ${plural(reached, 'student')}` : 'Nobody picked yet'}
          </p>
          {cohorts.length > 0 && (
            <ul className="mt-2 max-h-44 divide-y divide-line overflow-y-auto rounded-md border border-line" aria-label="Cohorts">
              {cohorts.map((c) => (
                <Row key={c.id} checked={value.cohorts.includes(c.id)} onChange={(on) => onChange({ ...value, cohorts: toggle(value.cohorts, c.id, on) })}>
                  <span className="data min-w-0 flex-1 truncate">{c.id}</span>
                  <span className="shrink-0 text-xs text-ink-2">{plural(students.filter((s) => s.cohort === c.id).length, 'student')}</span>
                </Row>
              ))}
            </ul>
          )}
          {students.length > 0 && (
            <>
              <div className="relative mt-3">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
                <input
                  type="search"
                  className="field h-9 py-0 pl-8 text-sm"
                  placeholder="Find a student"
                  aria-label="Find a student"
                  value={find}
                  onChange={(e) => setFind(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
                />
              </div>
              <ul className="mt-2 max-h-52 divide-y divide-line overflow-y-auto rounded-md border border-line" aria-label="Students">
                {shown.map((s) => {
                  const viaCohort = value.cohorts.includes(s.cohort);
                  return (
                    <Row
                      key={s.userid}
                      checked={viaCohort || value.userids.includes(s.userid)}
                      disabled={viaCohort}
                      onChange={(on) => onChange({ ...value, userids: toggle(value.userids, s.userid, on) })}
                    >
                      <span className="data min-w-0 flex-1 truncate">{s.username}</span>
                      <span className="shrink-0 text-xs text-ink-2">{viaCohort ? 'in cohort' : s.cohort}</span>
                    </Row>
                  );
                })}
                {shown.length === 0 && <li className="px-3 py-3 text-sm text-ink-2">No student matches “{find}”.</li>}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}
