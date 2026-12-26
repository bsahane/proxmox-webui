import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { Alert, Loading } from '@/components/ui/feedback';
import type { AuditEntry } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const th = 'px-3 py-2.5 font-medium';
const td = 'px-3 py-2.5 align-top';

const FILTERS = [
  { prefix: '', label: 'Everything' },
  { prefix: 'node.', label: 'Nodes' },
  { prefix: 'autoscale.', label: 'Autoscale' },
  { prefix: 'student.', label: 'Students' },
  { prefix: 'lab.', label: 'Labs' },
  { prefix: 'vm.', label: 'Points shutdowns' },
  { prefix: 'blueprint.', label: 'Blueprints' },
  { prefix: 'template.', label: 'Templates' },
  { prefix: 'cohort.', label: 'Cohorts' },
  { prefix: 'post.', label: 'Updates' },
  { prefix: 'whatsapp.', label: 'WhatsApp' },
  { prefix: 'desk.', label: 'Desk' },
  { prefix: 'job.', label: 'Jobs' },
  { prefix: 'fee.', label: 'Fees' },
  { prefix: 'settings.', label: 'Settings' },
];

const ACTIONS: Record<string, string> = {
  'node.create': 'Added a Proxmox node',
  'node.update': 'Edited a Proxmox node',
  'node.delete': 'Removed a Proxmox node',
  'node.probe': 'Probed a Proxmox node',
  'node.wake': 'Sent wake signal to node',
  'node.autowake': 'Auto-woke standby node',
  'node.online': 'Standby node came online',
  'node.wake_timeout': 'Node timed out while waking',
  'node.drain': 'Cordoned node (draining)',
  'node.autodrain': 'Auto-cordoned idle node',
  'node.undrain': 'Returned node to scheduling',
  'node.shutdown': 'Shut off Proxmox node',
  'node.autoshutdown': 'Auto-shut off idle node',
  'autoscale.update': 'Updated autoscaling policy',
  'student.create': 'Added students',
  'student.update': 'Changed students',
  'student.password': 'Reset a password',
  'student.points': 'Adjusted student points',
  'student.delete': 'Deleted a student',
  'student.contact': 'Changed a WhatsApp number',
  'post.create': 'Wrote an update',
  'post.update': 'Edited an update',
  'post.delete': 'Deleted an update',
  'whatsapp.gateway': 'Changed the OpenWA connection',
  'whatsapp.number.add': 'Added a WhatsApp number',
  'whatsapp.number.use': 'Changed what a WhatsApp number does',
  'whatsapp.number.remove': 'Removed a WhatsApp number',
  'whatsapp.send': 'Sent a WhatsApp message',
  'whatsapp.cancel': 'Stopped a WhatsApp message',
  'whatsapp.retry': 'Retried a WhatsApp message',
  'desk.settings': 'Changed the enquiry desk',
  'desk.study': 'Changed course help for students',
  'desk.ai': 'Changed the desk’s AI provider',
  'desk.reply': 'Replied from the desk',
  'desk.auto': 'AI replied by itself',
  'desk.handover': 'Let AI answer a desk chat again',
  'desk.delete': 'Deleted a desk chat',
  'owner.change': 'Changed who sees fees',
  'fee.course': 'Saved a course',
  'fee.course.delete': 'Deleted a course',
  'fee.enrol': 'Enrolled a student',
  'fee.change': 'Changed an enrolment',
  'fee.payment': 'Recorded a payment',
  'fee.void': 'Cancelled a payment',
  'fee.reminder': 'Sent fee reminders',
  'cohort.create': 'Created a cohort',
  'cohort.delete': 'Deleted a cohort',
  'blueprint.create': 'Created a blueprint',
  'blueprint.update': 'Edited a blueprint',
  'blueprint.delete': 'Deleted a blueprint',
  'template.create': 'Started creating a template',
  'template.placeholder': 'Started creating temporary templates',
  'lab.template': 'Started saving a lab as a blueprint',
  'lab.assign': 'Assigned a blueprint',
  'lab.prewarm': 'Pre-warmed on-demand labs',
  'lab.reclaim': 'Reclaimed labs to on-demand',
  'lab.pin': 'Pinned labs against idle reclaim',
  'lab.unpin': 'Unpinned labs',
  'lab.destroy': 'Deleted labs',
  'lab.reprovision': 'Re-provisioned labs',
  'lab.start': 'Started labs',
  'lab.stop': 'Stopped labs',
  'lab.rebuild': 'Rebuilt labs',
  'lab.autostop': 'Set auto-stop',
  'lab.points': 'Adjusted lab student points',
  'lab.quota': 'Set per-lab point cap',
  'lab.end': 'Set an end date',
  'vm.points_shutdown': 'Auto-shut down VM (0 points)',
  'job.resume': 'Resumed a job',
  'job.cancel': 'Cancelled a job',
  'job.propose': 'Proposed deleting expired labs',
  'settings.update': 'Changed settings',
  'settings.host': 'Switched Proxmox server',
  'readiness.fix': 'Fixed a setup step',
};

