import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Loader2, SquareTerminal } from 'lucide-react';
import { ThemeMenu } from '@/components/theme-menu';
import { useAuthStore } from '@/stores/auth-store';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { Button } from '@/components/ui/button';
import { APP_NAME } from '@/lib/utils';
import { usePublicSettings } from '@/lib/lab';
import { HostForm } from '@/pages/Admin';

const REMEMBER_KEY = 'remembered_username';

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const { username: signedInAs, login } = useAuthStore();

  const [username, setUsername] = useState(() => localStorage.getItem(REMEMBER_KEY) ?? '');
  const [remember, setRemember] = useState(() => localStorage.getItem(REMEMBER_KEY) !== null);
  const [password, setPassword] = useState('');
  const [realm, setRealm] = useState('');
  const [otp, setOtp] = useState('');
  const [needsOtp, setNeedsOtp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const qc = useQueryClient();
  const setup = usePublicSettings();
  const configured = setup.data?.configured ?? true;
  const realms = useQuery({
    queryKey: ['realms'],
    queryFn: () => proxmoxApi.realms(),
    retry: 1,
    staleTime: Infinity,
    enabled: configured,
  });

  // Pick the realm Proxmox marks as default, else the Proxmox VE realm (where student accounts usually live).
  useEffect(() => {
    if (realm || !realms.data?.length) return;
    const r = realms.data.find((x) => x.default) ?? realms.data.find((x) => x.realm === 'pve') ?? realms.data[0];
    setRealm(r.realm);
  }, [realms.data, realm]);

  const from = (location.state as { from?: string } | null)?.from ?? '/dashboard';
  if (signedInAs) return <Navigate to={from} replace />;
  if (!configured) return <FirstRun onDone={() => qc.invalidateQueries()} />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(username.trim(), password, realm || 'pve', needsOtp ? otp.trim() : undefined);
      if (remember) localStorage.setItem(REMEMBER_KEY, username.trim());
      else localStorage.removeItem(REMEMBER_KEY);
      navigate(from, { replace: true });
    } catch (err) {
      if (err instanceof Error && err.message === 'TOTP_REQUIRED') setNeedsOtp(true);
      else setError(explain(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8">
          <div className="mb-6 flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-display font-extrabold tracking-tight">
              <span className="brand-mark h-8 w-8" aria-hidden>
                <SquareTerminal className="h-6 w-6" />
              </span>
              {APP_NAME}
            </span>
            <ThemeMenu tone="day" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">Sign in to your lab</h1>
          <p className="mt-1.5 text-ink-2">Use the lab account your instructor gave you.</p>
        </div>

        <form onSubmit={submit} className="space-y-5 rounded-lg border border-line bg-surface p-6 shadow-panel">
          {realms.isError && (
            <div role="alert" className="flex items-start gap-2 rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="flex-1">{explain(realms.error)}</span>
              <button type="button" onClick={() => realms.refetch()} className="font-medium underline underline-offset-2">
                Retry
              </button>
            </div>
          )}

          <div>
            <label htmlFor="username" className="field-label">
              Username
            </label>
            <input
              id="username"
              className="field"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus={!username}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </div>

          <div>
            <label htmlFor="password" className="field-label">
              Password
            </label>
            <input
              id="password"
              type="password"
              className="field"
              autoComplete="current-password"
              autoFocus={!!username}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          {(realms.data?.length ?? 0) > 1 && !username.includes('@') && (
            <div>
              <label htmlFor="realm" className="field-label">
                Sign-in realm
              </label>
              <select id="realm" className="field" value={realm} onChange={(e) => setRealm(e.target.value)}>
                {realms.data!.map((r) => (
                  <option key={r.realm} value={r.realm}>
                    {r.comment || r.realm}
                  </option>
                ))}
              </select>
            </div>
          )}

          {needsOtp && (
            <div>
              <label htmlFor="otp" className="field-label">
                Authenticator code
              </label>
              <input
                id="otp"
                className="field data tracking-[0.3em]"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                autoFocus
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                required
              />
              <p className="mt-1.5 text-sm text-ink-2">This account uses two-factor sign-in.</p>
            </div>
          )}

          <label className="flex items-center gap-2 text-sm text-ink-2">
            <input
              type="checkbox"
              className="h-4 w-4 rounded accent-[var(--accent)]"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            Remember my username on this computer
          </label>

          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              {error}
            </div>
          )}

          <Button type="submit" variant="primary" size="lg" className="w-full" disabled={submitting}>
            {submitting && <Loader2 className="animate-spin" />}
            {submitting ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>

        <p className="mt-6 text-center text-sm text-ink-2">RHCSA and RHCE practice environment on Proxmox VE</p>
      </div>
    </main>
  );
}

/** First launch: no Proxmox host yet. An admin on the target server connects it. */
function FirstRun({ onDone }: { onDone: () => void }) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8">
          <div className="mb-6 flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-display font-extrabold tracking-tight">
              <span className="brand-mark h-8 w-8" aria-hidden>
                <SquareTerminal className="h-6 w-6" />
              </span>
              {APP_NAME}
            </span>
            <ThemeMenu tone="day" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">Connect your Proxmox server</h1>
          <p className="mt-1.5 text-ink-2">
            One-time setup. Sign in as a Proxmox administrator so we can check the server before students use it.
          </p>
        </div>
        <div className="rounded-lg border border-line bg-surface p-6 shadow-panel">
          <HostForm submitLabel="Connect" onDone={onDone} />
        </div>
        <p className="mt-6 text-center text-sm text-ink-2">You can change this later on the Admin page.</p>
      </div>
    </main>
  );
}
