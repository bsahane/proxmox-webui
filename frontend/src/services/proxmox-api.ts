import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import Cookies from 'js-cookie';
import type { AdminPost, Audience, AiProviderInput, DeskMessage, NumberUse, DeskState, StudyHelp, PostInput, UpdateItem, WhatsAppBroadcast, WhatsAppContact, WhatsAppNumber, WhatsAppRecipient, WhatsAppState } from '@/types/proxmox';
import type { AdminNote, AdminSettings, AuditEntry, AutoscaleSettings, IdleLab, Blueprint, BlueprintCheck, BlueprintSpec, BulkResult, Cohort, CourseNote, CreateStudentsResult, Credential, ExamAttempt, ExamProgress, HostChange, Job, Lab, LabAction, LabNetwork, NewStudent, NodesFleetResponse, NoteInput, PointLedgerEntry, PowerDriver, ProxmoxNodeItem, Student, StudentFleetResponse, StudentPointsSummary, TemplateSource, Machine, PowerAction, PublicSettings, Readiness, ReadinessCheck, Realm, Schedules, Ticket } from '@/types/proxmox';

// Everything goes through the same-origin nginx proxy (Vite proxy in dev), never straight to Proxmox.
const pve = axios.create({ baseURL: '/api2/json/', timeout: 30000 });
const backend = axios.create({ baseURL: '/api/autostop/', timeout: 15000 });
const labsApi = axios.create({ baseURL: '/api/labs/', timeout: 185000 });
const settingsApi = axios.create({ baseURL: '/api/settings/', timeout: 20000 });
// Admin work runs as the admin against Proxmox, so it needs their CSRF token too. Applying SDN can take minutes.
const adminApi = axios.create({ baseURL: '/api/admin/', timeout: 6 * 60_000 });
const updatesApi = axios.create({ baseURL: '/api/updates/', timeout: 20000 });
const messagingApi = axios.create({ baseURL: '/api/admin/messaging/', timeout: 130_000 }); // starting a WhatsApp number is slow
const SESSION_KEY = 'proxmox_session';
const TICKET_LIFETIME = 2 * 60 * 60 * 1000; // Proxmox tickets expire after 2 h

let ticket: Ticket | null = null;
let onUnauthorized: () => void = () => {};

const withCsrf = (config: InternalAxiosRequestConfig) => {
  if (ticket && config.method !== 'get') config.headers.CSRFPreventionToken = ticket.CSRFPreventionToken;
  return config;
};
pve.interceptors.request.use(withCsrf);
labsApi.interceptors.request.use(withCsrf);
adminApi.interceptors.request.use(withCsrf);
updatesApi.interceptors.request.use(withCsrf);
messagingApi.interceptors.request.use(withCsrf);
pve.interceptors.response.use(undefined, (err: AxiosError) => {
  if (err.response?.status === 401 && ticket && !err.config?.url?.startsWith('access/ticket')) onUnauthorized();
  return Promise.reject(err);
});

/** Turn axios failures into sentences a student can act on. */
export function explain(err: unknown, fallback = 'Something went wrong.'): string {
  if (err instanceof AxiosError) {
    if (!err.response) return 'Can’t reach the lab server. Check your connection and try again.';
    const s = err.response.status;
    const data = err.response.data as { message?: string; error?: { message?: string } } | undefined;
    if (s === 401) return 'Your session has ended. Sign in again.';
    if (s === 403) return data?.message ?? 'Your account isn’t allowed to do that on this machine.';
    if (data?.message) return data.message;
    if (data?.error?.message) return data.error.message;
    // Proxmox puts the reason in the status text, e.g. "VM 101 not running"
    if (err.response.statusText) return err.response.statusText;
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function store(t: Ticket) {
  ticket = t;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ ticket: t, timestamp: Date.now() }));
  // The console iframe and the auto-stop backend both authenticate with this cookie.
  Cookies.set('PVEAuthCookie', t.ticket, { path: '/', sameSite: 'Strict', secure: location.protocol === 'https:' });
}

