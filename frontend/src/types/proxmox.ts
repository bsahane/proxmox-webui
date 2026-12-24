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

/** One guest machine across any registered Proxmox server. */
export interface Machine {
  id: string; // "<nodeSlug>/<type>/<vmid>"
  vmid: number;
  name: string;
  node: string; // unique node slug ("primary", "worker-1")
  pveNode?: string; // internal Proxmox node ("pve")
  nodeId?: number;
  labId?: number | null;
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
  defaultHoursPerVm?: number;
}

/** GET /api/settings — admins only. The token secret never leaves the server. */
export interface AdminSettings {
  host: string;
  port: number;
  labSnapshot: string;
  defaultHoursPerVm: number;
  tokenId: string | null;
}

export interface StudentPointsSummary {
  userid: string;
  balance_seconds: number;
  points: number;
  hours_remaining: number;
  wall_seconds_remaining: number | null;
  running_vms: number;
  burn_points_per_hour: number;
  total_granted_seconds: number;
  total_used_seconds: number;
  seconds_per_point: number;
}

export interface PointLedgerEntry {
  id: string;
  at: string;
  userid: string;
  delta_seconds: number;
  delta_points: number;
  balance_after: number;
  balance_after_points: number;
  reason: string;
  actor: string;
  lab_id: number | null;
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
  pveNode?: string;
  nodeId?: number;
  nodeSlug?: string;
  type: 'qemu' | 'lxc';
  storages: string[];
  linkedClone: boolean;
  agent: boolean | null;
  cloudinit: boolean | null;
  /** Made by "Create temporary templates"; the app may replace it. */
  placeholder?: boolean;
}

/** A machine a template can be made from. */
export interface TemplateSource {
  vmid: number;
  name: string;
  type: 'qemu' | 'lxc';
  status: string;
  pool: string | null;
  node: string;
}

export interface NodeInfo {
  node: string;
  pveNode?: string;
  nodeId?: number;
  nodeSlug?: string;
  nodeName?: string;
  isPrimary?: boolean;
  priority?: number;
  schedState?: string;
  powerState?: string;
  maxRamRatio?: number;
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
  points?: StudentPointsSummary;
}

export interface NewStudent {
  username: string;
  firstname?: string;
  lastname?: string;
  email?: string;
  phone?: string;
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
  template_name?: string | null;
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
  hours_per_vm?: number;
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

export type LabStatus =
  | 'assigned'
  | 'waiting_for_node'
  | 'provisioning'
  | 'ready'
  | 'reclaiming'
  | 'failed'
  | 'destroying';
export type JobStatus = 'queued' | 'running' | 'waiting_for_admin' | 'done' | 'failed' | 'cancelled';

/** GET /api/admin/labs: one blueprint assigned/cloned for one student, with its machines live from Proxmox. */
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
  node: string | null;
  node_id: number | null;
  node_slug?: string | null;
  node_name?: string | null;
  status: LabStatus;
  pinned: boolean;
  stopped_since?: string | null;
  launch_error?: string | null;
  job_id: string | null;
  job_status: JobStatus | null;
  created_at: string;
  /** The student's cohort, or null if they've left every cohort. */
  cohort: string | null;
  /** Earliest pending auto-stop among the lab's machines. */
  autostop_at: string | null;
  /** When the lab ends: machines are shut down then, and deletion is offered a grace period later. */
  ends_at: string | null;
  quota_seconds?: number | null;
  quota_points?: number | null;
  used_seconds?: number;
  used_points?: number;
  course_hours_per_vm?: number;
  course_points?: number;
  student_points?: number;
  student_balance_seconds?: number;
  machines: { vmid: number; name: string; type: 'qemu' | 'lxc'; status: string; node: string; ip: string | null }[];
}

export type LabAction =
  | 'destroy'
  | 'reprovision'
  | 'start'
  | 'stop'
  | 'rebuild'
  | 'autostop'
  | 'setEnd'
  | 'prewarm'
  | 'reclaim'
  | 'pin'
  | 'unpin'
  | 'grantPoints'
  | 'setQuota';

