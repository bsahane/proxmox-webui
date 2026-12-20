import { query } from '../database/index.js';
import type { NodeInfo, TemplateInfo } from './readiness.js';

/**
 * A blueprint is a course layout (which templates, hostnames, IPs, sizes) that Phase 3 clones
 * once per student. Only structural mistakes block saving; template problems are warnings,
 * because templates are often built after the blueprint is written.
 */

export interface Machine {
  name: string;
  template: number; // VMID of a Proxmox template; VM or CT comes from the template itself
  template_name?: string | null; // optional name fallback when standalone nodes use different VMIDs
  ip: string | null; // null = boots unconfigured (configuring it is the exam task)
  cores: number;
  memory: number; // MiB
  extra_disks: number[]; // GiB each, VMs only
}

export type NetworkAddressing = 'per_student' | 'shared';

export interface BlueprintSpec {
  network: {
    mode: 'isolated' | 'nat';
    /** per_student gives each lab its own sequential subnet (172.24.0.0/24, 172.24.1.0/24, …); shared reuses one CIDR on bare L2 VNets. */
    addressing: NetworkAddressing;
    cidr: string;
    domain: string;
    dns: string | null;
    gateway: string | null;
  };
  machines: Machine[];
  clone: 'linked' | 'full';
  autostop_minutes: number;
  /** Course default VM-hours granted per machine in this blueprint (1 hour = 4 points; defaults to 300 h / 1,200 pts per VM). */
  hours_per_vm?: number;
}

export interface Blueprint {
  id: number;
  slug: string;
  name: string;
  spec: BlueprintSpec;
  version: number;
  updated_at: string;
}

export const SLUG_RE = /^[a-z][a-z0-9-]{1,23}$/;
const HOST_RE = /^[a-z][a-z0-9-]{0,62}$/;
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const MAX_MACHINES = 12;

/* ── IPv4 ─────────────────────────────────────────────────────────────── */

export function ipToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = n * 256 + Number(p);
  }
  return n;
}

