import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { Bell, Briefcase, Check, ClipboardCopy, FileText, FlaskConical, GraduationCap, HelpCircle, Keyboard, LogOut, MonitorPlay, Palette, Play, Search, ShieldCheck, Timer, UserRound } from 'lucide-react';
import { StatusDot } from '@/components/machine';
import { ShortcutsSheet } from '@/components/shortcuts';
import { useAdminNav } from '@/lib/admin-nav';
import { useExamSession } from '@/lib/exam';
import { formatPoints, hasStaffRole, openConsoleWindow, statusOf, useIsAdmin, useLabNetworks, useMyFleet } from '@/lib/lab';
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
  /** Too many to list unasked: appears once something is typed. */
  searchOnly?: boolean;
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
  const isStudent = useAuthStore((s) => s.isStudent);
  const hasPveAdmin = useAuthStore((s) => s.hasPveAdmin);
  const roles = useAuthStore((s) => s.roles);
  const logout = useAuthStore((s) => s.logout);
  const open = useCommandPaletteOpen();
  const navigate = useNavigate();
  const location = useLocation();
  const admin = useIsAdmin();
  const nav = useAdminNav(admin.data === true);
  const canUseLab = isStudent || hasPveAdmin;
  const canSeeLabs = hasPveAdmin || hasStaffRole(roles, 'owner', 'trainer', 'lab_admin');
  const fleet = useMyFleet();
  const machines = useMemo(() => (signedIn && canUseLab ? fleet.data?.machines ?? [] : []), [signedIn, canUseLab, fleet.data?.machines]);
  const networks = useLabNetworks(signedIn && machines.length ? machines : undefined);
  const theme = useTheme();

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [help, setHelp] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!signedIn) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        toggleCommandPalette();
      } else if (e.key === '?' && !(e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"]')) {
        e.preventDefault();
        setHelp(true);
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

  const exam = useExamSession();
  const runningExam = location.pathname.startsWith('/exam') && exam ? exam : null;
  const wanted = open && admin.data === true;
  const students = useQuery({ queryKey: ['students'], queryFn: () => proxmoxApi.students(), enabled: wanted, staleTime: 60_000 });
  const labs = useQuery({ queryKey: ['labs'], queryFn: () => proxmoxApi.labs(), enabled: wanted && canSeeLabs, staleTime: 60_000 });

  const commands = useMemo<CommandItem[]>(() => {
    if (!signedIn) return [];
    const items: CommandItem[] = [];

    // Alt+1…9 counts the exam's own machines, so number the same list.
    const desk = runningExam ? machines.filter((m) => runningExam.pool === undefined || (m.pool ?? '') === runningExam.pool) : [];

    machines.forEach((m) => {
      const idx = desk.indexOf(m);
      const up = m.status === 'running' || m.status === 'paused';
      const st = statusOf(m, null);
      const net = m.pool ? networks.data?.[m.pool] : undefined;
      const ip = net?.machines[m.name] ?? null;
      const fqdn = net?.domain ? `${m.name}.${net.domain}` : null;

      if (idx >= 0) {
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
          searchOnly: admin.data === true,
          detail: `${m.type === 'qemu' ? 'VM' : 'CT'} ${m.vmid}${ip ? ` · ${ip}` : ''}${admin.data && m.pool ? ` · ${m.pool}` : ''}`,
          keywords: `open console terminal vnc ${m.name} ${m.vmid} ${ip ?? ''} ${m.pool ?? ''}`,
          icon: <MonitorPlay className="h-4 w-4 text-night-accent" aria-hidden />,
          onSelect: () => openConsoleWindow(m),
        });
      } else {
        items.push({
          id: `start-${m.id}`,
          group: 'Machines',
          label: `Start ${m.name}`,
          searchOnly: admin.data === true,
          detail: `${m.type === 'qemu' ? 'VM' : 'CT'} ${m.vmid} · currently ${st.label.toLowerCase()}${admin.data && m.pool ? ` · ${m.pool}` : ''}`,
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
          searchOnly: admin.data === true,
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

    if (canUseLab) {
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
      );
    }

    items.push({
      id: 'nav-updates',
      group: 'Navigate',
      label: 'Updates',
      detail: 'Announcements and articles for you',
      keywords: 'go to updates news announcements articles blog notifications whatsapp',
      icon: <Bell className="h-4 w-4 text-night-ink-2" aria-hidden />,
      active: location.pathname.startsWith('/updates'),
      onSelect: () => navigate('/updates'),
    });

    if (isStudent) {
      items.push(
        {
          id: 'nav-course',
          group: 'Navigate',
          label: 'My course',
          detail: 'Timetable, syllabus progress, attendance, fees and certificates',
          keywords: 'go to my course batch timetable classes syllabus attendance fees receipts certificates',
          icon: <GraduationCap className="h-4 w-4 text-night-ink-2" aria-hidden />,
          active: location.pathname === '/course' && !location.search,
          onSelect: () => navigate('/course'),
        },
        {
          id: 'nav-doubts',
          group: 'Navigate',
          label: 'Ask or view doubts',
          detail: 'Lab and document questions answered by your instructor',
          keywords: 'doubts questions tickets help support lab note',
          icon: <HelpCircle className="h-4 w-4 text-night-ink-2" aria-hidden />,
          active: location.pathname === '/course' && location.search.includes('tab=doubts'),
          onSelect: () => navigate('/course?tab=doubts'),
        },
        {
          id: 'nav-placements',
          group: 'Navigate',
          label: 'Placements & internships',
          detail: 'Career profile, resume link, openings and application status',
          keywords: 'placements jobs internships career resume applications',
          icon: <Briefcase className="h-4 w-4 text-night-ink-2" aria-hidden />,
          active: location.pathname === '/course' && location.search.includes('tab=placements'),
          onSelect: () => navigate('/course?tab=placements'),
        },
        {
          id: 'nav-exam-centre',
          group: 'Navigate',
          label: 'Red Hat exam centre',
          detail: 'Book official EX200 / EX294 / EX280 kiosk seats',
          keywords: 'redhat exam centre booking slot kiosk ex200 ex294 ex280',
          icon: <ShieldCheck className="h-4 w-4 text-night-ink-2" aria-hidden />,
          active: location.pathname === '/course' && location.search.includes('tab=exams'),
          onSelect: () => navigate('/course?tab=exams'),
        },
      );
    }

    if (admin.data) {
      for (const p of nav.flatMap((g) => g.pages)) {
        items.push({
          id: `nav-${p.to}`,
          group: 'Admin',
          label: p.label,
          detail: p.detail,
          keywords: `admin ${p.keywords}`,
          icon: <p.Icon className="h-4 w-4 text-night-ink-2" aria-hidden />,
          active: location.pathname === p.to,
          onSelect: () => navigate(p.to),
        });
      }
      for (const s of students.data ?? []) {
        const name = `${s.firstname} ${s.lastname}`.trim();
        items.push({
          id: `student-${s.userid}`,
          group: 'Students',
          searchOnly: true,
          label: name || s.username,
          detail: [name && s.username, s.cohort, s.points && `${formatPoints(s.points.points)} points`].filter(Boolean).join(' · '),
          keywords: `student ${s.email}`,
          icon: <UserRound className="h-4 w-4 text-night-ink-2" aria-hidden />,
          onSelect: () => navigate(`/admin/students?q=${encodeURIComponent(s.username)}`),
        });
      }
      if (hasPveAdmin) {
        for (const l of labs.data ?? []) {
          items.push({
            id: `lab-${l.id}`,
            group: 'Labs',
            searchOnly: true,
            label: `${l.username.replace(/@pve$/, '')}: ${l.blueprint_name}`,
            detail: l.pool,
            keywords: `lab ${l.cohort ?? ''} ${l.slug}`,
            icon: <FlaskConical className="h-4 w-4 text-night-ink-2" aria-hidden />,
            onSelect: () => navigate(`/admin/labs?q=${encodeURIComponent(l.pool)}`),
          });
        }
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
      id: 'shortcuts',
      group: 'Help',
      label: 'Keyboard shortcuts',
      keywords: 'keyboard shortcuts keys help hotkeys',
      icon: <Keyboard className="h-4 w-4 text-night-ink-2" aria-hidden />,
      badge: '?',
      onSelect: () => setHelp(true),
    });
    items.push({
      id: 'account-signout',
      group: 'Account',
      label: 'Sign out',
      detail: 'End your current Exam Lab session',
      keywords: 'sign out logout exit',
      icon: <LogOut className="h-4 w-4 text-night-danger" aria-hidden />,
      onSelect: () => {
        logout();
        navigate('/login');
      },
    });

    return items;
  }, [signedIn, canUseLab, isStudent, hasPveAdmin, machines, networks.data, runningExam, location.pathname, location.search, admin.data, nav, students.data, labs.data, theme, navigate, logout]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands.filter((c) => !c.searchOnly);
    const terms = q.split(/\s+/);
    const hits = commands.filter((c) => {
      const hay = `${c.label} ${c.detail ?? ''} ${c.keywords}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
    // A name typed by an admin means the student first, then their lab, then its machines. (sort is stable)
    const rank: Record<string, number> = { Students: 1, Labs: 2, Machines: 3 };
    return admin.data ? hits.sort((a, b) => (rank[a.group] ?? 0) - (rank[b.group] ?? 0)) : hits;
  }, [commands, query, admin.data]);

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
    <>
    <ShortcutsSheet open={help} onOpenChange={setHelp} />
    <Dialog.Root open={open} onOpenChange={setCommandPaletteOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim animate-fade" />
        <Dialog.Content
          aria-describedby={undefined}
          className="night fixed inset-x-0 top-[15vh] mx-auto z-50 flex max-h-[70vh] w-[min(34rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-lg border border-night-line bg-night-2 text-night-ink shadow-pop animate-pop"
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
              placeholder={admin.data ? 'Find a student, lab, machine or page…' : 'Jump to machine, copy IP, switch page or theme…'}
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
    </>
  );
}