export interface StudentLabSummary {
  id: number;
  username: string;
  blueprint_id: number;
  slug: string;
  blueprint_name: string;
  pool: string;
  subnet_index: number;
  node: string | null;
  node_slug: string | null;
  node_name: string | null;
  node_power_state: string | null;
  status: LabStatus;
  pinned: boolean;
  ends_at: string | null;
  launch_error: string | null;
  quota_seconds?: number | null;
  quota_points?: number | null;
  used_seconds?: number;
  used_points?: number;
  network: {
    cidr: string;
    domain: string;
    dns: string | null;
    gateway: string | null;
    mode: 'isolated' | 'nat';
    addressing: NetworkAddressing;
  };
  planned_machines: { name: string; ip: string | null; cores: number; memory: number }[];
}

export interface StudentFleetResponse {
  labs: StudentLabSummary[];
  machines: Machine[];
  points: StudentPointsSummary | null;
}

export type NodeSchedState = 'online' | 'draining' | 'maintenance';
export type NodePowerState = 'online' | 'waking' | 'shutting_down' | 'offline' | 'error';
export type PowerDriver = 'none' | 'wol' | 'redfish' | 'ipmi' | 'webhook';

export interface NodePowerSummary {
  mac?: string;
  broadcastIp?: string;
  port?: number;
  bmcUrl?: string;
  username?: string;
  hasPassword?: boolean;
  systemId?: string;
  host?: string;
  wakeUrl?: string;
  method?: string;
}

export interface ProxmoxNodeItem {
  id: number;
  slug: string;
  name: string;
  host: string;
  port: number;
  pve_node: string;
  token_id: string | null;
  has_token: boolean;
  is_primary: boolean;
  priority: number;
  sched_state: NodeSchedState;
  power_state: NodePowerState;
  max_ram_ratio: number;
  power_driver: PowerDriver;
  power_summary: NodePowerSummary | null;
  cached_maxmem: number;
  cached_mem: number;
  cached_maxcpu: number;
  cached_cpu: number;
  foreign_guests: number;
  last_error: string | null;
  last_seen_at: string | null;
  last_boot_at: string | null;
  wake_sent_at: string | null;
  idle_since: string | null;
  labs: { total: number; ready: number; provisioning: number };
  templates_count: number;
  ready_blueprints: string[];
}

export interface AutoscaleSettings {
  enabled: boolean;
  scaleUpRamPct: number;
  scaleDownRamPct: number;
  minFreeLabSlots: number;
  minOnlineNodes: number;
  reclaimAfterMinutes: number;
  idleShutdownMinutes: number;
  minUptimeMinutes: number;
  bootTimeoutSeconds: number;
}

export interface NodesFleetResponse {
  nodes: ProxmoxNodeItem[];
  waiting_labs: number;
  assigned_labs: number;
  autoscale: AutoscaleSettings;
  controllerSetup: string;
}

/** GET /api/admin/labs/idle: a ready lab nobody has started for N days; null = never started. */
export interface IdleLab {
  id: number;
  pool: string;
  last_started: string | null;
}

export type NoteKind = 'paper' | 'notes';

/** A document shared with the signed-in student, and the lab pools it belongs to. */
export interface CourseNote {
  id: number;
  kind: NoteKind;
  title: string;
  updated_at: string;
  course: string;
  pools: string[];
}

export interface NoteInput {
  blueprintId: number;
  kind: NoteKind;
  title: string;
  body: string;
  /** Everyone on the course, now and later; otherwise only the labs in labIds. */
  everyone: boolean;
  labIds: number[];
}

export interface AdminNote {
  id: number;
  blueprint_id: number;
  kind: NoteKind;
  title: string;
  everyone: boolean;
  lab_ids: number[];
  updated_at: string;
  updated_by: string;
}

/** GET /api/labs/exams (own) and /api/admin/exams (everyone): one timed practice exam. Task counts are the student's own marks. */
export interface ExamAttempt {
  id: number;
  userid: string;
  pool: string;
  course: string | null;
  paper: string | null;
  minutes: number;
  started_at: string;
  ends_at: string;
  ended_at: string | null; // null = still running
  tasks_total: number;
  tasks_done: number;
  tasks_review: number;
}