export function intToIp(n: number): string {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

export function parseCidr(cidr: string): { net: number; size: number } | null {
  const [ip, bits] = cidr.split('/');
  const n = ipToInt(ip ?? '');
  const prefix = Number(bits);
  if (n === null || !Number.isInteger(prefix) || prefix < 16 || prefix > 30) return null;
  const size = 2 ** (32 - prefix);
  if (n % size !== 0) return null; // host bits set, e.g. 172.25.250.1/24
  return { net: n, size };
}

/** Shift a domain template for student `subnetIndex`: `domain{n}.example.com` or `domain0.example.com` → `domain1.example.com`. */
export function shiftDomain(domain: string, subnetIndex: number): string {
  if (domain.includes('{n}')) return domain.replace(/\{n\}/g, String(subnetIndex));
  return domain.replace(/^([a-z][a-z0-9-]*)0(\..+)$/, `$1${subnetIndex}$2`);
}

function shiftIp(ip: string | null, offset: number): string | null {
  if (!ip) return null;
  const n = ipToInt(ip);
  if (n === null) return ip;
  const shifted = n + offset;
  if (shifted < 0 || shifted > 0xffffffff) throw new Error(`Shifted IP for ${ip} overflows IPv4.`);
  return intToIp(shifted);
}

/**
 * Resolve a blueprint's network and machine IPs for one lab's `subnetIndex` (0 = Student 1, 1 = Student 2, …).
 * In `shared` mode every lab keeps the blueprint's exact CIDR and IPs.
 */
export function resolveLabNetwork(
  spec: BlueprintSpec,
  subnetIndex: number,
): { network: BlueprintSpec['network']; machines: Machine[] } {
  const addressing: NetworkAddressing = spec.network.addressing === 'per_student' ? 'per_student' : 'shared';
  if (addressing !== 'per_student') {
    return {
      network: { ...spec.network, addressing, domain: shiftDomain(spec.network.domain, 0) },
      machines: spec.machines,
    };
  }
  if (!Number.isInteger(subnetIndex) || subnetIndex < 0) throw new Error(`Invalid subnet index ${subnetIndex}.`);
  const parsed = parseCidr(spec.network.cidr);
  if (!parsed) throw new Error(`Invalid blueprint CIDR ${spec.network.cidr}.`);
  const offset = subnetIndex * parsed.size;
  const labNet = parsed.net + offset;
  if (labNet + parsed.size > 0x1_0000_0000) throw new Error(`Subnet index ${subnetIndex} overflows IPv4 for ${spec.network.cidr}.`);
  const prefix = 32 - Math.log2(parsed.size);
  return {
    network: {
      ...spec.network,
      addressing,
      cidr: `${intToIp(labNet)}/${prefix}`,
      domain: shiftDomain(spec.network.domain, subnetIndex),
      dns: shiftIp(spec.network.dns, offset),
      gateway: shiftIp(spec.network.gateway, offset),
    },
    machines: spec.machines.map((m) => ({ ...m, ip: shiftIp(m.ip, offset) })),
  };
}

/** Lowest non-negative `subnet_index` whose shifted CIDR does not overlap any already-allocated CIDR. */
export function allocateSubnetIndex(baseCidr: string, usedCidrs: string[]): number {
  const base = parseCidr(baseCidr);
  if (!base) throw new Error(`Invalid blueprint CIDR ${baseCidr}.`);
  const used = usedCidrs.map(parseCidr).filter((c): c is { net: number; size: number } => c !== null);
  for (let idx = 0; ; idx++) {
    const net = base.net + idx * base.size;
    if (net + base.size > 0x1_0000_0000) throw new Error(`No free subnet left after ${baseCidr}.`);
    const overlaps = used.some((u) => net < u.net + u.size && u.net < net + base.size);
    if (!overlaps) return idx;
  }
}

/** Why `ip` can't be a host address in `cidr`, or null when it can. */
function ipProblem(ip: string, cidr: string): string | null {
  const n = ipToInt(ip);
  if (n === null) return 'isn’t an IPv4 address';
  const c = parseCidr(cidr);
  if (!c) return null; // the CIDR itself is reported separately
  if (n < c.net || n >= c.net + c.size) return `is outside ${cidr}`;
  if (n === c.net || n === c.net + c.size - 1) return 'is the network or broadcast address';
  return null;
}

/* ── Normalise + validate ─────────────────────────────────────────────── */

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const int = (v: unknown, fallback: number) => (v === undefined || v === null || v === '' ? fallback : Number(v));

/** Coerce whatever the editor or an imported file sent into the spec shape; validation comes after. */
export function normalizeSpec(raw: any): BlueprintSpec {
  const n = raw?.network ?? {};
  return {
    network: {
      mode: n.mode === 'nat' ? 'nat' : 'isolated',
      addressing: n.addressing === 'per_student' ? 'per_student' : 'shared',
      cidr: str(n.cidr),
      domain: str(n.domain).toLowerCase(),
      dns: str(n.dns) || null,
      gateway: str(n.gateway) || null,
    },
    machines: (Array.isArray(raw?.machines) ? raw.machines : []).map((m: any) => ({
      name: str(m?.name).toLowerCase(),
      template: int(m?.template, NaN),
      ...(str(m?.template_name) ? { template_name: str(m?.template_name) } : {}),
      ip: str(m?.ip) || null,
      cores: int(m?.cores, 1),
      memory: int(m?.memory, 1024),
      extra_disks: (Array.isArray(m?.extra_disks) ? m.extra_disks : []).map((d: unknown) => Number(d)),
    })),
    clone: raw?.clone === 'full' ? 'full' : 'linked',
    autostop_minutes: int(raw?.autostop_minutes, 120),
    ...(raw?.hours_per_vm !== undefined && raw?.hours_per_vm !== null && raw?.hours_per_vm !== ''
      ? { hours_per_vm: int(raw.hours_per_vm, 300) }
      : {}),
  };
}

const between = (v: number, lo: number, hi: number) => Number.isInteger(v) && v >= lo && v <= hi;

/** Structural problems that block saving. */
export function specErrors(s: BlueprintSpec): string[] {
  const e: string[] = [];
  const { network: net } = s;
  if (!parseCidr(net.cidr)) e.push('Network: CIDR must look like 172.24.0.0/24 (prefix /16 to /30, no host bits).');
  if (!DOMAIN_RE.test(net.domain.replace(/\{n\}/g, '0'))) e.push('Network: domain must look like domain0.example.com.');
  for (const k of ['dns', 'gateway'] as const) {
    const p = net[k] && ipProblem(net[k]!, net.cidr);
    if (p) e.push(`Network: ${k} ${net[k]} ${p}.`);
  }
  if (net.mode === 'nat' && !net.gateway) e.push('Network: NAT mode needs a gateway.');

  if (!s.machines.length) e.push('Add at least one machine.');
  if (s.machines.length > MAX_MACHINES) e.push(`At most ${MAX_MACHINES} machines per lab.`);
  const names = new Set<string>();
  const ips = new Set<string>();
  s.machines.forEach((m, i) => {
    const who = m.name || `Machine ${i + 1}`;
    if (!HOST_RE.test(m.name)) e.push(`${who}: name must be a hostname (lowercase letters, digits, -; starts with a letter).`);
    else if (names.has(m.name)) e.push(`${who}: name is used twice.`);
    names.add(m.name);
    if (!between(m.template, 100, 999_999_999)) e.push(`${who}: template must be a VMID (100 or more).`);
    if (m.ip) {
      const p = ipProblem(m.ip, net.cidr);
      if (p) e.push(`${who}: IP ${m.ip} ${p}.`);
      else if (ips.has(m.ip)) e.push(`${who}: IP ${m.ip} is used twice.`);
      else if (net.addressing === 'per_student' && net.gateway && m.ip === net.gateway)
        e.push(`${who}: IP ${m.ip} matches the gateway (Proxmox assigns the gateway IP to each student’s VNet). Pick another IP such as .100.`);
      ips.add(m.ip);
    }
    if (!between(m.cores, 1, 32)) e.push(`${who}: cores must be 1–32.`);
    if (!between(m.memory, 64, 65536)) e.push(`${who}: memory must be 64–65536 MiB.`);
    if (m.extra_disks.length > 4) e.push(`${who}: at most 4 extra disks.`);
    if (m.extra_disks.some((d) => !between(d, 1, 500))) e.push(`${who}: extra disks must be 1–500 GiB each.`);
  });
  if (!between(s.autostop_minutes, 15, 1440)) e.push('Auto-stop must be 15–1440 minutes.');
  if (s.hours_per_vm !== undefined && !between(s.hours_per_vm, 1, 10_000)) {
    e.push('Course hours per VM must be 1–10000 hours.');
  }
  return e;
}

/** Match a blueprint machine's template on one specific node (by VMID first, then optional template_name). */
export function matchTemplateOnNode(m: Pick<Machine, 'template' | 'template_name'>, nodeKey: string, templates: TemplateInfo[]): TemplateInfo | undefined {
  const onNode = templates.filter((t) => t.node === nodeKey || (t.nodeSlug && t.nodeSlug === nodeKey) || (t.pveNode && t.pveNode === nodeKey));
  const byVmid = onNode.find((t) => t.vmid === m.template);
  if (byVmid) return byVmid;
  if (m.template_name) {
    const want = m.template_name.trim().toLowerCase();
    return onNode.find((t) => t.name.trim().toLowerCase() === want);
  }
  return undefined;
}

/** Find any template across the fleet matching `m` (used for general template warnings). */
export function matchAnyTemplate(m: Pick<Machine, 'template' | 'template_name'>, templates: TemplateInfo[]): TemplateInfo[] {
  const byVmid = templates.filter((t) => t.vmid === m.template);
  if (byVmid.length) return byVmid;
  if (m.template_name) {
    const want = m.template_name.trim().toLowerCase();
    return templates.filter((t) => t.name.trim().toLowerCase() === want);
  }
  return [];
}

/** Problems found by comparing the spec with the templates that exist across registered Proxmox nodes right now. */
export function templateWarnings(s: BlueprintSpec, templates: TemplateInfo[]): string[] {
  const w: string[] = [];
  const nodeKeys = [...new Set(templates.map((t) => t.node))];
  const touchedNodes = new Set<string>();

  for (const m of s.machines) {
    const matches = matchAnyTemplate(m, templates);
    if (!matches.length) {
      const label = m.template_name ? `${m.template} (“${m.template_name}”)` : String(m.template);
      w.push(`${m.name}: template ${label} doesn’t exist yet (or isn’t converted to a template).`);
      continue;
    }
    for (const t of matches) touchedNodes.add(t.node);
    const t = matches[0];
    if (t.type === 'lxc' && m.extra_disks.length) w.push(`${m.name}: extra disks only apply to VMs; ${t.name} is a container.`);
    if (t.type === 'qemu' && m.ip && matches.some((x) => x.cloudinit === false))
      w.push(`${m.name}: ${t.name} has no cloud-init drive, so its IP can’t be set.`);
    if (t.type === 'lxc' && matches.some((x) => !x.linkedClone))
      w.push(
        t.placeholder
          ? `${m.name}: ${t.name} is a temporary container on storage without snapshots, so its lab can’t be provisioned. Replace it with a VM below.`
          : `${m.name}: ${t.name} is a container on storage without snapshots, so its lab can’t be provisioned (no Rebuild point). Use a VM, or move it to LVM-thin or ZFS.`,
      );
    else if (s.clone === 'linked' && matches.some((x) => !x.linkedClone))
      w.push(`${m.name}: ${t.name}’s storage can’t make linked clones; each lab gets full copies.`);
  }

  const anyCompleteNode =
    s.machines.length > 0 && nodeKeys.some((nk) => s.machines.every((m) => Boolean(matchTemplateOnNode(m, nk, templates))));
  if (!anyCompleteNode && touchedNodes.size > 1) {
    w.push(`Templates are spread over ${[...touchedNodes].join(', ')}; every machine of a lab must live on one node.`);
  }
  return w;
}

export const labMemoryMiB = (s: BlueprintSpec) => s.machines.reduce((sum, m) => sum + (Number.isFinite(m.memory) ? m.memory : 0), 0);

/**
 * How many copies of this lab fit per node, running at once.
 * Respects `maxRamRatio` when present on registered nodes, while keeping raw memory counts for bare NodeInfo.
 */
export function capacity(s: BlueprintSpec, templates: TemplateInfo[], nodes: NodeInfo[]) {
  const need = labMemoryMiB(s) * 1024 * 1024;
  return nodes.map((n) => {
    const ceiling = Math.floor(n.maxmem * (n.maxRamRatio ?? 1));
    return {
      node: n.node,
      online: n.status === 'online' && (n.schedState ?? 'online') === 'online',
      fitsNow: need ? Math.floor(Math.max(0, ceiling - n.mem) / need) : 0,
      fitsEmpty: need ? Math.floor(ceiling / need) : 0,
      templatesHere: s.machines.length > 0 && s.machines.every((m) => Boolean(matchTemplateOnNode(m, n.node, templates))),
    };
  });
}

/* ── Storage ──────────────────────────────────────────────────────────── */

export async function listBlueprints(): Promise<Blueprint[]> {
  return (await query('SELECT * FROM blueprints ORDER BY name')).rows;
}

export async function getBlueprint(id: number): Promise<Blueprint | null> {
  return (await query('SELECT * FROM blueprints WHERE id = $1', [id])).rows[0] ?? null;
}

export async function insertBlueprint(slug: string, name: string, spec: BlueprintSpec): Promise<Blueprint> {
  return (await query('INSERT INTO blueprints (slug, name, spec) VALUES ($1, $2, $3) RETURNING *', [slug, name, spec])).rows[0];
}

/** Every save bumps the version, so Phase 3 can tell which labs were built from an older layout. */
export async function updateBlueprint(id: number, name: string, spec: BlueprintSpec): Promise<Blueprint | null> {
  const r = await query(
    'UPDATE blueprints SET name = $2, spec = $3, version = version + 1, updated_at = NOW() WHERE id = $1 RETURNING *',
    [id, name, spec],
  );
  return r.rows[0] ?? null;
}

/** Returns the deleted slug, or null if there was no such blueprint. */
export async function deleteBlueprint(id: number): Promise<string | null> {
  return (await query('DELETE FROM blueprints WHERE id = $1 RETURNING slug', [id])).rows[0]?.slug ?? null;
}
