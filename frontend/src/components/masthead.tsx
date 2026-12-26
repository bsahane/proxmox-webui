import type { ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { Bell, Coins, LogOut, PauseCircle, Search } from 'lucide-react';
import { useAuthStore } from '@/stores/auth-store';
import { APP_NAME, cn } from '@/lib/utils';
import { useUpdates } from '@/lib/updates';
import { hm, useExamSession } from '@/lib/exam';
import { computeLivePoints, formatDuration, formatPoints, useIsAdmin, useMyFleet, useNow } from '@/lib/lab';
import { BrandMark } from '@/components/brand-mark';
import { ThemeMenu } from '@/components/theme-menu';
import { RollingDigits } from '@/components/ui/rolling-value';
import { openCommandPalette } from '@/lib/ui-store';

export function Masthead({ children }: { children?: ReactNode }) {
  const navigate = useNavigate();
  const { username, logout } = useAuthStore();
  const admin = useIsAdmin();
  const exam = useExamSession(); // on a phone its clock takes the word's place

  const tab = ({ isActive }: { isActive: boolean }) =>
    cn(
      'relative flex h-12 shrink-0 items-center whitespace-nowrap px-2 text-sm min-[380px]:px-2.5 font-medium transition-colors sm:px-3',
      isActive ? 'text-night-ink' : 'text-night-ink-2 hover:text-night-ink',
    );

  return (
    <header className="night sticky top-0 z-40 bg-night text-night-ink">
      <div className="mx-auto flex h-12 max-w-7xl items-center gap-1.5 px-3 sm:gap-2 sm:px-6">
        <span className="mr-1 flex shrink-0 items-center gap-2 whitespace-nowrap font-display font-extrabold tracking-tight sm:mr-3">
          <BrandMark />
          <span className="hidden sm:inline">{APP_NAME}</span>
        </span>
        <nav
          className="tab-rail night-rail flex min-w-0 items-center [--tab-inset:0.5rem] min-[380px]:[--tab-inset:0.625rem] sm:[--tab-inset:0.75rem]"
          aria-label="Main"
        >
          <NavLink to="/dashboard" className={tab}>
            Lab
          </NavLink>
          <NavLink to="/exam" className={tab}>
            <span className={cn(exam && 'max-[440px]:sr-only')}>
              Exam<span className="hidden lg:inline">&nbsp;mode</span>
            </span>
            <ExamClock />
          </NavLink>
          {!admin.data && (
            <NavLink to="/course" className={tab}>
              Course
            </NavLink>
          )}
          {admin.data && (
            <NavLink to="/admin" className={tab}>
              Admin
            </NavLink>
          )}
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
          {children}
          {!admin.data && username && <StudentPointsChip />}
          <UpdatesBell />
          <button
            type="button"
            onClick={openCommandPalette}
            aria-label="Quick actions (Command+K or Control+K)"
            title="Quick actions (⌘K / Ctrl+K)"
            className={cn(
              'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-control border border-transparent px-2 text-xs text-night-ink-2 transition-colors hover:bg-night-3 hover:text-night-ink md:border-night-line md:bg-night-2 md:px-2.5',
              !admin.data && 'max-sm:hidden', // students' phones need the room for the points chip and the bell
            )}
          >
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="hidden xl:inline">Quick jump</span>
            <span className="kbd hidden md:inline-flex" aria-hidden>
              ⌘K
            </span>
          </button>
          <ThemeMenu />
          <span className="data hidden whitespace-nowrap text-xs text-night-ink-2 xl:inline">{username}</span>
          <button
            type="button"
            onClick={() => {
              logout();
              navigate('/login');
            }}
            aria-label="Sign out"
            title="Sign out"
            className="flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-control px-2 text-sm text-night-ink-2 transition-colors hover:bg-night-3 hover:text-night-ink sm:px-2.5"
          >
            <LogOut className="h-4 w-4" aria-hidden />
            <span className="hidden md:inline">Sign out</span>
          </button>
        </div>
      </div>
    </header>
  );
}

/** A running exam stays visible from every other page. */
function ExamClock() {
  const exam = useExamSession();
  const now = useNow(exam ? 5000 : 60_000);
  if (!exam) return null;
  const minutes = Math.ceil((exam.endsAt - now) / 60_000);
  return (
    <span className={cn('text-xs min-[441px]:ml-1.5', minutes <= 5 ? 'text-night-danger-ink' : minutes <= 30 ? 'text-warn' : 'text-night-ink')}>
      {minutes <= 0 ? (
        'time’s up'
      ) : (
        <>
          <span className="data">{hm(minutes)}</span>
          <span className="max-lg:sr-only"> left</span>
        </>
      )}
    </span>
  );
}

function UpdatesBell() {
  const unread = useUpdates().data?.filter((u) => !u.read).length ?? 0;
  const label = unread ? `Updates, ${unread} unread` : 'Updates';
  return (
    <NavLink
      to="/updates"
      aria-label={label}
      title={label}
      className={({ isActive }) =>
        cn(
          'inline-flex h-8 shrink-0 items-center gap-1 rounded-control px-2 transition-colors hover:bg-night-3 hover:text-night-ink',
          isActive || unread ? 'text-night-ink' : 'text-night-ink-2',
        )
      }
    >
      <Bell className="h-4 w-4 shrink-0" aria-hidden />
      {unread > 0 && (
        <span className="data rounded-control bg-accent px-1 text-[11px] font-semibold leading-4 text-on-accent" aria-hidden>
          {unread > 9 ? '9+' : unread}
        </span>
      )}
    </NavLink>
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
        'data inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-xs font-medium sm:px-2.5',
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
      {running > 0 ? (
        <Coins className="h-3.5 w-3.5 shrink-0 text-night-accent max-[400px]:hidden" aria-hidden />
      ) : (
        <PauseCircle className="h-3.5 w-3.5 shrink-0 text-night-ink-2 max-[400px]:hidden" aria-hidden />
      )}
      <span>
        <RollingDigits value={formatPoints(live.points)} numericKey={live.points} />
        <span className="max-sm:sr-only"> pts</span>
      </span>
      <span className="hidden text-night-ink-2 lg:inline">
        {live.exhausted ? '· empty' : running > 0 ? `· ${formatDuration(live.wallSeconds ?? 0)}` : '· saved'}
      </span>
    </span>
  );
}
