import type { ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { LogOut, SquareTerminal } from 'lucide-react';
import { useAuthStore } from '@/stores/auth-store';
import { APP_NAME, cn } from '@/lib/utils';
import { useIsAdmin } from '@/lib/lab';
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
