import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Check, ChevronRight, Copy, Eye, EyeOff, ExternalLink, Loader2 } from 'lucide-react';
import { Masthead } from '@/components/masthead';
import { Button } from '@/components/ui/button';
import { useIsAdmin } from '@/lib/lab';
import { pushToast } from '@/lib/ui-store';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import { cn, copyText } from '@/lib/utils';
import type { AdminSettings as Settings } from '@/types/proxmox';

/** The admin area: Masthead, a tab row, and the active tab below it. Only Proxmox admins get in. */
export default function AdminLayout() {
  const admin = useIsAdmin();
  const location = useLocation();
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => {
    navRef.current
      ?.querySelector<HTMLElement>('[aria-current="page"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [location.pathname]);

  if (admin.data === false) return <Navigate to="/dashboard" replace />;

  const tab = ({ isActive }: { isActive: boolean }) =>
    cn(
      'relative flex h-10 shrink-0 items-center px-1 text-sm font-medium transition-colors',
      isActive ? 'text-ink' : 'text-ink-2 hover:text-ink',
    );

  return (
    <div className="min-h-screen">
      <Masthead />
      <main className="mx-auto max-w-6xl px-4 pb-16 pt-6 sm:pt-8 sm:px-6">
        <h1 className="text-2xl font-semibold tracking-tight">Admin</h1>
        <nav
          ref={navRef}
          className="tab-rail scroll-fade-x mt-4 flex gap-6 overflow-x-auto overflow-y-hidden border-b border-line [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          aria-label="Admin"
        >
          <NavLink to="/admin" end className={tab}>
            Overview
          </NavLink>
          <NavLink to="/admin/nodes" className={tab}>
            Nodes
          </NavLink>
          <NavLink to="/admin/students" className={tab}>
            Students
          </NavLink>
          <NavLink to="/admin/templates" className={tab}>
            Templates
          </NavLink>
          <NavLink to="/admin/blueprints" className={tab}>
            Blueprints
          </NavLink>
          <NavLink to="/admin/labs" className={tab}>
            Labs
          </NavLink>
          <NavLink to="/admin/notes" className={tab}>
            Notes
          </NavLink>
          <NavLink to="/admin/updates" className={tab}>
            Updates
          </NavLink>
          <NavLink to="/admin/whatsapp" className={tab}>
            WhatsApp
          </NavLink>
          <NavLink to="/admin/desk" className={tab}>
            Desk
          </NavLink>
          <NavLink to="/admin/jobs" className={tab}>
            Jobs
          </NavLink>
          <NavLink to="/admin/audit" className={tab}>
            Audit
          </NavLink>
          <NavLink to="/admin/settings" className={tab}>
            Settings
          </NavLink>
        </nav>
        {admin.data && <Outlet />}
      </main>
    </div>
  );
}

export function AdminSettings() {
  const settings = useQuery({ queryKey: ['adminSettings'], queryFn: () => proxmoxApi.adminSettings() });
  return (
    <>
      <p className="mt-6 text-ink-2">Settings for every student using this lab server. Changes apply immediately.</p>
      {settings.isError && <Alert>{explain(settings.error)}</Alert>}
      {!settings.data ? (
        !settings.isError && <Loading>Loading settings…</Loading>
      ) : (
        <div className="mt-6 space-y-6">
          <HostSection s={settings.data} />
          <TokenSection s={settings.data} />
          <DefaultPointsSection s={settings.data} />
          <SnapshotSection s={settings.data} />
        </div>
      )}
    </>
  );
}

/* ── Sections ───────────────────────────────────────────────────────────── */

function HostSection({ s }: { s: Settings }) {
  const navigate = useNavigate();
  const logout = useAuthStore((st) => st.logout);
  return (
    <Section
      title="Proxmox server"
      current={<span className="data">{s.host}:{s.port}</span>}
      help="To switch servers, sign in as an administrator on the new one (for example root@pam) so we can check it works. Everyone, you included, signs in again afterwards."
    >
      <HostForm
        initial={s}
        submitLabel="Check and switch"
        onDone={() => {
          logout();
          navigate('/', { replace: true });
        }}
      />
    </Section>
  );
}

const TOKEN_SHELL = `pveum role add ExamLabAutostop --privs "VM.Audit VM.PowerMgmt"
pveum user add autostop@pve --comment "Exam Lab auto-stop"
pveum acl modify /vms --users autostop@pve --roles ExamLabAutostop
pveum user token add autostop@pve scheduler --privsep 0`;

function TokenSection({ s }: { s: Settings }) {
  const [token, setToken] = useState('');
  const save = useSave();
  const pveUrl = `https://${s.host}:${s.port}`;
  return (
    <Section
      title="Auto-stop API token"
      current={s.tokenId ? <span className="data">{s.tokenId}</span> : <span className="text-warn-ink">Not set: auto-stop is off</span>}
      help={
        <>
          Shuts labs down when a student’s timer runs out or a lab’s end date passes, even with no browser open. The token only needs{' '}
          <span className="data">VM.Audit</span> (to find lab machines) and <span className="data">VM.PowerMgmt</span> (to shut them down) on{' '}
          <span className="data">/vms</span>.
        </>
      }
    >
      <details className="group mb-5 rounded-md border border-line" open={!s.tokenId}>
        <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 text-sm font-medium text-ink hover:bg-surface-2 [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden className="h-4 w-4 text-ink-2 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" />
          How to create the token
          <span className="ml-auto text-xs font-normal text-ink-2">about 3 minutes</span>
        </summary>
        <div className="space-y-5 border-t border-line px-4 py-4 text-sm">
          <div>
            <h3 className="font-medium">In the Proxmox web interface</h3>
            <ol className="mt-2 space-y-3">
              <Step n={1} title="Sign in to Proxmox as root@pam">
                Open{' '}
                <a href={pveUrl} target="_blank" rel="noreferrer" className="data inline-flex items-center gap-1 text-accent-ink underline underline-offset-2">
                  {pveUrl}
                  <ExternalLink aria-hidden className="h-3 w-3" />
                </a>{' '}
                in a new tab.
              </Step>
              <Step n={2} title="Create a role with just two privileges">
                <Path>Datacenter → Permissions → Roles → Create</Path>. Name <Code>ExamLabAutostop</Code>, privileges <Code>VM.Audit</Code> and <Code>VM.PowerMgmt</Code>.
              </Step>
              <Step n={3} title="Create a user for the scheduler">
                <Path>Datacenter → Permissions → Users → Add</Path>. User name <Code>autostop</Code>, realm <Code>Proxmox VE authentication server</Code>. Give it any long
                password; nobody signs in with it.
              </Step>
              <Step n={4} title="Let that user power lab machines">
                <Path>Datacenter → Permissions → Add → User Permission</Path>. Path <Code>/vms</Code>, user <Code>autostop@pve</Code>, role <Code>ExamLabAutostop</Code>,{' '}
                <em>Propagate</em> ticked.
              </Step>
              <Step n={5} title="Create the API token">
                <Path>Datacenter → Permissions → API Tokens → Add</Path>. User <Code>autostop@pve</Code>, Token ID <Code>scheduler</Code>, and{' '}
                <strong>untick Privilege Separation</strong> so the token gets the user’s permission. Leave Expire empty.
              </Step>
              <Step n={6} title="Copy the secret straight away">
                Proxmox shows the secret only once. Paste it below in this form:
                <span className="data mt-1.5 block rounded bg-surface-2 px-2 py-1 text-xs">
                  autostop@pve!scheduler=<span className="text-ink-2">the-secret-uuid</span>
                </span>
              </Step>
            </ol>
          </div>
          <div>
            <h3 className="font-medium">Or from a shell on the Proxmox node</h3>
            <p className="mt-1 text-ink-2">
              Does steps 2 to 5 in one go. The last command prints a <Code>value</Code>: that’s the secret.
            </p>
            <CopyBlock text={TOKEN_SHELL} />
          </div>
        </div>
      </details>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ apiToken: token }, { onSuccess: () => setToken('') });
        }}
        className="space-y-4"
      >
        <div>
          <label htmlFor="token" className="field-label">
            {s.tokenId ? 'Replace token' : 'Token'}
          </label>
          <input
            id="token"
            type="password"
            className="field data"
            placeholder="autostop@pve!scheduler=xxxxxxxx-xxxx-…"
            autoComplete="off"
            spellCheck={false}
            aria-describedby="token-hint"
            value={token}
            // Tolerate a pasted "PVEAPIToken=" header prefix and stray whitespace.
            onChange={(e) => setToken(e.target.value.replace(/^\s*PVEAPIToken=/i, '').replace(/\s+/g, ''))}
            required
          />
          <p id="token-hint" className="mt-1 text-xs text-ink-2">
            Token ID, an equals sign, then the secret. Saving checks it signs in and has both privileges on /vms.
          </p>
        </div>
        <Status save={save} />
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {save.isPending && <Loader2 className="animate-spin" />}
            Check and save
          </Button>
          {s.tokenId && (
            <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ apiToken: '' })}>
              Remove token
            </Button>
          )}
        </div>
      </form>
    </Section>
  );
}

