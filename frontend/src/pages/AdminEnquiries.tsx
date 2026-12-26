import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Archive,
  BadgeCheck,
  Building2,
  Loader2,
  MessageCircle,
  MessagesSquare,
  Phone,
  Plus,
  Search,
  Star,
  Trash2,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { ConfirmDialog } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import {
  DEMO_BOOKING_LABEL,
  ENQUIRY_LABEL,
  ENQUIRY_ORDER,
  LEAD_SOURCE_LABEL,
  MODE_LABEL,
  classDay,
  classSpan,
  fromLocalInput,
  plainDay,
  showPhone,
  suggestStudentUsername,
  toLocalInput,
  typedCode,
  waLink,
} from '@/lib/academy';
import { rupees, typedAmount } from '@/lib/fees';
import { useHasPveAdmin, useHasRole, usePublicCourses } from '@/lib/lab';
import { pushToast } from '@/lib/ui-store';
import { formatDay, plural } from '@/lib/updates';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type {
  BatchAdminItem,
  CourseMode,
  DemoBookingAdmin,
  DemoBookingStatus,
  DemoSlotAdmin,
  Enquiry,
  EnquiryStatus,
  LeadSource,
  LeadType,
  PublicTestimonial,
  PublicTrainer,
} from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const thead = 'border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2';
const th = 'px-3 py-2.5 font-medium first:pl-5';
const td = 'px-3 py-3 first:pl-5 align-top';

const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const OPEN: EnquiryStatus[] = ['new', 'contacted', 'demo'];
const COHORT_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

const LOST_CHIPS = [
  'Fee / budget',
  'Batch timing',
  'Joined another institute',
  'Postponed',
  'No response',
] as const;

const SOURCE_OPTIONS: { value: '' | LeadSource; label: string }[] = [
  { value: '', label: 'All sources' },
  { value: 'web', label: 'Web' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'google', label: 'Google' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'referral', label: 'Referral' },
  { value: 'walk_in', label: 'Walk-in' },
  { value: 'phone', label: 'Phone' },
  { value: 'corporate', label: 'Corporate' },
];

type WorkspaceTab = 'leads' | 'demos' | 'batches' | 'public';
type ShowFilter = 'open' | 'due' | 'joined' | 'lost' | 'archived' | 'all';

interface CourseOption {
  id: number;
  name: string;
  fee: number | null;
  instalments: number | null;
}

