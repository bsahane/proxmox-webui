import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Award,
  BookOpen,
  Briefcase,
  Building2,
  CalendarDays,
  ClipboardList,
  Copy,
  FlaskConical,
  GraduationCap,
  HelpCircle,
  Inbox,
  IndianRupee,
  Layers,
  LayoutDashboard,
  ListChecks,
  Megaphone,
  MessageCircle,
  MessagesSquare,
  Server,
  Settings,
  ShieldCheck,
  Timer,
  TrendingUp,
  UserCog,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { OwnerState, StaffRole } from '@/types/proxmox';

export interface AdminPage {
  to: string;
  label: string;
  /** Shown in quick jump. */
  detail: string;
  keywords: string;
  Icon: LucideIcon;
  roles?: StaffRole[];
  requiresPveAdmin?: boolean;
  /** Accessible before any owner is claimed when signed in as a Proxmox cluster admin. */
  allowUnclaimedBootstrap?: boolean;
}

export interface AdminNavGroup {
  group: string | null;
  roles?: StaffRole[];
  requiresPveAdmin?: boolean;
  pages: AdminPage[];
}

export interface AdminAccessState {
  roles: readonly StaffRole[];
  hasPveAdmin: boolean;
  ownerClaimed: boolean;
  isOwner?: boolean;
}

/** Every admin page, grouped into the 8 institute & lab workspaces. The sidebar and quick jump both read this. */
export const ADMIN_NAV: AdminNavGroup[] = [
  {
    group: null,
    pages: [
      {
        to: '/admin',
        label: 'Today',
        detail: 'What needs you today, exams running now, and institute summary',
        keywords: 'today overview readiness setup attention home',
        Icon: LayoutDashboard,
      },
    ],
  },
  {
    group: 'Admissions',
    roles: ['owner', 'counsellor', 'lab_admin'],
    pages: [
      { to: '/admin/enquiries', label: 'Enquiries', detail: 'People who asked on the course page', keywords: 'enquiries enquiry inquiry leads admissions call back follow up course page', Icon: Inbox },
      { to: '/admin/desk', label: 'Desk', detail: 'WhatsApp enquiries and replies to approve', keywords: 'desk enquiry enquiries inquiry ai reply chat leads', Icon: MessagesSquare },
      {
        to: '/admin/growth',
        label: 'Growth & referrals',
        detail: 'Student referrals, segmented WhatsApp campaigns and Google reviews',
        keywords: 'growth referrals reward scholarship campaigns broadcast google reviews outreach alumni',
        Icon: TrendingUp,
        roles: ['owner', 'counsellor', 'accountant', 'lab_admin'],
      },
    ],
  },
  {
    group: 'Students',
    roles: ['owner', 'counsellor', 'trainer', 'accountant', 'placement', 'lab_admin'],
    pages: [
      { to: '/admin/students', label: 'Students', detail: 'Batches, walk-in admissions, accounts and points', keywords: 'students users cohorts batches walkin passwords points', Icon: Users },
    ],
  },
  {
    group: 'Teaching',
    roles: ['owner', 'trainer', 'lab_admin'],
    pages: [
      { to: '/admin/classes', label: 'Classes', detail: 'Batch timetables, syllabus and attendance registers', keywords: 'classes timetable schedule batch attendance register present absent sessions', Icon: CalendarDays },
      { to: '/admin/notes', label: 'Notes', detail: 'Notes and question papers', keywords: 'notes question paper markdown upload share documents checks', Icon: BookOpen },
      { to: '/admin/exams', label: 'Exams', detail: 'Practice exams, auto-grading and Red Hat centre slots', keywords: 'exams attempts history timer results grading kiosk ex200 ex294 centre', Icon: Timer },
      { to: '/admin/doubts', label: 'Doubts', detail: 'Student lab and note questions with AI drafts', keywords: 'doubts tickets questions help ai draft lab support', Icon: HelpCircle },
      { to: '/admin/updates', label: 'Updates', detail: 'Announcements and articles', keywords: 'updates announcements articles blog publish news notifications', Icon: Megaphone },
    ],
  },
  {
    group: 'Careers',
    roles: ['owner', 'placement', 'trainer', 'lab_admin'],
    pages: [
      { to: '/admin/placements', label: 'Placements', detail: 'Job and internship openings, resumes and stages', keywords: 'placements internships jobs openings careers applications resumes', Icon: Briefcase, roles: ['owner', 'placement', 'lab_admin'] },
      { to: '/admin/certificates', label: 'Certificates', detail: 'Issue, verify and revoke course certificates', keywords: 'certificates completion verify revoke print', Icon: Award },
      { to: '/admin/corporate', label: 'Corporate', detail: 'Client companies, batches and HR reports', keywords: 'corporate b2b company client cohorts training report hr', Icon: Building2, roles: ['owner', 'placement', 'lab_admin'] },
    ],
  },
  {
    group: 'Money',
    pages: [
      { to: '/admin/glance', label: 'At a glance', detail: 'Students, fees, labs and machines together', keywords: 'owner accountant overview summary glance students fees labs machines', Icon: ClipboardList, roles: ['owner', 'accountant'], allowUnclaimedBootstrap: true },
      { to: '/admin/fees', label: 'Fees', detail: 'Enrolments, payments and who still owes', keywords: 'fees payments balance overdue enrol admission receipt money', Icon: IndianRupee, roles: ['owner', 'accountant'], allowUnclaimedBootstrap: true },
      { to: '/admin/courses', label: 'Courses', detail: 'What you teach, and what it costs', keywords: 'courses price fee duration instalments', Icon: GraduationCap, roles: ['owner'], allowUnclaimedBootstrap: true },
    ],
  },
  {
    group: 'Lab infrastructure',
    requiresPveAdmin: true,
    pages: [
      { to: '/admin/labs', label: 'Labs', detail: 'Assigned labs and class actions', keywords: 'labs pools prewarm rebuild assign', Icon: FlaskConical },
      { to: '/admin/blueprints', label: 'Blueprints', detail: 'Machines and network for each course', keywords: 'blueprints courses templates network', Icon: Layers },
      { to: '/admin/templates', label: 'Templates', detail: 'Turn machines into templates', keywords: 'templates images golden clone create', Icon: Copy },
      { to: '/admin/nodes', label: 'Nodes', detail: 'Proxmox servers and autoscaling', keywords: 'nodes servers fleet wake autoscale', Icon: Server },
      { to: '/admin/jobs', label: 'Jobs', detail: 'Background provisioning and maintenance tasks', keywords: 'jobs queue tasks background', Icon: ListChecks },
    ],
  },
  {
    group: 'System',
    pages: [
      { to: '/admin/staff', label: 'Staff & roles', detail: 'Institute staff accounts, roles, WhatsApp numbers and 2FA', keywords: 'staff roles users team permissions counsellor trainer accountant placement owner totp 2fa', Icon: UserCog, roles: ['owner'], allowUnclaimedBootstrap: true },
      { to: '/admin/whatsapp', label: 'WhatsApp', detail: 'Linked numbers and messages to students', keywords: 'whatsapp message send numbers openwa cloud api', Icon: MessageCircle, roles: ['owner', 'lab_admin'] },
      { to: '/admin/audit', label: 'Audit log', detail: 'What staff and admins changed', keywords: 'audit log history security', Icon: ShieldCheck, roles: ['owner', 'lab_admin'] },
      { to: '/admin/settings', label: 'Settings', detail: 'Proxmox host, API token, defaults and institute details', keywords: 'settings token snapshot default points institute', Icon: Settings, roles: ['owner', 'lab_admin'] },
    ],
  },
];

