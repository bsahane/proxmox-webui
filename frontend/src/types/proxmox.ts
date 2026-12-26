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

export const STAFF_ROLES = ['owner', 'counsellor', 'trainer', 'accountant', 'placement', 'lab_admin'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export interface AuthenticatedSessionView {
  authenticated: true;
  username: string;
  displayName: string;
  roles: StaffRole[];
  isStudent: boolean;
  isAlumni?: boolean;
  hasPveAdmin: boolean;
  ownerClaimed: boolean;
  csrfToken: string;
}

export type SessionView =
  | AuthenticatedSessionView
  | {
      authenticated: false;
      ownerClaimed: boolean;
      username?: undefined;
      displayName?: undefined;
      roles?: undefined;
      isStudent?: undefined;
      isAlumni?: undefined;
      hasPveAdmin?: undefined;
      csrfToken?: undefined;
    };

export interface StaffUser {
  id: number;
  username: string;
  actor: string;
  display_name: string;
  phone: string | null;
  roles: StaffRole[];
  enabled: boolean;
  has_password: boolean;
  has_totp: boolean;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface StaffUserInput {
  username?: string;
  displayName: string;
  phone?: string | null;
  roles: StaffRole[];
  password?: string;
  enabled?: boolean;
  totp?: boolean;
}

export interface WalkInStudentInput {
  username: string;
  firstname?: string;
  lastname?: string;
  email?: string;
  phone?: string;
  cohort: string;
  expire?: number;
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

export interface PointDailyUsageEntry {
  day: string;
  pool: string;
  used_seconds: number;
  used_points: number;
}

export interface HostChange {
  host: string;
  port: number;
  username: string;
  password: string;
}

/** GET /api/admin/readiness: what's missing before labs can be provisioned. */
export interface ReadinessCheck {
  id: 'role' | 'sdn-zone' | 'token' | 'templates' | 'grading';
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
  phone?: string | null;
  enabled: boolean;
  expire: number; // epoch seconds, 0 = never
  cohort: string;
  groups: string[];
  has_pve_account?: boolean;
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
  renewedPoints?: string[];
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
  alumni?: boolean;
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
  monthly_cost_inr?: number;
  watts?: number;
  kwh_rate_inr?: number;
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
  gradable?: boolean;
  is_drill?: boolean;
  drill_minutes?: number;
  objective_tag?: string;
}

export interface NoteInput {
  blueprintId: number;
  kind: NoteKind;
  title: string;
  body: string;
  /** Everyone on the course, now and later; otherwise only the labs in labIds. */
  everyone: boolean;
  labIds: number[];
  checks?: string | null;
  isDrill?: boolean;
  drillMinutes?: number;
  objectiveTag?: string;
  is_drill?: boolean;
  drill_minutes?: number;
  objective_tag?: string;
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
  gradable?: boolean;
  is_drill?: boolean;
  drill_minutes?: number;
  objective_tag?: string;
}

export interface GradeCheckResult {
  task: number;
  machine: string;
  points: number;
  earned: number;
  passed: boolean;
  objective?: string;
  label: string;
}

export interface ExamGrade {
  score: number;
  maxScore: number;
  passScore: number;
  passed: boolean;
  gradedAt: string;
  checks: GradeCheckResult[];
  machineNotes: Record<string, string>;
  error?: string;
}

/** GET /api/labs/exams (own) and /api/admin/exams (everyone): one timed practice exam. */
export interface ExamAttempt {
  id: number;
  userid: string;
  pool: string;
  course: string | null;
  paper: string | null;
  note_id?: number | null;
  rebuilt?: boolean;
  grade_state?: 'queued' | 'running' | 'done' | 'error' | null;
  grade?: ExamGrade | null;
  minutes: number;
  started_at: string;
  ends_at: string;
  ended_at: string | null; // null = still running
  tasks_total: number;
  tasks_done: number;
  tasks_review: number;
  /** The student's own Done/Review marks by task position; null on attempts saved before marks were stored. */
  marks?: Record<string, 'done' | 'review'> | null;
  /** Per-attempt randomized template parameters (`{{NAME}}`). */
  params?: Record<string, string> | null;
  /** The server's clock when the list was read, to count down against the server's deadline. */
  server_now?: string;
}

export interface ExamProgress {
  tasksTotal: number;
  tasksDone: number;
  tasksReview: number;
  end?: boolean;
  marks?: Record<string, 'done' | 'review'>;
}

/** POST /api/labs/exams: the new attempt and its deadline, by the server's clock. */
export interface StartedExam {
  id: number;
  endsAt: string;
  now: string;
  params?: Record<string, string> | null;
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

export interface AutoSentDeskMessage {
  id: number;
  chat_id: number;
  session_id: string;
  name: string | null;
  phone: string | null;
  body: string;
  at: string;
  sent_by: string;
  prompt_body: string | null;
  prompt_at: string | null;
}

export type WhatsAppSendStatus = 'queued' | 'sent' | 'failed' | 'unknown' | 'skipped' | 'cancelled';

export interface WhatsAppBroadcast {
  id: number;
  session_id: string;
  session_name: string;
  body: string;
  /** A fee reminder; only owners get these. */
  fees: boolean;
  created_by: string;
  created_at: string;
  counts: Partial<Record<WhatsAppSendStatus, number>>;
}

export interface WhatsAppRecipient {
  userid: string;
  phone: string;
  status: WhatsAppSendStatus;
  error: string | null;
  /** This student's own text, when it differs from the message. */
  body: string | null;
  done_at: string | null;
}

/* ── Notification hub & pluggable WhatsApp driver ─────────────────────── */

export type WhatsAppDriverName = 'openwa' | 'cloud_api';

export interface NotificationItem {
  id: number;
  event: string;
  title: string;
  body: string;
  link: string | null;
  created_at: string;
  read_at: string | null;
  read: boolean;
}

export interface MyNotificationsResponse {
  items: NotificationItem[];
  unread: number;
}

export interface NotificationEventRule {
  event: string;
  label: string;
  inApp: boolean;
  whatsapp: boolean;
  defaultInApp: boolean;
  defaultWhatsapp: boolean;
}

export interface WhatsAppCloudStatus {
  configured: boolean;
  phoneNumberId: string;
  businessAccountId: string;
  tokenSaved: boolean;
}

export interface NotificationSettings {
  events: NotificationEventRule[];
  whatsappDriver: WhatsAppDriverName;
  whatsappCloud: WhatsAppCloudStatus;
}

export interface NotificationSettingsPatch {
  notifications?: Record<string, { inApp?: boolean; whatsapp?: boolean }>;
  whatsappDriver?: WhatsAppDriverName;
  whatsappCloud?: {
    phoneNumberId?: string;
    accessToken?: string;
    businessAccountId?: string;
    clear?: boolean;
  };
}

/* Courses and fees (owner only). Amounts are whole rupees, dates YYYY-MM-DD. */

export interface OwnerState {
  me: string;
  owner: boolean;
  claimed: boolean;
  owners: string[];
}

export interface CourseFaqItem {
  q: string;
  a: string;
}

export interface CourseInput {
  name: string;
  duration: string;
  fee: number;
  instalments: number;
  blueprintId: number | null;
  active: boolean;
  summary: string;
  syllabus: string;
  modes: CourseMode;
  listed: boolean;
  showFee: boolean;
  slug?: string;
  faq?: CourseFaqItem[];
  trainerName?: string;
  brochureUrl?: string;
}

export type CourseMode = 'both' | 'online' | 'offline';

export interface Course {
  id: number;
  slug?: string | null;
  name: string;
  duration: string;
  fee: number;
  instalments: number;
  blueprint_id: number | null;
  blueprint_name: string | null;
  active: boolean;
  students: number;
  used: boolean;
  summary: string;
  syllabus: string;
  modes: CourseMode;
  listed: boolean;
  show_fee: boolean;
  faq?: CourseFaqItem[];
  trainer_name?: string;
  brochure_url?: string;
}

export interface Instalment {
  due: string;
  amount: number;
}

export type PaymentMethod = 'cash' | 'upi' | 'bank' | 'card' | 'cheque';
export type EnrolmentStatus = 'active' | 'completed' | 'left';
export type BillingTaxMode = 'intra' | 'inter';
export type CouponKind = 'flat' | 'percent';
export type FeeAdjustmentKind = 'refund' | 'write_off' | 'scholarship';
export type PaymentOrderProvider = 'razorpay' | 'upi_qr';
export type PaymentOrderStatus = 'pending' | 'submitted' | 'paid' | 'expired' | 'cancelled';

export interface BillingSettingsView {
  invoicePrefix: string;
  gstEnabled: boolean;
  gstin: string;
  sacCode: string;
  gstRate: number;
  taxMode: BillingTaxMode;
  gstInclusive: boolean;
  upiVpa: string;
  upiPayeeName: string;
  razorpayKeyId: string;
  hasRazorpaySecret: boolean;
  hasWebhookSecret: boolean;
  razorpayEnabled: boolean;
  upiEnabled: boolean;
  ownerDigestEnabled: boolean;
  ownerDigestHourIst: number;
}

export interface BillingSettingsInput {
  invoicePrefix?: string;
  gstEnabled?: boolean;
  gstin?: string;
  sacCode?: string;
  gstRate?: number;
  taxMode?: BillingTaxMode;
  gstInclusive?: boolean;
  upiVpa?: string;
  upiPayeeName?: string;
  razorpayKeyId?: string;
  razorpayKeySecret?: string;
  clearRazorpaySecret?: boolean;
  razorpayWebhookSecret?: string;
  clearWebhookSecret?: boolean;
  ownerDigestEnabled?: boolean;
  ownerDigestHourIst?: number;
}

export interface UpiPayView {
  enabled: boolean;
  vpa: string;
  payeeName: string;
}

export interface FeeCoupon {
  id: number;
  code: string;
  kind: CouponKind;
  value: number;
  max_uses: number;
  used_count: number;
  expires_on: string | null;
  active: boolean;
  note: string;
  created_by: string;
  created_at: string;
}

export interface FeeCouponInput {
  code: string;
  kind: CouponKind;
  value: number;
  maxUses: number;
  expiresOn: string | null;
  active: boolean;
  note: string;
}

export interface FeeAdjustment {
  id: number;
  enrolment_id: number;
  kind: FeeAdjustmentKind;
  amount: number;
  reason: string;
  credit_note_no?: string | null;
  method?: PaymentMethod | '' | null;
  reference?: string | null;
  adjusted_on: string;
  created_by?: string;
  created_at?: string;
}

export interface PaymentOrder {
  id: number;
  enrolment_id: number;
  userid?: string;
  student?: string;
  batch?: string;
  course?: string;
  provider: PaymentOrderProvider;
  amount: number;
  status: PaymentOrderStatus;
  razorpay_link_id?: string | null;
  short_url?: string | null;
  utr_reference?: string | null;
  note?: string | null;
  payment_id?: number | null;
  invoice_no?: string | null;
  created_by?: string;
  created_at: string;
  updated_at?: string;
}

export interface FinancialReports {
  range: { from: string; to: string };
  monthlyTrend: {
    month: string;
    grossCollected: number;
    refunded: number;
    netCollected: number;
    writeOffs: number;
  }[];
  byCourse: {
    courseId: number;
    course: string;
    enrolments: number;
    agreed: number;
    collected: number;
    overdue: number;
    refunded: number;
    writeOffs: number;
    labHours: number;
    estInfraCost: number;
    estNetMargin: number;
  }[];
  byMethod: {
    method: string;
    count: number;
    amount: number;
  }[];
  forecast: {
    next30: number;
    next60: number;
    next90: number;
  };
  ageing: {
    bucket_1_30: { amount: number; students: number };
    bucket_31_60: { amount: number; students: number };
    bucket_61_plus: { amount: number; students: number };
  };
  unitEconomics: {
    monthlyNodeFixedInr: number;
    monthlyPowerEstInr: number;
    totalMonthlyInfraInr: number;
    monthlyLabHours: number;
    costPerLabHourInr: number;
  };
}

export interface OwnerDigestData {
  todayIst: string;
  tomorrowIst: string;
  collectionsToday: { count: number; amount: number };
  pendingUpiClaims: { count: number; amount: number };
  enquiries: { newToday: number; unattended: number };
  demosTomorrow: number;
  absenteesToday: number;
  overdue: { students: number; amount: number };
  backup: { lastAt: string | null; ageHours: number | null; warning: boolean };
  offlineNodes: { slug: string; name: string; powerState: string }[];
  text: string;
}

export interface CertificateGates {
  requireFeesCleared: boolean;
  minAttendancePct: number;
  minExamScorePct: number;
}

export interface CertificateEligibility {
  eligible: boolean;
  unpaidBalance: number;
  attendancePct: number | null;
  bestExamPct: number | null;
  blockers: string[];
}

export interface Payment {
  id: number;
  enrolment_id?: number;
  invoice_no?: string | null;
  amount: number;
  method: PaymentMethod;
  reference: string;
  paid_on: string;
  gst_enabled?: boolean;
  gstin?: string;
  sac_code?: string;
  gst_rate?: number;
  tax_mode?: 'none' | 'intra' | 'inter';
  taxable_paise?: number;
  cgst_paise?: number;
  sgst_paise?: number;
  igst_paise?: number;
  gateway?: string;
  gateway_payment_id?: string | null;
  created_by?: string;
  voided_at?: string | null;
  void_reason?: string | null;
}

export interface Enrolment {
  id: number;
  userid: string;
  student: string;
  batch: string;
  course_id: number;
  course: string;
  list_fee: number;
  fee: number;
  plan: Instalment[];
  status: EnrolmentStatus;
  note: string;
  coupon_code?: string;
  discount_reason?: string;
  created_at: string;
  paid: number;
  balance: number;
  overdue: number;
  next: Instalment | null;
  refunded?: number;
  netPaid?: number;
  writeOffs?: number;
  upiUri?: string | null;
  /** When a reminder was last sent or queued. */
  reminded: string | null;
  payments: Payment[];
  adjustments?: FeeAdjustment[];
  orders?: PaymentOrder[];
}

export interface FeeBook {
  today: string;
  collected: number;
  /** When a backup last passed its test restore; null when none has. */
  lastBackup: string | null;
  /** The owner's reminder wording from last time, '' before the first. */
  reminder: string;
  courses: Course[];
  coupons?: FeeCoupon[];
  billing?: BillingSettingsView;
  upiPay?: UpiPayView;
  enrolments: Enrolment[];
}

export interface EnrolmentTerms {
  fee: number;
  plan: Instalment[];
  note: string;
}

/* ── Institute: course page, enquiries, timetable, attendance, certificates ── */

export interface Institute {
  name: string;
  tagline: string;
  phone: string;
  email?: string;
  address: string;
  signatory: string;
  showLiveStats?: boolean;
  /** Settings → Institute only; never sent to visitors. */
  enquiryNumberId?: string;
  enquiryReply?: string;
  staffPhones?: string[];
}

export interface PublicBatch {
  id: string;
  comment: string;
  course_id: number | null;
  course_name: string;
  course_slug: string;
  starts_on: string | null;
  ends_on: string | null;
  timing: string;
  mode: CourseMode;
  capacity: number;
  trainer: string;
  enrolledCount: number;
  seatsLeft: number | null;
  seats_left?: number | null;
}

export interface PublicCourse {
  id: number;
  slug?: string | null;
  name: string;
  duration: string;
  summary: string;
  syllabus: string;
  modes: CourseMode;
  faq?: CourseFaqItem[];
  trainer_name?: string;
  trainerName?: string;
  brochure_url?: string;
  brochureUrl?: string;
  fee: number | null; // only when the owner shows it
  instalments: number | null;
  upcomingBatches?: PublicBatch[];
}

export interface PublicDemoSlot {
  id: number;
  course_id: number | null;
  course_name: string;
  course_slug: string;
  title: string;
  starts_at: string;
  duration_minutes: number;
  mode: CourseMode;
  trainer: string;
  seats: number;
  booked: number;
  seats_left: number;
  seatsLeft: number;
}

export interface PublicStats {
  verifiedCertificates: number;
  redhatPassRatePct: number | null;
  placementsCount: number;
}

export interface PublicTrainer {
  id: number;
  name: string;
  title: string;
  certifications: string;
  experience_years: number;
  bio: string;
  photo_url: string;
  sort_order: number;
  listed?: boolean;
  created_at?: string;
}

export interface PublicTrainerInput {
  name: string;
  title: string;
  certifications: string;
  experienceYears: number;
  bio: string;
  photoUrl?: string;
  sortOrder?: number;
  listed: boolean;
}

export interface PublicTestimonial {
  id: number;
  student_name: string;
  role_company: string;
  course: string;
  quote: string;
  rating: number;
  verified_code: string;
  listed?: boolean;
  created_at: string;
}

export interface PublicTestimonialInput {
  studentName: string;
  roleCompany: string;
  course: string;
  quote: string;
  rating: number;
  verifiedCode: string;
  listed: boolean;
}

export interface PublicHomeResponse {
  institute: Institute;
  courses: PublicCourse[];
  upcomingBatches: PublicBatch[];
  demoSlots: PublicDemoSlot[];
  stats: PublicStats | null;
  trainers: PublicTrainer[];
  testimonials: PublicTestimonial[];
}

export interface PublicCourseDetailResponse {
  institute: Institute;
  course: PublicCourse;
  upcomingBatches: PublicBatch[];
  demoSlots: PublicDemoSlot[];
  trainers: PublicTrainer[];
  testimonials: PublicTestimonial[];
}

export interface AdminPublicSiteResponse {
  institute: Institute;
  trainers: PublicTrainer[];
  testimonials: PublicTestimonial[];
  stats: PublicStats | null;
}

export const LEAD_SOURCES = ['web', 'whatsapp', 'walk_in', 'phone', 'referral', 'google', 'instagram', 'corporate'] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];
export type LeadType = 'student' | 'corporate';

export interface LeadAttribution {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  referrerCode?: string;
}

export type EnquiryStatus = 'new' | 'contacted' | 'demo' | 'joined' | 'lost';

export interface EnquiryInput extends LeadAttribution {
  name: string;
  phone: string;
  email: string;
  courseId: number | null;
  mode: '' | 'online' | 'offline';
  message: string;
  website: string; // the hidden field; people leave it empty
  consent?: boolean;
}

export interface DemoBookingRequest extends LeadAttribution {
  name: string;
  phone: string;
  email: string;
  consent: boolean;
  website?: string;
}

export interface CorporateEnquiryInput extends LeadAttribution {
  company: string;
  headcount: number | null;
  name: string;
  phone: string;
  email: string;
  mode: '' | 'online' | 'offline';
  message: string;
  consent: boolean;
  website?: string;
}

export interface ManualLeadInput {
  name: string;
  phone: string;
  email?: string;
  courseId?: number | null;
  mode?: '' | 'online' | 'offline';
  message?: string;
  leadType?: LeadType;
  source?: LeadSource;
  company?: string;
  headcount?: number | null;
  assignedTo?: string | null;
  note?: string;
  followUp?: string | null;
}

export interface Enquiry {
  id: number;
  name: string;
  phone: string;
  email: string;
  course_id: number | null;
  course: string;
  mode: string;
  message: string;
  status: EnquiryStatus;
  note: string;
  follow_up: string | null;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
  lead_type: LeadType;
  source: LeadSource;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  referrer_code: string;
  company: string;
  headcount: number | null;
  assigned_to: string | null;
  lost_reason: string;
  converted_userid: string | null;
  desk_chat_id: number | null;
  consent_at: string | null;
  consent_version: string;
  archived_at: string | null;
  first_responded_at: string | null;
  escalated_at: string | null;
}

export interface LeadEvent {
  id: number;
  enquiry_id: number;
  kind: string;
  detail: string;
  actor: string;
  created_at: string;
}

export interface LeadTimeline {
  events: LeadEvent[];
  deskChatId: number | null;
  deskMessages: DeskMessage[];
}

export interface AdmitLeadInput {
  username: string;
  firstname?: string;
  lastname?: string;
  email?: string;
  cohort: string;
  courseId?: number | null;
  fee?: number;
  instalments?: number;
  plan?: Instalment[];
  note?: string;
  couponCode?: string;
  discountReason?: string;
}

export interface AdmitLeadResult {
  userid: string;
  student: Student;
  enrolmentId: number | null;
}

export interface BatchAdminItem {
  id: string;
  comment: string;
  course_id: number | null;
  course_name: string;
  course_slug: string;
  starts_on: string | null;
  ends_on: string | null;
  timing: string;
  mode: CourseMode;
  capacity: number;
  trainer: string;
  listed: boolean;
  updated_at: string;
  enrolledCount: number;
  seatsLeft: number | null;
}

export interface BatchMetaInput {
  courseId: number | null;
  startsOn: string | null;
  endsOn: string | null;
  timing: string;
  mode: CourseMode;
  capacity: number;
  trainer: string;
  listed: boolean;
  comment?: string;
}

export type DemoBookingStatus = 'booked' | 'attended' | 'no_show' | 'cancelled';

export interface DemoSlotAdmin {
  id: number;
  course_id: number | null;
  course_name: string;
  course_slug: string;
  title: string;
  starts_at: string;
  duration_minutes: number;
  mode: CourseMode;
  meeting_link: string;
  trainer: string;
  seats: number;
  active: boolean;
  created_by: string;
  created_at: string;
  booked: number;
  seats_left: number;
}

export interface DemoSlotInput {
  courseId: number | null;
  title: string;
  startsAt: string;
  durationMinutes: number;
  mode: CourseMode;
  meetingLink: string;
  trainer: string;
  seats: number;
  active: boolean;
}

export interface DemoBookingAdmin {
  id: number;
  slot_id: number;
  enquiry_id: number | null;
  slot_title: string;
  starts_at: string;
  name: string;
  phone: string;
  email: string;
  status: DemoBookingStatus;
  reminded_at: string | null;
  created_at: string;
}

export type AttendanceMark = 'present' | 'late' | 'absent';

export interface AttendanceSummary {
  held: number;
  attended: number;
  late: number;
  absent: number;
  percent: number | null;
}

export interface ClassSession {
  id: number;
  cohort: string;
  topic: string;
  starts_at: string;
  minutes: number;
  mode: 'online' | 'offline';
  link: string;
  recording_url?: string;
  cancelled: boolean;
  present: number;
  late: number;
  absent: number;
}

export interface SessionInput {
  cohort: string;
  topic: string;
  startsAt: string; // ISO
  minutes: number;
  mode: 'online' | 'offline';
  link: string;
  recordingUrl?: string;
}

export interface ClassAlerts {
  enabled: boolean;
  numberId: string;
  remindMinutesBefore: number;
  absenceAlert: boolean;
}

export interface SyllabusProgressItem {
  key: string;
  module: string;
  title: string;
  covered: boolean;
  covered_at: string | null;
  covered_by: string | null;
}

export interface BatchSyllabus {
  cohort: string;
  courseId: number;
  courseName: string;
  items: SyllabusProgressItem[];
  coveredCount: number;
  totalCount: number;
  percent: number | null;
}

export type SurveyPace = 'slow' | 'right' | 'fast';

export interface SurveyResponseRow {
  survey_id: number;
  userid: string;
  rating: number;
  pace: SurveyPace;
  liked: string;
  improve: string;
  created_at: string;
}

export interface CohortSurvey {
  id: number;
  cohort: string;
  title: string;
  active: boolean;
  created_by: string;
  created_at: string;
  responseCount: number;
  avgRating: number | null;
  pace: { slow: number; right: number; fast: number };
  responses: SurveyResponseRow[];
}

export interface StudentSurvey {
  id: number;
  cohort: string;
  title: string;
  created_at: string;
  rating: number | null;
  pace: SurveyPace | null;
  liked: string | null;
  improve: string | null;
}

export type DoubtStatus = 'open' | 'answered' | 'resolved';

export interface DoubtMessage {
  id: number;
  author: string;
  from_staff: boolean;
  body: string;
  attachment?: string | null;
  attachment_data?: string | null;
  created_at: string;
}

export interface DoubtItem {
  id: number;
  userid?: string;
  student?: string;
  cohort?: string;
  pool: string;
  note_id: number | null;
  note_title: string | null;
  subject: string;
  status: DoubtStatus;
  draft?: string | null;
  draft_error?: string | null;
  created_at: string;
  updated_at: string;
  message_count: number;
  last_body: string | null;
  last_from_staff: boolean | null;
}

export interface DoubtThread {
  id: number;
  userid: string;
  student: string;
  cohort: string;
  pool: string;
  note_id: number | null;
  note_title: string | null;
  subject: string;
  status: DoubtStatus;
  draft: string | null;
  draft_error: string | null;
  created_at: string;
  updated_at: string;
  messages: DoubtMessage[];
}

export type JobKind = 'job' | 'internship';
export type JobMode = 'onsite' | 'hybrid' | 'remote';
export type ApplicationStatus = 'applied' | 'shortlisted' | 'interview' | 'offered' | 'placed' | 'rejected';

export interface StudentProfile {
  userid: string;
  headline: string;
  skills: string;
  experience: string;
  resume_url: string;
  github_url: string;
  linkedin_url: string;
  open_to_work: boolean;
  updated_at: string | null;
}

export interface StudentProfileInput {
  headline: string;
  skills: string;
  experience: string;
  resumeUrl: string;
  githubUrl: string;
  linkedinUrl: string;
  openToWork: boolean;
}

export interface PlacementJob {
  id: number;
  title: string;
  company: string;
  location: string;
  kind: JobKind;
  mode: JobMode;
  ctc: string;
  skills: string;
  description: string;
  apply_by: string | null;
  cohorts?: string[];
  active?: boolean;
  created_by?: string;
  created_at: string;
}

export interface PlacementJobInput {
  title: string;
  company: string;
  location: string;
  kind: JobKind;
  mode: JobMode;
  ctc: string;
  skills: string;
  description: string;
  applyBy: string | null;
  cohorts: string[];
  active: boolean;
}

export interface AdminPlacementApplication {
  id: number;
  job_id: number;
  userid: string;
  student: string;
  cohort: string;
  note: string;
  status: ApplicationStatus;
  admin_note: string;
  created_at: string;
  updated_at: string;
  headline: string | null;
  profile_skills: string | null;
  resume_url: string | null;
  github_url: string | null;
  linkedin_url: string | null;
}

export interface StudentPlacementApplication {
  id: number;
  job_id: number;
  title: string;
  company: string;
  kind: JobKind;
  location: string;
  ctc: string;
  note: string;
  status: ApplicationStatus;
  admin_note: string;
  created_at: string;
  updated_at: string;
}

export type BookingStatus = 'requested' | 'confirmed' | 'cancelled' | 'completed';
export type BookingResult = 'pending' | 'pass' | 'fail' | 'noshow';

export interface ExamSlot {
  id: number;
  exam_code: string;
  title: string;
  starts_at: string;
  minutes: number;
  seats: number;
  room: string;
  note: string;
  active?: boolean;
  booked?: number;
  seats_left?: number;
  created_at?: string;
}

export interface ExamSlotInput {
  examCode: string;
  title: string;
  startsAt: string;
  minutes: number;
  seats: number;
  room: string;
  note: string;
  active: boolean;
}

export interface AdminExamBooking {
  id: number;
  slot_id: number;
  exam_code: string;
  slot_title: string;
  starts_at: string;
  userid: string;
  student: string;
  cohort: string;
  redhat_id: string;
  status: BookingStatus;
  result: BookingResult;
  score: number | null;
  admin_note: string;
  created_at: string;
  updated_at: string;
}

export interface StudentExamBooking {
  id: number;
  slot_id: number;
  exam_code: string;
  title: string;
  starts_at: string;
  minutes: number;
  room: string;
  redhat_id: string;
  status: BookingStatus;
  result: BookingResult;
  score: number | null;
  admin_note: string;
  created_at: string;
}

export interface CorporateClient {
  id: number;
  company: string;
  contact_name: string;
  email: string;
  phone: string;
  cohorts: string[];
  portal_code: string;
  portal_enabled: boolean;
  note: string;
  expires_at: string | null;
  views_count: number;
  last_viewed_at: string | null;
  contract_value?: number;
  po_number?: string;
  headcount?: number;
  starts_on?: string | null;
  ends_on?: string | null;
  invoiced_amount?: number;
  paid_amount?: number;
  billing_gstin?: string;
  notes?: string;
  created_by: string;
  created_at: string;
}

export interface CorporateClientInput {
  company: string;
  contactName: string;
  email: string;
  phone: string;
  cohorts: string[];
  portalEnabled: boolean;
  note: string;
  expiresAt?: string | null;
  contractValue?: number;
  poNumber?: string;
  headcount?: number;
  startsOn?: string | null;
  endsOn?: string | null;
  invoicedAmount?: number;
  paidAmount?: number;
  billingGstin?: string;
  notes?: string;
}

export type ProposalStatus = 'draft' | 'sent' | 'accepted' | 'declined';

export interface CorporateProposal {
  id: number;
  enquiry_id: number | null;
  client_id: number | null;
  quote_no: string;
  company: string;
  contact_name: string;
  contact_email: string;
  contact_phone: string;
  title: string;
  headcount: number;
  amount: number;
  gst_rate: number;
  gst_amount: number;
  total_with_gst: number;
  deliverables: string;
  valid_until: string | null;
  status: ProposalStatus;
  created_by: string;
  created_at: string;
}

export interface CorporateProposalInput {
  enquiryId?: number | null;
  clientId?: number | null;
  company: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  title: string;
  headcount: number;
  amount: number;
  gstRate: number;
  deliverables?: string;
  validUntil?: string | null;
  status: ProposalStatus;
}

export interface CorporateReport {
  company: string;
  contactName: string;
  generatedAt: string;
  expiresAt?: string | null;
  windowStart?: string | null;
  windowEnd?: string | null;
  institute: Institute;
  batches: {
    cohort: string;
    sessionsHeld: number;
    sessionsScheduled: number;
    courseName: string | null;
    syllabusCovered: number;
    syllabusTotal: number;
    syllabusPercent: number | null;
  }[];
  learners: {
    username?: string;
    name: string;
    cohort: string;
    attendance: AttendanceSummary;
    labHours: number;
    examRuns: number;
    bestScore: number | null;
    maxScore: number | null;
    certificates: { code: string; course: string; issued_on: string }[];
  }[];
}

export interface BatchClasses {
  sessions: ClassSession[];
  attendance: Record<string, AttendanceSummary>;
  roster: { userid: string; name: string }[];
  syllabus?: BatchSyllabus | null;
  surveys?: CohortSurvey[];
  courses?: { id: number; name: string }[];
  alerts?: ClassAlerts;
}

export interface Certificate {
  id: number;
  code: string;
  userid: string;
  student: string;
  course: string;
  cohort: string;
  issued_on: string;
  remark: string;
  issued_by: string;
  created_at: string;
  revoked_at: string | null;
  revoke_reason: string | null;
}

export interface PublicCertificate {
  code: string;
  student: string;
  course: string;
  cohort: string;
  issued_on: string;
  remark: string;
  revoked: boolean;
  institute: Institute;
}

export type LessonCompletionSource = 'self' | 'exam' | 'trainer';

export interface LessonInput {
  moduleTitle: string;
  title: string;
  sortOrder?: number;
  noteId: number | null;
  homework: string;
  dueDaysOffset: number | null;
  objectiveTag: string;
}

export interface CourseLesson {
  id: number;
  course_id: number;
  module_title: string;
  title: string;
  sort_order: number;
  note_id: number | null;
  note_title: string | null;
  note_kind: string | null;
  homework: string;
  due_days_offset: number | null;
  objective_tag: string;
  created_at: string;
}

export interface StudentLessonView extends CourseLesson {
  course_name: string;
  completed: boolean;
  completed_at: string | null;
  source: LessonCompletionSource | null;
  due_date: string | null;
}

export interface ObjectiveMastery {
  objective: string;
  passed: number;
  total: number;
  masteryPct: number;
  lastCheckedAt: string | null;
}

export interface WeakObjective extends ObjectiveMastery {
  notes: { id: number; title: string; kind: string; is_drill: boolean }[];
}

export interface ReadinessSummary {
  readinessPct: number | null;
  trendDelta: number | null;
  attemptsCount: number;
  objectives: ObjectiveMastery[];
  weakObjectives: WeakObjective[];
}

export interface StudentTodayView {
  displayName: string;
  isAlumni: boolean;
  accessExpiresAt: string | null;
  cohorts: string[];
  nextClass: {
    id: number;
    cohort: string;
    topic: string;
    starts_at: string;
    minutes: number;
    mode: 'online' | 'offline';
    link: string;
  } | null;
  recentRecordings: {
    id: number;
    cohort: string;
    topic: string;
    starts_at: string;
    recording_url: string;
  }[];
  pendingLessons: StudentLessonView[];
  lessonsProgress: { completed: number; total: number };
  readiness: ReadinessSummary;
  streakDays: number;
  answeredDoubtsCount: number;
  nextInstalment: {
    enrolmentId: number;
    course: string;
    due: string;
    amount: number;
    overdue: number;
  } | null;
  certificatesCount: number;
  openPlacementsCount: number;
}

export interface MyCourseFeeEnrolment {
  id: number;
  course: string;
  batch: string;
  list_fee?: number;
  fee: number;
  status: EnrolmentStatus;
  coupon_code?: string;
  discount_reason?: string;
  plan: Instalment[];
  paid: number;
  balance: number;
  overdue: number;
  next: Instalment | null;
  refunded?: number;
  netPaid?: number;
  writeOffs?: number;
  upiUri?: string | null;
  payments: Payment[];
  adjustments?: FeeAdjustment[];
  orders?: PaymentOrder[];
}

export interface MyCourse {
  cohorts: string[];
  institute: Institute;
  upiPay?: UpiPayView;
  razorpayEnabled?: boolean;
  today: string;
  upcoming: Pick<ClassSession, 'id' | 'cohort' | 'topic' | 'starts_at' | 'minutes' | 'mode' | 'link' | 'recording_url' | 'cancelled'>[];
  history: { id: number; cohort: string; topic: string; starts_at: string; mode: 'online' | 'offline'; recording_url?: string; status: AttendanceMark | null }[];
  attendance: AttendanceSummary;
  fees: MyCourseFeeEnrolment[];
  certificates: { code: string; course: string; cohort: string; issued_on: string; remark: string }[];
  syllabi: BatchSyllabus[];
  lessons?: StudentLessonView[];
  surveys: StudentSurvey[];
  doubts: DoubtItem[];
  placements: {
    profile: StudentProfile | null;
    jobs: PlacementJob[];
    applications: StudentPlacementApplication[];
  };
  examCentre: {
    slots: ExamSlot[];
    bookings: StudentExamBooking[];
  };
}

/* ── Phase 5: Growth, Referrals, Campaigns, Mock Interviews & Achievements ── */

export interface GrowthSettings {
  googleReviewUrl: string;
  googleReviewAutoSend: boolean;
  defaultReferralRewardInr: number;
}

export type ReferralStatus = 'lead' | 'admitted' | 'rewarded' | 'cancelled';

export interface StudentReferralItem {
  id: number;
  referred_name: string;
  status: ReferralStatus;
  reward_amount: number;
  reward_note: string;
  created_at: string;
  rewarded_at: string | null;
}

export interface StudentReferralsView {
  code: string | null;
  defaultRewardInr: number;
  items: StudentReferralItem[];
}

export interface AdminReferralItem {
  id: number;
  referrer_userid: string;
  referrer_name: string;
  referrer_cohort: string;
  referral_code: string | null;
  enquiry_id: number | null;
  enquiry_status: EnquiryStatus | null;
  enquiry_course: string | null;
  referred_userid: string | null;
  referred_name: string;
  reward_amount: number;
  status: ReferralStatus;
  reward_note: string;
  created_at: string;
  rewarded_at: string | null;
  referrerActiveEnrolments: {
    id: number;
    course: string;
    unpaidBalance: number;
  }[];
}

export type CampaignSegmentId =
  | 'graduates_next_course'
  | 'warm_leads'
  | 'alumni_all'
  | 'active_students'
  | 'overdue_fees';

export interface CampaignPreview {
  segment: CampaignSegmentId;
  count: number;
  sample: {
    name: string;
    phone: string;
    detail: string;
  }[];
}

export type InterviewTrackId = 'linux' | 'ansible' | 'openshift' | 'devops';
export type InterviewMode = 'online' | 'offline';
export type InterviewBookingStatus = 'booked' | 'completed' | 'cancelled';

export interface InterviewQuestion {
  id: string;
  question: string;
  talkingPoints: string[];
}

export interface InterviewTrack {
  id: InterviewTrackId;
  title: string;
  role: string;
  questions: InterviewQuestion[];
}

export interface InterviewSlot {
  id: number;
  title: string;
  track: InterviewTrackId;
  interviewer: string;
  starts_at: string;
  duration_minutes: number;
  mode: InterviewMode;
  meeting_link: string;
  seats: number;
  seats_left: number;
  booked?: number;
  active?: boolean;
  created_by?: string;
  created_at?: string;
}

export interface InterviewSlotInput {
  title: string;
  track: InterviewTrackId;
  interviewer: string;
  startsAt: string;
  durationMinutes: number;
  mode: InterviewMode;
  meetingLink: string;
  seats: number;
  active: boolean;
}

export interface InterviewBooking {
  id: number;
  slot_id: number;
  title?: string;
  slot_title?: string;
  track: InterviewTrackId;
  interviewer: string;
  starts_at: string;
  duration_minutes?: number;
  mode?: InterviewMode;
  meeting_link?: string;
  userid?: string;
  student?: string;
  status: InterviewBookingStatus;
  rating: number | null;
  feedback: string;
  created_at: string;
}

export interface InterviewsResponse {
  tracks: InterviewTrack[];
  slots: InterviewSlot[];
  bookings: InterviewBooking[];
}

export interface StudentBadge {
  id: string;
  title: string;
  description: string;
  earned: boolean;
}

export interface LeaderboardEntry {
  rank: number;
  firstName: string;
  readinessPct: number | null;
  streakDays: number;
  isMe: boolean;
}

export interface AchievementsView {
  optIn: boolean;
  cohort: string;
  stats: {
    readinessPct: number | null;
    streakDays: number;
    certificatesCount: number;
    lessonsCompleted: number;
    lessonsTotal: number;
  };
  badges: StudentBadge[];
  earnedCount: number;
  leaderboard: LeaderboardEntry[];
}
