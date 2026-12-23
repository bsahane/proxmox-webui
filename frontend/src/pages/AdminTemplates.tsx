import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Layers, Loader2, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { pushToast } from '@/lib/ui-store';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { Alert, Loading } from '@/pages/Admin';
import { Modal } from '@/pages/AdminStudents';
import type { Blueprint, BlueprintMachine, TemplateInfo } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const th = 'px-3 py-2.5 font-medium';
const td = 'px-3 py-2.5 align-top';

/** Mirrors matchTemplateOnNode on the backend: VMID on that node first, then template_name fallback. */
function uses(m: BlueprintMachine, t: TemplateInfo, all: TemplateInfo[]): boolean {
  const onNode = all.filter((x) => x.node === t.node);
  const byVmid = onNode.find((x) => x.vmid === m.template);
  if (byVmid) return byVmid.vmid === t.vmid;
  return Boolean(m.template_name && m.template_name.trim().toLowerCase() === t.name.trim().toLowerCase());
}

const exactMatch = (m: BlueprintMachine, t: TemplateInfo) =>
  m.template === t.vmid && m.template_name?.trim().toLowerCase() === t.name.trim().toLowerCase();

export default function AdminTemplates() {
  const readiness = useQuery({ queryKey: ['readiness'], queryFn: () => proxmoxApi.readiness() });
  const blueprints = useQuery({ queryKey: ['blueprints'], queryFn: () => proxmoxApi.blueprints() });
  const error = readiness.error ?? blueprints.error;

  if (error)
    return (
      <div className="mt-6">
        <Alert>{explain(error)}</Alert>
      </div>
    );
  if (!readiness.data || !blueprints.data) return <Loading>Loading templates…</Loading>;
  const { templates } = readiness.data;

  return (
    <div className="mt-6 space-y-4">
      <p className="max-w-prose text-ink-2">
        Templates are the machines blueprints clone for each student. Prepare a VM or container the way students should find it, turn it into a template here, then set it on
        your blueprints. To save a whole lab at once, select it under{' '}
        <Link to="/admin/labs" className="underline hover:text-ink">
          Labs
        </Link>{' '}
        and choose Save as blueprint.
      </p>
      <NewTemplate />

      {templates.length === 0 ? (
        <p className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>No templates yet. Create one from a machine you’ve prepared.</p>
      ) : (
        <div className={cn(panel, 'relative overflow-x-auto')}>
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2">
              <tr>
                <th scope="col" className={cn(th, 'pl-5')}>Template</th>
                <th scope="col" className={th}>Node</th>
                <th scope="col" className={th}>Cloning</th>
                <th scope="col" className={th}>Used by</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {templates.map((t) => {
                const usedBy = blueprints.data.filter((b) => b.spec.machines.some((m) => uses(m, t, templates)));
                const missing = [t.agent === false && 'no guest agent', t.cloudinit === false && 'no cloud-init'].filter(Boolean);
                return (
                  <tr key={`${t.node}-${t.vmid}`}>
                    <td className={cn(td, 'pl-5')}>
                      <span className="data font-medium">{t.name}</span>
                      <span className="block text-xs text-ink-2">
                        <span className="data">{t.vmid}</span> · {t.type === 'qemu' ? 'VM' : 'Container'}
                        {t.placeholder && ' · temporary'}
                      </span>
                    </td>
                    <td className={cn(td, 'data')}>{t.node}</td>
                    <td className={td}>
                      {t.linkedClone ? 'Linked' : 'Full copies only'}
                      {missing.length > 0 && <span className="block text-xs text-warn-ink">{missing.join(', ')}</span>}
                    </td>
                    <td className={td}>
                      {usedBy.length === 0 ? (
                        <span className="text-ink-2">None</span>
                      ) : (
                        usedBy.map((b) => (
                          <Link key={b.id} to={`/admin/blueprints/${b.id}`} className="data mr-2 underline hover:text-ink">
                            {b.slug}
                          </Link>
                        ))
                      )}
                    </td>
                    <td className={cn(td, 'pr-5 text-right')}>
                      {blueprints.data.length > 0 && <SetTemplate t={t} blueprints={blueprints.data} templates={templates} />}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ── Create ─────────────────────────────────────────────────────────────── */

function NewTemplate() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState('');
  const [name, setName] = useState('');
  const sources = useQuery({ queryKey: ['template-sources'], queryFn: () => proxmoxApi.templateSources(), enabled: open });
  const guests = sources.data?.guests ?? [];
  const picked = guests.find((g) => `${g.node}/${g.vmid}` === source);
  const create = useMutation({
    mutationFn: () => proxmoxApi.createTemplate({ node: picked!.node, vmid: picked!.vmid, name }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['jobs'] });
      navigate('/admin/jobs');
    },
  });
  const running = picked && picked.status !== 'stopped';

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        create.reset();
      }}
      title="Create a template"
      trigger={
        <Button variant="primary">
          <Plus aria-hidden /> New template
        </Button>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (picked && !running) create.mutate();
        }}
      >
        <div>
          <label htmlFor="tpl-source" className="field-label">
            Copy from
          </label>
          <select
            id="tpl-source"
            className="field"
            required
            value={source}
            disabled={!sources.data}
            aria-describedby="tpl-source-hint"
            onChange={(e) => {
              setSource(e.target.value);
              create.reset();
            }}
          >
            <option value="">{sources.isPending ? 'Loading machines…' : 'Pick a VM or container'}</option>
            {guests.map((g) => (
              <option key={`${g.node}/${g.vmid}`} value={`${g.node}/${g.vmid}`}>
                {g.name} ({g.vmid}) on {g.node}
                {g.pool ? ` · ${g.pool}` : ''}
                {g.status !== 'stopped' ? ` · ${g.status}` : ''}
              </option>
            ))}
          </select>
          <p id="tpl-source-hint" className={cn('mt-1 text-xs', running ? 'text-warn-ink' : 'text-ink-2')}>
            {running ? `${picked.name} is ${picked.status}. Shut it down first, so the copied disks are consistent.` : 'The original isn’t changed; the template is a full copy.'}
          </p>
          {sources.data && sources.data.unreachable.length > 0 && (
            <p className="mt-1 text-xs text-warn-ink">Couldn’t read {sources.data.unreachable.join(', ')}, so its machines aren’t listed.</p>
          )}
        </div>
        <div>
          <label htmlFor="tpl-name" className="field-label">
            Template name
          </label>
          <input
            id="tpl-name"
            className="field data"
            required
            maxLength={63}
            pattern="[a-z0-9]([a-z0-9\-]*[a-z0-9])?"
            title="Letters, digits and -, starting and ending with a letter or digit"
            placeholder="tpl-rhel9-server"
            spellCheck={false}
            value={name}
            onChange={(e) => setName(e.target.value.toLowerCase())}
          />
        </div>
        <p className="text-sm text-ink-2">Everything on its disks reaches every student: remove personal files, passwords, SSH keys and subscriptions first.</p>
        {sources.isError && <Alert>{explain(sources.error)}</Alert>}
        {create.isError && <Alert>{explain(create.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!picked || running || create.isPending}>
            {create.isPending && <Loader2 className="animate-spin" aria-hidden />}
            Create template
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ── Set on a blueprint ─────────────────────────────────────────────────── */

function SetTemplate({ t, blueprints, templates }: { t: TemplateInfo; blueprints: Blueprint[]; templates: TemplateInfo[] }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [id, setId] = useState(blueprints[0].id);
  const [names, setNames] = useState<Set<string>>(new Set());
  const bp = blueprints.find((b) => b.id === id) ?? blueprints[0];
  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.updateBlueprint(bp.id, {
        name: bp.name,
        spec: { ...bp.spec, machines: bp.spec.machines.map((m) => (names.has(m.name) ? { ...m, template: t.vmid, template_name: t.name } : m)) },
      }),
    onSuccess: (b) => {
      qc.invalidateQueries({ queryKey: ['blueprints'] });
      pushToast({ title: `${t.name} set on ${b.slug}`, detail: 'New labs use it. Re-provision existing labs to update them.' });
      setOpen(false);
    },
  });

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setNames(new Set());
        save.reset();
      }}
      title={`Set ${t.name} on a blueprint`}
      trigger={
        <Button size="sm" aria-label={`Set ${t.name} on a blueprint`}>
          <Layers aria-hidden /> Set on blueprint
        </Button>
      }
    >
      <form
        className="space-y-4 text-left"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div>
          <label htmlFor="set-bp" className="field-label">
            Blueprint
          </label>
          <select
            id="set-bp"
            className="field"
            value={bp.id}
            onChange={(e) => {
              setId(Number(e.target.value));
              setNames(new Set());
            }}
          >
            {blueprints.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} ({b.slug})
              </option>
            ))}
          </select>
        </div>
        <fieldset>
          <legend className="field-label">Machines that clone this template</legend>
          <ul className="space-y-1.5">
            {bp.spec.machines.map((m) => {
              const alreadyExact = exactMatch(m, t);
              const matchedHere = uses(m, t, templates);
              return (
                <li key={m.name}>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={alreadyExact || names.has(m.name)}
                      disabled={alreadyExact}
                      onChange={() => {
                        const next = new Set(names);
                        if (!next.delete(m.name)) next.add(m.name);
                        setNames(next);
                      }}
                    />
                    <span className="data font-medium">{m.name}</span>
                    <span className="text-ink-2">
                      {alreadyExact
                        ? 'uses it already'
                        : matchedHere
                          ? m.template === t.vmid
                            ? 'uses this ID (set to also save name)'
                            : `matched by name (primary ID ${m.template})`
                          : `now ${m.template_name ? `${m.template_name} (${m.template})` : m.template}`}
                      {m.extra_disks.length > 0 && ` · adds ${m.extra_disks.length} extra disk${m.extra_disks.length === 1 ? '' : 's'}`}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
        <p className="text-sm text-ink-2">All templates in one blueprint must be on the same node. Labs that already exist keep their machines until you re-provision them.</p>
        {save.isError && <Alert>{explain(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={names.size === 0 || save.isPending}>
            {save.isPending && <Loader2 className="animate-spin" aria-hidden />}
            Set template
          </Button>
        </div>
      </form>
    </Modal>
  );
}