function useCourseOptions(): CourseOption[] {
  const username = useAuthStore((s) => s.username);
  const hasPveAdmin = useHasPveAdmin();
  const ownerClaimed = useAuthStore((s) => s.ownerClaimed);
  const canMoney = useHasRole('owner', 'accountant') || (hasPveAdmin && !ownerClaimed);
  const feeBook = useQuery({
    queryKey: ['fees', username],
    queryFn: () => proxmoxApi.feeBook(),
    enabled: Boolean(username) && canMoney,
    staleTime: 60_000,
  });
  const pub = usePublicCourses();

  return useMemo(() => {
    const byId = new Map<number, CourseOption>();
    for (const c of feeBook.data?.courses ?? []) {
      if (c.active) {
        byId.set(c.id, { id: c.id, name: c.name, fee: c.fee, instalments: c.instalments });
      }
    }
    for (const c of pub.data?.courses ?? []) {
      if (!byId.has(c.id)) {
        byId.set(c.id, { id: c.id, name: c.name, fee: c.fee, instalments: c.instalments });
      }
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [feeBook.data?.courses, pub.data?.courses]);
}

/** Admissions & Public Front Door workspace: Unified Leads CRM, Demo slots, Batches & Public site trust signals. */
export default function AdminEnquiries() {
  const hasPveAdmin = useHasPveAdmin();
  const ownerClaimed = useAuthStore((s) => s.ownerClaimed);
  const bootstrapAdmin = hasPveAdmin && !ownerClaimed;

  const canBatchesOrDemos = useHasRole('owner', 'counsellor', 'trainer', 'lab_admin') || bootstrapAdmin;
  const canPublicSite = useHasRole('owner', 'counsellor') || bootstrapAdmin;

  const [tab, setTab] = useState<WorkspaceTab>('leads');
  const courses = useCourseOptions();

  const workspaceTabs = useMemo(() => {
    const opts: SegmentedOption<WorkspaceTab>[] = [{ value: 'leads', label: 'Leads' }];
    if (canBatchesOrDemos) {
      opts.push({ value: 'demos', label: 'Demo slots' });
      opts.push({ value: 'batches', label: 'Batches' });
    }
    if (canPublicSite) {
      opts.push({ value: 'public', label: 'Public site' });
    }
    return opts;
  }, [canBatchesOrDemos, canPublicSite]);

  return (
    <div className="mt-5 space-y-5">
      {workspaceTabs.length > 1 && (
        <div className="overflow-x-auto pb-1">
          <SegmentedControl
            ariaLabel="Admissions workspace"
            value={tab}
            onChange={setTab}
            options={workspaceTabs}
          />
        </div>
      )}

      {tab === 'leads' && <LeadsTab courses={courses} />}
      {tab === 'demos' && canBatchesOrDemos && <DemoSlotsTab courses={courses} />}
      {tab === 'batches' && canBatchesOrDemos && <BatchesTab courses={courses} />}
      {tab === 'public' && canPublicSite && <PublicSiteTab courses={courses} />}
    </div>
  );
}

/* ── 1. Unified Leads CRM & One-Click Admit ───────────────────────────── */

function LeadsTab({ courses }: { courses: CourseOption[] }) {
  const hasPveAdmin = useHasPveAdmin();
  const ownerClaimed = useAuthStore((s) => s.ownerClaimed);
  const bootstrapAdmin = hasPveAdmin && !ownerClaimed;
  const canAdmit = useHasRole('owner', 'counsellor', 'accountant') || bootstrapAdmin;
  const canCustomTerms = useHasRole('owner', 'accountant') || bootstrapAdmin;
  const isOwner = useHasRole('owner') || bootstrapAdmin;

  const [show, setShow] = useState<ShowFilter>('open');
  const [sourceFilter, setSourceFilter] = useState<'' | LeadSource>('');
  const [find, setFind] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Enquiry | null>(null);
  const [admitting, setAdmitting] = useState<Enquiry | null>(null);
  const [archiving, setArchiving] = useState<Enquiry | null>(null);

  const includeArchived = show === 'archived';
  const list = useQuery({
    queryKey: ['enquiries', includeArchived],
    queryFn: () => proxmoxApi.enquiries(includeArchived),
    refetchInterval: 60_000,
  });

  const qc = useQueryClient();
  const archive = useMutation({
    mutationFn: (id: number) => proxmoxApi.deleteEnquiry(id),
    onSuccess: () => pushToast({ title: 'Lead archived', detail: 'Switch to Archived to review it later.' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['enquiries'] }),
  });

  const today = todayIST();
  const all = list.data ?? [];
  const activeLeads = all.filter((e) => !e.archived_at);
  const isDue = (e: Enquiry) => !e.archived_at && OPEN.includes(e.status) && e.follow_up !== null && e.follow_up <= today;
  const counts = {
    new: activeLeads.filter((e) => e.status === 'new').length,
    due: activeLeads.filter(isDue).length,
    escalated: activeLeads.filter((e) => e.status === 'new' && Boolean(e.escalated_at)).length,
  };

  const shown = useMemo(() => {
    const q = find.trim().toLowerCase();
    return all
      .filter((e) => {
        if (show === 'archived') return Boolean(e.archived_at);
        if (e.archived_at) return false;
        if (show === 'all') return true;
        if (show === 'open') return OPEN.includes(e.status);
        if (show === 'due') return isDue(e);
        return e.status === show;
      })
      .filter((e) => !sourceFilter || e.source === sourceFilter)
      .filter(
        (e) =>
          !q ||
          [e.name, e.phone, e.email, e.course, e.company, e.assigned_to ?? '', e.message, e.note].some((v) =>
            v.toLowerCase().includes(q),
          ),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, show, sourceFilter, find, today]);

  if (list.isLoadingError) return <Alert>{explain(list.error)}</Alert>;
  if (!list.data) return <Loading>Loading leads…</Loading>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-64 max-w-prose flex-1 text-sm text-ink-2">
          Course enquiries, demo bookings, corporate proposals, walk-ins, and WhatsApp Desk leads from{' '}
          <a href="/courses" target="_blank" rel="noreferrer" className="data text-accent-ink underline underline-offset-2">
            /courses
          </a>
          .{' '}
          {counts.new > 0 && (
            <strong className="font-medium text-ink">{plural(counts.new, 'new lead')} to call back. </strong>
          )}
          {counts.escalated > 0 && (
            <strong className="font-medium text-danger">{plural(counts.escalated, 'unanswered 15m+ lead')}. </strong>
          )}
          {counts.due > 0 && (
            <strong className="font-medium text-warn-ink">{plural(counts.due, 'follow-up')} due today or earlier.</strong>
          )}
        </p>
        <Button variant="primary" onClick={() => setAdding(true)}>
          <Plus aria-hidden /> Add lead
        </Button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="overflow-x-auto pb-0.5">
          <SegmentedControl
            size="sm"
            ariaLabel="Filter leads by status"
            value={show}
            onChange={setShow}
            options={[
              { value: 'open', label: 'Open' },
              { value: 'due', label: `Follow up${counts.due ? ` (${counts.due})` : ''}` },
              { value: 'joined', label: 'Joined' },
              { value: 'lost', label: 'Not joining' },
              { value: 'archived', label: 'Archived' },
              { value: 'all', label: 'All' },
            ]}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter leads by source"
            className="field w-40"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value as '' | LeadSource)}
          >
            {SOURCE_OPTIONS.map((opt) => (
              <option key={opt.value || 'all'} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <label className="relative">
            <span className="sr-only">Search leads</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
            <input
              className="field w-56 pl-8 sm:w-64"
              placeholder="Name, phone, company, course…"
              value={find}
              onChange={(e) => setFind(e.target.value)}
            />
          </label>
        </div>
      </div>

      {archive.isError && <Alert>{explain(archive.error)}</Alert>}

      {shown.length === 0 ? (
        <p className={cn(panel, 'px-5 py-12 text-center text-ink-2')}>
          {all.length === 0
            ? 'No leads yet. List a course on /courses or use Add lead to log a walk-in or phone enquiry.'
            : 'No leads match the current filters.'}
        </p>
      ) : (
        <ul className={cn(panel, 'divide-y divide-line')} aria-label="Leads">
          {shown.map((e) => {
            const canAdmitRow = canAdmit && !e.archived_at && !e.converted_userid && OPEN.includes(e.status);
            const escalated = Boolean(e.escalated_at) && e.status === 'new' && !e.archived_at;
            return (
              <li key={e.id} className="grid gap-x-6 gap-y-3 px-4 py-4 sm:px-5 lg:grid-cols-[minmax(0,1fr)_16rem]">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">{e.name}</span>
                    {e.lead_type === 'corporate' && (
                      <span className="inline-flex items-center gap-1 rounded-control border border-accent/40 bg-accent-soft px-2 py-0.5 text-xs font-medium text-ink">
                        <Building2 className="h-3 w-3 text-accent-ink" aria-hidden />
                        {e.company || 'Corporate'}
                        {e.headcount ? ` · ${e.headcount}` : ''}
                      </span>
                    )}
                    <span className="inline-flex items-center rounded-control border border-line bg-surface-2 px-2 py-0.5 text-xs text-ink-2">
                      {LEAD_SOURCE_LABEL[e.source] ?? e.source}
                    </span>
                    {escalated && (
                      <span className="inline-flex items-center gap-1 rounded-control border border-warn/40 bg-warn-soft px-2 py-0.5 text-xs font-medium text-warn-ink">
                        <AlertTriangle className="h-3 w-3" aria-hidden /> 15m+ unanswered
                      </span>
                    )}
                    {e.converted_userid && (
                      <Link
                        to={`/admin/students?q=${encodeURIComponent(e.converted_userid.replace(/@pve$/, ''))}`}
                        className="data inline-flex items-center gap-1 rounded-control border border-ok/40 px-2 py-0.5 text-xs font-medium text-ok hover:underline"
                      >
                        <UserCheck className="h-3 w-3" aria-hidden /> {e.converted_userid}
                      </Link>
                    )}
                  </div>

                  <p className="text-sm text-ink-2">
                    {[
                      e.course || 'No course picked',
                      e.mode === 'online' ? 'Online' : e.mode === 'offline' ? 'Classroom' : null,
                      e.assigned_to && `Counsellor: ${e.assigned_to}`,
                      e.utm_campaign && `Campaign: ${e.utm_campaign}`,
                      e.referrer_code && `Ref: ${e.referrer_code}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>

                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <a href={`tel:+${e.phone}`} className="data inline-flex items-center gap-1 hover:text-accent-ink">
                      <Phone className="h-3.5 w-3.5" aria-hidden /> {showPhone(e.phone)}
                    </a>
                    <a
                      href={waLink(
                        e.phone,
                        `Hello ${e.name.split(' ')[0]}, thanks for asking about ${e.course || 'our courses'}.`,
                      )}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-ink-2 hover:text-accent-ink"
                    >
                      <MessageCircle className="h-3.5 w-3.5" aria-hidden /> WhatsApp
                    </a>
                    {e.desk_chat_id && (
                      <Link to="/admin/desk" className="inline-flex items-center gap-1 text-ink-2 hover:text-accent-ink">
                        <MessagesSquare className="h-3.5 w-3.5" aria-hidden /> Desk chat
                      </Link>
                    )}
                    {e.email && (
                      <a href={`mailto:${e.email}`} className="text-ink-2 hover:text-accent-ink">
                        {e.email}
                      </a>
                    )}
                    <span className="text-xs text-ink-2">Received {formatDay(e.created_at)}</span>
                  </p>

                  {e.message && <p className="max-w-prose whitespace-pre-line text-sm">“{e.message}”</p>}
                  {e.status === 'lost' && e.lost_reason && (
                    <p className="text-xs text-ink-2">Not joining reason: {e.lost_reason}</p>
                  )}
                  {e.note && <p className="max-w-prose whitespace-pre-line text-sm text-ink-2">Note: {e.note}</p>}
                </div>

                <div className="flex flex-wrap items-start gap-2 lg:flex-col lg:items-end">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={cn(
                        'inline-flex h-7 items-center rounded-control border px-2 text-xs font-medium',
                        e.archived_at
                          ? 'border-line text-ink-2'
                          : e.status === 'new'
                            ? 'border-accent text-accent-ink'
                            : e.status === 'joined'
                              ? 'border-ok text-ok'
                              : 'border-line text-ink-2',
                      )}
                    >
                      {e.archived_at ? 'Archived' : ENQUIRY_LABEL[e.status]}
                    </span>
                    {e.follow_up && OPEN.includes(e.status) && !e.archived_at && (
                      <span className={cn('text-xs', isDue(e) ? 'font-medium text-warn-ink' : 'text-ink-2')}>
                        Follow up {plainDay(e.follow_up)}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {canAdmitRow && (
                      <Button size="sm" variant="primary" onClick={() => setAdmitting(e)}>
                        <UserPlus aria-hidden /> Admit
                      </Button>
                    )}
                    <Button size="sm" onClick={() => setEditing(e)}>
                      Update / Timeline
                    </Button>
                    {!e.archived_at && (
                      <Button
                        size="icon"
                        variant="ghost"
                        title={`Archive lead from ${e.name}`}
                        aria-label={`Archive lead from ${e.name}`}
                        onClick={() => setArchiving(e)}
                      >
                        <Archive aria-hidden />
                      </Button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Modal open={adding} onOpenChange={setAdding} title="Add lead">
        <AddLeadForm courses={courses} isOwner={isOwner} onDone={() => setAdding(false)} />
      </Modal>

      <Modal
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing ? `Lead: ${editing.name}` : 'Update lead'}
      >
        {editing && <LeadUpdateModal e={editing} isOwner={isOwner} onDone={() => setEditing(null)} />}
      </Modal>

      <Modal
        open={admitting !== null}
        onOpenChange={(o) => !o && setAdmitting(null)}
        title={admitting ? `Admit ${admitting.name}` : 'Admit student'}
      >
        {admitting && (
          <AdmitLeadModal
            lead={admitting}
            courses={courses}
            canCustomTerms={canCustomTerms}
            onDone={() => setAdmitting(null)}
          />
        )}
      </Modal>

      <ConfirmDialog
        tone="day"
        open={archiving !== null}
        onOpenChange={(o) => !o && setArchiving(null)}
        title={`Archive lead from ${archiving?.name ?? ''}?`}
        body="Archiving hides this lead from active queues while keeping its timeline and attribution in the database. You can still view it under the Archived filter."
        confirmLabel="Archive lead"
        onConfirm={() => {
          if (archiving) archive.mutate(archiving.id);
          setArchiving(null);
        }}
      />
    </div>
  );
}

function AddLeadForm({
  courses,
  isOwner,
  onDone,
}: {
  courses: CourseOption[];
  isOwner: boolean;
  onDone: () => void;
}) {
  const me = useAuthStore((s) => s.username) ?? '';
  const staff = useQuery({
    queryKey: ['staff-users'],
    queryFn: () => proxmoxApi.staffUsers(),
    enabled: isOwner,
    staleTime: 60_000,
  });

  const [leadType, setLeadType] = useState<LeadType>('student');
  const [source, setSource] = useState<LeadSource>('walk_in');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');
  const [headcount, setHeadcount] = useState('');
  const [courseId, setCourseId] = useState<number | null>(null);
  const [mode, setMode] = useState<'' | 'online' | 'offline'>('');
  const [assignedTo, setAssignedTo] = useState(me);
  const [followUp, setFollowUp] = useState('');
  const [note, setNote] = useState('');

  const qc = useQueryClient();
  const create = useMutation({
    mutationFn: () =>
      proxmoxApi.createLead({
        leadType,
        source: leadType === 'corporate' && source === 'walk_in' ? 'corporate' : source,
        name,
        phone,
        email,
        company: leadType === 'corporate' ? company : '',
        headcount: leadType === 'corporate' && headcount ? Number(headcount) : null,
        courseId,
        mode,
        assignedTo: assignedTo.trim() || null,
        followUp: followUp || null,
        note,
      }),
    onSuccess: () => {
      pushToast({ title: 'Lead added', tone: 'ok' });
      onDone();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['enquiries'] }),
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    create.mutate();
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="lead-type" label="Lead type">
          <select
            id="lead-type"
            className="field"
            value={leadType}
            onChange={(e) => {
              const next = e.target.value as LeadType;
              setLeadType(next);
              if (next === 'corporate') setSource('corporate');
            }}
          >
            <option value="student">Individual student</option>
            <option value="corporate">Corporate / team</option>
          </select>
        </Field>
        <Field id="lead-source" label="Source">
          <select
            id="lead-source"
            className="field"
            value={source}
            onChange={(e) => setSource(e.target.value as LeadSource)}
          >
            {SOURCE_OPTIONS.filter((o) => o.value !== '').map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
      </div>

      {leadType === 'corporate' && (
        <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
          <Field id="lead-company" label="Company name">
            <input
              id="lead-company"
              className="field"
              maxLength={120}
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              required
            />
          </Field>
          <Field id="lead-headcount" label="Headcount">
            <input
              id="lead-headcount"
              type="number"
              min={1}
              max={100000}
              className="field data"
              value={headcount}
              onChange={(e) => setHeadcount(e.target.value.replace(/\D/g, ''))}
            />
          </Field>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="lead-name" label="Contact name">
          <input
            id="lead-name"
            className="field"
            autoFocus
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </Field>
        <Field id="lead-phone" label="Mobile number">
          <input
            id="lead-phone"
            type="tel"
            className="field"
            placeholder="98000 00000"
            maxLength={20}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            required
          />
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="lead-email" label="Email (optional)">
          <input
            id="lead-email"
            type="email"
            className="field"
            maxLength={200}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field id="lead-course" label="Course">
          <select
            id="lead-course"
            className="field"
            value={courseId ?? ''}
            onChange={(e) => setCourseId(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">Undecided / custom</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Field id="lead-mode" label="Mode">
          <select
            id="lead-mode"
            className="field"
            value={mode}
            onChange={(e) => setMode(e.target.value as '' | 'online' | 'offline')}
          >
            <option value="">Either</option>
            <option value="offline">Classroom</option>
            <option value="online">Online</option>
          </select>
        </Field>
        <Field id="lead-assign" label="Assigned counsellor">
          {isOwner && staff.data ? (
            <select
              id="lead-assign"
              className="field"
              value={assignedTo}
              onChange={(e) => setAssignedTo(e.target.value)}
            >
              <option value="">Unassigned</option>
              {me && !staff.data.some((s) => s.actor === me) && <option value={me}>{me} (you)</option>}
              {staff.data
                .filter((s) => s.enabled)
                .map((s) => (
                  <option key={s.id} value={s.actor}>
                    {s.display_name} ({s.actor})
                  </option>
                ))}
            </select>
          ) : (
            <input
              id="lead-assign"
              className="field data"
              placeholder={me || 'counsellor@staff'}
              value={assignedTo}
              onChange={(e) => setAssignedTo(e.target.value)}
            />
          )}
        </Field>
        <Field id="lead-followup" label="Follow up on">
          <input
            id="lead-followup"
            type="date"
            className="field"
            value={followUp}
            onChange={(e) => setFollowUp(e.target.value)}
          />
        </Field>
      </div>

      <Field id="lead-note" label="Counsellor note">
        <textarea
          id="lead-note"
          className="field min-h-20"
          maxLength={1000}
          placeholder="Walked in asking about evening RHCSA batch; works shifts."
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>

      {create.isError && <Alert>{explain(create.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={create.isPending}>
          {create.isPending && <Loader2 className="animate-spin" />}
          Save lead
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function LeadUpdateModal({ e, isOwner, onDone }: { e: Enquiry; isOwner: boolean; onDone: () => void }) {
  const me = useAuthStore((s) => s.username) ?? '';
  const [status, setStatus] = useState<EnquiryStatus>(e.status === 'new' ? 'contacted' : e.status);
  const [note, setNote] = useState(e.note);
  const [followUp, setFollowUp] = useState(e.follow_up ?? '');
  const [assignedTo, setAssignedTo] = useState(e.assigned_to ?? '');
  const [lostReason, setLostReason] = useState(e.lost_reason ?? '');

  const timeline = useQuery({
    queryKey: ['lead-events', e.id],
    queryFn: () => proxmoxApi.leadEvents(e.id),
  });
  const staff = useQuery({
    queryKey: ['staff-users'],
    queryFn: () => proxmoxApi.staffUsers(),
    enabled: isOwner,
    staleTime: 60_000,
  });

  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.changeEnquiry(e.id, {
        status,
        note,
        followUp: OPEN.includes(status) && followUp ? followUp : null,
        assignedTo: assignedTo.trim() || null,
        ...(status === 'lost' ? { lostReason } : {}),
      }),
    onSuccess: () => {
      pushToast({ title: 'Lead updated' });
      onDone();
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['lead-events', e.id] });
    },
  });

  return (
    <div className="space-y-5">
      <form
        className="space-y-4"
        onSubmit={(ev) => {
          ev.preventDefault();
          save.mutate();
        }}
      >
        <fieldset>
          <legend className="field-label">Where it stands</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {ENQUIRY_ORDER.map((s) => (
              <label
                key={s}
                className={cn(
                  'flex cursor-pointer items-center gap-2 rounded-control border px-3 py-2 text-sm',
                  status === s ? 'border-accent bg-accent-soft/40' : 'border-line',
                )}
              >
                <input type="radio" name="status" checked={status === s} onChange={() => setStatus(s)} />
                {ENQUIRY_LABEL[s]}
              </label>
            ))}
          </div>
        </fieldset>

        {status === 'lost' && (
          <div className="space-y-2">
            <label htmlFor="enq-lost-reason" className="field-label">
              Why aren’t they joining? (required)
            </label>
            <div className="flex flex-wrap gap-1.5">
              {LOST_CHIPS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => setLostReason(chip)}
                  className={cn(
                    'rounded-control border px-2.5 py-1 text-xs font-medium transition-colors',
                    lostReason === chip
                      ? 'border-accent bg-accent-soft text-ink'
                      : 'border-line bg-surface-2 text-ink-2 hover:text-ink',
                  )}
                >
                  {chip}
                </button>
              ))}
            </div>
            <input
              id="enq-lost-reason"
              className="field"
              maxLength={300}
              placeholder="Pick a reason above or type details"
              value={lostReason}
              onChange={(ev) => setLostReason(ev.target.value)}
              required
            />
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor="enq-assign" className="field-label">
                Assigned counsellor
              </label>
              {!isOwner && me && assignedTo !== me && (
                <button
                  type="button"
                  onClick={() => setAssignedTo(me)}
                  className="text-xs text-accent-ink hover:underline"
                >
                  Assign to me
                </button>
              )}
            </div>
            {isOwner && staff.data ? (
              <select
                id="enq-assign"
                className="field"
                value={assignedTo}
                onChange={(ev) => setAssignedTo(ev.target.value)}
              >
                <option value="">Unassigned</option>
                {assignedTo && !staff.data.some((s) => s.actor === assignedTo) && (
                  <option value={assignedTo}>{assignedTo}</option>
                )}
                {me && !staff.data.some((s) => s.actor === me) && me !== assignedTo && (
                  <option value={me}>{me} (you)</option>
                )}
                {staff.data
                  .filter((s) => s.enabled)
                  .map((s) => (
                    <option key={s.id} value={s.actor}>
                      {s.display_name} ({s.actor})
                    </option>
                  ))}
              </select>
            ) : (
              <input
                id="enq-assign"
                className="field data"
                placeholder="counsellor@staff"
                value={assignedTo}
                onChange={(ev) => setAssignedTo(ev.target.value)}
              />
            )}
          </div>

          {OPEN.includes(status) && (
            <div>
              <label htmlFor="enq-follow" className="field-label">
                Follow up on
              </label>
              <input
                id="enq-follow"
                type="date"
                className="field"
                value={followUp}
                onChange={(ev) => setFollowUp(ev.target.value)}
              />
            </div>
          )}
        </div>

        <div>
          <label htmlFor="enq-note" className="field-label">
            Note
          </label>
          <textarea
            id="enq-note"
            className="field min-h-20"
            maxLength={1000}
            placeholder="Called, wants the Saturday batch; sending fee details."
            value={note}
            onChange={(ev) => setNote(ev.target.value)}
          />
        </div>

        {save.isError && <Alert>{explain(save.error)}</Alert>}
        <div className="flex gap-2">
          <Button
            type="submit"
            variant="primary"
            disabled={save.isPending || (status === 'lost' && !lostReason.trim())}
          >
            {save.isPending && <Loader2 className="animate-spin" />}
            Save update
          </Button>
          <Button type="button" variant="ghost" onClick={onDone}>
            Close
          </Button>
        </div>
      </form>

      {timeline.data?.deskChatId && timeline.data.deskMessages.length > 0 && (
        <section className="space-y-2 border-t border-line pt-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">WhatsApp Desk conversation</h3>
            <Link to="/admin/desk" className="text-xs text-accent-ink underline underline-offset-2">
              Open in Desk
            </Link>
          </div>
          <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-md border border-line bg-surface-2 p-3 text-xs">
            {timeline.data.deskMessages.slice(-8).map((m) => (
              <div key={m.id} className={cn('flex flex-col', m.from_me ? 'items-end' : 'items-start')}>
                <p
                  className={cn(
                    'max-w-[85%] whitespace-pre-line rounded-md border px-2.5 py-1.5',
                    m.from_me ? 'border-accent/40 bg-accent-soft text-ink' : 'border-line bg-surface text-ink',
                  )}
                >
                  {m.body}
                </p>
                <span className="mt-0.5 text-[11px] text-ink-2">
                  {m.from_me ? m.sent_by || 'Desk' : e.name} · {formatDay(m.at)}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="space-y-2 border-t border-line pt-4">
        <h3 className="text-sm font-semibold">Activity timeline</h3>
        {timeline.isError ? (
          <Alert>{explain(timeline.error)}</Alert>
        ) : !timeline.data ? (
          <p className="text-xs text-ink-2">Loading timeline…</p>
        ) : timeline.data.events.length === 0 ? (
          <p className="text-xs text-ink-2">No timeline events recorded yet.</p>
        ) : (
          <ol className="max-h-48 space-y-2 overflow-y-auto text-xs">
            {timeline.data.events.map((ev) => (
              <li key={ev.id} className="rounded-md border border-line bg-surface-2 px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-ink-2">
                  <span className="data font-medium text-ink">{ev.kind}</span>
                  <span>
                    {ev.actor} · {formatDay(ev.created_at)}
                  </span>
                </div>
                {ev.detail && <p className="mt-1 whitespace-pre-line text-ink">{ev.detail}</p>}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function AdmitLeadModal({
  lead,
  courses,
  canCustomTerms,
  onDone,
}: {
  lead: Enquiry;
  courses: CourseOption[];
  canCustomTerms: boolean;
  onDone: () => void;
}) {
  const batches = useQuery({ queryKey: ['admin-batches'], queryFn: () => proxmoxApi.adminBatches() });
  const cohorts = useQuery({ queryKey: ['cohorts'], queryFn: () => proxmoxApi.cohorts() });

  const parts = lead.name.trim().split(/\s+/).filter(Boolean);
  const [firstname, setFirstname] = useState(parts[0] ?? '');
  const [lastname, setLastname] = useState(parts.slice(1).join(' '));
  const [username, setUsername] = useState(() => suggestStudentUsername(lead.name, lead.phone));
  const [email, setEmail] = useState(lead.email ?? '');

  const initialCourseId = useMemo(() => {
    if (lead.course_id && courses.some((c) => c.id === lead.course_id)) return lead.course_id;
    return null;
  }, [lead.course_id, courses]);

  const [courseId, setCourseId] = useState<number | null>(initialCourseId);
  const selectedCourse = courses.find((c) => c.id === courseId) ?? null;

  const [customFee, setCustomFee] = useState(
    selectedCourse?.fee != null ? String(selectedCourse.fee) : '',
  );
  const [customInstalments, setCustomInstalments] = useState(
    selectedCourse?.instalments != null ? String(selectedCourse.instalments) : '1',
  );
  const [feeNote, setFeeNote] = useState('');
  const [couponCode, setCouponCode] = useState('');
  const [discountReason, setDiscountReason] = useState('');

  const coupons = useQuery({
    queryKey: ['fee-coupons'],
    queryFn: () => proxmoxApi.feeCoupons(),
    enabled: canCustomTerms && courseId !== null,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (!selectedCourse) {
      setCustomFee('');
      setCustomInstalments('1');
      return;
    }
    setCustomFee(selectedCourse.fee != null ? String(selectedCourse.fee) : '');
    setCustomInstalments(selectedCourse.instalments != null ? String(selectedCourse.instalments) : '1');
  }, [selectedCourse]);

  const existingBatchIds = useMemo(() => {
    const ids = new Set<string>();
    for (const b of batches.data ?? []) ids.add(b.id);
    for (const c of cohorts.data ?? []) ids.add(c.id);
    return [...ids].sort();
  }, [batches.data, cohorts.data]);

  const [batchMode, setBatchMode] = useState<'existing' | 'new'>('existing');
  const [pickedBatch, setPickedBatch] = useState('');
  const [newBatch, setNewBatch] = useState('');

  useEffect(() => {
    if (existingBatchIds.length === 0) {
      setBatchMode('new');
      return;
    }
    if (!pickedBatch) {
      const matchForCourse =
        courseId !== null ? batches.data?.find((b) => b.course_id === courseId)?.id : undefined;
      setPickedBatch(matchForCourse ?? existingBatchIds[0]);
    }
  }, [existingBatchIds, pickedBatch, courseId, batches.data]);

  const effectiveCohort = batchMode === 'new' ? newBatch.trim().toLowerCase() : pickedBatch;
  const qc = useQueryClient();

  const admit = useMutation({
    mutationFn: () => {
      const payload: Parameters<typeof proxmoxApi.admitLead>[1] = {
        username: username.trim().toLowerCase(),
        firstname: firstname.trim(),
        lastname: lastname.trim(),
        email: email.trim(),
        cohort: effectiveCohort,
        courseId,
      };
      if (courseId !== null) {
        if (couponCode.trim()) payload.couponCode = couponCode.trim().toUpperCase();
        if (discountReason.trim() && (canCustomTerms || couponCode.trim())) {
          payload.discountReason = discountReason.trim();
        }
      }
      if (courseId !== null && canCustomTerms) {
        if (customFee !== '') payload.fee = Number(customFee);
        if (customInstalments !== '') payload.instalments = Number(customInstalments);
        if (feeNote.trim()) payload.note = feeNote.trim();
      }
      return proxmoxApi.admitLead(lead.id, payload);
    },
    onSuccess: (res) => {
      pushToast({
        title: `Admitted ${res.userid}`,
        detail: res.enrolmentId
          ? `Added to batch ${res.student.cohort} and enrolled (#${res.enrolmentId}).`
          : `Added to batch ${res.student.cohort}.`,
        tone: 'ok',
      });
      onDone();
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['enquiries'] });
      qc.invalidateQueries({ queryKey: ['lead-events', lead.id] });
      qc.invalidateQueries({ queryKey: ['students'] });
      qc.invalidateQueries({ queryKey: ['cohorts'] });
      qc.invalidateQueries({ queryKey: ['admin-batches'] });
      qc.invalidateQueries({ queryKey: ['fees'] });
    },
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    admit.mutate();
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="text-sm text-ink-2">
        Creates a student record in <span className="data">people</span> (with WhatsApp number{' '}
        <span className="data">{showPhone(lead.phone)}</span>), marks this lead <strong className="font-medium text-ink">Joined</strong>, and optionally enrols them in Fees.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="admit-first" label="First name">
          <input
            id="admit-first"
            className="field"
            value={firstname}
            onChange={(e) => setFirstname(e.target.value)}
            required
          />
        </Field>
        <Field id="admit-last" label="Last name">
          <input
            id="admit-last"
            className="field"
            value={lastname}
            onChange={(e) => setLastname(e.target.value)}
          />
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="admit-username" label="Student username (@pve)">
          <input
            id="admit-username"
            className="field data"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={32}
            value={username}
            onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, ''))}
            required
          />
        </Field>
        <Field id="admit-email" label="Email (optional)">
          <input
            id="admit-email"
            type="email"
            className="field"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
      </div>

      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <label htmlFor="admit-batch" className="field-label">
            Batch (cohort)
          </label>
          {existingBatchIds.length > 0 && (
            <button
              type="button"
              onClick={() => setBatchMode((m) => (m === 'existing' ? 'new' : 'existing'))}
              className="text-xs text-accent-ink hover:underline"
            >
              {batchMode === 'existing' ? '+ Create new batch' : 'Pick existing batch'}
            </button>
          )}
        </div>
        {batchMode === 'existing' && existingBatchIds.length > 0 ? (
          <select
            id="admit-batch"
            className="field data"
            value={pickedBatch}
            onChange={(e) => setPickedBatch(e.target.value)}
            required
          >
            {existingBatchIds.map((id) => {
              const meta = batches.data?.find((b) => b.id === id);
              return (
                <option key={id} value={id}>
                  {id}
                  {meta?.course_name ? ` — ${meta.course_name}` : ''}
                  {meta && meta.capacity > 0 ? ` (${meta.seatsLeft} seats left)` : ''}
                </option>
              );
            })}
          </select>
        ) : (
          <input
            id="admit-batch"
            className="field data"
            placeholder="rhcsa-2027-jan"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={40}
            value={newBatch}
            onChange={(e) => setNewBatch(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))}
            required
          />
        )}
      </div>

      <Field id="admit-course" label="Course enrolment (optional)">
        <select
          id="admit-course"
          className="field"
          value={courseId ?? ''}
          onChange={(e) => setCourseId(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">Student record only (enrol in Fees later)</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.fee != null ? ` (${rupees(c.fee)})` : ''}
            </option>
          ))}
        </select>
      </Field>

      {courseId !== null && (
        <div className="grid gap-3 rounded-md border border-line bg-surface-2 p-3.5 sm:grid-cols-2">
          <Field id="admit-coupon" label="Coupon code (optional)">
            <input
              id="admit-coupon"
              list="admit-coupons-list"
              className="field data bg-surface uppercase"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={32}
              placeholder="EARLYBIRD10"
              value={couponCode}
              onChange={(e) => setCouponCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))}
            />
            {coupons.data && coupons.data.length > 0 && (
              <datalist id="admit-coupons-list">
                {coupons.data
                  .filter((c) => c.active)
                  .map((c) => (
                    <option
                      key={c.id}
                      value={c.code}
                      label={c.kind === 'percent' ? `${c.value}% off` : `${rupees(c.value)} off`}
                    />
                  ))}
              </datalist>
            )}
          </Field>
          <Field id="admit-discount-reason" label="Discount reason (optional)">
            <input
              id="admit-discount-reason"
              className="field bg-surface"
              maxLength={240}
              placeholder="Early bird, alumni referral, or merit scholarship"
              value={discountReason}
              onChange={(e) => setDiscountReason(e.target.value)}
              disabled={!canCustomTerms && !couponCode.trim()}
            />
          </Field>
        </div>
      )}

      {courseId !== null && canCustomTerms && (
        <div className="space-y-3 rounded-md border border-line bg-surface-2 p-3.5">
          <p className="text-xs font-medium text-ink">Fee terms (Owner / Accountant)</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="admit-fee" label="Agreed fee (₹)">
              <input
                id="admit-fee"
                className="field data"
                inputMode="numeric"
                pattern="[0-9]+"
                placeholder="Standard course fee"
                value={customFee}
                onChange={(e) => setCustomFee(typedAmount(e.target.value))}
              />
            </Field>
            <Field id="admit-inst" label="Monthly instalments (1–24)">
              <input
                id="admit-inst"
                type="number"
                min={1}
                max={24}
                className="field data"
                value={customInstalments}
                onChange={(e) => setCustomInstalments(e.target.value)}
              />
            </Field>
          </div>
          <Field id="admit-note" label="Fee note (optional)">
            <input
              id="admit-note"
              className="field"
              maxLength={500}
              placeholder="Scholarship, corporate sponsor, or instalment remarks"
              value={feeNote}
              onChange={(e) => setFeeNote(e.target.value)}
            />
          </Field>
        </div>
      )}

      {admit.isError && <Alert>{explain(admit.error)}</Alert>}
      <div className="flex gap-2">
        <Button
          type="submit"
          variant="primary"
          disabled={admit.isPending || !username.trim() || !COHORT_RE.test(effectiveCohort)}
        >
          {admit.isPending && <Loader2 className="animate-spin" />}
          Admit student
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/* ── 2. Free Demo Slots & Bookings ────────────────────────────────────── */

function DemoSlotsTab({ courses }: { courses: CourseOption[] }) {
  const demos = useQuery({ queryKey: ['admin-demos'], queryFn: () => proxmoxApi.adminDemos() });
  const [editing, setEditing] = useState<DemoSlotAdmin | 'new' | null>(null);
  const [deleting, setDeleting] = useState<DemoSlotAdmin | null>(null);
  const [slotFilter, setSlotFilter] = useState<number | 'all'>('all');
  const qc = useQueryClient();

  const invalidateDemos = () => {
    qc.invalidateQueries({ queryKey: ['admin-demos'] });
    qc.invalidateQueries({ queryKey: ['public-home'] });
    qc.invalidateQueries({ queryKey: ['public-course'] });
    qc.invalidateQueries({ queryKey: ['enquiries'] });
  };

  const del = useMutation({
    mutationFn: (id: number) => proxmoxApi.deleteDemoSlot(id),
    onSuccess: () => pushToast({ title: 'Demo slot deleted' }),
    onSettled: invalidateDemos,
  });

  const markBooking = useMutation({
    mutationFn: ({ id, status }: { id: number; status: DemoBookingStatus }) =>
      proxmoxApi.updateDemoBooking(id, status),
    onSuccess: () => pushToast({ title: 'Demo attendance updated' }),
    onSettled: invalidateDemos,
  });

  if (demos.isLoadingError) return <Alert>{explain(demos.error)}</Alert>;
  if (!demos.data) return <Loading>Loading demo slots…</Loading>;

  const { slots, bookings } = demos.data;
  const shownBookings =
    slotFilter === 'all' ? bookings : bookings.filter((b) => b.slot_id === slotFilter);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-64 max-w-prose flex-1 text-sm text-ink-2">
          Publish free live demo classes on <span className="data">/courses</span> and individual course pages. Visitors who book a seat are automatically logged as leads and reminded 1 hour before start.
        </p>
        <Button variant="primary" onClick={() => setEditing('new')}>
          <Plus aria-hidden /> Add demo slot
        </Button>
      </div>

      {(del.isError || markBooking.isError) && <Alert>{explain(del.error ?? markBooking.error)}</Alert>}

      {slots.length === 0 ? (
        <p className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>
          No demo slots scheduled yet. Add a free demo class so visitors can reserve a seat online.
        </p>
      ) : (
        <section className={cn(panel, 'overflow-x-auto')} aria-label="Demo slots">
          <table className="w-full text-left text-sm">
            <thead className={thead}>
              <tr>
                <th scope="col" className={th}>Session &amp; course</th>
                <th scope="col" className={th}>Schedule (IST)</th>
                <th scope="col" className={th}>Mode &amp; trainer</th>
                <th scope="col" className={th}>Seats</th>
                <th scope="col" className={th}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {slots.map((s) => (
                <tr key={s.id}>
                  <td className={td}>
                    <span className="font-medium text-ink">{s.title}</span>
                    <span className="block text-xs text-ink-2">
                      {[s.course_name || 'General demo', !s.active && 'Closed'].filter(Boolean).join(' · ')}
                    </span>
                  </td>
                  <td className={td}>
                    <span>{classDay(s.starts_at)}</span>
                    <span className="block text-xs text-ink-2">{classSpan(s.starts_at, s.duration_minutes)} IST</span>
                  </td>
                  <td className={td}>
                    <span>{MODE_LABEL[s.mode]}</span>
                    {s.trainer && <span className="block text-xs text-ink-2">{s.trainer}</span>}
                  </td>
                  <td className={cn(td, 'data text-xs')}>
                    {s.booked} / {s.seats} booked ({s.seats_left} left)
                  </td>
                  <td className={cn(td, 'whitespace-nowrap text-right')}>
                    <Button size="sm" variant="ghost" onClick={() => setEditing(s)}>
                      Edit
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Delete ${s.title}`}
                      onClick={() => setDeleting(s)}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="space-y-3" aria-labelledby="demo-bookings-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="demo-bookings-heading" className="text-base font-semibold">
            Bookings ({shownBookings.length})
          </h2>
          {slots.length > 0 && (
            <select
              aria-label="Filter bookings by demo slot"
              className="field max-w-xs text-xs"
              value={slotFilter}
              onChange={(e) => setSlotFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
            >
              <option value="all">All demo slots</option>
              {slots.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title} ({classDay(s.starts_at)})
                </option>
              ))}
            </select>
          )}
        </div>

        {shownBookings.length === 0 ? (
          <p className={cn(panel, 'px-5 py-8 text-center text-sm text-ink-2')}>No demo bookings yet.</p>
        ) : (
          <div className={cn(panel, 'overflow-x-auto')}>
            <table className="w-full text-left text-sm">
              <thead className={thead}>
                <tr>
                  <th scope="col" className={th}>Visitor</th>
                  <th scope="col" className={th}>Demo session</th>
                  <th scope="col" className={th}>Attendance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shownBookings.map((b: DemoBookingAdmin) => (
                  <tr key={b.id}>
                    <td className={td}>
                      <span className="font-medium text-ink">{b.name}</span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-3 text-xs text-ink-2">
                        <a href={`tel:+${b.phone}`} className="data hover:text-accent-ink">
                          {showPhone(b.phone)}
                        </a>
                        <a
                          href={waLink(b.phone, `Hi ${b.name.split(' ')[0]}, regarding your demo session "${b.slot_title}".`)}
                          target="_blank"
                          rel="noreferrer"
                          className="hover:text-accent-ink"
                        >
                          WhatsApp
                        </a>
                        {b.email && <span>{b.email}</span>}
                      </span>
                    </td>
                    <td className={td}>
                      <span>{b.slot_title}</span>
                      <span className="block text-xs text-ink-2">{classDay(b.starts_at)}</span>
                    </td>
                    <td className={td}>
                      <select
                        aria-label={`Booking status for ${b.name}`}
                        className="field max-w-36 text-xs"
                        value={b.status}
                        disabled={markBooking.isPending}
                        onChange={(e) =>
                          markBooking.mutate({ id: b.id, status: e.target.value as DemoBookingStatus })
                        }
                      >
                        {(['booked', 'attended', 'no_show', 'cancelled'] as const).map((st) => (
                          <option key={st} value={st}>
                            {DEMO_BOOKING_LABEL[st]}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Modal
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing === 'new' ? 'Add demo slot' : 'Edit demo slot'}
      >
        {editing && (
          <DemoSlotForm
            slot={editing === 'new' ? null : editing}
            courses={courses}
            onDone={() => setEditing(null)}
          />
        )}
      </Modal>

      <ConfirmDialog
        tone="day"
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete demo "${deleting?.title ?? ''}"?`}
        body="This removes the demo slot and its booking rows. Any leads already created in the CRM remain untouched."
        confirmLabel="Delete demo slot"
        onConfirm={() => {
          if (deleting) del.mutate(deleting.id);
          setDeleting(null);
        }}
      />
    </div>
  );
}

function DemoSlotForm({
  slot,
  courses,
  onDone,
}: {
  slot: DemoSlotAdmin | null;
  courses: CourseOption[];
  onDone: () => void;
}) {
  const defaultStart = () => {
    const d = new Date(Date.now() + 24 * 3600_000);
    d.setUTCMinutes(0, 0, 0);
    return toLocalInput(d.toISOString());
  };

  const [title, setTitle] = useState(slot?.title ?? '');
  const [courseId, setCourseId] = useState<number | null>(slot?.course_id ?? null);
  const [startsLocal, setStartsLocal] = useState(() => (slot ? toLocalInput(slot.starts_at) : defaultStart()));
  const [durationMinutes, setDurationMinutes] = useState(String(slot?.duration_minutes ?? 60));
  const [mode, setMode] = useState<CourseMode>(slot?.mode ?? 'both');
  const [meetingLink, setMeetingLink] = useState(slot?.meeting_link ?? '');
  const [trainer, setTrainer] = useState(slot?.trainer ?? '');
  const [seats, setSeats] = useState(String(slot?.seats ?? 25));
  const [active, setActive] = useState(slot ? slot.active : true);

  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => {
      const payload = {
        title,
        courseId,
        startsAt: fromLocalInput(startsLocal),
        durationMinutes: Number(durationMinutes) || 60,
        mode,
        meetingLink,
        trainer,
        seats: Number(seats) || 25,
        active,
      };
      return slot ? proxmoxApi.updateDemoSlot(slot.id, payload) : proxmoxApi.createDemoSlot(payload);
    },
    onSuccess: () => {
      pushToast({ title: slot ? 'Demo slot updated' : 'Demo slot created', tone: 'ok' });
      onDone();
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['admin-demos'] });
      qc.invalidateQueries({ queryKey: ['public-home'] });
      qc.invalidateQueries({ queryKey: ['public-course'] });
    },
  });

  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate();
      }}
    >
      <Field id="demo-slot-title" label="Session title">
        <input
          id="demo-slot-title"
          className="field"
          autoFocus
          maxLength={160}
          placeholder="Free RHCSA Live Lab Demo"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="demo-slot-course" label="Linked course (optional)">
          <select
            id="demo-slot-course"
            className="field"
            value={courseId ?? ''}
            onChange={(e) => setCourseId(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">General / all courses</option>
            {slot?.course_id && !courses.some((c) => c.id === slot.course_id) && (
              <option value={slot.course_id}>{slot.course_name || `Course #${slot.course_id}`}</option>
            )}
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        <Field id="demo-slot-mode" label="Mode">
          <select
            id="demo-slot-mode"
            className="field"
            value={mode}
            onChange={(e) => setMode(e.target.value as CourseMode)}
          >
            <option value="both">Online and classroom</option>
            <option value="online">Online</option>
            <option value="offline">Classroom</option>
          </select>
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <Field id="demo-slot-starts" label="Starts at (IST)">
            <input
              id="demo-slot-starts"
              type="datetime-local"
              className="field"
              value={startsLocal}
              onChange={(e) => setStartsLocal(e.target.value)}
              required
            />
          </Field>
        </div>
        <Field id="demo-slot-duration" label="Duration (min)">
          <input
            id="demo-slot-duration"
            type="number"
            min={15}
            max={360}
            className="field data"
            value={durationMinutes}
            onChange={(e) => setDurationMinutes(e.target.value)}
            required
          />
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
        <Field id="demo-slot-trainer" label="Trainer (optional)">
          <input
            id="demo-slot-trainer"
            className="field"
            maxLength={120}
            placeholder="Kishor Ahire"
            value={trainer}
            onChange={(e) => setTrainer(e.target.value)}
          />
        </Field>
        <Field id="demo-slot-seats" label="Seat cap">
          <input
            id="demo-slot-seats"
            type="number"
            min={1}
            max={500}
            className="field data"
            value={seats}
            onChange={(e) => setSeats(e.target.value)}
            required
          />
        </Field>
      </div>

      <Field id="demo-slot-link" label="Meeting link (https://, sent on WhatsApp)">
        <input
          id="demo-slot-link"
          type="url"
          className="field"
          maxLength={300}
          placeholder="https://meet.google.com/..."
          value={meetingLink}
          onChange={(e) => setMeetingLink(e.target.value)}
        />
      </Field>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
        Open for visitor bookings on the public site
      </label>

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending || !title.trim()}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save demo slot
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/* ── 3. Batches Schedule & Seat Caps ──────────────────────────────────── */

function BatchesTab({ courses }: { courses: CourseOption[] }) {
  const batches = useQuery({ queryKey: ['admin-batches'], queryFn: () => proxmoxApi.adminBatches() });
  const [editing, setEditing] = useState<BatchAdminItem | 'new' | null>(null);

  if (batches.isLoadingError) return <Alert>{explain(batches.error)}</Alert>;
  if (!batches.data) return <Loading>Loading batches…</Loading>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-64 max-w-prose flex-1 text-sm text-ink-2">
          Set start dates, timings, trainer names, and seat limits on batches so upcoming cohorts and live remaining seats show accurately on <span className="data">/courses</span>.
        </p>
        <Button variant="primary" onClick={() => setEditing('new')}>
          <Plus aria-hidden /> Configure batch
        </Button>
      </div>

      {batches.data.length === 0 ? (
        <p className={cn(panel, 'px-5 py-10 text-center text-ink-2')}>
          No batches configured yet. Configure your first batch schedule and seat capacity to list it on the public site.
        </p>
      ) : (
        <section className={cn(panel, 'overflow-x-auto')} aria-label="Batches">
          <table className="w-full text-left text-sm">
            <thead className={thead}>
              <tr>
                <th scope="col" className={th}>Batch &amp; course</th>
                <th scope="col" className={th}>Dates &amp; timing</th>
                <th scope="col" className={th}>Mode &amp; trainer</th>
                <th scope="col" className={th}>Seats</th>
                <th scope="col" className={th}>Public site</th>
                <th scope="col" className={th}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {batches.data.map((b) => (
                <tr key={b.id}>
                  <td className={td}>
                    <span className="data font-medium text-ink">{b.id}</span>
                    <span className="block text-xs text-ink-2">{b.course_name || 'No course linked'}</span>
                  </td>
                  <td className={td}>
                    <span>
                      {b.starts_on ? plainDay(b.starts_on) : 'No start date'}
                      {b.ends_on ? ` → ${plainDay(b.ends_on)}` : ''}
                    </span>
                    {b.timing && <span className="block text-xs text-ink-2">{b.timing}</span>}
                  </td>
                  <td className={td}>
                    <span>{MODE_LABEL[b.mode]}</span>
                    {b.trainer && <span className="block text-xs text-ink-2">{b.trainer}</span>}
                  </td>
                  <td className={cn(td, 'data text-xs')}>
                    {b.capacity > 0
                      ? `${b.enrolledCount} / ${b.capacity} (${b.seatsLeft} left)`
                      : `${b.enrolledCount} enrolled (open)`}
                  </td>
                  <td className={td}>
                    <span
                      className={cn(
                        'inline-flex rounded-control border px-2 py-0.5 text-xs font-medium',
                        b.listed ? 'border-ok/40 text-ok' : 'border-line text-ink-2',
                      )}
                    >
                      {b.listed ? 'Listed' : 'Hidden'}
                    </span>
                  </td>
                  <td className={cn(td, 'whitespace-nowrap text-right')}>
                    <Button size="sm" onClick={() => setEditing(b)}>
                      Edit
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <Modal
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing === 'new' ? 'Configure batch' : `Batch ${editing?.id ?? ''}`}
      >
        {editing && (
          <BatchMetaForm
            batch={editing === 'new' ? null : editing}
            courses={courses}
            onDone={() => setEditing(null)}
          />
        )}
      </Modal>
    </div>
  );
}

function BatchMetaForm({
  batch,
  courses,
  onDone,
}: {
  batch: BatchAdminItem | null;
  courses: CourseOption[];
  onDone: () => void;
}) {
  const [batchId, setBatchId] = useState(batch?.id ?? '');
  const [courseId, setCourseId] = useState<number | null>(batch?.course_id ?? null);
  const [startsOn, setStartsOn] = useState(batch?.starts_on ?? '');
  const [endsOn, setEndsOn] = useState(batch?.ends_on ?? '');
  const [timing, setTiming] = useState(batch?.timing ?? '');
  const [mode, setMode] = useState<CourseMode>(batch?.mode ?? 'both');
  const [capacity, setCapacity] = useState(String(batch?.capacity ?? 0));
  const [trainer, setTrainer] = useState(batch?.trainer ?? '');
  const [listed, setListed] = useState(batch?.listed ?? false);

  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.saveAdminBatch(batchId.trim().toLowerCase(), {
        courseId,
        startsOn: startsOn || null,
        endsOn: endsOn || null,
        timing,
        mode,
        capacity: Number(capacity) || 0,
        trainer,
        listed,
      }),
    onSuccess: () => {
      pushToast({ title: `Batch ${batchId} saved`, tone: 'ok' });
      onDone();
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['admin-batches'] });
      qc.invalidateQueries({ queryKey: ['cohorts'] });
      qc.invalidateQueries({ queryKey: ['public-home'] });
      qc.invalidateQueries({ queryKey: ['public-course'] });
    },
  });

  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate();
      }}
    >
      {!batch && (
        <Field id="batch-slug" label="Batch slug (cohort ID)">
          <input
            id="batch-slug"
            className="field data"
            autoFocus
            autoCapitalize="none"
            spellCheck={false}
            maxLength={40}
            placeholder="rhcsa-2027-feb"
            value={batchId}
            onChange={(e) => setBatchId(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))}
            required
          />
        </Field>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="batch-course" label="Linked course">
          <select
            id="batch-course"
            className="field"
            value={courseId ?? ''}
            onChange={(e) => setCourseId(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">Unassigned</option>
            {batch?.course_id && !courses.some((c) => c.id === batch.course_id) && (
              <option value={batch.course_id}>{batch.course_name || `Course #${batch.course_id}`}</option>
            )}
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        <Field id="batch-mode" label="Delivery mode">
          <select
            id="batch-mode"
            className="field"
            value={mode}
            onChange={(e) => setMode(e.target.value as CourseMode)}
          >
            <option value="both">Online and classroom</option>
            <option value="online">Online</option>
            <option value="offline">Classroom</option>
          </select>
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="batch-starts" label="Starts on">
          <input
            id="batch-starts"
            type="date"
            className="field"
            value={startsOn}
            onChange={(e) => setStartsOn(e.target.value)}
          />
        </Field>
        <Field id="batch-ends" label="Ends on">
          <input
            id="batch-ends"
            type="date"
            className="field"
            value={endsOn}
            onChange={(e) => setEndsOn(e.target.value)}
          />
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
        <Field id="batch-timing" label="Class timing">
          <input
            id="batch-timing"
            className="field"
            maxLength={120}
            placeholder="Mon–Fri 7:00 – 9:00 PM IST"
            value={timing}
            onChange={(e) => setTiming(e.target.value)}
          />
        </Field>
        <Field id="batch-cap" label="Seat cap (0 = none)">
          <input
            id="batch-cap"
            type="number"
            min={0}
            max={500}
            className="field data"
            value={capacity}
            onChange={(e) => setCapacity(e.target.value)}
            required
          />
        </Field>
      </div>

      <Field id="batch-trainer" label="Trainer (optional)">
        <input
          id="batch-trainer"
          className="field"
          maxLength={120}
          placeholder="Kishor Ahire"
          value={trainer}
          onChange={(e) => setTrainer(e.target.value)}
        />
      </Field>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={listed} onChange={(e) => setListed(e.target.checked)} />
        Show on public site (upcoming batches &amp; remaining seats)
      </label>

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending || !COHORT_RE.test(batchId.trim())}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save batch
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/* ── 4. Public Site Content (Trainers & Student Testimonials) ─────────── */

function PublicSiteTab({ courses }: { courses: CourseOption[] }) {
  const site = useQuery({ queryKey: ['admin-public-site'], queryFn: () => proxmoxApi.adminPublicSite() });
  const [editingTrainer, setEditingTrainer] = useState<PublicTrainer | 'new' | null>(null);
  const [deletingTrainer, setDeletingTrainer] = useState<PublicTrainer | null>(null);
  const [editingTestimonial, setEditingTestimonial] = useState<PublicTestimonial | 'new' | null>(null);
  const [deletingTestimonial, setDeletingTestimonial] = useState<PublicTestimonial | null>(null);
  const qc = useQueryClient();

  const invalidateSite = () => {
    qc.invalidateQueries({ queryKey: ['admin-public-site'] });
    qc.invalidateQueries({ queryKey: ['public-home'] });
    qc.invalidateQueries({ queryKey: ['public-course'] });
  };

  const delTrainer = useMutation({
    mutationFn: (id: number) => proxmoxApi.deleteTrainer(id),
    onSuccess: () => pushToast({ title: 'Trainer profile removed' }),
    onSettled: invalidateSite,
  });

  const delTestimonial = useMutation({
    mutationFn: (id: number) => proxmoxApi.deleteTestimonial(id),
    onSuccess: () => pushToast({ title: 'Testimonial removed' }),
    onSettled: invalidateSite,
  });

  if (site.isLoadingError) return <Alert>{explain(site.error)}</Alert>;
  if (!site.data) return <Loading>Loading public site content…</Loading>;

  const { trainers, testimonials, stats, institute } = site.data;

  return (
    <div className="space-y-8">
      {stats && (
        <section className={cn(panel, 'p-4 sm:p-5')} aria-label="Live public stats">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold">Live trust counters</h2>
            <span className="text-xs text-ink-2">
              {institute.showLiveStats !== false ? 'Shown on /courses' : 'Hidden on /courses'}{' '}
              (toggle under <Link to="/admin/settings" className="text-accent-ink underline">Settings → Institute</Link>)
            </span>
          </div>
          <dl className="mt-3 grid gap-3 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-ink-2">Verified certificates</dt>
              <dd className="data text-lg font-semibold">{stats.verifiedCertificates}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-2">Red Hat pass rate</dt>
              <dd className="data text-lg font-semibold">
                {stats.redhatPassRatePct !== null ? `${stats.redhatPassRatePct}%` : 'No results recorded yet'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-ink-2">Placements &amp; offers</dt>
              <dd className="data text-lg font-semibold">{stats.placementsCount}</dd>
            </div>
          </dl>
        </section>
      )}

      {(delTrainer.isError || delTestimonial.isError) && (
        <Alert>{explain(delTrainer.error ?? delTestimonial.error)}</Alert>
      )}

      <section className="space-y-3" aria-labelledby="admin-trainers-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 id="admin-trainers-heading" className="text-base font-semibold">
              Trainers ({trainers.length})
            </h2>
            <p className="text-xs text-ink-2">Certified instructors shown on the public courses page.</p>
          </div>
          <Button size="sm" variant="primary" onClick={() => setEditingTrainer('new')}>
            <Plus aria-hidden /> Add trainer
          </Button>
        </div>

        {trainers.length === 0 ? (
          <p className={cn(panel, 'px-5 py-8 text-center text-sm text-ink-2')}>No trainer profiles added yet.</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {trainers.map((t) => (
              <article key={t.id} className={cn(panel, 'flex flex-col justify-between gap-3 p-4')}>
                <div className="space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-medium text-ink">{t.name}</h3>
                      {t.title && <p className="text-xs text-ink-2">{t.title}</p>}
                    </div>
                    <span className="rounded-control border border-line px-2 py-0.5 text-xs text-ink-2">
                      {t.listed ? 'Listed' : 'Hidden'}
                    </span>
                  </div>
                  {t.certifications && <p className="text-xs font-medium text-accent-ink">{t.certifications}</p>}
                  {t.experience_years > 0 && (
                    <p className="data text-xs text-ink-2">{t.experience_years}+ years experience</p>
                  )}
                  {t.bio && <p className="text-xs text-ink-2">{t.bio}</p>}
                </div>
                <div className="flex gap-1.5">
                  <Button size="sm" variant="secondary" onClick={() => setEditingTrainer(t)}>
                    Edit
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Delete trainer ${t.name}`}
                    onClick={() => setDeletingTrainer(t)}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3" aria-labelledby="admin-testimonials-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 id="admin-testimonials-heading" className="text-base font-semibold">
              Student testimonials ({testimonials.length})
            </h2>
            <p className="text-xs text-ink-2">
              Link an issued certificate code (<span className="data">XXXX-XXXX-XXXX</span>) so visitors can verify it in one click.
            </p>
          </div>
          <Button size="sm" variant="primary" onClick={() => setEditingTestimonial('new')}>
            <Plus aria-hidden /> Add testimonial
          </Button>
        </div>

        {testimonials.length === 0 ? (
          <p className={cn(panel, 'px-5 py-8 text-center text-sm text-ink-2')}>No student testimonials added yet.</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {testimonials.map((t) => (
              <article key={t.id} className={cn(panel, 'flex flex-col justify-between gap-3 p-4')}>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-0.5 text-warn-ink">
                      {Array.from({ length: t.rating }, (_, i) => (
                        <Star key={i} className="h-3.5 w-3.5 fill-current" aria-hidden />
                      ))}
                    </span>
                    <span className="rounded-control border border-line px-2 py-0.5 text-xs text-ink-2">
                      {t.listed ? 'Listed' : 'Hidden'}
                    </span>
                  </div>
                  <p className="text-sm">“{t.quote}”</p>
                  <p className="text-xs text-ink-2">
                    <strong className="font-medium text-ink">{t.student_name}</strong>
                    {(t.role_company || t.course) && ` · ${[t.role_company, t.course].filter(Boolean).join(' · ')}`}
                  </p>
                  {t.verified_code && (
                    <p className="data inline-flex items-center gap-1 text-xs text-ok">
                      <BadgeCheck className="h-3.5 w-3.5" aria-hidden /> {t.verified_code}
                    </p>
                  )}
                </div>
                <div className="flex gap-1.5">
                  <Button size="sm" variant="secondary" onClick={() => setEditingTestimonial(t)}>
                    Edit
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Delete testimonial from ${t.student_name}`}
                    onClick={() => setDeletingTestimonial(t)}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <Modal
        open={editingTrainer !== null}
        onOpenChange={(o) => !o && setEditingTrainer(null)}
        title={editingTrainer === 'new' ? 'Add trainer' : 'Edit trainer'}
      >
        {editingTrainer && (
          <TrainerForm
            trainer={editingTrainer === 'new' ? null : editingTrainer}
            onDone={() => setEditingTrainer(null)}
          />
        )}
      </Modal>

      <ConfirmDialog
        tone="day"
        open={deletingTrainer !== null}
        onOpenChange={(o) => !o && setDeletingTrainer(null)}
        title={`Remove trainer ${deletingTrainer?.name ?? ''}?`}
        body="This removes their profile from the public website."
        confirmLabel="Remove trainer"
        onConfirm={() => {
          if (deletingTrainer) delTrainer.mutate(deletingTrainer.id);
          setDeletingTrainer(null);
        }}
      />

      <Modal
        open={editingTestimonial !== null}
        onOpenChange={(o) => !o && setEditingTestimonial(null)}
        title={editingTestimonial === 'new' ? 'Add student testimonial' : 'Edit student testimonial'}
      >
        {editingTestimonial && (
          <TestimonialForm
            testimonial={editingTestimonial === 'new' ? null : editingTestimonial}
            courses={courses}
            onDone={() => setEditingTestimonial(null)}
          />
        )}
      </Modal>

      <ConfirmDialog
        tone="day"
        open={deletingTestimonial !== null}
        onOpenChange={(o) => !o && setDeletingTestimonial(null)}
        title={`Remove testimonial from ${deletingTestimonial?.student_name ?? ''}?`}
        body="This removes the testimonial from the public website."
        confirmLabel="Remove testimonial"
        onConfirm={() => {
          if (deletingTestimonial) delTestimonial.mutate(deletingTestimonial.id);
          setDeletingTestimonial(null);
        }}
      />
    </div>
  );
}

function TrainerForm({ trainer, onDone }: { trainer: PublicTrainer | null; onDone: () => void }) {
  const [name, setName] = useState(trainer?.name ?? '');
  const [title, setTitle] = useState(trainer?.title ?? '');
  const [certifications, setCertifications] = useState(trainer?.certifications ?? '');
  const [experienceYears, setExperienceYears] = useState(String(trainer?.experience_years ?? 0));
  const [bio, setBio] = useState(trainer?.bio ?? '');
  const [listed, setListed] = useState(trainer ? trainer.listed !== false : true);

  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => {
      const payload = {
        name,
        title,
        certifications,
        experienceYears: Number(experienceYears) || 0,
        bio,
        listed,
      };
      return trainer ? proxmoxApi.updateTrainer(trainer.id, payload) : proxmoxApi.createTrainer(payload);
    },
    onSuccess: () => {
      pushToast({ title: trainer ? 'Trainer updated' : 'Trainer added', tone: 'ok' });
      onDone();
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['admin-public-site'] });
      qc.invalidateQueries({ queryKey: ['public-home'] });
      qc.invalidateQueries({ queryKey: ['public-course'] });
    },
  });

  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
        <Field id="tr-name" label="Trainer name">
          <input
            id="tr-name"
            className="field"
            autoFocus
            maxLength={120}
            placeholder="Kishor Ahire"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </Field>
        <Field id="tr-exp" label="Experience (yrs)">
          <input
            id="tr-exp"
            type="number"
            min={0}
            max={60}
            className="field data"
            value={experienceYears}
            onChange={(e) => setExperienceYears(e.target.value)}
          />
        </Field>
      </div>
      <Field id="tr-title" label="Role / title">
        <input
          id="tr-title"
          className="field"
          maxLength={160}
          placeholder="Principal Red Hat & OpenShift Architect"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      <Field id="tr-certs" label="Certifications">
        <input
          id="tr-certs"
          className="field"
          maxLength={300}
          placeholder="RHCA, RHCE, CKA, AWS Solutions Architect"
          value={certifications}
          onChange={(e) => setCertifications(e.target.value)}
        />
      </Field>
      <Field id="tr-bio" label="Short bio">
        <textarea
          id="tr-bio"
          className="field min-h-20"
          maxLength={1500}
          value={bio}
          onChange={(e) => setBio(e.target.value)}
        />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={listed} onChange={(e) => setListed(e.target.checked)} />
        Show on the public site
      </label>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending || !name.trim()}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save trainer
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function TestimonialForm({
  testimonial,
  courses,
  onDone,
}: {
  testimonial: PublicTestimonial | null;
  courses: CourseOption[];
  onDone: () => void;
}) {
  const [studentName, setStudentName] = useState(testimonial?.student_name ?? '');
  const [roleCompany, setRoleCompany] = useState(testimonial?.role_company ?? '');
  const [course, setCourse] = useState(testimonial?.course ?? '');
  const [quote, setQuote] = useState(testimonial?.quote ?? '');
  const [rating, setRating] = useState(String(testimonial?.rating ?? 5));
  const [verifiedCode, setVerifiedCode] = useState(testimonial?.verified_code ?? '');
  const [listed, setListed] = useState(testimonial ? testimonial.listed !== false : true);

  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => {
      const payload = {
        studentName,
        roleCompany,
        course,
        quote,
        rating: Number(rating) || 5,
        verifiedCode,
        listed,
      };
      return testimonial
        ? proxmoxApi.updateTestimonial(testimonial.id, payload)
        : proxmoxApi.createTestimonial(payload);
    },
    onSuccess: () => {
      pushToast({ title: testimonial ? 'Testimonial updated' : 'Testimonial added', tone: 'ok' });
      onDone();
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['admin-public-site'] });
      qc.invalidateQueries({ queryKey: ['public-home'] });
      qc.invalidateQueries({ queryKey: ['public-course'] });
    },
  });

  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="tm-name" label="Student name">
          <input
            id="tm-name"
            className="field"
            autoFocus
            maxLength={120}
            placeholder="Asha Verma"
            value={studentName}
            onChange={(e) => setStudentName(e.target.value)}
            required
          />
        </Field>
        <Field id="tm-role" label="Role & company">
          <input
            id="tm-role"
            className="field"
            maxLength={160}
            placeholder="Linux Engineer at Infosys"
            value={roleCompany}
            onChange={(e) => setRoleCompany(e.target.value)}
          />
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <Field id="tm-course" label="Course completed">
            <input
              id="tm-course"
              list="tm-course-options"
              className="field"
              maxLength={120}
              placeholder="RHCSA (EX200)"
              value={course}
              onChange={(e) => setCourse(e.target.value)}
            />
            <datalist id="tm-course-options">
              {courses.map((c) => (
                <option key={c.id} value={c.name} />
              ))}
            </datalist>
          </Field>
        </div>
        <Field id="tm-rating" label="Rating">
          <select id="tm-rating" className="field" value={rating} onChange={(e) => setRating(e.target.value)}>
            {[5, 4, 3, 2, 1].map((n) => (
              <option key={n} value={n}>
                {n} stars
              </option>
            ))}
          </select>
        </Field>
      </div>

      <Field id="tm-quote" label="Quote">
        <textarea
          id="tm-quote"
          className="field min-h-24"
          maxLength={1200}
          placeholder="Having my own multi-VM lab pod to break and rebuild made the real EX200 exam straightforward."
          value={quote}
          onChange={(e) => setQuote(e.target.value)}
          required
        />
      </Field>

      <Field id="tm-code" label="Verified certificate code (optional)">
        <input
          id="tm-code"
          className="field data max-w-xs uppercase tracking-wider"
          placeholder="ABCD-EFGH-JKLM"
          value={verifiedCode}
          onChange={(e) => setVerifiedCode(typedCode(e.target.value))}
        />
      </Field>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={listed} onChange={(e) => setListed(e.target.checked)} />
        Show on the public site
      </label>

      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending || !studentName.trim() || quote.trim().length < 10}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save testimonial
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      {children}
    </div>
  );
}