export interface ExamProgress {
  tasksTotal: number;
  tasksDone: number;
  tasksReview: number;
  end?: boolean;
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

/* ── Updates and WhatsApp ─────────────────────────────────────────────── */

export type PostKind = 'announcement' | 'article';

/** Everyone, or anyone in one of the cohorts or picked by name. */
export interface Audience {
  everyone: boolean;
  cohorts: string[];
  userids: string[];
}

/** GET /api/updates: a published post this account may read. */
export interface UpdateItem {
  id: number;
  kind: PostKind;
  title: string;
  pinned: boolean;
  published_at: string;
  updated_at: string;
  excerpt: string;
  read: boolean;
}

export interface AdminPost extends Audience {
  id: number;
  kind: PostKind;
  title: string;
  pinned: boolean;
  published_at: string | null; // null = draft
  updated_at: string;
  updated_by: string;
  reads: number;
}

export interface PostInput extends Audience {
  kind: PostKind;
  title: string;
  body: string;
  pinned: boolean;
  published: boolean;
}

export interface WhatsAppContact {
  phone: string | null; // digits with country code
  opted_out: boolean;
}

/** One linked WhatsApp number (an OpenWA session). */
export interface WhatsAppNumber {
  id: string;
  name: string;
  status: string;
  phone: string | null;
  lastError: string | null;
}

/** What this app does with a linked number. */
export interface NumberUse {
  on: boolean; // off = neither sends nor reads
  desk: boolean; // its one-to-one chats are collected on the Desk
  ai: boolean; // replies are drafted for them
  auto: boolean; // drafts the class details fully cover go out without an admin
}

export interface WhatsAppState {
  configured: boolean;
  url: string;
  numbers: (WhatsAppNumber & NumberUse)[];
  /** Numbers holding their queue, by number id. */
  paused: Record<string, { until: number; reason: string }>;
  error?: string;
}

/** One person's chat on the enquiry desk, with the reply drafted for their newest message. */
export interface DeskChat {
  id: number;
  session_id: string; // the number they wrote to
  name: string | null;
  phone: string | null; // null when WhatsApp hides it
  userid: string | null; // a student with this number
  muted: boolean; // no AI drafts
  lead: { name: string; course: string; note: string } | null;
  last_id: number;
  last_body: string;
  last_from_me: boolean;
  last_by_ai: boolean;
  last_at: string;
  waiting: boolean;
  drafted: boolean;
  draft: string | null;
  draft_error: string | null;
  check_reason: string | null;
  taken_over: boolean; // someone answered by hand, so the AI no longer sends here by itself
}

export interface AiProvider {
  id: string;
  label: string;
  model: string; // the default model; empty until one is saved
  url: string; // only for the self-hosted one
  keySaved: boolean;
  models: Record<string, string>; // by question type; a missing one uses the default model
}

/** What an admin typed for a provider. An empty key means the saved one. */
export interface AiProviderInput {
  provider: string;
  url: string;
  key: string;
  model: string;
  models: Record<string, string>;
}

/** Answers to students' questions about the course subject. */
export interface StudyHelp {
  mode: 'off' | 'draft' | 'auto';
  rules: string;
}

export interface DeskState {
  on: boolean; // at least one number is on the desk
  facts: string;
  aiReady: boolean;
  study: StudyHelp;
  questionTypes: { id: string; label: string }[];
  provider: string; // the one in use
  providers: AiProvider[];
  error: string | null;
  chats: DeskChat[];
}

export interface DeskMessage {
  id: number;
  from_me: boolean;
  body: string;
  at: string;
  sent_by: string | null;
}

export type WhatsAppSendStatus = 'queued' | 'sent' | 'failed' | 'unknown' | 'skipped' | 'cancelled';

export interface WhatsAppBroadcast {
  id: number;
  session_id: string;
  session_name: string;
  body: string;
  created_by: string;
  created_at: string;
  counts: Partial<Record<WhatsAppSendStatus, number>>;
}

export interface WhatsAppRecipient {
  userid: string;
  phone: string;
  status: WhatsAppSendStatus;
  error: string | null;
  done_at: string | null;
}
