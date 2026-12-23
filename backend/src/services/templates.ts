import { query } from '../database/index.js';
import { insertBlueprint, type BlueprintSpec } from './blueprints.js';
import { defineJob } from './jobs.js';
import { UPLINK_BRIDGE, clientForLab, editNic } from './labs.js';
import { asNodeClient, listNodes } from './nodes.js';
import { asAdmin, pveError, waitTask, type AdminSession, type Pve } from './proxmox.js';

/**
 * Turn machines an admin has prepared into Proxmox templates that blueprints can clone.
 *
 * Always works on a full copy: converting in place can't be undone in Proxmox, and lab machines
 * are linked clones that belong to a student. The source is only read. Capturing a whole lab also
 * saves a blueprint pointing at the new templates.
 */

export const TEMPLATE_TAG = 'examlab-template';
// Same rule as Proxmox guest names, minus dots, so the name also works as a container hostname.
export const TEMPLATE_NAME_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

type GuestType = 'qemu' | 'lxc';
type Config = Record<string, unknown>;

export interface FleetGuest {
  vmid: number;
  name: string;
  type: GuestType;
  status: string;
  template: boolean;
  pool: string | null;
  node: string; // node slug, or the Proxmox node name when no nodes are registered
  pveNode: string;
  nodeId: number | null;
}

export interface CaptureItem {
  source: number;
  sourceName: string;
  type: GuestType;
  name: string;
  /** VMID of the copy. Recorded just before cloning, so a resumed job finds it again. */
  target?: number;
}

export interface CapturePayload {
  summary: string;
  labIds: number[];
  nodeId: number | null;
  pveNode: string;
  items: CaptureItem[];
  /** For a whole lab: the blueprint to save once its templates exist. items[i] belongs to spec.machines[i]. */
  blueprint?: { slug: string; name: string; spec: BlueprintSpec };
}

/** Every VM and container on the online nodes, plus the names of online nodes that didn't answer. */
export async function fleetGuests(session: Pick<AdminSession, 'ticket' | 'csrf'>): Promise<{ guests: FleetGuest[]; unreachable: string[] }> {
  const read = async (api: Pve, node?: { id: number; slug: string; pve_node: string }): Promise<FleetGuest[]> =>
    ((await api.get('cluster/resources', { params: { type: 'vm' } })).data.data as Record<string, any>[])
      .filter((g) => !node || g.node === node.pve_node)
      .map((g) => ({
        vmid: g.vmid,
        name: g.name ?? String(g.vmid),
        type: g.type,
        status: g.status,
        template: Boolean(g.template),
        pool: g.pool ?? null,
        node: node?.slug ?? g.node,
        pveNode: g.node,
        nodeId: node?.id ?? null,
      }));

  const nodes = await listNodes();
  if (!nodes.length) return { guests: await read(asAdmin(session)), unreachable: [] };
  const unreachable: string[] = [];
  const lists = await Promise.all(
    nodes
      .filter((n) => n.power_state === 'online')
      .map(async (n) => {
        try {
          // The primary's saved token may be the narrow auto-stop one, which can't see pools; the admin's ticket can.
          return await read(n.is_primary ? asAdmin(session) : asNodeClient(n), n);
        } catch {
          unreachable.push(n.name);
          return [];
        }
      }),
  );
  return { guests: lists.flat().sort((a, b) => a.node.localeCompare(b.node) || a.vmid - b.vmid), unreachable };
}

/**
 * Settings the copy must not pass on to labs: the source's tags, extra NICs, addresses, VLANs, and
 * flags that would auto-start a lab machine or block deleting it. net0 moves off the source lab's
 * network, which disappears with that lab.
 */
export function templateCleanup(type: GuestType, current: Config): { params: Record<string, string>; remove: string[] } {
  const params: Record<string, string> = { tags: TEMPLATE_TAG };
  if (current.net0) {
    const drop: Record<string, null> = type === 'lxc' ? { ip: null, gw: null, ip6: null, gw6: null } : {};
    params.net0 = editNic(String(current.net0), '', { bridge: UPLINK_BRIDGE, tag: null, trunks: null, ...drop });
  }
  const remove = Object.keys(current).filter(
    (k) => /^(net[1-9]\d*|ipconfig\d+)$/.test(k) || ['nameserver', 'searchdomain', 'onboot', 'protection'].includes(k),
  );
  return { params, remove };
}

