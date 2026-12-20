import type { ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { Coins, LogOut, PauseCircle, SquareTerminal } from 'lucide-react';
import { useAuthStore } from '@/stores/auth-store';
import { APP_NAME, cn } from '@/lib/utils';
import { computeLivePoints, formatDuration, formatPoints, useIsAdmin, useMyFleet, useNow } from '@/lib/lab';
import { ThemeMenu } from '@/components/theme-menu';

export function Masthead({ children }: { children?: ReactNode }) {
  const navigate = useNavigate();
  const { username, logout } = useAuthStore();
  const admin = useIsAdmin();

  const tab = ({ isActive }: { isActive: boolean }) =>
    cn(
      'relative flex h-12 items-center px-3 text-sm font-medium transition-colors',
      isActive
        ? 'text-night-ink after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-night-accent'
        : 'text-night-ink-2 hover:text-night-ink',
    );

  return (
    <header className="night sticky top-0 z-40 bg-night text-night-ink">
      <div className="mx-auto flex h-12 max-w-6xl items-center gap-2 px-4 sm:px-6">
        <span className="mr-3 flex items-center gap-2 font-display font-extrabold tracking-tight">
          <span className="brand-mark h-7 w-7" aria-hidden>
            <SquareTerminal className="h-5 w-5" />
          </span>
          {APP_NAME}
        </span>
        <nav className="flex" aria-label="Main">
          <NavLink to="/dashboard" className={tab}>
            Lab
          </NavLink>
          <NavLink to="/exam" className={tab}>
            Exam mode
          </NavLink>
          {admin.data && (
            <NavLink to="/admin" className={tab}>
              Admin
            </NavLink>
          )}
        </nav>
        <div className="ml-auto flex items-center gap-3">
          {children}
          {!admin.data && username && <StudentPointsChip />}
          <ThemeMenu />
          <span className="data hidden text-xs text-night-ink-2 sm:inline">{username}</span>
          <button
            onClick={() => {
              logout();
              navigate('/');
            }}
            className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm text-night-ink-2 transition-colors hover:bg-night-3 hover:text-night-ink"
          >
            <LogOut className="h-4 w-4" aria-hidden />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </div>
    </header>
  );
}

function StudentPointsChip() {
  const fleet = useMyFleet();
  const running = (fleet.data?.machines ?? []).filter((m) => m.status === 'running' || m.status === 'paused').length;
  const now = useNow(running > 0 ? 1000 : 15_000);
  const live = computeLivePoints(fleet.data?.points, running, fleet.dataUpdatedAt, now);
  if (!live) return null;

  return (
    <span
      className={cn(
        'data inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium',
        live.exhausted
          ? 'border-night-danger bg-night-danger-soft text-night-danger-ink'
          : live.low
            ? 'border-night-line bg-night-2 text-warn'
            : 'border-night-line bg-night-2 text-night-ink',
      )}
      title={
        live.exhausted
          ? '0 points remaining — VMs shut down automatically until an instructor adds points'
          : running > 0
            ? `${formatPoints(live.points)} points (${formatDuration(live.balanceSeconds)} VM time) · burning ${live.burnPointsPerHour} pts/hr across ${running} running VM${running === 1 ? '' : 's'}`
            : `${formatPoints(live.points)} points (${formatDuration(live.balanceSeconds)} VM time) · paused while VMs are stopped`
      }
    >
      {running > 0 ? <Coins className="h-3.5 w-3.5 text-night-accent" aria-hidden /> : <PauseCircle className="h-3.5 w-3.5 text-night-ink-2" aria-hidden />}
      <span>{formatPoints(live.points)} pts</span>
      <span className="hidden text-night-ink-2 md:inline">
        {live.exhausted ? '· empty' : running > 0 ? `· ${formatDuration(live.wallSeconds ?? 0)}` : '· saved'}
      </span>
    </span>
  );
}