const GROUP_BY_PAGE = new Map<string, AdminNavGroup>(
  ADMIN_NAV.flatMap((g) => g.pages.map((p) => [p.to, g] as const)),
);

/** Check whether the signed-in staff session may open a given AdminPage. */
export function canAccessAdminPage(page: AdminPage, auth: AdminAccessState): boolean {
  const isStaff = auth.roles.length > 0 || auth.hasPveAdmin || Boolean(auth.isOwner);
  if (!isStaff) return false;

  const group = GROUP_BY_PAGE.get(page.to);
  const requiresPve = page.requiresPveAdmin ?? group?.requiresPveAdmin ?? false;
  if (requiresPve && !auth.hasPveAdmin) return false;

  const allowedRoles = page.roles ?? group?.roles;
  if (!allowedRoles) return true;

  const isOwner = auth.roles.includes('owner') || Boolean(auth.isOwner);
  if (isOwner) return true;

  if (page.allowUnclaimedBootstrap && auth.hasPveAdmin && !auth.ownerClaimed) return true;

  return allowedRoles.some((r) => auth.roles.includes(r));
}

/** Who holds institute ownership. Keyed by account so switching users never leaks the previous user's state. */
export function useOwner(enabled = true) {
  const username = useAuthStore((s) => s.username);
  const hasOwnerRole = useAuthStore((s) => s.roles.includes('owner'));
  const isStaff = useAuthStore((s) => s.isStaff);
  const q = useQuery({
    queryKey: ['owner', username],
    queryFn: () => proxmoxApi.owner(),
    enabled: enabled && username !== null && isStaff,
    staleTime: 60_000,
  });

  const data: OwnerState | undefined = useMemo(() => {
    if (!q.data) return undefined;
    if (hasOwnerRole && !q.data.owner) {
      return { ...q.data, owner: true, claimed: true };
    }
    return q.data;
  }, [q.data, hasOwnerRole]);

  return { ...q, data };
}

/** The admin workspaces and pages this staff account can open. */
export function useAdminNav(enabled: boolean): AdminNavGroup[] {
  const roles = useAuthStore((s) => s.roles);
  const hasPveAdmin = useAuthStore((s) => s.hasPveAdmin);
  const storeClaimed = useAuthStore((s) => s.ownerClaimed);
  const { data: ownerData } = useOwner(enabled);

  const isOwner = roles.includes('owner') || Boolean(ownerData?.owner);
  const ownerClaimed = ownerData !== undefined ? ownerData.claimed : storeClaimed;

  return useMemo(() => {
    const access: AdminAccessState = { roles, hasPveAdmin, ownerClaimed, isOwner };
    return ADMIN_NAV.map((g) => ({
      ...g,
      pages: g.pages.filter((p) => canAccessAdminPage(p, access)),
    })).filter((g) => g.pages.length > 0);
  }, [roles, hasPveAdmin, ownerClaimed, isOwner]);
}
