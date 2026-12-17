import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { AlertTriangle, Download, Loader2, Pencil, Plus, Trash2, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/machine';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { Alert, Loading } from '@/pages/Admin';
import type { Blueprint, BlueprintCheck, BlueprintSpec } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';

/* ── Starters ───────────────────────────────────────────────────────────── */

// Template VMIDs are placeholders: point them at your own templates before provisioning.
const NETWORK: BlueprintSpec['network'] = { mode: 'isolated', cidr: '172.25.250.0/24', domain: 'lab.example.com', dns: '172.25.250.254', gateway: null };
const utility = { name: 'utility', template: 9100, ip: '172.25.250.254', cores: 1, memory: 256, extra_disks: [] };

type Draft = { slug: string; name: string; spec: BlueprintSpec };

const STARTERS: Record<string, Draft> = {
  rhcsa9: {
    slug: 'rhcsa9',
    name: 'RHCSA (EX200), RHEL 9',
    spec: {
      network: NETWORK,
      machines: [
        utility,
        { name: 'workstation', template: 9001, ip: '172.25.250.9', cores: 2, memory: 4096, extra_disks: [] },
        { name: 'servera', template: 9000, ip: '172.25.250.10', cores: 2, memory: 2048, extra_disks: [] },
        { name: 'serverb', template: 9000, ip: null, cores: 2, memory: 2048, extra_disks: [5, 5] },
      ],
      clone: 'linked',
      autostop_minutes: 120,
    },
  },
  rhce9: {
    slug: 'rhce9',
    name: 'RHCE (EX294), RHEL 9',
    spec: {
      network: NETWORK,
      machines: [
        utility,
        { name: 'control', template: 9000, ip: '172.25.250.20', cores: 2, memory: 2048, extra_disks: [] },
        ...[1, 2, 3, 4, 5].map((n) => ({ name: `node${n}`, template: 9000, ip: `172.25.250.${20 + n}`, cores: 1, memory: 1024, extra_disks: [] })),
      ],
      clone: 'linked',
      autostop_minutes: 120,
    },
  },
};

function exportBlueprint(b: Draft) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ slug: b.slug, name: b.name, spec: b.spec }, null, 2) + '\n'], { type: 'application/json' }));
  a.download = `${b.slug || 'blueprint'}.blueprint.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

const gib = (mib: number) => `${(mib / 1024).toFixed(mib % 1024 ? 1 : 0)} GiB`;

/* ── List ───────────────────────────────────────────────────────────────── */

export default function AdminBlueprints() {
  const navigate = useNavigate();
  const list = useQuery({ queryKey: ['blueprints'], queryFn: () => proxmoxApi.blueprints() });
  const [importError, setImportError] = useState<string | null>(null);

  if (list.isError)
    return (
      <div className="mt-6">
        <Alert>{explain(list.error)}</Alert>
      </div>
    );
  if (!list.data) return <Loading>Loading blueprints…</Loading>;

  return (
    <div className="mt-6 space-y-4">
      <p className="text-ink-2">A blueprint is a course layout: which templates, hostnames and IPs every student’s lab gets.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => navigate('/admin/blueprints/new', { state: STARTERS.rhcsa9 })}>
          <Plus aria-hidden /> RHCSA starter
        </Button>
        <Button onClick={() => navigate('/admin/blueprints/new', { state: STARTERS.rhce9 })}>
          <Plus aria-hidden /> RHCE starter
        </Button>
        <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-md px-4 text-sm font-medium text-ink-2 hover:bg-surface-2 hover:text-ink">
          <Upload className="h-4 w-4" aria-hidden /> Import JSON
          <input
            type="file"
            accept=".json,application/json"
            className="sr-only"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              try {
                const b = JSON.parse(await f.text());
                if (!b?.spec?.machines) throw new Error();
                setImportError(null);
                navigate('/admin/blueprints/new', { state: { slug: String(b.slug ?? ''), name: String(b.name ?? ''), spec: b.spec } });
              } catch {
                setImportError(`${f.name} isn’t a blueprint file (expected JSON with name and spec.machines).`);
              }
            }}
          />
        </label>
      </div>
      {importError && <Alert>{importError}</Alert>}

      {list.data.length === 0 ? (
        <p className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>No blueprints yet. Start from the RHCSA or RHCE layout and point it at your templates.</p>
      ) : (
        <ul className="space-y-3">
          {list.data.map((b) => (
            <BlueprintCard key={b.id} b={b} />
          ))}
        </ul>
      )}
    </div>
  );
}

function BlueprintCard({ b }: { b: Blueprint }) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const check = useQuery({ queryKey: ['blueprint-check', b.id, b.version], queryFn: () => proxmoxApi.checkBlueprint(b.spec) });
  const del = useMutation({ mutationFn: () => proxmoxApi.deleteBlueprint(b.id), onSuccess: () => qc.invalidateQueries({ queryKey: ['blueprints'] }) });

  return (
    <li className={cn(panel, 'p-5')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">{b.name}</h2>
          <p className="data text-sm text-ink-2">
            {b.slug} · v{b.version} · {b.spec.machines.length} machines · {b.spec.machines.map((m) => m.name).join(', ')}
          </p>
        </div>
        <div className="flex gap-1">
          <Button size="sm" asChild>
            <Link to={`/admin/blueprints/${b.id}`}>
              <Pencil aria-hidden /> Edit
            </Link>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => exportBlueprint(b)}>
            <Download aria-hidden /> Export
          </Button>
          <Button size="icon" variant="ghost" aria-label={`Delete ${b.name}`} disabled={del.isPending} onClick={() => setConfirming(true)}>
            <Trash2 aria-hidden />
          </Button>
        </div>
      </div>
      {check.data && <CheckSummary c={check.data} />}
      {check.isError && <Alert>{explain(check.error)}</Alert>}
      {del.isError && <Alert>{explain(del.error)}</Alert>}
      <ConfirmDialog
        tone="day"
        open={confirming}
        onOpenChange={setConfirming}
        title={`Delete “${b.name}”?`}
        body="The layout is removed from Exam Lab. Nothing in Proxmox changes. Export it first if you may want it back."
        confirmLabel="Delete blueprint"
        onConfirm={() => del.mutate()}
      />
    </li>
  );
}

function CheckSummary({ c }: { c: BlueprintCheck }) {
  return (
    <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm">
      <span>{gib(c.memoryMiB)} per lab</span>
      {c.capacity.map((n) => (
        <span key={n.node}>
          <span className="data">{n.node}</span>: fits <strong>{n.fitsNow}</strong> running now, {n.fitsEmpty} when empty
          {!n.templatesHere && <span className="text-ink-2"> (templates not here)</span>}
        </span>
      ))}
      {c.warnings.length > 0 && (
        <span className="flex items-center gap-1 text-warn-ink">
          <AlertTriangle className="h-4 w-4" aria-hidden /> {c.warnings.length} warning{c.warnings.length === 1 ? '' : 's'}
        </span>
      )}
    </div>
  );
}

/* ── Editor ─────────────────────────────────────────────────────────────── */

/** Form rows keep raw strings so half-typed numbers don't jump around; toSpec converts. */
type Row = { name: string; template: string; ip: string; cores: string; memory: string; disks: string };

const toRows = (s: BlueprintSpec): Row[] =>
  s.machines.map((m) => ({
    name: m.name,
    template: String(m.template ?? ''),
    ip: m.ip ?? '',
    cores: String(m.cores ?? 1),
    memory: String(m.memory ?? 1024),
    disks: (m.extra_disks ?? []).join(', '),
  }));

const toSpec = (net: BlueprintSpec['network'], rows: Row[], clone: BlueprintSpec['clone'], autostop: string): BlueprintSpec => ({
  network: { ...net, dns: net.dns || null, gateway: net.gateway || null },
  machines: rows.map((r) => ({
    name: r.name.trim(),
    template: Number(r.template),
    ip: r.ip.trim() || null,
    cores: Number(r.cores),
    memory: Number(r.memory),
    extra_disks: r.disks.split(/[,\s]+/).filter(Boolean).map(Number),
  })),
  clone,
  autostop_minutes: Number(autostop),
});

function useDebounced<T>(value: T, ms = 400): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

export function BlueprintEditor() {
  const { id } = useParams();
  const list = useQuery({ queryKey: ['blueprints'], queryFn: () => proxmoxApi.blueprints(), enabled: Boolean(id) });
  const fromState = useLocation().state as Draft | null;

  if (id) {
    if (list.isError) return <Alert>{explain(list.error)}</Alert>;
    if (!list.data) return <Loading>Loading blueprint…</Loading>;
    const b = list.data.find((x) => String(x.id) === id);
    if (!b) return <Alert>That blueprint doesn’t exist any more.</Alert>;
    return <EditorForm key={`${b.id}-${b.version}`} initial={b} id={b.id} />;
  }
  return <EditorForm initial={fromState ?? STARTERS.rhcsa9} />;
}

function EditorForm({ initial, id }: { initial: Draft; id?: number }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [slug, setSlug] = useState(initial.slug);
  const [name, setName] = useState(initial.name);
  const [net, setNet] = useState<BlueprintSpec['network']>({ ...NETWORK, ...initial.spec.network });
  const [rows, setRows] = useState<Row[]>(() => toRows(initial.spec));
  const [clone, setClone] = useState<BlueprintSpec['clone']>(initial.spec.clone === 'full' ? 'full' : 'linked');
  const [autostop, setAutostop] = useState(String(initial.spec.autostop_minutes ?? 120));

  const spec = toSpec(net, rows, clone, autostop);
  const debounced = useDebounced(JSON.stringify(spec));
  const check = useQuery({
    queryKey: ['blueprint-check', debounced],
    queryFn: () => proxmoxApi.checkBlueprint(JSON.parse(debounced)),
    placeholderData: keepPreviousData,
  });
  const templates = useQuery({ queryKey: ['readiness'], queryFn: () => proxmoxApi.readiness() }).data?.templates ?? [];

  const save = useMutation({
    mutationFn: () => (id ? proxmoxApi.updateBlueprint(id, { name, spec }) : proxmoxApi.createBlueprint({ slug, name, spec })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['blueprints'] });
      navigate('/admin/blueprints');
    },
  });
  const saveErrors = (save.error as AxiosError<{ errors?: string[] }> | null)?.response?.data?.errors;

  const setRow = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const setNetField = (k: keyof BlueprintSpec['network'], v: string) => setNet((n) => ({ ...n, [k]: v }));

  return (
    <form
      className="mt-6 space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="flex items-baseline justify-between">
        <h2 className="text-lg font-semibold">{id ? `Edit ${initial.name}` : 'New blueprint'}</h2>
        <Link to="/admin/blueprints" className="text-sm text-ink-2 hover:text-ink">
          Back to blueprints
        </Link>
      </div>

      <Panel title="Details">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" id="bp-name">
            <input id="bp-name" className="field" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
          </Field>
          <Field label="Short name" id="bp-slug" hint={id ? 'Fixed once created: labs and pools are named after it.' : 'Becomes part of each student’s pool name.'}>
            <input
              id="bp-slug"
              className="field data"
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase())}
              disabled={Boolean(id)}
              pattern="[a-z][a-z0-9\-]{1,23}"
              required
            />
          </Field>
          <Field label="Clones" id="bp-clone" hint="Linked clones take seconds and almost no disk.">
            <select id="bp-clone" className="field" value={clone} onChange={(e) => setClone(e.target.value as BlueprintSpec['clone'])}>
              <option value="linked">Linked (recommended)</option>
              <option value="full">Full copies</option>
            </select>
          </Field>
          <Field label="Auto-stop after (minutes)" id="bp-autostop">
            <input id="bp-autostop" className="field data" inputMode="numeric" value={autostop} onChange={(e) => setAutostop(e.target.value.replace(/\D/g, ''))} />
          </Field>
        </div>
      </Panel>

      <Panel title="Network" help="Every lab gets its own isolated copy of this network, so all students can use the same addresses.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Mode"
            id="bp-mode"
            hint={net.mode === 'nat' ? 'The machine at the gateway IP also joins the host’s vmbr0 (your LAN) and must forward traffic, so students can reach that network through it.' : undefined}
          >
            <select id="bp-mode" className="field" value={net.mode} onChange={(e) => setNetField('mode', e.target.value)}>
              <option value="isolated">Isolated, no internet (like the exam)</option>
              <option value="nat">Internet through the gateway (NAT)</option>
            </select>
          </Field>
          <Field label="Subnet" id="bp-cidr">
            <input id="bp-cidr" className="field data" value={net.cidr} onChange={(e) => setNetField('cidr', e.target.value)} placeholder="172.25.250.0/24" />
          </Field>
          <Field label="Domain" id="bp-domain">
            <input id="bp-domain" className="field data" value={net.domain} onChange={(e) => setNetField('domain', e.target.value)} placeholder="lab.example.com" />
          </Field>
          <Field label="DNS server" id="bp-dns" hint="Usually the utility machine.">
            <input id="bp-dns" className="field data" value={net.dns ?? ''} onChange={(e) => setNetField('dns', e.target.value)} />
          </Field>
          <Field label="Gateway" id="bp-gw" hint={net.mode === 'nat' ? 'Required for NAT.' : 'Leave empty for no default route.'}>
            <input id="bp-gw" className="field data" value={net.gateway ?? ''} onChange={(e) => setNetField('gateway', e.target.value)} />
          </Field>
        </div>
      </Panel>

      <Panel title="Machines" help="Leave IP empty when configuring the network is part of the task. Extra disks (GiB, comma-separated) are for LVM, swap and Stratis tasks.">
        <datalist id="bp-templates">
          {templates.map((t) => (
            <option key={t.vmid} value={t.vmid}>
              {t.name} ({t.type === 'qemu' ? 'VM' : 'CT'} on {t.node})
            </option>
          ))}
        </datalist>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-ink-2">
              <tr>
                {['Hostname', 'Template', 'IP', 'Cores', 'Memory (MiB)', 'Extra disks'].map((h) => (
                  <th key={h} scope="col" className="px-1 pb-1.5 font-medium first:pl-0">
                    {h}
                  </th>
                ))}
                <th scope="col">
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <Cell w="w-32" first label={`Machine ${i + 1} hostname`} value={r.name} onChange={(v) => setRow(i, { name: v.toLowerCase() })} />
                  <Cell w="w-24" label={`${r.name || `Machine ${i + 1}`} template VMID`} value={r.template} list="bp-templates" onChange={(v) => setRow(i, { template: v.replace(/\D/g, '') })} />
                  <Cell w="w-36" label={`${r.name} IP`} value={r.ip} placeholder="student sets" onChange={(v) => setRow(i, { ip: v })} />
                  <Cell w="w-14" label={`${r.name} cores`} value={r.cores} onChange={(v) => setRow(i, { cores: v.replace(/\D/g, '') })} />
                  <Cell w="w-20" label={`${r.name} memory`} value={r.memory} onChange={(v) => setRow(i, { memory: v.replace(/\D/g, '') })} />
                  <Cell w="w-24" label={`${r.name} extra disks`} value={r.disks} placeholder="none" onChange={(v) => setRow(i, { disks: v })} />
                  <td className="py-1 pl-1">
                    <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${r.name || `machine ${i + 1}`}`} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                      <X aria-hidden />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="mt-2"
          onClick={() => setRows((rs) => [...rs, { name: '', template: rs[rs.length - 1]?.template ?? '', ip: '', cores: '1', memory: '1024', disks: '' }])}
        >
          <Plus aria-hidden /> Add machine
        </Button>
      </Panel>

      <Panel title="Check" help="Updates as you type, against the templates and nodes in Proxmox right now.">
        {!check.data ? (
          <Loading>Checking…</Loading>
        ) : (
          <div className="space-y-3 text-sm">
            {check.data.errors.length > 0 ? (
              <Issues tone="danger" title="Fix before saving" items={check.data.errors} />
            ) : (
              <p className="text-ok">Layout is valid.</p>
            )}
            {check.data.warnings.length > 0 && <Issues tone="warn" title="Fix before provisioning" items={check.data.warnings} />}
            <CheckSummary c={check.data} />
          </div>
        )}
      </Panel>

      {save.isError && (
        <Alert>
          {explain(save.error)}
          {saveErrors && (
            <ul className="mt-1 list-disc pl-4">
              {saveErrors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => exportBlueprint({ slug, name, spec })}>
          <Download aria-hidden /> Export JSON
        </Button>
        <Button type="button" onClick={() => navigate('/admin/blueprints')}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending && <Loader2 className="animate-spin" />}
          {id ? 'Save changes' : 'Create blueprint'}
        </Button>
      </div>
    </form>
  );
}

/* ── Bits ───────────────────────────────────────────────────────────────── */

function Panel({ title, help, children }: { title: string; help?: string; children: ReactNode }) {
  return (
    <section className={cn(panel, 'p-5')} aria-label={title}>
      <h3 className="font-semibold">{title}</h3>
      {help && <p className="mt-1 max-w-prose text-sm text-ink-2">{help}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Field({ label, id, hint, children }: { label: string; id: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      {children}
      {hint && <p className="mt-1 text-xs text-ink-2">{hint}</p>}
    </div>
  );
}

function Cell({
  w,
  label,
  value,
  onChange,
  placeholder,
  list,
  first,
}: {
  w: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  list?: string;
  first?: boolean;
}) {
  return (
    <td className={cn('py-1 pr-1', first ? 'pl-0' : 'pl-1')}>
      <input aria-label={label} className={cn('field data h-8 py-0', w)} value={value} placeholder={placeholder} list={list} onChange={(e) => onChange(e.target.value)} spellCheck={false} />
    </td>
  );
}

function Issues({ tone, title, items }: { tone: 'danger' | 'warn'; title: string; items: string[] }) {
  return (
    <div className={cn('rounded-md px-3 py-2', tone === 'danger' ? 'bg-danger-soft text-danger' : 'bg-warn-soft text-warn-ink')}>
      <p className="font-medium">{title}</p>
      <ul className="mt-1 list-disc pl-4">
        {items.map((i) => (
          <li key={i}>{i}</li>
        ))}
      </ul>
    </div>
  );
}
