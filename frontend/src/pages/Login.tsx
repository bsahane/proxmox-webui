import { Suspense, lazy, useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Eye, EyeOff, Loader2 } from 'lucide-react';
import { BrandMark } from '@/components/brand-mark';
import { ThemeMenu } from '@/components/theme-menu';
import { useAuthStore } from '@/stores/auth-store';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { Button } from '@/components/ui/button';
import { Loading } from '@/components/ui/feedback';
import { APP_NAME, cn } from '@/lib/utils';
import { usePublicCourses, usePublicSettings } from '@/lib/lab';
import { usePageTitle } from '@/lib/ui-store';

// Only a brand-new server shows this, so it stays with the admin code.
const HostForm = lazy(() => import('@/pages/Admin').then((m) => ({ default: m.HostForm })));

const REMEMBER_KEY = 'remembered_username';

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const { username: signedInAs, login } = useAuthStore();

  const [username, setUsername] = useState(() => localStorage.getItem(REMEMBER_KEY) ?? '');
  const [remember, setRemember] = useState(() => localStorage.getItem(REMEMBER_KEY) !== null);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [realm, setRealm] = useState('');
  const [otp, setOtp] = useState('');
  const [otpFocused, setOtpFocused] = useState(false);
  const [needsOtp, setNeedsOtp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const qc = useQueryClient();
  const setup = usePublicSettings();
  const configured = setup.data?.configured ?? true;
  // Visitors and students see the institute, not the product name.
  const institute = usePublicCourses().data?.institute;
  usePageTitle('Sign in', institute?.name);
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
            <span className="flex min-w-0 items-center gap-2 font-display font-extrabold tracking-tight">
              <BrandMark size="md" />
              <span className="min-w-0 truncate">{institute?.name || APP_NAME}</span>
            </span>
            <ThemeMenu tone="day" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">Student sign-in</h1>
          <p className="mt-1.5 text-ink-2">Sign in with the account your institute gave you.</p>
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
            <div className="relative">
              <input
                id="password"
                type={showPassword ? 'text' : 'password'}
                className="field pr-10"
                autoComplete="current-password"
                autoFocus={!!username}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                title={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
              >
                {showPassword ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
              </button>
            </div>
          </div>

          {(realms.data?.length ?? 0) > 1 && !username.includes('@') && (
            <div>
              <label htmlFor="realm" className="field-label">
                Account type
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
              <p id="otp-hint" className="mb-2 text-xs text-ink-2">
                Enter the 6-digit two-factor code from your authenticator app.
              </p>
              {/* Single underlying input preserves native autocomplete="one-time-code" & paste (Modern Web Guidance + 21ar/open-ui snippets/010). */}
              <div className="relative">
                <div className="grid grid-cols-6 gap-2" aria-hidden>
                  {Array.from({ length: 6 }).map((_, idx) => {
                    const digit = otp[idx] ?? '';
                    const isCaret = otpFocused && (idx === otp.length || (otp.length === 6 && idx === 5));
                    const complete = otp.length === 6;
                    return (
                      <div
                        key={idx}
                        className={cn(
                          'data relative flex h-11 items-center justify-center rounded-md border text-base font-semibold transition-[border-color,box-shadow,background-color] duration-150',
                          complete
                            ? 'border-accent bg-accent-soft/45 text-ink'
                            : isCaret
                              ? 'border-accent bg-surface text-ink shadow-[0_0_0_3px_var(--accent-soft)]'
                              : digit
                                ? 'border-field-line bg-surface-2/60 text-ink'
                                : 'border-field-line bg-surface text-ink-2',
                        )}
                      >
                        {digit ? (
                          <span className="motion-safe:animate-check-pop">{digit}</span>
                        ) : (
                          isCaret && <span className="h-4 w-0.5 animate-pulse bg-accent" />
                        )}
                      </div>
                    );
                  })}
                </div>
                <input
                  id="otp"
                  type="text"
                  className="absolute inset-0 h-full w-full cursor-text opacity-0"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="\d{6}"
                  maxLength={6}
                  aria-describedby="otp-hint"
                  autoFocus
                  value={otp}
                  onFocus={() => setOtpFocused(true)}
                  onBlur={() => setOtpFocused(false)}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  required
                />
              </div>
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

        <p className="mt-6 text-center text-sm text-ink-2">{institute?.tagline || 'Hands-on practice labs for RHCSA, RHCE and more'}</p>
        <p className="mt-2 text-center text-sm">
          <Link to="/courses" className="font-medium text-accent-ink underline underline-offset-2">
            Not a student yet? See our courses
          </Link>
          <span className="text-ink-2" aria-hidden> · </span>
          <Link to="/verify" className="font-medium text-accent-ink underline underline-offset-2">
            Check a certificate
          </Link>
        </p>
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
              <BrandMark size="md" />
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
          <Suspense fallback={<Loading>Loading…</Loading>}>
            <HostForm submitLabel="Connect" onDone={onDone} />
          </Suspense>
        </div>
        <p className="mt-6 text-center text-sm text-ink-2">You can change this later on the Admin page.</p>
      </div>
    </main>
  );
}
