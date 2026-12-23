import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Bell,
  BookOpen,
  Check,
  Copy,
  ClipboardCopy,
  FileText,
  FlaskConical,
  Layers,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Megaphone,
  MessageCircle,
  MessagesSquare,
  MonitorPlay,
  Palette,
  Play,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Timer,
  Users,
} from 'lucide-react';
import { StatusDot } from '@/components/machine';
import { openConsoleWindow, statusOf, useIsAdmin, useLabNetworks, useMyFleet } from '@/lib/lab';
import { THEMES, setTheme, useTheme } from '@/lib/theme';
import {
  EXAM_SELECT_MACHINE_EVENT,
  pushToast,
  setCommandPaletteOpen,
  toggleCommandPalette,
  useCommandPaletteOpen,
} from '@/lib/ui-store';
import { cn, copyText } from '@/lib/utils';
import { proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';

interface CommandItem {
  id: string;
  group: string;
  label: string;
  detail?: string;
  keywords: string;
  icon: JSX.Element;
  badge?: string;
  active?: boolean;
  onSelect: () => void;
}

/**
 * Global keyboard-first Quick Switch & Actions Palette (⌘K / Ctrl+K),
 * adapted from 21ar/open-ui snippets/165 (Linear Priority Picker Blur Popup)
 * and shots/1627 (Linear Quick Actions Popup).
 */
export function CommandPalette() {
  const signedIn = useAuthStore((s) => s.username !== null);
  const logout = useAuthStore((s) => s.logout);
  const open = useCommandPaletteOpen();
  const navigate = useNavigate();
  const location = useLocation();
  const admin = useIsAdmin();
  const fleet = useMyFleet();
  const machines = useMemo(() => (signedIn ? fleet.data?.machines ?? [] : []), [signedIn, fleet.data?.machines]);
  const networks = useLabNetworks(signedIn && machines.length ? machines : undefined);
  const theme = useTheme();

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!signedIn) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        toggleCommandPalette();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [signedIn]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [open]);

  const inExam = location.pathname.startsWith('/exam');

  const commands = useMemo<CommandItem[]>(() => {
    if (!signedIn) return [];
    const items: CommandItem[] = [];

    machines.forEach((m, idx) => {
      const up = m.status === 'running' || m.status === 'paused';
      const st = statusOf(m, null);
      const net = m.pool ? networks.data?.[m.pool] : undefined;
      const ip = net?.machines[m.name] ?? null;
      const fqdn = net?.domain ? `${m.name}.${net.domain}` : null;

      if (inExam) {
        items.push({
          id: `exam-switch-${m.id}`,
          group: 'Switch exam desk console',
          label: m.name,
          detail: ip ? `${ip} · ${st.label}` : st.label,
          keywords: `switch machine console ${m.name} ${m.vmid} ${ip ?? ''} ${fqdn ?? ''}`,
          icon: <StatusDot className={st.dot} busy={st.busy} />,
          badge: idx < 9 ? `Alt+${idx + 1}` : undefined,
          onSelect: () => {
            window.dispatchEvent(new CustomEvent(EXAM_SELECT_MACHINE_EVENT, { detail: { id: m.id } }));
          },
        });
      }

      if (up) {
        items.push({
          id: `console-${m.id}`,
          group: 'Machines',
          label: `Open console: ${m.name}`,
          detail: `${m.type === 'qemu' ? 'VM' : 'CT'} ${m.vmid}${ip ? ` · ${ip}` : ''}`,
          keywords: `open console terminal vnc ${m.name} ${m.vmid} ${ip ?? ''} ${m.pool ?? ''}`,
          icon: <MonitorPlay className="h-4 w-4 text-night-accent" aria-hidden />,
          onSelect: () => openConsoleWindow(m),
        });
      } else {
        items.push({
          id: `start-${m.id}`,
          group: 'Machines',
          label: `Start ${m.name}`,
          detail: `${m.type === 'qemu' ? 'VM' : 'CT'} ${m.vmid} · currently ${st.label.toLowerCase()}`,
          keywords: `start boot power on ${m.name} ${m.vmid} ${m.pool ?? ''}`,
          icon: <Play className="h-4 w-4 text-ok" aria-hidden />,
          onSelect: () => {
            proxmoxApi
              .power(m, 'start')
              .then(() => pushToast({ title: `Starting ${m.name}`, detail: `VM ${m.vmid}`, tone: 'ok' }))
              .catch(() => pushToast({ title: `Couldn’t start ${m.name}`, tone: 'danger' }));
          },
        });
      }

      if (ip) {
        items.push({
          id: `copy-ip-${m.id}`,
          group: 'Machines',
          label: `Copy IP for ${m.name}`,
          detail: fqdn ? `${ip} (${fqdn})` : ip,
          keywords: `copy ip ssh address ${m.name} ${ip} ${fqdn ?? ''}`,
          icon: <ClipboardCopy className="h-4 w-4 text-night-ink-2" aria-hidden />,
          onSelect: async () => {
            const ok = await copyText(ip);
            pushToast(
              ok
                ? { title: `Copied ${m.name} IP`, detail: ip, tone: 'ok' }
                : { title: 'Clipboard unavailable', detail: ip, tone: 'warn' },
            );
          },
        });
      }
    });

    items.push(
      {
        id: 'nav-lab',
        group: 'Navigate',
        label: 'Lab environment',
        detail: 'Machines, points, and auto-stop timer',
        keywords: 'go to lab dashboard home machines',
        icon: <FlaskConical className="h-4 w-4 text-night-ink-2" aria-hidden />,
        active: location.pathname === '/dashboard',
        onSelect: () => navigate('/dashboard'),
      },
      {
        id: 'nav-exam',
        group: 'Navigate',
        label: 'Exam mode',
        detail: 'Timed RHCSA / RHCE practice desk',
        keywords: 'go to exam mode timer countdown practice',
        icon: <Timer className="h-4 w-4 text-night-ink-2" aria-hidden />,
        active: location.pathname.startsWith('/exam'),
        onSelect: () => navigate('/exam'),
      },
      {
        id: 'nav-updates',
        group: 'Navigate',
        label: 'Updates',
        detail: 'Announcements and articles for you',
        keywords: 'go to updates news announcements articles blog notifications whatsapp',
        icon: <Bell className="h-4 w-4 text-night-ink-2" aria-hidden />,
        active: location.pathname.startsWith('/updates'),
        onSelect: () => navigate('/updates'),
      },
    );

    if (admin.data) {
      const adminRoutes = [
        { to: '/admin', label: 'Admin · Overview', detail: 'Readiness checklist, nodes & templates', kw: 'overview readiness templates', Icon: LayoutDashboard },
        { to: '/admin/nodes', label: 'Admin · Nodes', detail: 'Proxmox server fleet & autoscaling', kw: 'nodes servers fleet wake autoscale', Icon: Server },
        { to: '/admin/students', label: 'Admin · Students', detail: 'Cohorts, accounts & student points', kw: 'students users cohorts passwords points', Icon: Users },
        { to: '/admin/templates', label: 'Admin · Templates', detail: 'Turn machines into templates for blueprints', kw: 'templates images golden clone create', Icon: Copy },
        { to: '/admin/blueprints', label: 'Admin · Blueprints', detail: 'Course VM & SDN network layouts', kw: 'blueprints courses templates network', Icon: Layers },
        { to: '/admin/labs', label: 'Admin · Labs', detail: 'Assigned student labs & class actions', kw: 'labs pools prewarm rebuild assign', Icon: FlaskConical },
        { to: '/admin/notes', label: 'Admin · Notes', detail: 'Notes & question papers per student', kw: 'notes question paper markdown upload share documents', Icon: BookOpen },
        { to: '/admin/updates', label: 'Admin · Updates', detail: 'Publish announcements & articles', kw: 'updates announcements articles blog publish news notifications', Icon: Megaphone },
        { to: '/admin/whatsapp', label: 'Admin · WhatsApp', detail: 'Linked numbers & messages to students', kw: 'whatsapp message send numbers openwa', Icon: MessageCircle },
        { to: '/admin/desk', label: 'Admin · Desk', detail: 'Class enquiries & replies to approve', kw: 'desk enquiry enquiries inquiry ai reply chat leads', Icon: MessagesSquare },
        { to: '/admin/jobs', label: 'Admin · Jobs', detail: 'Background provisioning tasks', kw: 'jobs queue tasks background', Icon: ListChecks },
        { to: '/admin/audit', label: 'Admin · Audit log', detail: 'Recent administrative changes', kw: 'audit log history security', Icon: ShieldCheck },
        { to: '/admin/settings', label: 'Admin · Settings', detail: 'Proxmox host, API token & defaults', kw: 'settings token snapshot default points', Icon: Settings },
      ];
      for (const r of adminRoutes) {
        items.push({
          id: `nav-${r.to}`,
          group: 'Admin',
          label: r.label,
          detail: r.detail,
          keywords: `admin ${r.kw}`,
          icon: <r.Icon className="h-4 w-4 text-night-ink-2" aria-hidden />,
          active: location.pathname === r.to,
          onSelect: () => navigate(r.to),
        });
      }
    }

    for (const t of THEMES) {
      items.push({
        id: `theme-${t.id}`,
        group: 'Theme',
        label: `Theme: ${t.name}`,
        detail: t.note,
        keywords: `theme appearance color dark light ${t.name} ${t.note}`,
        icon: <Palette className="h-4 w-4 text-night-ink-2" aria-hidden />,
        active: theme === t.id,
        onSelect: () => {
          setTheme(t.id);
          pushToast({ title: `Switched to ${t.name}`, detail: t.note, tone: 'info' });
        },
      });
    }

    items.push({
      id: 'account-signout',
      group: 'Account',
      label: 'Sign out',
      detail: 'End your current Exam Lab session',
      keywords: 'sign out logout exit',
      icon: <LogOut className="h-4 w-4 text-night-danger" aria-hidden />,
      onSelect: () => {
        logout();
        navigate('/');
      },
    });

    return items;
  }, [signedIn, machines, networks.data, inExam, location.pathname, admin.data, theme, navigate, logout]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    const terms = q.split(/\s+/);
    return commands.filter((c) => {
      const hay = `${c.label} ${c.detail ?? ''} ${c.keywords}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [commands, query]);

  const clampedIndex = filtered.length === 0 ? 0 : Math.min(activeIndex, filtered.length - 1);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>(`[data-cmd-idx="${clampedIndex}"]`);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [clampedIndex]);

  const runItem = (item: CommandItem | undefined) => {
    if (!item) return;
    setCommandPaletteOpen(false);
    item.onSelect();
  };

  const onInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length) setActiveIndex((i) => (i + 1) % filtered.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length) setActiveIndex((i) => (i + filtered.length - 1) % filtered.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      runItem(filtered[clampedIndex]);
    }
  };

  if (!signedIn) return null;

  const grouped: { group: string; entries: { item: CommandItem; idx: number }[] }[] = [];
  filtered.forEach((item, idx) => {
    const last = grouped[grouped.length - 1];
    if (last && last.group === item.group) last.entries.push({ item, idx });
    else grouped.push({ group: item.group, entries: [{ item, idx }] });
  });

  return (
    <Dialog.Root open={open} onOpenChange={setCommandPaletteOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim animate-fade" />
        <Dialog.Content
          aria-describedby={undefined}
          className="night fixed left-1/2 top-[15vh] z-50 flex max-h-[70vh] w-[min(34rem,calc(100vw-1.5rem))] -translate-x-1/2 flex-col overflow-hidden rounded-lg border border-night-line bg-night-2 text-night-ink shadow-pop animate-pop"
        >
          <Dialog.Title className="sr-only">Quick actions and navigation</Dialog.Title>
          <div className="flex items-center gap-2.5 border-b border-night-line px-3.5 py-2.5">
            <Search className="h-4 w-4 shrink-0 text-night-ink-2" aria-hidden />
            <input
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={onInputKeyDown}
              placeholder="Jump to machine, copy IP, switch page or theme…"
              aria-label="Search quick actions"
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent text-sm text-night-ink placeholder:text-night-ink-2 focus:outline-none"
            />
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close quick actions"
                className="kbd cursor-pointer transition-colors hover:text-night-ink"
              >
                Esc
              </button>
            </Dialog.Close>
          </div>

          <div ref={listRef} role="listbox" aria-label="Available commands" className="overflow-y-auto p-1.5">
            {grouped.length === 0 ? (
              <div className="flex flex-col items-center gap-1.5 px-4 py-8 text-center text-sm text-night-ink-2">
                <FileText className="h-5 w-5 opacity-60" aria-hidden />
                <p>No actions match “{query}”.</p>
              </div>
            ) : (
              grouped.map((g) => (
                <div key={g.group} className="mb-1 last:mb-0">
                  <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wider text-night-ink-2">
                    {g.group}
                  </div>
                  {g.entries.map(({ item, idx }) => {
                    const selected = idx === clampedIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        data-cmd-idx={idx}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => runItem(item)}
                        className={cn(
                          'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition-colors',
                          selected ? 'bg-night-3 text-night-ink' : 'text-night-ink-2 hover:text-night-ink',
                        )}
                      >
                        <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center">{item.icon}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-night-ink">{item.label}</span>
                          {item.detail && <span className="data block truncate text-xs text-night-ink-2">{item.detail}</span>}
                        </span>
                        {item.badge && <span className="kbd shrink-0">{item.badge}</span>}
                        {item.active && <Check className="h-4 w-4 shrink-0 text-night-accent" aria-hidden />}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          <div className="hidden items-center justify-between border-t border-night-line bg-night/50 px-3.5 py-2 text-xs text-night-ink-2 sm:flex">
            <span className="flex items-center gap-2">
              <span className="kbd">↑↓</span> navigate
              <span className="kbd">↵</span> run
            </span>
            <span className="flex items-center gap-1.5">
              <span className="kbd">⌘K</span> / <span className="kbd">Ctrl+K</span> anywhere
            </span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
