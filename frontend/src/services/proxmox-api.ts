import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import Cookies from 'js-cookie';
import type { AdminSettings, AuditEntry, IdleLab, Blueprint, BlueprintCheck, BlueprintSpec, BulkResult, Cohort, CreateStudentsResult, Credential, HostChange, Job, Lab, LabAction, LabNetwork, NewStudent, Student, Machine, PowerAction, PublicSettings, Readiness, ReadinessCheck, Realm, Schedules, Ticket } from '@/types/proxmox';

// Everything goes through the same-origin nginx proxy (Vite proxy in dev), never straight to Proxmox.
const pve = axios.create({ baseURL: '/api2/json/', timeout: 30000 });
const backend = axios.create({ baseURL: '/api/autostop/', timeout: 15000 });
const labsApi = axios.create({ baseURL: '/api/labs/', timeout: 15000 });
const settingsApi = axios.create({ baseURL: '/api/settings/', timeout: 20000 });
// Admin work runs as the admin against Proxmox, so it needs their CSRF token too. Applying SDN can take minutes.
const adminApi = axios.create({ baseURL: '/api/admin/', timeout: 6 * 60_000 });
const SESSION_KEY = 'proxmox_session';
const TICKET_LIFETIME = 2 * 60 * 60 * 1000; // Proxmox tickets expire after 2 h

let ticket: Ticket | null = null;
let onUnauthorized: () => void = () => {};

const withCsrf = (config: InternalAxiosRequestConfig) => {
  if (ticket && config.method !== 'get') config.headers.CSRFPreventionToken = ticket.CSRFPreventionToken;
  return config;
};
pve.interceptors.request.use(withCsrf);
adminApi.interceptors.request.use(withCsrf);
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

  /** All VMs and containers this account can see (Proxmox applies pool ACLs), minus templates. */
  async machines(): Promise<Machine[]> {
    const res = await pve.get<{ data: (Machine & { template?: number })[] }>('cluster/resources', {
      params: { type: 'vm' },
    });
    return res.data.data
      .filter((m) => !m.template)
      .map((m) => ({ ...m, name: m.name || `${m.type}-${m.vmid}` }))
      .sort((a, b) => (a.pool ?? '').localeCompare(b.pool ?? '') || a.name.localeCompare(b.name));
  },

  /** Fire a power action and wait until Proxmox reports the task finished. */
  async power(m: Machine, action: PowerAction): Promise<void> {
    const res = await pve.post<{ data: string }>(`nodes/${m.node}/${m.type}/${m.vmid}/status/${action}`, {});
    await waitForTask(m.node, res.data.data);
  },

  /** Roll the machine back to the lab snapshot (an admin setting). */
  async rebuild(m: Machine): Promise<void> {
    const { labSnapshot: LAB_SNAPSHOT } = await this.publicSettings();
    const snaps = (await pve.get<{ data: { name: string }[] }>(`nodes/${m.node}/${m.type}/${m.vmid}/snapshot`)).data.data;
    if (!snaps.some((s) => s.name === LAB_SNAPSHOT)) {
      throw new Error(`${m.name} has no “${LAB_SNAPSHOT}” snapshot to rebuild from. Ask your instructor to create one.`);
    }
    const res = await pve.post<{ data: string }>(
      `nodes/${m.node}/${m.type}/${m.vmid}/snapshot/${encodeURIComponent(LAB_SNAPSHOT)}/rollback`,
      {},
    );
    await waitForTask(m.node, res.data.data);
  },

  /** Proxmox's own noVNC / xterm.js page, served through the /__console__ proxy. */
  consoleUrl(m: Pick<Machine, 'node' | 'type' | 'vmid' | 'name'>): string {
    const params = new URLSearchParams({
      console: m.type === 'qemu' ? 'kvm' : 'lxc',
      [m.type === 'qemu' ? 'novnc' : 'xtermjs']: '1',
      vmid: String(m.vmid),
      vmname: m.name,
      node: m.node,
      resize: 'scale',
    });
    return `/__console__?${params}`;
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
  async saveSettings(patch: { labSnapshot?: string; apiToken?: string }): Promise<AdminSettings> {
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
  async createStudents(cohort: string, expire: number, users: NewStudent[]): Promise<CreateStudentsResult> {
    return (await adminApi.post<CreateStudentsResult>('students', { cohort, expire, users })).data;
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

  async assignLabs(a: { blueprintId: number; users?: string[]; cohort?: string; endsAt?: string | null }): Promise<{ jobId: string; created: number; skipped: string[] }> {
    return (await adminApi.post('labs', a)).data;
  },

  /** Jobs for everything but autostop, which applies at once. Class actions skip labs that aren't ready. */
  async labAction(
    ids: number[],
    action: LabAction,
    opts: { minutes?: number; endsAt?: string | null } = {},
  ): Promise<{ jobId?: string; skipped?: number; machines?: number; stopAt?: string }> {
    return (await adminApi.post('labs/actions', { ids, action, ...opts })).data;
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
};

async function waitForTask(node: string, upid: string, timeoutMs = 180_000): Promise<void> {
  if (!upid || !upid.startsWith('UPID:')) return;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const s = (
      await pve.get<{ data: { status: string; exitstatus?: string } }>(
        `nodes/${node}/tasks/${encodeURIComponent(upid)}/status`,
      )
    ).data.data;
    if (s.status === 'stopped') {
      if (s.exitstatus && s.exitstatus !== 'OK' && !s.exitstatus.startsWith('WARNINGS')) throw new Error(s.exitstatus);
      return;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  // ponytail: give up silently after 3 min; the 15 s list refresh shows the real state.
}