/** The lab's layout, cloning from the captured templates. Extra disks are already inside them, so they aren't added again. */
export function capturedSpec(spec: BlueprintSpec, items: Pick<CaptureItem, 'name' | 'target'>[]): BlueprintSpec {
  return {
    ...spec,
    machines: spec.machines.map((m, i) => {
      const { target, name } = items[i] ?? {};
      if (!target || !name) throw new Error(`${m.name} has no captured template.`);
      return { ...m, template: target, template_name: name, extra_disks: [] };
    }),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The guest's config once any clone lock clears, or null if there's no such guest. */
async function settledConfig(api: Pve, node: string, type: GuestType, vmid: number): Promise<Config | null> {
  const deadline = Date.now() + 90 * 60_000;
  for (;;) {
    const list: { vmid: number | string }[] = (await api.get(`nodes/${node}/${type}`)).data.data;
    if (!list.some((g) => Number(g.vmid) === vmid)) return null;
    const cfg: Config = (await api.get(`nodes/${node}/${type}/${vmid}/config`)).data.data;
    if (!cfg.lock) return cfg;
    if (Date.now() > deadline) throw new Error(`${vmid} is still locked (${cfg.lock}) after 90 min.`);
    await sleep(2000);
  }
}

defineJob('capture-template', async (ctx) => {
  const p = ctx.job.payload as unknown as CapturePayload;
  const client = async () => (await clientForLab({ node_id: p.nodeId, node: p.pveNode }, ctx)).api;
  const marker = `Exam Lab capture ${ctx.job.id}`;
  /** The copy this job made, never someone else's guest that happens to have the VMID. */
  const ownCopy = async (api: Pve, item: CaptureItem) => {
    const cfg = item.target ? await settledConfig(api, p.pveNode, item.type, item.target) : null;
    return cfg && String(cfg.description ?? '').includes(marker) ? cfg : null;
  };
  const mustOwn = async (api: Pve, item: CaptureItem) => {
    const cfg = await ownCopy(api, item);
    if (!cfg) throw new Error(`The copy of ${item.sourceName} (${item.target}) is gone from ${p.pveNode}. Start again from Templates.`);
    return cfg;
  };

  for (const item of p.items) {
    const base = `nodes/${p.pveNode}/${item.type}`;

    await ctx.step(`Copy ${item.sourceName} (${item.source}) to ${item.name}`, async () => {
      const api = await client();
      if (await ownCopy(api, item)) return;
      const { status } = (await api.get(`${base}/${item.source}/status/current`)).data.data;
      if (status !== 'stopped') throw new Error(`${item.sourceName} is ${status}. Shut it down so its disks are consistent, then retry.`);
      item.target = Number((await api.get('cluster/nextid')).data.data);
      await query('UPDATE jobs SET payload = $2 WHERE id = $1', [ctx.job.id, JSON.stringify(p)]);
      const body = new URLSearchParams({
        newid: String(item.target),
        full: '1',
        [item.type === 'qemu' ? 'name' : 'hostname']: item.name,
        description: `${marker}, copied from ${item.sourceName} (${item.source}).`,
      });
      await waitTask(api, (await api.post(`${base}/${item.source}/clone`, body)).data.data, 90 * 60_000);
    });

    await ctx.step(`Clean up ${item.name}`, async () => {
      const api = await client();
      const cfg = await mustOwn(api, item);
      if (Number(cfg.template) === 1) return;
      const { params, remove } = templateCleanup(item.type, cfg);
      await api.put(`${base}/${item.target}/config`, new URLSearchParams(remove.length ? { ...params, delete: remove.join(',') } : params));
    });

    await ctx.step(`Convert ${item.name} to a template`, async () => {
      const api = await client();
      const cfg = await mustOwn(api, item);
      if (Number(cfg.template) === 1) return;
      const upid = (await api.post(`${base}/${item.target}/template`)).data.data;
      if (typeof upid === 'string' && upid.startsWith('UPID:')) await waitTask(api, upid);
    });
  }

  const bp = p.blueprint;
  if (bp) {
    await ctx.step(`Save blueprint ${bp.slug}`, async () => {
      try {
        await insertBlueprint(bp.slug, bp.name, capturedSpec(bp.spec, p.items));
      } catch (e) {
        if ((e as { code?: string }).code !== '23505') throw new Error(pveError(e));
        throw new Error(`A blueprint called “${bp.slug}” was created meanwhile. The templates are ready; rename or delete that blueprint, then retry.`);
      }
    });
  }
});