function DefaultPointsSection({ s }: { s: Settings }) {
  const [hours, setHours] = useState(String(s.defaultHoursPerVm ?? 300));
  const save = useSave();
  const parsed = Number(hours) || 0;
  const pts = parsed * 4;
  return (
    <Section
      title="Default student points"
      current={
        <span className="data">
          {s.defaultHoursPerVm} h / VM ({(s.defaultHoursPerVm * 4).toLocaleString()} pts)
        </span>
      }
      help="1 point equals 15 minutes of single-VM runtime (4 points = 1 hour). New students start with this many hours per VM by default, and running machines shut down automatically when points reach 0. You can override hours per VM on each course blueprint, lab assignment, or student account."
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ defaultHoursPerVm: Number(hours) });
        }}
        className="space-y-4"
      >
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="default-hours-vm" className="field-label">
              Default hours per VM
            </label>
            <input
              id="default-hours-vm"
              type="number"
              min={1}
              max={10000}
              className="field data w-36"
              value={hours}
              onChange={(e) => setHours(e.target.value.replace(/\D/g, ''))}
              required
            />
          </div>
          <p className="pb-2 text-sm text-ink-2">
            = <span className="data font-medium text-ink">{pts.toLocaleString()} points</span> per VM (1 pt = 15 min)
          </p>
        </div>
        <Status save={save} />
        <Button type="submit" variant="primary" disabled={save.isPending || parsed < 1 || parsed === s.defaultHoursPerVm}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save
        </Button>
      </form>
    </Section>
  );
}