const when = (iso: string) =>
  new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** A one-line reading of the detail JSON; the full JSON stays in the tooltip. */
function summary(d: AuditEntry['detail']): string {
  if (!d) return '';
  return Object.entries(d)
    .filter(([k, v]) => k !== 'jobId' && v !== null && v !== undefined && !(Array.isArray(v) && !v.length))
    .map(([k, v]) => {
      if (Array.isArray(v)) return `${k}: ${v.length > 3 ? `${v.slice(0, 3).map(String).join(', ')} +${v.length - 3}` : v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ')}`;
      if (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v)) return `${k}: ${when(v)}`;
      if (typeof v === 'object') return `${k}: ${JSON.stringify(v)}`;
      return `${k}: ${v}`;
    })
    .join(' · ');
}

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export default function AdminAudit() {
  const [prefix, setPrefix] = useState('');
  const [search, setSearch] = useState('');
  const q = useQuery({ queryKey: ['audit', prefix], queryFn: () => proxmoxApi.audit({ action: prefix }) });
  const needle = search.trim().toLowerCase();
  const rows = (q.data ?? []).filter((e) => {
    if (!needle) return true;
    const detail = summary(e.detail).toLowerCase();
    return (
      e.actor.toLowerCase().includes(needle) ||
      e.action.toLowerCase().includes(needle) ||
      (ACTIONS[e.action] ?? '').toLowerCase().includes(needle) ||
      (e.target ?? '').toLowerCase().includes(needle) ||
      detail.includes(needle)
    );
  });

  return (
    <div className="mt-6 space-y-4">
      <p className="text-ink-2">Every change made in the admin area, newest first: who did it, and to what.</p>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show actions about">
        {FILTERS.map((f) => (
          <button
            key={f.prefix}
            type="button"
            aria-pressed={prefix === f.prefix}
            onClick={() => setPrefix(f.prefix)}
            className={cn(
              'h-8 rounded-control border px-3 text-sm font-medium transition-colors',
              prefix === f.prefix ? 'border-accent bg-accent-soft text-ink' : 'border-line bg-surface text-ink-2 hover:bg-surface-2 hover:text-ink',
            )}
          >
            {f.label}
          </button>
        ))}
        <div className="ml-auto flex items-center gap-2">
          {(q.data?.length ?? 0) > 4 && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
              <input
                type="search"
                className="field h-8 w-44 py-0 pl-8 text-sm sm:w-52"
                placeholder="Filter actor or target…"
                aria-label="Filter audit entries"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          )}
          <Button variant="ghost" size="sm" onClick={() => q.refetch()} disabled={q.isFetching}>
            <RefreshCw className={cn(q.isFetching && 'animate-spin')} aria-hidden /> Refresh
          </Button>
        </div>
      </div>

      {q.isLoadingError ? (
        <Alert>{explain(q.error)}</Alert>
      ) : !q.data ? (
        <Loading>Loading the audit log…</Loading>
      ) : rows.length === 0 ? (
        <p className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>
          {needle ? `No audit entries match “${search}”.` : `Nothing recorded${prefix && ' of this kind'} yet.`}
        </p>
      ) : (
        <div className={cn(panel, 'relative overflow-x-auto')}>
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2">
              <tr>
                <th scope="col" className={cn(th, 'pl-4')}>When</th>
                <th scope="col" className={th}>Who</th>
                <th scope="col" className={th}>Action</th>
                <th scope="col" className={th}>Target</th>
                <th scope="col" className={cn(th, 'hidden md:table-cell')}>Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((e) => {
                const detail = summary(e.detail);
                return (
                  <tr key={e.id}>
                    <td className={cn(td, 'data whitespace-nowrap pl-4 text-ink-2')}>{when(e.at)}</td>
                    <td className={cn(td, 'data whitespace-nowrap')}>{e.actor}</td>
                    <td className={td}>
                      {ACTIONS[e.action] ?? e.action}
                      <span className="data block text-xs text-ink-2">{e.action}</span>
                    </td>
                    <td className={cn(td, 'data break-all text-ink-2')} title={e.target ?? undefined}>
                      {e.target ? short(e.target, 60) : '—'}
                    </td>
                    <td className={cn(td, 'hidden text-ink-2 md:table-cell')} title={e.detail ? JSON.stringify(e.detail, null, 2) : undefined}>
                      {detail ? short(detail, 120) : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {q.data && q.data.length >= 100 && <p className="text-xs text-ink-2">Showing the newest 100 entries.</p>}
    </div>
  );
}
