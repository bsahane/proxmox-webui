// Shapes returned by the Proxmox VE API (and our auto-stop backend) that the UI uses.

export interface Realm {
  realm: string;
  type: string;
  comment?: string;
  default?: number;
}

export interface Ticket {
  ticket: string;
  CSRFPreventionToken: string;
  username: string;
}

/** One row of GET /cluster/resources?type=vm */
export interface Machine {
  id: string; // "qemu/101"
  vmid: number;
  name: string;
  node: string;
  type: 'qemu' | 'lxc';
  status: 'running' | 'stopped' | 'paused' | string;
  pool?: string;
  lock?: string;
  cpu?: number; // 0..1 of maxcpu
  maxcpu?: number;
  mem?: number;
  maxmem?: number;
  uptime?: number;
}

export type PowerAction = 'start' | 'shutdown' | 'reboot' | 'stop' | 'reset';

export interface Schedules {
  /** false when no auto-stop API token is set, so auto-stop can't run */
  enabled: boolean;
  schedules: { vmid: number; node: string; stop_at: string }[];
}

/** GET /api/settings/public — readable before sign-in. */
export interface PublicSettings {
  configured: boolean;
  labSnapshot: string;
}

/** GET /api/settings — admins only. The token secret never leaves the server. */
export interface AdminSettings {
  host: string;
  port: number;
  labSnapshot: string;
  tokenId: string | null;
}

export interface HostChange {
  host: string;
  port: number;
  username: string;
  password: string;
}

/** GET /api/admin/readiness: what's missing before labs can be provisioned. */
export interface ReadinessCheck {
  id: 'role' | 'sdn-zone' | 'token' | 'templates';
  label: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
  fixable: boolean;
}

export interface TemplateInfo {
  vmid: number;
  name: string;
  node: string;
  type: 'qemu' | 'lxc';
  storages: string[];
  linkedClone: boolean;
  agent: boolean | null;
  cloudinit: boolean | null;
  /** Made by "Create temporary templates"; the app may replace it. */
  placeholder?: boolean;
}

export interface NodeInfo {
  node: string;
  status: string;
  cpu: number;
  maxcpu: number;
  mem: number;
  maxmem: number;
}

export interface Readiness {
  checks: ReadinessCheck[];
  templates: TemplateInfo[];
  nodes: NodeInfo[];
}

/** A Proxmox group named cohort-<id>. */
export interface Cohort {
  id: string;
  comment: string;
}

/** A @pve Proxmox user in a cohort group. */
export interface Student {
  userid: string;
  username: string;
  firstname: string;
  lastname: string;
  email: string;
  enabled: boolean;
  expire: number; // epoch seconds, 0 = never
  cohort: string;
  groups: string[];
}

export interface NewStudent {
  username: string;
  firstname?: string;
  lastname?: string;
  email?: string;
}

export interface Credential {
  userid: string;
  password: string;
}

export interface CreateStudentsResult {
  created: Credential[];
  failed: { username: string; error: string }[];
}

export interface BulkResult {
  updated: string[];
  failed: { userid: string; error: string }[];
}

/** One machine in a blueprint. VM or container comes from the template. */
export interface BlueprintMachine {
  name: string;
  template: number;
  ip: string | null; // null = student configures networking
  cores: number;
  memory: number; // MiB
  extra_disks: number[]; // GiB
}

export type NetworkAddressing = 'per_student' | 'shared';

export interface BlueprintNetwork {
  mode: 'isolated' | 'nat';
  addressing?: NetworkAddressing;
  cidr: string;
  domain: string;
  dns: string | null;
  gateway: string | null;
}

export interface BlueprintSpec {
  network: BlueprintNetwork;
  machines: BlueprintMachine[];
  clone: 'linked' | 'full';
  autostop_minutes: number;
}

/** GET /api/labs/networks: resolved per-student network & machine IPs for one pool. */
export interface LabNetwork {
  cidr: string;
  domain: string;
  dns: string | null;
  gateway: string | null;
  mode: 'isolated' | 'nat';
  addressing: NetworkAddressing;
  subnetIndex: number;
  machines: Record<string, string | null>;
}

export interface Blueprint {
  id: number;
  slug: string;
  name: string;
  spec: BlueprintSpec;
  version: number;
  updated_at: string;
}

/** POST /api/admin/blueprints/check: what saving and provisioning would run into. */
export interface BlueprintCheck {
  errors: string[];
  warnings: string[];
  memoryMiB: number;
  capacity: { node: string; online: boolean; fitsNow: number; fitsEmpty: number; templatesHere: boolean }[];
}

export type LabStatus = 'provisioning' | 'ready' | 'failed' | 'destroying';
export type JobStatus = 'queued' | 'running' | 'waiting_for_admin' | 'done' | 'failed' | 'cancelled';

/** GET /api/admin/labs: one blueprint cloned for one student, with its machines live from Proxmox. */
export interface Lab {
  id: number;
  username: string;
  blueprint_id: number;
  blueprint_version: number;
  latest_version: number;
  slug: string;
  blueprint_name: string;
  pool: string;
  vnet: string;
  subnet_index: number;
  network: BlueprintNetwork & { addressing: NetworkAddressing };
  node: string;
  status: LabStatus;
  job_id: string | null;
  job_status: JobStatus | null;
  created_at: string;
  /** The student's cohort, or null if they've left every cohort. */
  cohort: string | null;
  /** Earliest pending auto-stop among the lab's machines. */
  autostop_at: string | null;
  /** When the lab ends: machines are shut down then, and deletion is offered a grace period later. */
  ends_at: string | null;
  machines: { vmid: number; name: string; type: 'qemu' | 'lxc'; status: string; node: string; ip: string | null }[];
}

export type LabAction = 'destroy' | 'reprovision' | 'start' | 'stop' | 'rebuild' | 'autostop' | 'setEnd';

/** GET /api/admin/labs/idle: a ready lab nobody has started for N days; null = never started. */
export interface IdleLab {
  id: number;
  pool: string;
  last_started: string | null;
}

/** GET /api/admin/audit: one admin action, newest first. */
export interface AuditEntry {
  id: string;
  at: string;
  actor: string;
  action: string;
  target: string | null;
  detail: Record<string, unknown> | null;
}

export interface Job {
  id: string;
  kind: string;
  /** `proposed`: the app created this job on its own (expired labs) and it waits for an admin to confirm with Resume. */
  payload: { summary?: string; labIds?: number[]; proposed?: boolean; pools?: string[]; graceDays?: number };
  status: JobStatus;
  steps: { label: string; status: 'running' | 'done' | 'failed'; error?: string }[];
  error: string | null;
  created_by: string;
  created_at: string;
  finished_at: string | null;
}
