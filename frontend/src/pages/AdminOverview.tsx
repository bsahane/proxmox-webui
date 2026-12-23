import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/machine';
import { formatBytes } from '@/lib/lab';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { Alert, Loading, Section } from '@/pages/Admin';
import type { NodeInfo, ReadinessCheck, TemplateInfo } from '@/types/proxmox';

export default function AdminOverview() {
  const q = useQuery({ queryKey: ['readiness'], queryFn: () => proxmoxApi.readiness() });

  if (q.isError)
    return (
      <div className="mt-6">
        <Alert>{explain(q.error)}</Alert>
      </div>
    );
  if (!q.data) return <Loading>Checking Proxmox…</Loading>;

  const { checks, templates, nodes } = q.data;
  const todo = checks.filter((c) => c.status !== 'ok').length;

  return (
    <div className="mt-6 space-y-6">
      <Section
        title="Setup checklist"
        current={todo ? `${todo} to do` : 'All set'}
        help="What Proxmox needs before labs can be created for students. Checked live against Proxmox each time you open this page."
      >
        <ul className="divide-y divide-line">
          {checks.map((c) => (
            <CheckRow key={c.id} c={c} />
          ))}
        </ul>
        <Button variant="ghost" size="sm" className="mt-3" onClick={() => q.refetch()} disabled={q.isFetching}>
          <RefreshCw className={cn(q.isFetching && 'animate-spin')} aria-hidden />
          Check again
        </Button>
      </Section>

      <Section
        title="Nodes"
        current={
          <Link to="/admin/nodes" className="text-accent-ink underline underline-offset-2">
            {nodes.filter((n) => n.status === 'online').length} of {nodes.length} online · Manage nodes
          </Link>
        }
        help="Memory across online Proxmox servers determines how many labs can run simultaneously. Extra nodes can wake and power off automatically."
      >
        <NodesTable nodes={nodes} />
      </Section>

      <Section
        title="Templates"
        current={`${templates.length} found`}
        help="Lab machines are cloned from these. Linked clones take seconds and almost no disk; the guest agent lets the app check machines later without a network path."
      >
        {templates.length ? <TemplatesTable templates={templates} /> : <p className="text-sm text-ink-2">No templates yet.</p>}
      </Section>
    </div>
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
                  <span className="hidden h-1.5 w-24 overflow-hidden rounded-full bg-surface-2 sm:block" aria-hidden>
                    <span className={cn('block h-full', used > 0.85 ? 'bg-danger' : 'bg-accent')} style={{ width: `${Math.round(used * 100)}%` }} />
                  </span>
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
