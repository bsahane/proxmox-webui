import {
  BookOpen,
  Copy,
  FlaskConical,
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

export interface AdminPage {
  to: string;
  label: string;
  /** Shown in quick jump. */
  detail: string;
  keywords: string;
  Icon: LucideIcon;
}

/** Every admin page, grouped by what the instructor is doing. The sidebar and quick jump both read this. */
export const ADMIN_NAV: { group: string | null; pages: AdminPage[] }[] = [
  {
    group: null,
    pages: [{ to: '/admin', label: 'Overview', detail: 'What needs you, exams running now, server load', keywords: 'overview readiness setup attention', Icon: LayoutDashboard }],
  },
  {
    group: 'Class',
    pages: [
      { to: '/admin/students', label: 'Students', detail: 'Cohorts, accounts and points', keywords: 'students users cohorts passwords points', Icon: Users },
      { to: '/admin/labs', label: 'Labs', detail: 'Assigned labs and class actions', keywords: 'labs pools prewarm rebuild assign', Icon: FlaskConical },
      { to: '/admin/exams', label: 'Exams', detail: 'Who is sitting one now, and past attempts', keywords: 'exams attempts history timer results', Icon: Timer },
      { to: '/admin/notes', label: 'Notes', detail: 'Notes and question papers', keywords: 'notes question paper markdown upload share documents', Icon: BookOpen },
      { to: '/admin/updates', label: 'Updates', detail: 'Announcements and articles', keywords: 'updates announcements articles blog publish news notifications', Icon: Megaphone },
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
