import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { AlertTriangle, CheckCircle2, ChevronDown, Loader2, RefreshCw, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/machine';
import { Meter } from '@/components/ui/meter';
import { rupees } from '@/lib/fees';
import { formatBytes, hasStaffRole, loadTone } from '@/lib/lab';
import { formatDay, plural } from '@/lib/updates';
import { LiveExams } from '@/pages/AdminExams';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import { Alert, Loading, Section } from '@/components/ui/feedback';
import type { NodeInfo, ReadinessCheck, TemplateInfo } from '@/types/proxmox';

const DAY = 86_400_000;
const BACKUP_STALE_MS = 36 * 3_600_000;
const names = (list: string[]) => (list.length > 3 ? `${list.slice(0, 3).join(', ')} and ${list.length - 3} more` : list.join(', '));

export default function AdminOverview() {
  const { username, roles, hasPveAdmin, ownerClaimed } = useAuthStore();
  const canTeach = hasStaffRole(roles, 'owner', 'trainer', 'lab_admin');

  const q = useQuery({
    queryKey: ['readiness'],
    queryFn: () => proxmoxApi.readiness(),
    enabled: hasPveAdmin,
  });
  const todo = hasPveAdmin ? q.data?.checks.filter((c) => c.status !== 'ok') ?? [] : [];

  return (
    <div className="mt-6 space-y-6">
      {!ownerClaimed && hasPveAdmin && (
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-line bg-surface p-4 shadow-panel sm:px-6">
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold">Claim institute owner access</h2>
            <p className="mt-0.5 text-sm text-ink-2">
              Create your owner & staff accounts so counsellors, trainers, accountants, and placement staff can sign in without sharing a Proxmox admin login.
            </p>
          </div>
          <Button variant="primary" size="sm" asChild>
            <Link to="/admin/staff">Set up staff &amp; owner</Link>
          </Button>
        </section>
      )}

      <Attention
        username={username}
        setup={todo}
        nodes={hasPveAdmin ? q.data?.nodes ?? [] : []}
      />

      {canTeach && <LiveExams />}

      {hasPveAdmin && (
        q.isLoadingError ? (
          <Alert>{explain(q.error)}</Alert>
        ) : !q.data ? (
          <Loading>Checking Proxmox…</Loading>
        ) : (
          <>
            <Section
              title="Nodes"
              current={
                <Link to="/admin/nodes" className="text-accent-ink underline underline-offset-2">
                  {q.data.nodes.filter((n) => n.status === 'online').length} of {q.data.nodes.length} online · Manage nodes
                </Link>
              }
              help="Memory across online Proxmox servers determines how many labs can run simultaneously. Extra nodes can wake and power off automatically."
            >
              <NodesTable nodes={q.data.nodes} />
            </Section>

            <Fold
              id="setup"
              title="Setup checklist"
              current={todo.length ? `${todo.length} to do` : 'All set'}
              startOpen={todo.length > 0}
              help="What Proxmox needs before labs can be created for students. Checked live against Proxmox each time you open this page."
            >
              <ul className="divide-y divide-line">
                {q.data.checks.map((c) => (
                  <CheckRow key={c.id} c={c} />
                ))}
              </ul>
              <Button variant="ghost" size="sm" className="mt-3" onClick={() => q.refetch()} disabled={q.isFetching}>
                <RefreshCw className={cn(q.isFetching && 'animate-spin')} aria-hidden />
                Check again
              </Button>
            </Fold>

            <Fold
              id="templates"
              title="Templates"
              current={`${q.data.templates.length} found`}
              startOpen={false}
              help="Lab machines are cloned from these. Linked clones take seconds and almost no disk; the guest agent lets the app check machines later without a network path."
            >
              {q.data.templates.length ? <TemplatesTable templates={q.data.templates} /> : <p className="text-sm text-ink-2">No templates yet.</p>}
            </Fold>
          </>
        )
      )}
    </div>
  );
}

/** Reference material: there when wanted, one line when not. */
function Fold({ id, title, current, help, startOpen, children }: { id: string; title: string; current: string; help: string; startOpen: boolean; children: ReactNode }) {
  return (
    <details id={id} open={startOpen} className="group scroll-mt-16 rounded-lg border border-line bg-surface shadow-panel">
      <summary className="flex cursor-pointer list-none items-center gap-3 rounded-lg px-4 py-4 sm:px-6 [&::-webkit-details-marker]:hidden">
        <h2 className="flex-1 font-semibold">{title}</h2>
        <span className="text-sm text-ink-2">{current}</span>
        <ChevronDown className="h-4 w-4 text-ink-2 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="px-4 pb-4 sm:px-6 sm:pb-6">
        <p className="mb-5 max-w-prose text-sm text-ink-2">{help}</p>
        {children}
      </div>
    </details>
  );
}

interface Todo {
  key: string;
  bad?: boolean; // something is broken, not just waiting
  text: string;
  detail?: string;
  to: string;
  action: string;
}

interface SummaryStat {
  key: string;
  label: string;
  value: string;
  warn?: boolean;
  to?: string;
}

/** Everything across the app that waits for this staff member, worst first, plus a role-tailored summary strip. */
function Attention({
  username,
  setup,
  nodes,
}: {
  username: string | null;
  setup: ReadinessCheck[];
  nodes: NodeInfo[];
}) {
  const roles = useAuthStore((s) => s.roles);
  const hasPveAdmin = useAuthStore((s) => s.hasPveAdmin);

  const canAdmissions = hasStaffRole(roles, 'owner', 'counsellor', 'lab_admin');
  const canDesk = hasStaffRole(roles, 'owner', 'counsellor');
  const canTeach = hasStaffRole(roles, 'owner', 'trainer', 'lab_admin');
  const canExamCentre = hasStaffRole(roles, 'owner', 'placement', 'trainer', 'lab_admin');
  const canMoney = hasStaffRole(roles, 'owner', 'accountant');
  const canPointsWarn = hasStaffRole(roles, 'owner', 'lab_admin');
  const canReadLabs = hasPveAdmin || canTeach;

  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => proxmoxApi.jobs(), enabled: hasPveAdmin, refetchInterval: 15_000 });
  const labs = useQuery({ queryKey: ['labs'], queryFn: () => proxmoxApi.labs(), enabled: canReadLabs, refetchInterval: 15_000 });
  const students = useQuery({ queryKey: ['students'], queryFn: () => proxmoxApi.students() });
  const desk = useQuery({ queryKey: ['desk'], queryFn: () => proxmoxApi.desk(), enabled: canDesk, refetchInterval: 30_000, retry: false });
  const enquiries = useQuery({ queryKey: ['enquiries'], queryFn: () => proxmoxApi.enquiries(), enabled: canAdmissions, refetchInterval: 60_000 });
  const doubts = useQuery({ queryKey: ['admin-doubts'], queryFn: () => proxmoxApi.adminDoubts(), enabled: canTeach, refetchInterval: 30_000 });
  const centre = useQuery({ queryKey: ['admin-exam-centre'], queryFn: () => proxmoxApi.adminExamCentre(), enabled: canExamCentre, refetchInterval: 60_000 });
  const fees = useQuery({ queryKey: ['fees', username], queryFn: () => proxmoxApi.feeBook(), enabled: canMoney, refetchInterval: 60_000 });

  const enabledQueries = [
    hasPveAdmin ? jobs : null,
    canReadLabs ? labs : null,
    students,
    canDesk ? desk : null,
    canAdmissions ? enquiries : null,
    canTeach ? doubts : null,
    canExamCentre ? centre : null,
    canMoney ? fees : null,
  ].filter((x): x is NonNullable<typeof x> => x !== null);

  const failed = enabledQueries.some(
    (x) => x.isLoadingError && (!(x.error instanceof AxiosError) || x.error.response?.status !== 403),
  );
  const now = Date.now();
  const todo: Todo[] = [];
  const add = (t: Todo | false | undefined) => t && todo.push(t);

  if (hasPveAdmin) {
    for (const n of nodes) {
      add(
        !['online', 'offline', 'waking', 'shutting_down'].includes(n.status) && {
          key: `node-${n.node}`,
          bad: true,
          text: `${n.nodeName ?? n.node} isn’t responding`,
          to: '/admin/nodes',
          action: 'Check nodes',
        },
      );
    }

    const failedLabs = labs.data?.filter((l) => l.status === 'failed') ?? [];
    add(
      failedLabs.length > 0 && {
        key: 'labs',
        bad: true,
        text: `${plural(failedLabs.length, 'lab')} failed to build`,
        detail: names(failedLabs.map((l) => l.pool)),
        to: failedLabs.length === 1 ? `/admin/labs?q=${failedLabs[0].pool}` : '/admin/labs',
        action: 'Open labs',
      },
    );

    const failedJobs = jobs.data?.filter((j) => j.status === 'failed' && now - Date.parse(j.finished_at ?? j.created_at) < DAY) ?? [];
    add(
      failedJobs.length > 0 && {
        key: 'jobs-failed',
        bad: true,
        text: `${plural(failedJobs.length, 'job')} failed in the last day`,
        detail: names(failedJobs.map((j) => j.payload.summary ?? j.kind)),
        to: '/admin/jobs',
        action: 'Open jobs',
      },
    );

    const waitingJobs = jobs.data?.filter((j) => j.status === 'waiting_for_admin') ?? [];
    add(
      waitingJobs.length > 0 && {
        key: 'jobs',
        text: `${plural(waitingJobs.length, 'job')} waiting for your decision`,
        detail: names(waitingJobs.map((j) => j.payload.summary ?? j.kind)),
        to: '/admin/jobs',
        action: 'Review',
      },
    );

    const ended = labs.data?.filter((l) => l.ends_at && Date.parse(l.ends_at) <= now) ?? [];
    add(
      ended.length > 0 && {
        key: 'ended',
        text: `${plural(ended.length, 'lab')} past the end date`,
        detail: names(ended.map((l) => l.pool)),
        to: ended.length === 1 ? `/admin/labs?q=${ended[0].pool}` : '/admin/labs',
        action: 'Open labs',
      },
    );

    for (const c of setup) {
      add({ key: c.id, bad: c.status === 'fail', text: c.label, detail: c.detail, to: '#setup', action: 'See the checklist' });
    }
  }

  const chats = canDesk ? desk.data?.chats.filter((c) => c.waiting).length ?? 0 : 0;
  add(chats > 0 && { key: 'desk', text: `${plural(chats, 'WhatsApp chat')} waiting for a reply`, to: '/admin/desk', action: 'Open the desk' });

  const todayIST = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
  const newWebEnq = canAdmissions ? enquiries.data?.filter((e) => e.status === 'new').length ?? 0 : 0;
  add(newWebEnq > 0 && { key: 'enquiries', text: `${plural(newWebEnq, 'course enquiry', 'course enquiries')} to call back`, to: '/admin/enquiries', action: 'Open enquiries' });

  const dueEnq = canAdmissions
    ? enquiries.data?.filter((e) => ['new', 'contacted', 'demo'].includes(e.status) && e.follow_up !== null && e.follow_up <= todayIST) ?? []
    : [];
  add(
    dueEnq.length > 0 && {
      key: 'enquiries-due',
      text: `${plural(dueEnq.length, 'enquiry follow-up', 'enquiry follow-ups')} due today or earlier`,
      detail: names(dueEnq.map((e) => e.name)),
      to: '/admin/enquiries',
      action: 'Follow up',
    },
  );

  const openDoubts = canTeach ? doubts.data?.filter((d) => d.status === 'open').length ?? 0 : 0;
  add(openDoubts > 0 && { key: 'doubts', text: `${plural(openDoubts, 'student doubt')} waiting for an instructor`, to: '/admin/doubts', action: 'Answer doubts' });

  const examReqs = canExamCentre ? centre.data?.bookings.filter((b) => b.status === 'requested').length ?? 0 : 0;
  add(examReqs > 0 && { key: 'exam-centre', text: `${plural(examReqs, 'Red Hat exam seat request')} to confirm`, to: '/admin/exams?tab=centre', action: 'Exam centre' });

  if (canMoney && fees.data) {
    const lastBackup = fees.data.lastBackup;
    const backupStale = !lastBackup || now - Date.parse(lastBackup) > BACKUP_STALE_MS;
    add(
      backupStale && {
        key: 'backup-stale',
        bad: true,
        text: lastBackup ? 'Database backup is over 36 hours old' : 'No verified database backup recorded yet',
        detail: lastBackup ? `Last verified restore: ${formatDay(lastBackup)}` : 'Verify your database backup so student and fee records stay protected.',
        to: '/admin/fees',
        action: 'Open fees',
      },
    );

    const overdueEnrolments = fees.data.enrolments.filter((e) => e.overdue > 0);
    const overdueTotal = overdueEnrolments.reduce((sum, e) => sum + e.overdue, 0);
    add(
      overdueEnrolments.length > 0 && {
        key: 'fees-overdue',
        text: `${plural(overdueEnrolments.length, 'fee enrolment')} overdue (${rupees(overdueTotal)})`,
        detail: names(overdueEnrolments.map((e) => e.student)),
        to: '/admin/fees',
        action: 'Open fees',
      },
    );
  }

  if (canPointsWarn) {
    const short = students.data?.filter((s) => s.enabled && s.has_pve_account !== false && s.points && s.points.balance_seconds <= 3600) ?? [];
    add(
      short.length > 0 && {
        key: 'points',
        text: `${plural(short.length, 'student')} out of points or nearly`,
        detail: names(short.map((s) => s.username)),
        to: short.length === 1 ? `/admin/students?q=${short[0].username}` : '/admin/students',
        action: hasPveAdmin ? 'Add points' : 'View students',
      },
    );
  }

  todo.sort((a, b) => Number(b.bad ?? false) - Number(a.bad ?? false));
  const loading = enabledQueries.some((x) => x.isLoading);

  // Build compact role-tailored summary strip
  const stats: SummaryStat[] = [];
  if (students.data) {
    const activeStudents = students.data.filter((s) => s.enabled).length;
    stats.push({ key: 'students', label: 'Active students', value: String(activeStudents), to: '/admin/students' });
  }
  if (canAdmissions && enquiries.data) {
    const actionable = enquiries.data.filter(
      (e) => e.status === 'new' || (['new', 'contacted', 'demo'].includes(e.status) && e.follow_up !== null && e.follow_up <= todayIST),
    ).length;
    stats.push({ key: 'enquiries', label: 'Open enquiries', value: String(actionable), warn: actionable > 0, to: '/admin/enquiries' });
  }
  if (canMoney && fees.data) {
    const overdueAmt = fees.data.enrolments.reduce((a, e) => a + e.overdue, 0);
    stats.push({ key: 'collected', label: 'Collected this month', value: rupees(fees.data.collected), to: '/admin/fees' });
    stats.push({ key: 'overdue', label: 'Overdue fees', value: rupees(overdueAmt), warn: overdueAmt > 0, to: '/admin/fees' });
  }
  if (canTeach && doubts.data) {
    stats.push({ key: 'doubts', label: 'Open doubts', value: String(openDoubts), warn: openDoubts > 0, to: '/admin/doubts' });
  }
  if (canExamCentre && centre.data && stats.length < 4) {
    stats.push({ key: 'exam-reqs', label: 'Exam seat requests', value: String(examReqs), warn: examReqs > 0, to: '/admin/exams?tab=centre' });
  }
  if (canReadLabs && labs.data && stats.length < 4) {
    const readyLabs = labs.data.filter((l) => l.status === 'ready').length;
    stats.push({
      key: 'labs',
      label: 'Ready labs',
      value: `${readyLabs} / ${labs.data.length}`,
      to: hasPveAdmin ? '/admin/labs' : undefined,
    });
  }

  return (
    <>
      {stats.length > 0 && (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-lg border border-line bg-surface p-4 shadow-panel sm:grid-cols-4 sm:px-6">
          {stats.slice(0, 4).map((st) => (
            <div key={st.key} className="min-w-0">
              <dt className="truncate text-xs text-ink-2">{st.label}</dt>
              <dd className={cn('data mt-1 truncate text-lg font-semibold', st.warn ? 'text-warn-ink' : 'text-ink')}>
                {st.to ? (
                  <Link to={st.to} className="hover:underline underline-offset-2">
                    {st.value}
                  </Link>
                ) : (
                  st.value
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}

      <section className="rounded-lg border border-line bg-surface shadow-panel" aria-labelledby="attention">
        <h2 id="attention" className="border-b border-line px-4 py-3 font-semibold sm:px-6">
          Needs attention
        </h2>
        {todo.length > 0 ? (
          <ul className="divide-y divide-line text-sm">
            {todo.map((t) => {
              const Icon = t.bad ? XCircle : AlertTriangle;
              const link = 'shrink-0 text-accent-ink underline underline-offset-2';
              return (
                <li key={t.key} className="flex items-start gap-3 px-4 py-3 sm:px-6">
                  <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', t.bad ? 'text-danger' : 'text-warn-ink')} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{t.text}</p>
                    {t.detail && <p className="mt-0.5 text-ink-2 [overflow-wrap:anywhere]">{t.detail}</p>}
                  </div>
                  {t.to.startsWith('#') ? (
                    <a href={t.to} className={link}>
                      {t.action}
                    </a>
                  ) : (
                    <Link to={t.to} className={link}>
                      {t.action}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="flex items-center gap-2.5 px-4 py-4 text-sm text-ink-2 sm:px-6">
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Checking your workspace…
              </>
            ) : failed ? null : (
              <>
                <CheckCircle2 className="h-4 w-4 text-ok" aria-hidden /> Nothing is waiting for you.
              </>
            )}
          </p>
        )}
        {failed && (
          <p role="alert" className="border-t border-line px-4 py-3 text-sm text-danger sm:px-6">
            Part of this couldn’t be checked, so something may be missing here. Reload the page to try again.
          </p>
        )}
      </section>
    </>
  );
}

const STATUS = {
  ok: { Icon: CheckCircle2, color: 'text-ok', word: 'Done' },
  warn: { Icon: AlertTriangle, color: 'text-warn-ink', word: 'Needs attention' },
  fail: { Icon: XCircle, color: 'text-danger', word: 'Missing' },
} as const;

const FIX_LABEL: Record<string, { fail: string; warn: string }> = {
  role: { fail: 'Create role', warn: 'Reset privileges' },
  'sdn-zone': { fail: 'Create zone', warn: 'Apply' },
};

function CheckRow({ c }: { c: ReadinessCheck }) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const fix = useMutation({
    mutationFn: () => proxmoxApi.fixReadiness(c.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['readiness'] }),
  });
  const { Icon, color, word } = STATUS[c.status];
  const label = c.status !== 'ok' ? FIX_LABEL[c.id]?.[c.status] : undefined;

  return (
    <li className="flex items-start gap-3 py-3 first:pt-0">
      <Icon className={cn('mt-0.5 h-5 w-5 shrink-0', color)} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium">
          {c.label}
          <span className="sr-only">: {word}</span>
        </p>
        <p className="text-sm text-ink-2">{c.detail}</p>
        {fix.isError && <Alert>{explain(fix.error)}</Alert>}
      </div>
      {c.fixable && label && (
        <Button size="sm" disabled={fix.isPending} onClick={() => (c.id === 'sdn-zone' ? setConfirming(true) : fix.mutate())}>
          {fix.isPending && <Loader2 className="animate-spin" />}
          {fix.isPending ? 'Working…' : label}
        </Button>
      )}
      {c.id === 'token' && c.status !== 'ok' && (
        <Button size="sm" asChild>
          <Link to="/admin/settings">Open settings</Link>
        </Button>
      )}
      {c.id === 'sdn-zone' && (
        <ConfirmDialog
          tone="day"
          open={confirming}
          onOpenChange={setConfirming}
          title="Apply Proxmox network changes?"
          body="This creates the examlab zone and applies all pending SDN changes, which reloads networking on every node. Running machines normally keep their connections, but any other unapplied SDN edits go live too."
          confirmLabel="Create and apply"
          onConfirm={() => fix.mutate()}
        />
      )}
    </li>
  );
}

const th = 'px-3 py-2 font-medium first:pl-0';
const td = 'px-3 py-2.5 first:pl-0';

function NodesTable({ nodes }: { nodes: NodeInfo[] }) {
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-line text-xs uppercase tracking-wide text-ink-2">
          <tr>
            <th scope="col" className={th}>Node</th>
            <th scope="col" className={th}>Status</th>
            <th scope="col" className={th}>CPU</th>
            <th scope="col" className={th}>Memory</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {nodes.map((n) => {
            const used = n.maxmem ? n.mem / n.maxmem : 0;
            return (
              <tr key={`${n.node}-${n.nodeId ?? ''}`}>
                <td className={cn(td, 'data font-medium')}>
                  {n.nodeName ? (
                    <>
                      <span className="font-sans">{n.nodeName}</span> <span className="text-xs text-ink-2">({n.node})</span>
                    </>
                  ) : (
                    n.node
                  )}
                </td>
                <td className={td}>
                  {n.status === 'online' ? (
                    n.schedState === 'draining' ? (
                      <span className="text-warn-ink">Draining</span>
                    ) : (
                      'Online'
                    )
                  ) : n.status === 'offline' ? (
                    <span className="text-ink-2">Offline (standby)</span>
                  ) : n.status === 'waking' ? (
                    <span className="text-warn-ink">Waking…</span>
                  ) : (
                    <span className="text-danger">{n.status}</span>
                  )}
                </td>
                <td className={cn(td, 'data')}>
                  {Math.round(n.cpu * 100)}% of {n.maxcpu}
                </td>
                <td className={td}>
                  <div className="flex items-center gap-2">
                    <span className="data whitespace-nowrap">
                      {formatBytes(n.mem)} / {formatBytes(n.maxmem)}
                    </span>
                    <Meter value={used} tone={loadTone(used)} className="hidden w-24 sm:block" />
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Flag({ on, label }: { on: boolean | null; label: string }) {
  if (on === null) return <span className="text-ink-2">n/a</span>;
  return on ? <span>{label}</span> : <span className="text-warn-ink">No</span>;
}

function TemplatesTable({ templates }: { templates: TemplateInfo[] }) {
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-line text-xs uppercase tracking-wide text-ink-2">
          <tr>
            <th scope="col" className={th}>Template</th>
            <th scope="col" className={th}>Node</th>
            <th scope="col" className={th}>Storage</th>
            <th scope="col" className={th}>Linked clones</th>
            <th scope="col" className={th}>Guest agent</th>
            <th scope="col" className={th}>Cloud-init</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {templates.map((t) => (
            <tr key={`${t.node}-${t.vmid}`}>
              <td className={td}>
                <span className="font-medium">{t.name}</span>{' '}
                <span className="data text-ink-2">
                  {t.vmid} · {t.type === 'qemu' ? 'VM' : 'CT'}
                </span>
              </td>
              <td className={cn(td, 'data')}>{t.node}</td>
              <td className={cn(td, 'data')}>{t.storages.join(', ') || '–'}</td>
              <td className={td}>
                <Flag on={t.linkedClone} label="Yes" />
              </td>
              <td className={td}>
                <Flag on={t.agent} label="On" />
              </td>
              <td className={td}>
                <Flag on={t.cloudinit} label="Yes" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
