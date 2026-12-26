import { useState, type FormEvent, type ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { useMutation } from '@tanstack/react-query';
import { Bell, Coins, Eye, EyeOff, KeyRound, Loader2, LogOut, PauseCircle, Search } from 'lucide-react';
import { useAuthStore } from '@/stores/auth-store';
import { APP_NAME, cn } from '@/lib/utils';
import { useNotifications, useUpdates } from '@/lib/updates';
import { hm, useExamSession } from '@/lib/exam';
import { computeLivePoints, formatDuration, formatPoints, useMyFleet, useNow } from '@/lib/lab';
import { BrandMark } from '@/components/brand-mark';
import { ThemeMenu } from '@/components/theme-menu';
import { Button } from '@/components/ui/button';
import { Alert, Modal } from '@/components/ui/feedback';
import { RollingDigits } from '@/components/ui/rolling-value';
import { openCommandPalette, pushToast } from '@/lib/ui-store';
import { explain, proxmoxApi } from '@/services/proxmox-api';

export function Masthead({ children }: { children?: ReactNode }) {
  const navigate = useNavigate();
  const { username, displayName, isStudent, hasPveAdmin, isStaff, logout } = useAuthStore();
  const canUseLab = isStudent || hasPveAdmin;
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
          {canUseLab && (
            <NavLink to="/dashboard" className={tab}>
              Lab
            </NavLink>
          )}
          {canUseLab && (
            <NavLink to="/exam" className={tab}>
              <span className={cn(exam && 'max-[440px]:sr-only')}>
                Exam<span className="hidden lg:inline">&nbsp;mode</span>
              </span>
              <ExamClock />
            </NavLink>
          )}
          {isStudent && (
            <NavLink to="/course" className={tab}>
              Course
            </NavLink>
          )}
          {isStaff && (
            <NavLink to="/admin" className={tab}>
              Admin
            </NavLink>
          )}
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
          {children}
          {isStudent && username && <StudentPointsChip />}
          <UpdatesBell />
          <button
            type="button"
            onClick={openCommandPalette}
            aria-label="Quick actions (Command+K or Control+K)"
            title="Quick actions (⌘K / Ctrl+K)"
            className={cn(
              'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-control border border-transparent px-2 text-xs text-night-ink-2 transition-colors hover:bg-night-3 hover:text-night-ink md:border-night-line md:bg-night-2 md:px-2.5',
              !isStaff && 'max-sm:hidden', // students' phones need the room for the points chip and the bell
            )}
          >
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="hidden xl:inline">Quick jump</span>
            <span className="kbd hidden md:inline-flex" aria-hidden>
              ⌘K
            </span>
          </button>
          <ThemeMenu />
          <ChangePasswordButton />
          <span className="data hidden whitespace-nowrap text-xs text-night-ink-2 xl:inline" title={username ?? undefined}>
            {displayName || username}
          </span>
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

function ChangePasswordButton() {
  const [open, setOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => proxmoxApi.changePassword(currentPassword, newPassword),
    onSuccess: () => {
      setOpen(false);
      pushToast({ title: 'Password updated', tone: 'ok' });
    },
  });

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowNew(false);
      setValidationError(null);
      save.reset();
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setValidationError(null);
    if (newPassword.length < 8) {
      setValidationError('Use a new password of at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setValidationError('New passwords do not match.');
      return;
    }
    save.mutate();
  };

  const errMsg = validationError ?? (save.isError ? explain(save.error) : null);

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      trigger={
        <button
          type="button"
          aria-label="Change password"
          title="Change password"
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-control px-2 text-sm text-night-ink-2 transition-colors hover:bg-night-3 hover:text-night-ink"
        >
          <KeyRound className="h-4 w-4 shrink-0" aria-hidden />
          <span className="sr-only">Change password</span>
        </button>
      }
      title="Change password"
    >
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor="pw-current" className="field-label">
            Current password
          </label>
          <input
            id="pw-current"
            type="password"
            className="field"
            autoComplete="current-password"
            autoFocus
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            required
          />
        </div>
        <div>
          <label htmlFor="pw-new" className="field-label">
            New password
          </label>
          <div className="relative">
            <input
              id="pw-new"
              type={showNew ? 'text' : 'password'}
              className="field pr-10"
              autoComplete="new-password"
              minLength={8}
              maxLength={200}
              placeholder="At least 8 characters"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
            />
            <button
              type="button"
              onClick={() => setShowNew((v) => !v)}
              aria-label={showNew ? 'Hide password' : 'Show password'}
              title={showNew ? 'Hide password' : 'Show password'}
              className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
            >
              {showNew ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
            </button>
          </div>
        </div>
        <div>
          <label htmlFor="pw-confirm" className="field-label">
            Confirm new password
          </label>
          <input
            id="pw-confirm"
            type={showNew ? 'text' : 'password'}
            className="field"
            autoComplete="new-password"
            minLength={8}
            maxLength={200}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            required
          />
        </div>
        {errMsg && <Alert>{errMsg}</Alert>}
        <div className="flex justify-end gap-2">
          <Dialog.Close asChild>
            <Button type="button">Cancel</Button>
          </Dialog.Close>
          <Button
            type="submit"
            variant="primary"
            disabled={save.isPending || !currentPassword || !newPassword || !confirmPassword}
          >
            {save.isPending && <Loader2 className="animate-spin" />}
            Update password
          </Button>
        </div>
      </form>
    </Modal>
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
  const unreadUpdates = useUpdates().data?.filter((u) => !u.read).length ?? 0;
  const unreadNotifications = useNotifications().data?.unread ?? 0;
  const unread = unreadUpdates + unreadNotifications;
  const label = unread ? `Updates and notifications, ${unread} unread` : 'Updates and notifications';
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
