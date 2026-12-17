import { useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Check, Loader2 } from 'lucide-react';
import { Masthead } from '@/components/masthead';
import { Button } from '@/components/ui/button';
import { useIsAdmin } from '@/lib/lab';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import { cn } from '@/lib/utils';
import type { AdminSettings as Settings } from '@/types/proxmox';

/** The admin area: Masthead, a tab row, and the active tab below it. Only Proxmox admins get in. */
export default function AdminLayout() {
  const admin = useIsAdmin();
  if (admin.data === false) return <Navigate to="/dashboard" replace />;

  const tab = ({ isActive }: { isActive: boolean }) =>
    cn(
      'relative -mb-px flex h-10 shrink-0 items-center px-1 text-sm font-medium transition-colors',
      isActive ? 'text-ink after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent' : 'text-ink-2 hover:text-ink',
    );

  return (
    <div className="min-h-screen">
      <Masthead />
      <main className="mx-auto max-w-4xl px-4 pb-16 pt-8 sm:px-6">
        <h1 className="text-2xl font-semibold tracking-tight">Admin</h1>
        <nav className="mt-4 flex gap-6 overflow-x-auto border-b border-line" aria-label="Admin">
          <NavLink to="/admin" end className={tab}>
            Overview
          </NavLink>
          <NavLink to="/admin/students" className={tab}>
            Students
          </NavLink>
          <NavLink to="/admin/blueprints" className={tab}>
            Blueprints
          </NavLink>
          <NavLink to="/admin/labs" className={tab}>
            Labs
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

function TokenSection({ s }: { s: Settings }) {
  const [token, setToken] = useState('');
  const save = useSave();
  return (
    <Section
      title="Auto-stop API token"
      current={s.tokenId ? <span className="data">{s.tokenId}</span> : <span className="text-warn-ink">Not set: auto-stop is off</span>}
      help={
        <>
          Shuts labs down when a student’s timer runs out or a lab’s end date passes, even with no browser open. Create one in Proxmox under Datacenter →
          Permissions → API Tokens and give it <span className="data">VM.PowerMgmt</span> and <span className="data">VM.Audit</span> on{' '}
          <span className="data">/vms</span> (Audit lets it find the machines of ended labs).
        </>
      }
    >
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
            value={token}
            onChange={(e) => setToken(e.target.value)}
            required
          />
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
        <input
          id="pve-pass"
          type="password"
          className="field"
          autoComplete="off"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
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

function useSave() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: { labSnapshot?: string; apiToken?: string }) => proxmoxApi.saveSettings(patch),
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
    <div role="alert" className="mt-4 flex items-start gap-2 rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger first:mt-0">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{children}</span>
    </div>
  );
}

export function Section({ title, current, help, children }: { title: string; current: ReactNode; help: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-surface p-6 shadow-panel" aria-label={title}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="font-semibold">{title}</h2>
        <div className="text-sm text-ink-2">{current}</div>
      </div>
      <p className="mb-5 mt-1.5 max-w-prose text-sm text-ink-2">{help}</p>
      {children}
    </section>
  );
}
