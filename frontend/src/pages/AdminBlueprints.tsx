import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { AlertTriangle, ChevronDown, ChevronRight, Download, Loader2, Pencil, Plus, Trash2, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/machine';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { Alert, Loading } from '@/components/ui/feedback';
import { BLANK, DEFAULT_STARTER, NETWORK, STARTERS, type Draft, type Starter } from '@/lib/blueprint-starters';
import type { Blueprint, BlueprintCheck, BlueprintSpec } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';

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
  const [picking, setPicking] = useState(false);
  const start = (d: Draft) => navigate('/admin/blueprints/new', { state: { slug: d.slug, name: d.name, spec: d.spec } });

  if (list.isLoadingError)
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
        {list.data.length > 0 && (
          <Button variant="primary" aria-expanded={picking} aria-controls="bp-courses" onClick={() => setPicking((p) => !p)}>
            <Plus aria-hidden /> New blueprint
            <ChevronDown aria-hidden className={cn('transition-transform duration-150 motion-reduce:transition-none', picking && 'rotate-180')} />
          </Button>
        )}
        <Button asChild>
          <label className="cursor-pointer focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent">
          <Upload aria-hidden /> Import JSON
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
        </Button>
      </div>
      {importError && <Alert>{importError}</Alert>}

      {(picking || list.data.length === 0) && <CoursePicker empty={list.data.length === 0} onPick={start} />}

      {list.data.length > 0 && (
        <ul className="space-y-3">
          {list.data.map((b) => (
            <BlueprintCard key={b.id} b={b} />
          ))}
        </ul>
      )}
    </div>
  );
}

const GROUPS: { key: Starter['group']; label: string }[] = [
  { key: 'core', label: 'RHCSA and RHCE' },
  { key: 'specialist', label: 'Specialist exams' },
  { key: 'other', label: 'Your courses' },
];