function SnapshotSection({ s }: { s: Settings }) {
  const [name, setName] = useState(s.labSnapshot);
  const save = useSave();
  return (
    <Section
      title="Rebuild snapshot"
      current={<span className="data">{s.labSnapshot}</span>}
      help="Rebuild rolls a machine back to the snapshot with this name. Every lab machine needs one."
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ labSnapshot: name.trim() });
        }}
        className="space-y-4"
      >
        <div>
          <label htmlFor="snapshot" className="field-label">
            Snapshot name
          </label>
          <input
            id="snapshot"
            className="field data max-w-xs"
            pattern="[A-Za-z][A-Za-z0-9_\-]{1,39}"
            title="Starts with a letter; letters, digits, - and _ only"
            spellCheck={false}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </div>
        <Status save={save} />
        <Button type="submit" variant="primary" disabled={save.isPending || name.trim() === s.labSnapshot}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save
        </Button>
      </form>
    </Section>
  );
}

/* ── Host form (also the first-run setup on the sign-in page) ───────────── */

export function HostForm({
  initial,
  submitLabel,
  onDone,
}: {
  initial?: { host: string; port: number };
  submitLabel: string;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [host, setHost] = useState(initial?.host ?? '');
  const [port, setPort] = useState(String(initial?.port ?? 8006));
  const [username, setUsername] = useState('root@pam');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const save = useMutation({
    mutationFn: () => proxmoxApi.setHost({ host: host.trim(), port: Number(port), username: username.trim(), password }),
    onSuccess: () => {
      qc.invalidateQueries();
      onDone();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid grid-cols-[1fr_6rem] gap-3">
        <div>
          <label htmlFor="pve-host" className="field-label">
            Host or IP address
          </label>
          <input
            id="pve-host"
            className="field data"
            placeholder="192.168.1.10"
            autoCapitalize="none"
            spellCheck={false}
            value={host}
            // Pasting the Proxmox URL works too: keep only the host part.
            onChange={(e) => setHost(e.target.value.replace(/^https?:\/\//, '').replace(/[:/].*$/, ''))}
            required
          />
        </div>
        <div>
          <label htmlFor="pve-port" className="field-label">
            Port
          </label>
          <input
            id="pve-port"
            className="field data"
            inputMode="numeric"
            pattern="[0-9]{1,5}"
            value={port}
            onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))}
            required
          />
        </div>
      </div>
      <div>
        <label htmlFor="pve-user" className="field-label">
          Administrator
        </label>
        <input
          id="pve-user"
          className="field data"
          autoCapitalize="none"
          spellCheck={false}
          autoComplete="off"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          required
        />
      </div>
      <div>
        <label htmlFor="pve-pass" className="field-label">
          Password
        </label>
        <div className="relative">
          <input
            id="pve-pass"
            type={showPass ? 'text' : 'password'}
            className="field pr-10"
            autoComplete="off"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <button
            type="button"
            onClick={() => setShowPass((v) => !v)}
            aria-label={showPass ? 'Hide password' : 'Show password'}
            title={showPass ? 'Hide password' : 'Show password'}
            className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
          >
            {showPass ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
          </button>
        </div>
      </div>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <Button type="submit" variant="primary" disabled={save.isPending}>
        {save.isPending && <Loader2 className="animate-spin" />}
        {save.isPending ? 'Checking…' : submitLabel}
      </Button>
    </form>
  );
}

/* ── Bits ───────────────────────────────────────────────────────────────── */

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[1.5rem_1fr] gap-x-2">
      <span aria-hidden className="data flex h-6 w-6 items-center justify-center rounded-full border border-line text-xs text-ink-2">
        {n}
      </span>
      <div>
        <p className="font-medium text-ink">
          <span className="sr-only">Step {n}: </span>
          {title}
        </p>
        <p className="mt-0.5 text-ink-2">{children}</p>
      </div>
    </li>
  );
}

const Code = ({ children }: { children: ReactNode }) => <span className="data rounded bg-surface-2 px-1 py-px text-[0.8125rem] text-ink">{children}</span>;
const Path = ({ children }: { children: ReactNode }) => <span className="font-medium text-ink">{children}</span>;

function CopyBlock({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative mt-2">
      <pre className="data overflow-x-auto rounded-md bg-surface-2 py-3 pl-3 pr-20 text-xs leading-relaxed text-ink">{text}</pre>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="absolute right-1.5 top-1.5"
        onClick={async () => {
          const ok = await copyText(text);
          if (ok) {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
            pushToast({ title: 'Copied shell commands', tone: 'ok', durationMs: 2000 });
          }
        }}
      >
        {copied ? <Check className="text-ok motion-safe:animate-check-pop" aria-hidden /> : <Copy aria-hidden />}
        <span>{copied ? 'Copied' : 'Copy'}</span>
      </Button>
    </div>
  );
}

function useSave() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: { labSnapshot?: string; apiToken?: string; defaultHoursPerVm?: number }) => proxmoxApi.saveSettings(patch),
    onSuccess: (data) => {
      qc.setQueryData(['adminSettings'], data);
      qc.invalidateQueries({ queryKey: ['publicSettings'] });
      qc.invalidateQueries({ queryKey: ['schedules'] });
    },
  });
}

function Status({ save }: { save: ReturnType<typeof useSave> }) {
  if (save.isError) return <Alert>{explain(save.error)}</Alert>;
  if (save.isSuccess)
    return (
      <p role="status" className="flex items-center gap-1.5 text-sm text-ok">
        <Check className="h-4 w-4" /> Saved
      </p>
    );
  return null;
}

export function Loading({ children }: { children: ReactNode }) {
  return (
    <p className="mt-8 flex items-center gap-2 text-ink-2">
      <Loader2 className="h-4 w-4 animate-spin" /> {children}
    </p>
  );
}

export function Alert({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="mt-4 flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2.5 text-sm text-danger first:mt-0">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{children}</span>
    </div>
  );
}

export function Section({ title, current, help, children }: { title: string; current: ReactNode; help: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-surface p-4 shadow-panel sm:p-6" aria-label={title}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="font-semibold">{title}</h2>
        <div className="text-sm text-ink-2">{current}</div>
      </div>
      <p className="mb-5 mt-1.5 max-w-prose text-sm text-ink-2">{help}</p>
      {children}
    </section>
  );
}
