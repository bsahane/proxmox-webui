import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Award,
  BookOpen,
  Briefcase,
  Building2,
  CalendarDays,
  HelpCircle,
  Inbox,
  ClipboardList,
  Copy,
  FlaskConical,
  GraduationCap,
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
  Users,
  type LucideIcon,
} from 'lucide-react';
import { proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';

export interface AdminPage {
  to: string;
  label: string;
  /** Shown in quick jump. */
  detail: string;
  keywords: string;
  Icon: LucideIcon;
}

/** Every admin page, grouped by what the instructor is doing. The sidebar and quick jump both read this. */
export const ADMIN_NAV: { group: string | null; ownerOnly?: boolean; pages: AdminPage[] }[] = [
  {
    group: null,
    pages: [{ to: '/admin', label: 'Overview', detail: 'What needs you, exams running now, server load', keywords: 'overview readiness setup attention', Icon: LayoutDashboard }],
  },
  {
    group: 'Class',
    pages: [
      { to: '/admin/students', label: 'Students', detail: 'Cohorts, accounts and points', keywords: 'students users cohorts passwords points', Icon: Users },
      { to: '/admin/labs', label: 'Labs', detail: 'Assigned labs and class actions', keywords: 'labs pools prewarm rebuild assign', Icon: FlaskConical },
      { to: '/admin/classes', label: 'Classes', detail: 'Batch timetables and attendance registers', keywords: 'classes timetable schedule batch attendance register present absent sessions', Icon: CalendarDays },
      { to: '/admin/exams', label: 'Exams', detail: 'Practice exams, auto-grading and Red Hat centre slots', keywords: 'exams attempts history timer results grading kiosk ex200 ex294 centre', Icon: Timer },
      { to: '/admin/notes', label: 'Notes', detail: 'Notes and question papers', keywords: 'notes question paper markdown upload share documents checks', Icon: BookOpen },
      { to: '/admin/updates', label: 'Updates', detail: 'Announcements and articles', keywords: 'updates announcements articles blog publish news notifications', Icon: Megaphone },
      { to: '/admin/placements', label: 'Placements', detail: 'Job and internship openings, resumes and stages', keywords: 'placements internships jobs openings careers applications resumes', Icon: Briefcase },
      { to: '/admin/certificates', label: 'Certificates', detail: 'Issue, verify and revoke course certificates', keywords: 'certificates completion verify revoke print', Icon: Award },
      { to: '/admin/corporate', label: 'Corporate', detail: 'Client companies, batches and HR reports', keywords: 'corporate b2b company client cohorts training report hr', Icon: Building2 },
    ],
  },
  {
    group: 'Owner',
    ownerOnly: true,
    pages: [
      { to: '/admin/glance', label: 'At a glance', detail: 'Students, fees, labs and machines together', keywords: 'owner overview summary glance students fees labs machines', Icon: ClipboardList },
      { to: '/admin/fees', label: 'Fees', detail: 'Enrolments, payments and who still owes', keywords: 'fees payments balance overdue enrol admission receipt money', Icon: IndianRupee },
      { to: '/admin/courses', label: 'Courses', detail: 'What you teach, and what it costs', keywords: 'courses price fee duration instalments', Icon: GraduationCap },
    ],
  },
  {
    group: 'Build',
    pages: [
      { to: '/admin/blueprints', label: 'Blueprints', detail: 'Machines and network for each course', keywords: 'blueprints courses templates network', Icon: Layers },
      { to: '/admin/templates', label: 'Templates', detail: 'Turn machines into templates', keywords: 'templates images golden clone create', Icon: Copy },
      { to: '/admin/nodes', label: 'Nodes', detail: 'Proxmox servers and autoscaling', keywords: 'nodes servers fleet wake autoscale', Icon: Server },
    ],
  },
  {
    group: 'Messages',
    pages: [
      { to: '/admin/enquiries', label: 'Enquiries', detail: 'People who asked on the course page', keywords: 'enquiries enquiry inquiry leads admissions call back follow up course page', Icon: Inbox },
      { to: '/admin/doubts', label: 'Doubts', detail: 'Student lab and note questions with AI drafts', keywords: 'doubts tickets questions help ai draft lab support', Icon: HelpCircle },
      { to: '/admin/desk', label: 'Desk', detail: 'Enquiries and replies to approve', keywords: 'desk enquiry enquiries inquiry ai reply chat leads', Icon: MessagesSquare },
      { to: '/admin/whatsapp', label: 'WhatsApp', detail: 'Linked numbers and messages to students', keywords: 'whatsapp message send numbers openwa', Icon: MessageCircle },
    ],
  },
  {
    group: 'System',
    pages: [
      { to: '/admin/jobs', label: 'Jobs', detail: 'Background work', keywords: 'jobs queue tasks background', Icon: ListChecks },
      { to: '/admin/audit', label: 'Audit log', detail: 'What admins changed', keywords: 'audit log history security', Icon: ShieldCheck },
      { to: '/admin/settings', label: 'Settings', detail: 'Proxmox host, API token and defaults', keywords: 'settings token snapshot default points', Icon: Settings },
    ],
  },
];

/** Who may see courses and fees. Keyed by account, so signing in as someone else never shows the last person's answer. */
export function useOwner(enabled = true) {
  const username = useAuthStore((s) => s.username);
  return useQuery({ queryKey: ['owner', username], queryFn: () => proxmoxApi.owner(), enabled: enabled && username !== null, staleTime: 60_000 });
}

/** The admin pages this account can use: the owner's pages show until someone claims them, then only to owners. */
export function useAdminNav(enabled: boolean) {
  const { data } = useOwner(enabled);
  const show = data !== undefined && (data.owner || !data.claimed);
  return useMemo(() => ADMIN_NAV.filter((g) => !g.ownerOnly || show), [show]);
}