/** Inline list of course layouts. Picking one only pre-fills the editor; nothing is saved yet. */
function CoursePicker({ empty, onPick }: { empty: boolean; onPick: (d: Draft) => void }) {
  return (
    <section id="bp-courses" aria-labelledby="bp-courses-title" className={cn(panel, 'overflow-hidden')}>
      <div className="px-5 pb-3 pt-4">
        <h2 id="bp-courses-title" className="font-semibold">
          {empty ? 'No blueprints yet. Start from a course layout' : 'Start from a course layout'}
        </h2>
        <p className="mt-1 max-w-prose text-sm text-ink-2">You’ll point each machine at your own templates before anything is saved.</p>
      </div>
      {GROUPS.map(({ key, label }) => {
        const items = STARTERS.filter((s) => s.group === key);
        if (!items.length) return null;
        return (
          <div key={key}>
            <h3 className="border-t border-line bg-surface-2 px-5 py-1.5 text-xs font-medium text-ink-2">{label}</h3>
            <ul className="divide-y divide-line">
              {items.map((s) => (
                <li key={s.code}>
                  <button
                    type="button"
                    onClick={() => onPick(s)}
                    className="group grid w-full grid-cols-[4.5rem_1fr_auto] items-baseline gap-x-4 px-5 py-2.5 text-left text-sm transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-offset-[-2px]"
                  >
                    <span className="data font-medium text-ink">{s.code}</span>
                    <span className="min-w-0">
                      <span className="block font-medium text-ink">{s.title}</span>
                      <span className="data block truncate text-xs text-ink-2">
                        {s.spec.machines.length} machines · {gib(s.spec.machines.reduce((n, x) => n + x.memory, 0))} · {s.spec.machines.map((x) => x.name).join(', ')}
                      </span>
                    </span>
                    <ChevronRight aria-hidden className="h-4 w-4 self-center text-ink-2 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-ink motion-reduce:transition-none" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      <div className="border-t border-line px-5 py-3">
        <Button size="sm" variant="ghost" className="-ml-3" onClick={() => onPick(BLANK)}>
          <Plus aria-hidden /> Blank layout
        </Button>
      </div>
    </section>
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
            {b.slug} · v{b.version} · {b.spec.machines.length} machines · {(b.spec.hours_per_vm ?? 300)}h/VM ({((b.spec.hours_per_vm ?? 300) * Math.max(1, b.spec.machines.length) * 4).toLocaleString()} pts) · {b.spec.machines.map((m) => m.name).join(', ')}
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
type Row = { name: string; template: string; templateName: string; ip: string; cores: string; memory: string; disks: string };

const toRows = (s: BlueprintSpec): Row[] =>
  s.machines.map((m) => ({
    name: m.name,
    template: String(m.template ?? ''),
    templateName: m.template_name ?? '',
    ip: m.ip ?? '',
    cores: String(m.cores ?? 1),
    memory: String(m.memory ?? 1024),
    disks: (m.extra_disks ?? []).join(', '),
  }));

const toSpec = (
  net: BlueprintSpec['network'],
  rows: Row[],
  clone: BlueprintSpec['clone'],
  autostop: string,
  hoursPerVm: string,
): BlueprintSpec => ({
  network: { ...net, addressing: net.addressing === 'per_student' ? 'per_student' : 'shared', dns: net.dns || null, gateway: net.gateway || null },
  machines: rows.map((r) => ({
    name: r.name.trim(),
    template: Number(r.template),
    ...(r.templateName && { template_name: r.templateName }),
    ip: r.ip.trim() || null,
    cores: Number(r.cores),
    memory: Number(r.memory),
    extra_disks: r.disks.split(/[,\s]+/).filter(Boolean).map(Number),
  })),
  clone,
  autostop_minutes: Number(autostop),
  hours_per_vm: Number(hoursPerVm) || 300,
});

function previewShifted(net: BlueprintSpec['network'], rows: Row[], index: number): { cidr: string; domain: string; sample: string[] } | null {
  const [baseIp, bits] = net.cidr.trim().split('/');
  const prefix = Number(bits);
  const octets = (baseIp ?? '').split('.').map(Number);
  if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255) || !Number.isInteger(prefix) || prefix < 16 || prefix > 30) return null;
  const size = 2 ** (32 - prefix);
  const baseInt = ((octets[0] * 256 + octets[1]) * 256 + octets[2]) * 256 + octets[3];
  if (baseInt % size !== 0) return null;
  const offset = index * size;
  const labNet = baseInt + offset;
  if (labNet + size > 0x1_0000_0000) return null;
  const toIp = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
  const shiftIp = (ip: string) => {
    const p = ip.trim().split('.').map(Number);
    if (p.length !== 4 || p.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return ip;
    const n = ((p[0] * 256 + p[1]) * 256 + p[2]) * 256 + p[3];
    if (n < baseInt || n >= baseInt + size) return ip;
    return toIp(n + offset);
  };
  const domain = net.domain.includes('{n}')
    ? net.domain.replace(/\{n\}/g, String(index))
    : net.domain.replace(/^([a-z][a-z0-9-]*)0(\..+)$/, `$1${index}$2`);
  const sample = rows
    .filter((r) => r.name.trim() && r.ip.trim())
    .slice(0, 4)
    .map((r) => `${r.name.trim()} ${shiftIp(r.ip)}/${prefix}`);
  return { cidr: `${toIp(labNet)}/${prefix}`, domain, sample };
}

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
    if (list.isLoadingError) return <Alert>{explain(list.error)}</Alert>;
    if (!list.data) return <Loading>Loading blueprint…</Loading>;
    const b = list.data.find((x) => String(x.id) === id);
    if (!b) return <Alert>That blueprint doesn’t exist any more.</Alert>;
    return <EditorForm key={`${b.id}-${b.version}`} initial={b} id={b.id} />;
  }
  return <EditorForm initial={fromState ?? DEFAULT_STARTER} />;
}

function EditorForm({ initial, id }: { initial: Draft; id?: number }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [slug, setSlug] = useState(initial.slug);
  const [name, setName] = useState(initial.name);
  const [net, setNet] = useState<BlueprintSpec['network']>({
    ...NETWORK,
    ...initial.spec.network,
    addressing: initial.spec.network.addressing ?? (id ? 'shared' : 'per_student'),
  });
  const [rows, setRows] = useState<Row[]>(() => toRows(initial.spec));
  const [clone, setClone] = useState<BlueprintSpec['clone']>(initial.spec.clone === 'full' ? 'full' : 'linked');
  const [autostop, setAutostop] = useState(String(initial.spec.autostop_minutes ?? 120));
  const [hoursPerVm, setHoursPerVm] = useState(String(initial.spec.hours_per_vm ?? 300));

  const spec = toSpec(net, rows, clone, autostop, hoursPerVm);
  const debounced = useDebounced(JSON.stringify(spec));
  const check = useQuery({
    queryKey: ['blueprint-check', debounced],
    queryFn: () => proxmoxApi.checkBlueprint(JSON.parse(debounced)),
    placeholderData: keepPreviousData,
  });
  const readiness = useQuery({ queryKey: ['readiness'], queryFn: () => proxmoxApi.readiness() });
  const templates = readiness.data?.templates ?? [];
  const missingTemplates = readiness.isSuccess
    ? [...new Set(spec.machines.map((m) => m.template).filter((t) => Number.isInteger(t) && t >= 100))].filter((t) => !templates.some((x) => x.vmid === t)).sort((a, b) => a - b)
    : [];
  // Temporary templates of the old kind (containers, or anything that can't snapshot): the app can rebuild these as VMs.
  const outdatedTemplates = [...new Set(spec.machines.map((m) => m.template))]
    .filter((v) => templates.some((t) => t.vmid === v && t.placeholder && (t.type === 'lxc' || !t.linkedClone)))
    .sort((a, b) => a - b);

  const save = useMutation({
    mutationFn: () => (id ? proxmoxApi.updateBlueprint(id, { name, spec }) : proxmoxApi.createBlueprint({ slug, name, spec })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['blueprints'] });
      navigate('/admin/blueprints');
    },
  });
  const saveErrors = (save.error as AxiosError<{ errors?: string[] }> | null)?.response?.data?.errors;

  const setRow = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  /** The name goes with the VMID: labs fall back to it on nodes where the VMID differs. */
  const setTemplate = (i: number, vmid: string) => setRow(i, { template: vmid, templateName: templates.find((t) => String(t.vmid) === vmid)?.name ?? '' });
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
          <Field
            label="Course hours per VM"
            id="bp-hours-vm"
            hint={`${Math.max(1, rows.length)} VM${rows.length === 1 ? '' : 's'} × ${Number(hoursPerVm) || 0} h = ${((Number(hoursPerVm) || 0) * Math.max(1, rows.length)).toLocaleString()} VM-hours (${((Number(hoursPerVm) || 0) * Math.max(1, rows.length) * 4).toLocaleString()} pts · 1 pt = 15 min)`}
          >
            <input
              id="bp-hours-vm"
              className="field data"
              inputMode="numeric"
              value={hoursPerVm}
              onChange={(e) => setHoursPerVm(e.target.value.replace(/\D/g, ''))}
            />
          </Field>
        </div>
      </Panel>

      <Panel
        title="Network"
        help={
          net.addressing === 'per_student'
            ? 'Each student gets their own isolated SDN VNet and sequential subnet (Student 1 uses the base subnet, Student 2 gets the next subnet, and so on). Proxmox provides the gateway on each VNet.'
            : 'Every lab gets its own isolated layer-2 VNet reusing the exact same addresses, with no SDN subnet on the host.'
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Addressing"
            id="bp-addressing"
            hint={
              net.addressing === 'per_student'
                ? 'Deterministic per-student subnets: 172.24.0.0/24, 172.24.1.0/24, …'
                : 'All students share one CIDR on separate layer-2 switches.'
            }
          >
            <select id="bp-addressing" className="field" value={net.addressing ?? 'shared'} onChange={(e) => setNetField('addressing', e.target.value)}>
              <option value="per_student">Per-student subnet (172.24.0.x, 172.24.1.x, …)</option>
              <option value="shared">Same subnet for every lab</option>
            </select>
          </Field>
          <Field
            label="Mode"
            id="bp-mode"
            hint={
              net.mode === 'nat'
                ? net.addressing === 'per_student'
                  ? 'Proxmox SDN enables SNAT on each student’s VNet subnet so machines can reach the internet through the VNet gateway.'
                  : 'The machine at the gateway IP also joins the host’s vmbr0 (your LAN) and must forward traffic, so students can reach that network through it.'
                : undefined
            }
          >
            <select id="bp-mode" className="field" value={net.mode} onChange={(e) => setNetField('mode', e.target.value)}>
              <option value="isolated">Isolated, no internet (like the exam)</option>
              <option value="nat">Internet through the gateway (NAT)</option>
            </select>
          </Field>
          <Field label={net.addressing === 'per_student' ? 'Base subnet (Student 1)' : 'Subnet'} id="bp-cidr">
            <input id="bp-cidr" className="field data" value={net.cidr} onChange={(e) => setNetField('cidr', e.target.value)} placeholder="172.24.0.0/24" />
          </Field>
          <Field
            label="Domain"
            id="bp-domain"
            hint={net.addressing === 'per_student' ? 'A trailing 0 (domain0.example.com) or {n} increments per student.' : undefined}
          >
            <input id="bp-domain" className="field data" value={net.domain} onChange={(e) => setNetField('domain', e.target.value)} placeholder="domain0.example.com" />
          </Field>
          <Field label="DNS server" id="bp-dns" hint="Usually the gateway (.254) or utility machine (.100).">
            <input id="bp-dns" className="field data" value={net.dns ?? ''} onChange={(e) => setNetField('dns', e.target.value)} placeholder="172.24.0.254" />
          </Field>
          <Field
            label="Gateway"
            id="bp-gw"
            hint={
              net.addressing === 'per_student'
                ? 'Assigned to each student’s Proxmox VNet (e.g. 172.24.0.254). Keep machines on different host IPs.'
                : net.mode === 'nat'
                  ? 'Required for NAT.'
                  : 'Leave empty for no default route.'
            }
          >
            <input id="bp-gw" className="field data" value={net.gateway ?? ''} onChange={(e) => setNetField('gateway', e.target.value)} placeholder="172.24.0.254" />
          </Field>
        </div>
        {net.addressing === 'per_student' && (() => {
          const p0 = previewShifted(net, rows, 0);
          const p1 = previewShifted(net, rows, 1);
          if (!p0 || !p1) return null;
          return (
            <div className="mt-4 rounded-md bg-surface-2 px-3 py-2 text-xs text-ink-2">
              <p className="font-medium text-ink">Student network sequence</p>
              <p className="data mt-1">
                Student 1: {p0.cidr} · {p0.domain}
                {p0.sample.length > 0 && ` (${p0.sample.join(', ')})`}
              </p>
              <p className="data mt-0.5">
                Student 2: {p1.cidr} · {p1.domain}
                {p1.sample.length > 0 && ` (${p1.sample.join(', ')})`}
              </p>
            </div>
          );
        })()}
      </Panel>

      <Panel title="Machines" help="Leave IP empty when configuring the network is part of the task. Extra disks (GiB, comma-separated) are for LVM, swap and Stratis tasks.">
        <datalist id="bp-templates">
          {templates.map((t) => (
            <option key={`${t.node}-${t.vmid}`} value={t.vmid}>
              {t.name} ({t.type === 'qemu' ? 'VM' : 'CT'} on {t.node})
            </option>
          ))}
        </datalist>
        <div className="relative overflow-x-auto">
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
                  <Cell w="w-24" label={`${r.name || `Machine ${i + 1}`} template VMID`} value={r.template} list="bp-templates" hint={templates.find((t) => String(t.vmid) === r.template)?.name ?? r.templateName} onChange={(v) => setTemplate(i, v.replace(/\D/g, ''))} />
                  <Cell w="w-36" label={`${r.name} IP`} value={r.ip} placeholder="student sets" onChange={(v) => setRow(i, { ip: v })} />
                  <Cell w="w-14" label={`${r.name} cores`} value={r.cores} onChange={(v) => setRow(i, { cores: v.replace(/\D/g, '') })} />
                  <Cell w="w-20" label={`${r.name} memory`} value={r.memory} onChange={(v) => setRow(i, { memory: v.replace(/\D/g, '') })} />
                  <Cell w="w-24" label={`${r.name} extra disks`} value={r.disks} placeholder="none" onChange={(v) => setRow(i, { disks: v })} />
                  <td className="py-1 pl-1 align-top">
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
          onClick={() => setRows((rs) => [...rs, { name: '', template: rs[rs.length - 1]?.template ?? '', templateName: rs[rs.length - 1]?.templateName ?? '', ip: '', cores: '1', memory: '1024', disks: '' }])}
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
            {(missingTemplates.length > 0 || outdatedTemplates.length > 0) && <PlaceholderTemplates spec={spec} missing={missingTemplates} outdated={outdatedTemplates} />}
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

const vmidList = (ids: number[]) =>
  ids.map((v, i) => (
    <span key={v}>
      {i > 0 && (i === ids.length - 1 ? ' and ' : ', ')}
      <span className="data text-ink">{v}</span>
    </span>
  ));

/** Offers to build (or rebuild) temporary VM templates, then follows the job inline so the unsaved form stays put. */
function PlaceholderTemplates({ spec, missing, outdated }: { spec: BlueprintSpec; missing: number[]; outdated: number[] }) {
  const qc = useQueryClient();
  const start = useMutation({ mutationFn: () => proxmoxApi.createPlaceholderTemplates(spec) });
  const jobId = start.data?.jobId;
  const job = useQuery({
    queryKey: ['job', jobId],
    queryFn: () => proxmoxApi.job(jobId!),
    enabled: Boolean(jobId),
    refetchInterval: (q) => (q.state.data && ['done', 'failed', 'cancelled', 'waiting_for_admin'].includes(q.state.data.status) ? false : 2000),
  });
  const status = job.data?.status;
  useEffect(() => {
    if (status === 'done') {
      qc.invalidateQueries({ queryKey: ['readiness'] });
      qc.invalidateQueries({ queryKey: ['blueprint-check'] });
    }
  }, [status, qc]);

  const running = start.isPending || Boolean(jobId && (!status || status === 'queued' || status === 'running'));
  const doneSteps = job.data?.steps.filter((s) => s.status === 'done').length ?? 0;
  const current = job.data?.steps.find((s) => s.status === 'running');

  const count = missing.length + outdated.length;
  const onlyOutdated = missing.length === 0;

  return (
    <div className="rounded-md border border-line px-3 py-3">
      <p className="font-medium">{onlyOutdated ? 'Rebuild the temporary templates as VMs' : 'No templates yet? Use temporary VMs'}</p>
      <p className="mt-1 max-w-prose text-ink-2">
        {missing.length > 0 && <>Creates a small Rocky Linux 9 VM at {vmidList(missing)}</>}
        {missing.length > 0 && outdated.length > 0 && ', and replaces the temporary containers at '}
        {onlyOutdated && <>Replaces the temporary containers at {vmidList(outdated)} with small Rocky Linux 9 VMs</>}
        {!onlyOutdated && outdated.length > 0 && vmidList(outdated)}, then turns each into a template. VM disks snapshot on any storage, so labs get their Rebuild point, and
        students get a real kernel for disk, LVM and SELinux tasks. Root password is <span className="data text-ink">atenorth</span>.
      </p>
      <p className="mt-1 max-w-prose text-ink-2">
        The node downloads the Rocky Linux 9 cloud image once (about 600 MB), so it needs internet access. Swap in your real RHEL templates before a full practice exam.
      </p>

      {start.isError && <Alert>{explain(start.error)}</Alert>}
      {status === 'done' && (
        <p role="status" className="mt-3 text-ok">
          Templates ready on <span className="data">{start.data?.node}</span> (storage <span className="data">{start.data?.storage}</span>). The check above updates in a moment.
          {start.data?.enabledImportOn && <> Disk imports are now allowed on <span className="data">{start.data.enabledImportOn}</span>.</>}
        </p>
      )}
      {(status === 'failed' || status === 'waiting_for_admin' || status === 'cancelled') && (
        <Alert>
          {job.data?.error ?? 'The job stopped.'}{' '}
          <Link to="/admin/jobs" target="_blank" className="underline">
            Open Jobs to resume it
          </Link>
          .
        </Alert>
      )}

      {status !== 'done' && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button type="button" size="sm" onClick={() => start.mutate()} disabled={running}>
            {running ? <Loader2 className="animate-spin" aria-hidden /> : <Plus aria-hidden />}
            {running ? 'Working…' : onlyOutdated ? `Replace ${count} with VMs` : `Create ${count} temporary template${count === 1 ? '' : 's'}`}
          </Button>
          {running && jobId && (
            <span role="status" className="text-ink-2">
              {current ? current.label : 'Queued'}
              {job.data && job.data.steps.length > 0 && <span className="data"> · {doneSteps} done</span>}
              {start.data?.download && doneSteps === 0 && ' (the image download takes a few minutes)'}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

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
  hint,
  first,
}: {
  w: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  list?: string;
  hint?: string;
  first?: boolean;
}) {
  return (
    <td className={cn('py-1 pr-1 align-top', first ? 'pl-0' : 'pl-1')}>
      <input aria-label={label} className={cn('field data h-8 py-0', w)} value={value} placeholder={placeholder} list={list} onChange={(e) => onChange(e.target.value)} spellCheck={false} />
      {hint && (
        <span className={cn('data block truncate text-xs text-ink-2', w)} title={hint}>
          {hint}
        </span>
      )}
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