export const proxmoxApi = {
  setUnauthorizedHandler(fn: () => void) {
    onUnauthorized = fn;
  },

  /** Restore a saved session if its ticket is still valid. */
  loadSession(): Ticket | null {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw) as { ticket: Ticket; timestamp: number };
      if (Date.now() - s.timestamp < TICKET_LIFETIME) {
        store(s.ticket);
        return s.ticket;
      }
    } catch {
      /* corrupt entry: fall through and clear it */
    }
    this.clearSession();
    return null;
  },

  clearSession() {
    ticket = null;
    localStorage.removeItem(SESSION_KEY);
    Cookies.remove('PVEAuthCookie', { path: '/' });
  },

  async realms(): Promise<Realm[]> {
    const res = await pve.get<{ data: Realm[] }>('access/domains');
    return res.data.data;
  },

  /** Throws Error('TOTP_REQUIRED') when the account has two-factor auth and no code was given. */
  async login(username: string, password: string, realm: string, otp?: string): Promise<Ticket> {
    // "student1@pve" already names its realm
    const body = username.includes('@') ? { username, password } : { username, password, realm };
    let t: Ticket;
    try {
      t = (await pve.post<{ data: Ticket }>('access/ticket', body)).data.data;
    } catch (err) {
      if (err instanceof AxiosError && err.response?.status === 401) {
        throw new Error('Wrong username or password.');
      }
      throw new Error(explain(err));
    }

    if (t.ticket.startsWith('PVE:!tfa!')) {
      if (!otp) throw new Error('TOTP_REQUIRED');
      try {
        t = (
          await pve.post<{ data: Ticket }>('access/ticket', {
            username: t.username,
            'tfa-challenge': t.ticket,
            password: `totp:${otp}`,
          })
        ).data.data;
      } catch {
        throw new Error('That code didn’t work. Use the current 6-digit code from your authenticator.');
      }
    }
    store(t);
    return t;
  },

  /** Swap the current ticket for a fresh one so long exam sessions don't expire. */
  async renew(): Promise<void> {
    if (!ticket) return;
    const res = await pve.post<{ data: Ticket }>('access/ticket', {
      username: ticket.username,
      password: ticket.ticket,
    });
    store(res.data.data);
  },

  /** Unified student/admin labs and machines across all registered standalone Proxmox servers. */
  async myFleet(): Promise<StudentFleetResponse> {
    return (await labsApi.get<StudentFleetResponse>('mine')).data;
  },

  /** Student point balance and recent point ledger entries. */
  async myPoints(): Promise<{ points: StudentPointsSummary | null; ledger: PointLedgerEntry[] }> {
    return (await labsApi.get<{ points: StudentPointsSummary | null; ledger: PointLedgerEntry[] }>('points')).data;
  },

  /** This account's own practice exams, newest first. */
  async exams(): Promise<ExamAttempt[]> {
    return (await labsApi.get<ExamAttempt[]>('exams')).data;
  },

  async startExam(exam: { pool: string; minutes: number; paper?: string }): Promise<number> {
    return (await labsApi.post<{ id: number }>('exams', exam, { timeout: 8000 })).data.id;
  },

  async saveExamProgress(id: number, progress: ExamProgress): Promise<void> {
    await labsApi.patch(`exams/${id}`, progress);
  },

  async adminExams(): Promise<ExamAttempt[]> {
    return (await adminApi.get<ExamAttempt[]>('exams')).data;
  },

  /** Notes and question papers shared with this account (admins: everything that is shared). */
  async notes(): Promise<CourseNote[]> {
    return (await labsApi.get<CourseNote[]>('notes')).data;
  },

  async noteBody(id: number): Promise<string> {
    return (await labsApi.get<{ body: string }>(`notes/${id}`)).data.body;
  },

  /** All VMs and containers this account can see across all registered Proxmox servers. */
  async machines(): Promise<Machine[]> {
    const data = await this.myFleet();
    return data.machines;
  },

  /** Launch an assigned on-demand lab onto an available online node (or wake a standby node). */
  async launchLab(labId: number): Promise<{ status: string; nodeSlug?: string; message?: string }> {
    return (await labsApi.post(`launch/${labId}`)).data;
  },

  /** Fire a power action across any standalone node and wait until Proxmox reports the task finished. */
  async power(m: Machine, action: PowerAction): Promise<void> {
    await labsApi.post(`machines/${encodeURIComponent(m.node)}/${m.type}/${m.vmid}/power`, { action });
  },

  /** Roll the machine back to the lab snapshot across any standalone node. */
  async rebuild(m: Machine): Promise<void> {
    await labsApi.post(`machines/${encodeURIComponent(m.node)}/${m.type}/${m.vmid}/rebuild`, {});
  },

  /** Proxmox's own noVNC / xterm.js page, served through the scoped cross-node /api/console proxy. */
  consoleUrl(m: Pick<Machine, 'node' | 'type' | 'vmid' | 'name'> & { pveNode?: string }): string {
    const params = new URLSearchParams({
      console: m.type === 'qemu' ? 'kvm' : 'lxc',
      [m.type === 'qemu' ? 'novnc' : 'xtermjs']: '1',
      vmid: String(m.vmid),
      vmname: m.name,
      node: m.pveNode || m.node,
      resize: 'scale',
    });
    return `/api/console/${encodeURIComponent(m.node)}/${m.type}/${m.vmid}?${params}`;
  },

  async schedules(vmids: number[]): Promise<Schedules> {
    if (vmids.length === 0) return { enabled: false, schedules: [] };
    return (await backend.get<Schedules>('schedules', { params: { vmids: vmids.join(',') } })).data;
  },

  async labNetworks(pools: string[]): Promise<Record<string, LabNetwork>> {
    if (pools.length === 0) return {};
    return (await labsApi.get<Record<string, LabNetwork>>('networks', { params: { pools: pools.join(',') } })).data;
  },

  async setAutoStop(m: Machine, minutes: number): Promise<void> {
    await backend.post('schedule', { vmid: m.vmid, node: m.node, name: m.name, type: m.type, minutes });
  },

  async cancelAutoStop(m: Machine): Promise<void> {
    await backend.delete(`schedule/${m.vmid}/${encodeURIComponent(m.node)}`);
  },

  async publicSettings(): Promise<PublicSettings> {
    return (await settingsApi.get<PublicSettings>('public')).data;
  },

  /** Same rule the backend enforces: Sys.Modify on / in Proxmox. */
  async isAdmin(): Promise<boolean> {
    const res = await pve.get<{ data: Record<string, Record<string, number>> }>('access/permissions', { params: { path: '/' } });
    return res.data.data['/']?.['Sys.Modify'] !== undefined; // value is the propagate flag; 0 still means held
  },

  async adminSettings(): Promise<AdminSettings> {
    return (await settingsApi.get<AdminSettings>('')).data;
  },

  /** apiToken: undefined keeps the current one, '' removes it. */
  async saveSettings(patch: { labSnapshot?: string; apiToken?: string; defaultHoursPerVm?: number }): Promise<AdminSettings> {
    return (await settingsApi.put<AdminSettings>('', patch)).data;
  },

  /** Point the app at a Proxmox host; the backend first checks the admin login on that host. */
  async setHost(change: HostChange): Promise<AdminSettings> {
    return (await settingsApi.post<AdminSettings>('host', change)).data;
  },

  async readiness(): Promise<Readiness> {
    return (await adminApi.get<Readiness>('readiness')).data;
  },

  async fixReadiness(id: ReadinessCheck['id']): Promise<void> {
    await adminApi.post(`readiness/${id}/fix`);
  },

  async cohorts(): Promise<Cohort[]> {
    return (await adminApi.get<Cohort[]>('cohorts')).data;
  },

  async createCohort(id: string, comment: string): Promise<void> {
    await adminApi.post('cohorts', { id, comment });
  },

  async deleteCohort(id: string): Promise<void> {
    await adminApi.delete(`cohorts/${encodeURIComponent(id)}`);
  },

  async students(): Promise<Student[]> {
    return (await adminApi.get<Student[]>('students')).data;
  },

  /** expire: epoch seconds, 0 = never. Passwords come back once and are never stored. */
  async createStudents(cohort: string, expire: number, users: NewStudent[], initialPoints?: number): Promise<CreateStudentsResult> {
    return (await adminApi.post<CreateStudentsResult>('students', { cohort, expire, users, initialPoints })).data;
  },

  async studentPoints(userid: string): Promise<{ points: StudentPointsSummary; ledger: PointLedgerEntry[] }> {
    return (await adminApi.get<{ points: StudentPointsSummary; ledger: PointLedgerEntry[] }>(`students/${encodeURIComponent(userid)}/points`)).data;
  },

  async adjustStudentPoints(
    userids: string[],
    change: { mode: 'add' | 'deduct' | 'set'; points: number; reason?: string },
  ): Promise<{ updated: StudentPointsSummary[] }> {
    return (await adminApi.post<{ updated: StudentPointsSummary[] }>('students/points', { userids, ...change })).data;
  },

  async updateStudents(userids: string[], change: { enable?: boolean; expire?: number; cohort?: string }): Promise<BulkResult> {
    return (await adminApi.patch<BulkResult>('students', { userids, ...change })).data;
  },

  /** Throws an error whose response has needsConfirmation when Proxmox wants the admin's own password. */
  async resetPassword(userid: string, confirmationPassword?: string): Promise<Credential> {
    return (await adminApi.post<Credential>(`students/${encodeURIComponent(userid)}/password`, { confirmationPassword })).data;
  },

  async deleteStudent(userid: string): Promise<void> {
    await adminApi.delete(`students/${encodeURIComponent(userid)}`);
  },

  async blueprints(): Promise<Blueprint[]> {
    return (await adminApi.get<Blueprint[]>('blueprints')).data;
  },

  /** Dry run: errors, live template warnings and capacity. Saves nothing. */
  async checkBlueprint(spec: BlueprintSpec): Promise<BlueprintCheck> {
    return (await adminApi.post<BlueprintCheck>('blueprints/check', { spec })).data;
  },

  async createBlueprint(b: { slug: string; name: string; spec: BlueprintSpec }): Promise<Blueprint> {
    return (await adminApi.post<Blueprint>('blueprints', b)).data;
  },

  async updateBlueprint(id: number, b: { name: string; spec: BlueprintSpec }): Promise<Blueprint> {
    return (await adminApi.put<Blueprint>(`blueprints/${id}`, b)).data;
  },

  async deleteBlueprint(id: number): Promise<void> {
    await adminApi.delete(`blueprints/${id}`);
  },

  async adminNotes(): Promise<AdminNote[]> {
    return (await adminApi.get<AdminNote[]>('notes')).data;
  },

  async adminNoteBody(id: number): Promise<string> {
    return (await adminApi.get<{ body: string }>(`notes/${id}`)).data.body;
  },

  /** id null creates. The text and its access list are saved together. */
  async saveNote(id: number | null, note: NoteInput): Promise<void> {
    await (id === null ? adminApi.post('notes', note) : adminApi.put(`notes/${id}`, note));
  },

  async deleteNote(id: number): Promise<void> {
    await adminApi.delete(`notes/${id}`);
  },

  async labs(): Promise<Lab[]> {
    return (await adminApi.get<Lab[]>('labs')).data;
  },

  /** Reserve a lab per student and start one provisioning job. Pass users or a cohort. */
  async idleLabs(days: number): Promise<IdleLab[]> {
    return (await adminApi.get<IdleLab[]>('labs/idle', { params: { days } })).data;
  },

  async audit(filter: { action?: string; limit?: number }): Promise<AuditEntry[]> {
    return (await adminApi.get<AuditEntry[]>('audit', { params: { limit: filter.limit ?? 100, action: filter.action || undefined } })).data;
  },

  async assignLabs(a: {
    blueprintId: number;
    users?: string[];
    cohort?: string;
    endsAt?: string | null;
    onDemand?: boolean;
    pinned?: boolean;
    pointsMode?: 'ensure_course' | 'add' | 'set' | 'none';
    points?: number;
    labQuotaPoints?: number | null;
  }): Promise<{ jobId: string | null; onDemand?: boolean; created: number; skipped: string[] }> {
    return (await adminApi.post('labs', a)).data;
  },

  /** Jobs for everything but autostop/points, which apply at once. Class actions skip labs that aren't ready. */
  async labAction(
    ids: number[],
    action: LabAction,
    opts: {
      minutes?: number;
      endsAt?: string | null;
      pointsMode?: 'add' | 'deduct' | 'set' | 'ensure_course';
      points?: number;
      reason?: string;
      quotaPoints?: number | null;
      resetUsed?: boolean;
    } = {},
  ): Promise<{ jobId?: string; skipped?: number; machines?: number; stopAt?: string; students?: number; quotaPoints?: number | null }> {
    return (await adminApi.post('labs/actions', { ids, action, ...opts })).data;
  },

  async templateSources(): Promise<{ guests: TemplateSource[]; unreachable: string[] }> {
    return (await adminApi.get('templates/sources')).data;
  },

  /** Starts a job that copies a stopped machine and converts the copy to a template. */
  async createTemplate(t: { node: string; vmid: number; name: string }): Promise<{ jobId: string }> {
    return (await adminApi.post('templates', t)).data;
  },

  /** Starts a job that makes a template of every machine in a lab, then saves a blueprint using them. */
  async saveLabAsBlueprint(labId: number, b: { slug: string; name: string }): Promise<{ jobId: string }> {
    return (await adminApi.post(`labs/${labId}/template`, b)).data;
  },

  /** Starts a job that builds small Rocky 9 VM stand-ins for the layout's missing templates. */
  async createPlaceholderTemplates(spec: BlueprintSpec): Promise<{ jobId: string; node: string; vmids: number[]; storage: string; download: boolean; enabledImportOn: string | null; replaced: number[]; password: string }> {
    return (await adminApi.post('blueprints/placeholder-templates', { spec })).data;
  },

  async job(id: string): Promise<Job> {
    return (await adminApi.get<Job>(`jobs/${id}`)).data;
  },

  async jobs(): Promise<Job[]> {
    return (await adminApi.get<Job[]>('jobs')).data;
  },

  /** Hands the job the caller's current ticket; finished steps are skipped. */
  async resumeJob(id: string): Promise<void> {
    await adminApi.post(`jobs/${id}/resume`);
  },

  async cancelJob(id: string): Promise<void> {
    await adminApi.post(`jobs/${id}/cancel`);
  },

  async nodesFleet(): Promise<NodesFleetResponse> {
    return (await adminApi.get<NodesFleetResponse>('nodes')).data;
  },

  async createNode(input: {
    slug?: string;
    name: string;
    host: string;
    port?: number;
    apiToken: string;
    priority?: number;
    maxRamRatio?: number;
    isPrimary?: boolean;
    powerDriver?: PowerDriver;
    powerConfig?: Record<string, unknown> | null;
  }): Promise<ProxmoxNodeItem> {
    return (await adminApi.post<ProxmoxNodeItem>('nodes', input)).data;
  },

  async updateNode(
    id: number,
    patch: {
      name?: string;
      host?: string;
      port?: number;
      apiToken?: string;
      priority?: number;
      maxRamRatio?: number;
      schedState?: 'online' | 'draining' | 'maintenance';
      isPrimary?: boolean;
      powerDriver?: PowerDriver;
      powerConfig?: Record<string, unknown> | null;
    },
  ): Promise<ProxmoxNodeItem> {
    return (await adminApi.patch<ProxmoxNodeItem>(`nodes/${id}`, patch)).data;
  },

  async probeNode(id: number, ensureSdn = false): Promise<ProxmoxNodeItem> {
    return (await adminApi.post<ProxmoxNodeItem>(`nodes/${id}/probe`, { ensureSdn })).data;
  },

  async wakeNode(id: number): Promise<ProxmoxNodeItem> {
    return (await adminApi.post<ProxmoxNodeItem>(`nodes/${id}/wake`)).data;
  },

  async shutdownNode(id: number, drainFirst = false): Promise<{ message: string; node: ProxmoxNodeItem }> {
    return (await adminApi.post<{ message: string; node: ProxmoxNodeItem }>(`nodes/${id}/shutdown`, { drainFirst })).data;
  },

  async deleteNode(id: number): Promise<void> {
    await adminApi.delete(`nodes/${id}`);
  },

  async saveAutoscale(autoscale: AutoscaleSettings): Promise<AutoscaleSettings> {
    return (await adminApi.put<AutoscaleSettings>('autoscale', autoscale)).data;
  },

  /* ── Updates (everyone) ── */

  async updates(): Promise<UpdateItem[]> {
    return (await updatesApi.get<UpdateItem[]>('')).data;
  },

  /** Opening the text also marks it read for a student. */
  async updateBody(id: number): Promise<string> {
    return (await updatesApi.get<{ body: string }>(String(id))).data.body;
  },

  async myWhatsApp(): Promise<WhatsAppContact & { enabled: boolean }> {
    return (await updatesApi.get<WhatsAppContact & { enabled: boolean }>('whatsapp')).data;
  },

  /** null stops messages and erases the number. */
  async saveMyWhatsApp(phone: string | null): Promise<void> {
    await updatesApi.put('whatsapp', phone === null ? { stop: true } : { phone });
  },

  /* ── Updates and WhatsApp (admins) ── */

  async adminPosts(): Promise<AdminPost[]> {
    return (await messagingApi.get<AdminPost[]>('posts')).data;
  },

  async adminPostBody(id: number): Promise<string> {
    return (await messagingApi.get<{ body: string }>(`posts/${id}`)).data.body;
  },

  /** id null creates. */
  async savePost(id: number | null, post: PostInput): Promise<{ id: number }> {
    return (await (id === null ? messagingApi.post<{ id: number }>('posts', post) : messagingApi.put<{ id: number }>(`posts/${id}`, post))).data;
  },

  async deletePost(id: number): Promise<void> {
    await messagingApi.delete(`posts/${id}`);
  },

  async contacts(): Promise<Record<string, WhatsAppContact>> {
    return (await messagingApi.get<Record<string, WhatsAppContact>>('contacts')).data;
  },

  /** An empty phone removes the number. */
  async saveContact(userid: string, phone: string): Promise<void> {
    await messagingApi.put(`contacts/${encodeURIComponent(userid)}`, { phone });
  },

  async whatsapp(): Promise<WhatsAppState> {
    return (await messagingApi.get<WhatsAppState>('whatsapp')).data;
  },

  /** An empty apiKey keeps the saved one; an empty url turns WhatsApp off. */
  async saveWhatsAppGateway(url: string, apiKey: string): Promise<void> {
    await messagingApi.put('whatsapp', { url, apiKey });
  },

  async addWhatsAppNumber(name: string): Promise<WhatsAppNumber> {
    return (await messagingApi.post<WhatsAppNumber>('whatsapp/numbers', { name })).data;
  },

  /** With the QR code (a data URL) while one is waiting to be scanned. */
  async whatsappNumber(id: string): Promise<WhatsAppNumber & { qr: string | null }> {
    return (await messagingApi.get<WhatsAppNumber & { qr: string | null }>(`whatsapp/numbers/${id}`)).data;
  },

  async startWhatsAppNumber(id: string): Promise<void> {
    await messagingApi.post(`whatsapp/numbers/${id}/start`);
  },

  async useWhatsAppNumber(id: string, change: Partial<NumberUse>): Promise<void> {
    await messagingApi.patch(`whatsapp/numbers/${id}`, change);
  },

  async removeWhatsAppNumber(id: string): Promise<void> {
    await messagingApi.delete(`whatsapp/numbers/${id}`);
  },

  async whatsappMessages(): Promise<WhatsAppBroadcast[]> {
    return (await messagingApi.get<WhatsAppBroadcast[]>('whatsapp/messages')).data;
  },

  async whatsappRecipients(id: number): Promise<WhatsAppRecipient[]> {
    return (await messagingApi.get<WhatsAppRecipient[]>(`whatsapp/messages/${id}`)).data;
  },

  async sendWhatsApp(m: Audience & { numberId: string; text: string }): Promise<{ id: number; queued: number }> {
    return (await messagingApi.post<{ id: number; queued: number }>('whatsapp/messages', m)).data;
  },

  async desk(): Promise<DeskState> {
    return (await messagingApi.get<DeskState>('desk')).data;
  },

  async saveDeskFacts(facts: string): Promise<void> {
    await messagingApi.put('desk', { facts });
  },

  async saveStudyHelp(study: StudyHelp): Promise<void> {
    await messagingApi.put('desk/study', study);
  },

  async aiModels(p: AiProviderInput): Promise<string[]> {
    return (await messagingApi.post<string[]>('desk/ai/models', p)).data;
  },

  /** Saves the provider and uses it for drafts from now on. */
  async saveAi(p: AiProviderInput): Promise<void> {
    await messagingApi.put('desk/ai', p);
  },

  async forgetAi(provider: string): Promise<void> {
    await messagingApi.delete(`desk/ai/${provider}`);
  },

  async deskMessages(id: number): Promise<DeskMessage[]> {
    return (await messagingApi.get<DeskMessage[]>(`desk/chats/${id}`)).data;
  },

  /** lastId is the newest message on screen: the server refuses if they wrote again since. */
  async replyFromDesk(id: number, text: string, lastId: number): Promise<void> {
    await messagingApi.post(`desk/chats/${id}/reply`, { text, lastId });
  },

  async changeDeskChat(id: number, change: 'mute' | 'unmute' | 'done' | 'redraft' | 'handover'): Promise<void> {
    await messagingApi.patch(`desk/chats/${id}`, { change });
  },

  async deleteDeskChat(id: number): Promise<void> {
    await messagingApi.delete(`desk/chats/${id}`);
  },

  async cancelWhatsApp(id: number): Promise<void> {
    await messagingApi.post(`whatsapp/messages/${id}/cancel`);
  },

  async retryWhatsApp(id: number): Promise<{ queued: number }> {
    return (await messagingApi.post<{ queued: number }>(`whatsapp/messages/${id}/retry`)).data;
  },
};
