import { Suspense, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronRight, ChevronsUpDown, Copy, Eye, EyeOff, ExternalLink, Loader2 } from 'lucide-react';
import { Masthead } from '@/components/masthead';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Section } from '@/components/ui/feedback';
import { ADMIN_NAV, canAccessAdminPage, useAdminNav, useOwner } from '@/lib/admin-nav';
import { hasStaffRole, useHasPveAdmin, useHasRole, useIsAdmin } from '@/lib/lab';
import { pushToast, usePageTitle } from '@/lib/ui-store';
import { useWhatsApp } from '@/lib/updates';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import { cn, copyText } from '@/lib/utils';
import type { AdminSettings as Settings, Institute } from '@/types/proxmox';

/** The admin area: Masthead, grouped workspaces down the side (a menu on small screens), and the open page. */
export default function AdminLayout() {
  const admin = useIsAdmin();
  const roles = useAuthStore((s) => s.roles);
  const hasPveAdmin = useAuthStore((s) => s.hasPveAdmin);
  const storeClaimed = useAuthStore((s) => s.ownerClaimed);
  const owner = useOwner(admin.data === true);
  const location = useLocation();
  const waiting = useWaiting(admin.data === true);
  const nav = useAdminNav(admin.data === true);
  const pages = ADMIN_NAV.flatMap((g) => g.pages);
  // /admin is a prefix of everything, so the longest match wins.
  const current = pages.filter((p) => location.pathname === p.to || location.pathname.startsWith(`${p.to}/`)).pop() ?? pages[0];
  usePageTitle(current.label);

  if (admin.data === false) return <Navigate to="/dashboard" replace />;

  const ownerClaimed = owner.data !== undefined ? owner.data.claimed : storeClaimed;
  const isOwner = roles.includes('owner') || Boolean(owner.data?.owner);
  const canOpenCurrent = canAccessAdminPage(current, { roles, hasPveAdmin, ownerClaimed, isOwner });

  return (
    <div className="min-h-screen">
      <Masthead />
      <main className="mx-auto max-w-7xl items-start gap-10 px-4 pb-16 pt-5 sm:px-6 lg:grid lg:grid-cols-[11.5rem_minmax(0,1fr)] lg:pt-8">
        <nav className="sticky top-[4.5rem] hidden max-h-[calc(100vh-5.5rem)] space-y-5 overflow-y-auto lg:block" aria-label="Admin">
          {nav.map(({ group, pages }) => (
            <div key={group ?? 'top'}>
              {group && <p className="mb-1 px-2.5 text-xs text-ink-2">{group}</p>}
              <ul className="space-y-0.5">
                {pages.map((p) => (
                  <li key={p.to}>
                    <NavLink
                      to={p.to}
                      end={p.to === '/admin'}
                      className={({ isActive }) =>
                        cn(
                          'group flex h-9 items-center gap-2.5 rounded-control px-2.5 text-sm transition-colors',
                          isActive ? 'bg-surface-2 font-medium text-ink' : 'text-ink-2 hover:bg-surface-2/60 hover:text-ink',
                        )
                      }
                    >
                      <p.Icon className="h-4 w-4 shrink-0 group-aria-[current=page]:text-accent-ink" aria-hidden />
                      <span className="flex-1">{p.label}</span>
                      <WaitingCount n={waiting[p.to]} />
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        <div className="min-w-0">
          <Menu.Root>
            <Menu.Trigger asChild>
              <Button className="mb-5 w-full justify-between lg:hidden">
                <span className="flex items-center gap-2.5">
                  <current.Icon className="text-ink-2" aria-hidden /> {current.label}
                </span>
                <span className="flex items-center gap-2">
                  <WaitingCount n={Object.values(waiting).reduce((a, b) => a + b, 0)} />
                  <ChevronsUpDown className="text-ink-2" aria-hidden />
                  <span className="sr-only">Change admin page</span>
                </span>
              </Button>
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content
                sideOffset={6}
                className="menu-pop z-50 max-h-[var(--radix-dropdown-menu-content-available-height)] w-[var(--radix-dropdown-menu-trigger-width)] overflow-y-auto rounded-md border border-line bg-surface p-1 text-ink shadow-pop animate-pop"
              >
                {nav.map(({ group, pages }) => (
                  <Menu.Group key={group ?? 'top'}>
                    {group && <Menu.Label className="px-2.5 pb-1 pt-2.5 text-xs text-ink-2">{group}</Menu.Label>}
                    {pages.map((p) => (
                      <Menu.Item key={p.to} asChild>
                        <Link
                          to={p.to}
                          aria-current={p === current ? 'page' : undefined}
                          className="flex h-10 items-center gap-2.5 rounded px-2.5 text-sm outline-none data-[highlighted]:bg-surface-2 aria-[current=page]:font-medium"
                        >
                          <p.Icon className="h-4 w-4 text-ink-2" aria-hidden />
                          <span className="flex-1">{p.label}</span>
                          <WaitingCount n={waiting[p.to]} />
                          {p === current && <Check className="h-4 w-4 text-accent-ink" aria-hidden />}
                        </Link>
                      </Menu.Item>
                    ))}
                  </Menu.Group>
                ))}
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>

          <h1 className="text-2xl font-semibold tracking-tight">{current.label}</h1>
          {!canOpenCurrent ? (
            <div className="mt-6 max-w-xl space-y-4">
              <Alert>
                Your account doesn’t have permission to open {current.label}. Ask the institute owner if you need access to this workspace.
              </Alert>
              <Button asChild>
                <Link to="/admin">Back to Today</Link>
              </Button>
            </div>
          ) : (
            admin.data && (
              // Keyed by the query, so a search from quick jump lands even when that page is already open.
              <Suspense key={location.search} fallback={<Loading>Loading…</Loading>}>
                <Outlet />
              </Suspense>
            )
          )}
        </div>
      </main>
    </div>
  );
}

/** Things waiting on this staff member, by the page that handles them. */
function useWaiting(enabled: boolean): Record<string, number> {
  const roles = useAuthStore((s) => s.roles);
  const hasPveAdmin = useAuthStore((s) => s.hasPveAdmin);
  const canAdmissions = hasStaffRole(roles, 'owner', 'counsellor', 'lab_admin');
  const canDesk = hasStaffRole(roles, 'owner', 'counsellor');
  const canTeach = hasStaffRole(roles, 'owner', 'trainer', 'lab_admin');
  const canExamCentre = hasStaffRole(roles, 'owner', 'placement', 'trainer', 'lab_admin');

  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => proxmoxApi.jobs(), enabled: enabled && hasPveAdmin, refetchInterval: 15_000 });
  const desk = useQuery({ queryKey: ['desk'], queryFn: () => proxmoxApi.desk(), enabled: enabled && canDesk, refetchInterval: 30_000 });
  const enquiries = useQuery({ queryKey: ['enquiries'], queryFn: () => proxmoxApi.enquiries(), enabled: enabled && canAdmissions, refetchInterval: 60_000 });
  const doubts = useQuery({ queryKey: ['admin-doubts'], queryFn: () => proxmoxApi.adminDoubts(), enabled: enabled && canTeach, refetchInterval: 30_000 });
  const centre = useQuery({ queryKey: ['admin-exam-centre'], queryFn: () => proxmoxApi.adminExamCentre(), enabled: enabled && canExamCentre, refetchInterval: 60_000 });
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const openEnq = (enquiries.data ?? []).filter(
    (e) => e.status === 'new' || (['new', 'contacted', 'demo'].includes(e.status) && e.follow_up !== null && e.follow_up <= today),
  ).length;
  return {
    '/admin/jobs': jobs.data?.filter((j) => j.status === 'waiting_for_admin').length ?? 0,
    '/admin/desk': desk.data?.chats.filter((c) => c.waiting).length ?? 0,
    '/admin/enquiries': openEnq,
    '/admin/doubts': doubts.data?.filter((d) => d.status === 'open').length ?? 0,
    '/admin/exams': centre.data?.bookings.filter((b) => b.status === 'requested').length ?? 0,
  };
}

function WaitingCount({ n }: { n: number | undefined }) {
  if (!n) return null;
  return (
    <span className="data rounded-control bg-warn-soft px-1.5 text-xs font-medium leading-5 text-warn-ink">
      {n}
      <span className="sr-only"> waiting for you</span>
    </span>
  );
}

export function AdminSettings() {
  const hasPveAdmin = useHasPveAdmin();
  const isOwner = useHasRole('owner');
  const canEditCore = hasPveAdmin || isOwner;
  const settings = useQuery({ queryKey: ['adminSettings'], queryFn: () => proxmoxApi.adminSettings() });
  return (
    <>
      <p className="mt-6 text-ink-2">Settings for every student and staff member using this server. Changes apply immediately.</p>
      {settings.isError && <Alert>{explain(settings.error)}</Alert>}
      {!settings.data ? (
        !settings.isError && <Loading>Loading settings…</Loading>
      ) : canEditCore ? (
        <div className="mt-6 space-y-6">
          <HostSection s={settings.data} />
          <TokenSection s={settings.data} />
          <DefaultPointsSection s={settings.data} />
          <SnapshotSection s={settings.data} />
          <InstituteSection />
        </div>
      ) : (
        <div className="mt-6 space-y-4">
          <Section
            title="Current lab defaults"
            current={<span className="data">{settings.data.host}:{settings.data.port}</span>}
            help="Only the institute owner or a Proxmox cluster administrator can change the Proxmox host, auto-stop API token, default points, snapshot name, or institute details."
          >
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-ink-2">Auto-stop token</dt>
                <dd className="data mt-0.5 font-medium">{settings.data.tokenId ?? 'Not set'}</dd>
              </div>
              <div>
                <dt className="text-ink-2">Default student points</dt>
                <dd className="data mt-0.5 font-medium">
                  {settings.data.defaultHoursPerVm} h / VM ({(settings.data.defaultHoursPerVm * 4).toLocaleString()} pts)
                </dd>
              </div>
              <div>
                <dt className="text-ink-2">Rebuild snapshot</dt>
                <dd className="data mt-0.5 font-medium">{settings.data.labSnapshot}</dd>
              </div>
            </dl>
          </Section>
        </div>
      )}
    </>
  );
}

/* ── Sections ───────────────────────────────────────────────────────────── */

function HostSection({ s }: { s: Settings }) {
  const navigate = useNavigate();
  const logout = useAuthStore((st) => st.logout);
  return (
    <Section
      title="Proxmox server"
      current={<span className="data">{s.host}:{s.port}</span>}
      help="To switch servers, sign in as an administrator on the new one (for example root@pam) so we can check it works. Everyone, you included, signs in again afterwards."
    >
      <HostForm
        initial={s}
        submitLabel="Check and switch"
        onDone={() => {
          logout();
          navigate('/login', { replace: true });
        }}
      />
    </Section>
  );
}

const TOKEN_SHELL = `pveum role add ExamLabAutostop --privs "VM.Audit VM.PowerMgmt"
pveum user add autostop@pve --comment "Exam Lab auto-stop"
pveum acl modify /vms --users autostop@pve --roles ExamLabAutostop
pveum user token add autostop@pve scheduler --privsep 0`;

function TokenSection({ s }: { s: Settings }) {
  const [token, setToken] = useState('');
  const save = useSave();
  const pveUrl = `https://${s.host}:${s.port}`;
  return (
    <Section
      title="Auto-stop API token"
      current={s.tokenId ? <span className="data">{s.tokenId}</span> : <span className="text-warn-ink">Not set: auto-stop is off</span>}
      help={
        <>
          Shuts labs down when a student’s timer runs out or a lab’s end date passes, even with no browser open. The token only needs{' '}
          <span className="data">VM.Audit</span> (to find lab machines) and <span className="data">VM.PowerMgmt</span> (to shut them down) on{' '}
          <span className="data">/vms</span>.
        </>
      }
    >
      <details className="group mb-5 rounded-md border border-line" open={!s.tokenId}>
        <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 text-sm font-medium text-ink hover:bg-surface-2 [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden className="h-4 w-4 text-ink-2 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" />
          How to create the token
          <span className="ml-auto text-xs font-normal text-ink-2">about 3 minutes</span>
        </summary>
        <div className="space-y-5 border-t border-line px-4 py-4 text-sm">
          <div>
            <h3 className="font-medium">In the Proxmox web interface</h3>
            <ol className="mt-2 space-y-3">
              <Step n={1} title="Sign in to Proxmox as root@pam">
                Open{' '}
                <a href={pveUrl} target="_blank" rel="noreferrer" className="data inline-flex items-center gap-1 text-accent-ink underline underline-offset-2">
                  {pveUrl}
                  <ExternalLink aria-hidden className="h-3 w-3" />
                </a>{' '}
                in a new tab.
              </Step>
              <Step n={2} title="Create a role with just two privileges">
                <Path>Datacenter → Permissions → Roles → Create</Path>. Name <Code>ExamLabAutostop</Code>, privileges <Code>VM.Audit</Code> and <Code>VM.PowerMgmt</Code>.
              </Step>
              <Step n={3} title="Create a user for the scheduler">
                <Path>Datacenter → Permissions → Users → Add</Path>. User name <Code>autostop</Code>, realm <Code>Proxmox VE authentication server</Code>. Give it any long
                password; nobody signs in with it.
              </Step>
              <Step n={4} title="Let that user power lab machines">
                <Path>Datacenter → Permissions → Add → User Permission</Path>. Path <Code>/vms</Code>, user <Code>autostop@pve</Code>, role <Code>ExamLabAutostop</Code>,{' '}
                <em>Propagate</em> ticked.
              </Step>
              <Step n={5} title="Create the API token">
                <Path>Datacenter → Permissions → API Tokens → Add</Path>. User <Code>autostop@pve</Code>, Token ID <Code>scheduler</Code>, and{' '}
                <strong>untick Privilege Separation</strong> so the token gets the user’s permission. Leave Expire empty.
              </Step>
              <Step n={6} title="Copy the secret straight away">
                Proxmox shows the secret only once. Paste it below in this form:
                <span className="data mt-1.5 block rounded bg-surface-2 px-2 py-1 text-xs">
                  autostop@pve!scheduler=<span className="text-ink-2">the-secret-uuid</span>
                </span>
              </Step>
            </ol>
          </div>
          <div>
            <h3 className="font-medium">Or from a shell on the Proxmox node</h3>
            <p className="mt-1 text-ink-2">
              Does steps 2 to 5 in one go. The last command prints a <Code>value</Code>: that’s the secret.
            </p>
            <CopyBlock text={TOKEN_SHELL} />
          </div>
        </div>
      </details>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ apiToken: token }, { onSuccess: () => setToken('') });
        }}
        className="space-y-4"
      >
        <div>
          <label htmlFor="token" className="field-label">
            {s.tokenId ? 'Replace token' : 'Token'}
          </label>
          <input
            id="token"
            type="password"
            className="field data"
            placeholder="autostop@pve!scheduler=xxxxxxxx-xxxx-…"
            autoComplete="off"
            spellCheck={false}
            aria-describedby="token-hint"
            value={token}
            // Tolerate a pasted "PVEAPIToken=" header prefix and stray whitespace.
            onChange={(e) => setToken(e.target.value.replace(/^\s*PVEAPIToken=/i, '').replace(/\s+/g, ''))}
            required
          />
          <p id="token-hint" className="mt-1 text-xs text-ink-2">
            Token ID, an equals sign, then the secret. Saving checks it signs in and has both privileges on /vms.
          </p>
        </div>
        <Status save={save} />
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {save.isPending && <Loader2 className="animate-spin" />}
            Check and save
          </Button>
          {s.tokenId && (
            <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ apiToken: '' })}>
              Remove token
            </Button>
          )}
        </div>
      </form>
    </Section>
  );
}

function DefaultPointsSection({ s }: { s: Settings }) {
  const [hours, setHours] = useState(String(s.defaultHoursPerVm ?? 300));
  const save = useSave();
  const parsed = Number(hours) || 0;
  const pts = parsed * 4;
  return (
    <Section
      title="Default student points"
      current={
        <span className="data">
          {s.defaultHoursPerVm} h / VM ({(s.defaultHoursPerVm * 4).toLocaleString()} pts)
        </span>
      }
      help="1 point equals 15 minutes of single-VM runtime (4 points = 1 hour). New students start with this many hours per VM by default, and running machines shut down automatically when points reach 0. You can override hours per VM on each course blueprint, lab assignment, or student account."
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ defaultHoursPerVm: Number(hours) });
        }}
        className="space-y-4"
      >
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="default-hours-vm" className="field-label">
              Default hours per VM
            </label>
            <input
              id="default-hours-vm"
              type="number"
              min={1}
              max={10000}
              className="field data w-36"
              value={hours}
              onChange={(e) => setHours(e.target.value.replace(/\D/g, ''))}
              required
            />
          </div>
          <p className="pb-2 text-sm text-ink-2">
            = <span className="data font-medium text-ink">{pts.toLocaleString()} points</span> per VM (1 pt = 15 min)
          </p>
        </div>
        <Status save={save} />
        <Button type="submit" variant="primary" disabled={save.isPending || parsed < 1 || parsed === s.defaultHoursPerVm}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save
        </Button>
      </form>
    </Section>
  );
}

function SnapshotSection({ s }: { s: Settings }) {
  const [name, setName] = useState(s.labSnapshot);
  const save = useSave();
  return (
    <Section
      title="Rebuild snapshot"
      current={<span className="data">{s.labSnapshot}</span>}
      help="Rebuild rolls a machine back to the snapshot with this name. Every lab machine needs one."
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ labSnapshot: name.trim() });
        }}
        className="space-y-4"
      >
        <div>
          <label htmlFor="snapshot" className="field-label">
            Snapshot name
          </label>
          <input
            id="snapshot"
            className="field data max-w-xs"
            pattern="[A-Za-z][A-Za-z0-9_\-]{1,39}"
            title="Starts with a letter; letters, digits, - and _ only"
            spellCheck={false}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </div>
        <Status save={save} />
        <Button type="submit" variant="primary" disabled={save.isPending || name.trim() === s.labSnapshot}>
          {save.isPending && <Loader2 className="animate-spin" />}
          Save
        </Button>
      </form>
    </Section>
  );
}

/* ── Host form (also the first-run setup on the sign-in page) ───────────── */

function InstituteSection() {
  const current = useQuery({ queryKey: ['institute'], queryFn: () => proxmoxApi.institute() });
  return (
    <Section
      title="Institute"
      current={current.data?.name || 'Not set'}
      help="Heads the public course page, the sign-in page, receipts and every certificate. The signatory is printed under the signature line. New enquiries can be answered and announced on WhatsApp."
    >
      {current.isError ? <Alert>{explain(current.error)}</Alert> : !current.data ? <Loading>Loading…</Loading> : <InstituteForm initial={current.data} />}
    </Section>
  );
}

function InstituteForm({ initial }: { initial: Institute }) {
  const [f, setF] = useState(initial);
  const [staff, setStaff] = useState((initial.staffPhones ?? []).map((p) => `+${p}`).join(', '));
  const wa = useWhatsApp();
  const numbers = wa.data?.numbers ?? [];
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => proxmoxApi.saveInstitute({ ...f, staffPhones: staff.split(/[,\n]/).map((s) => s.trim()).filter(Boolean) }),
    onSuccess: (data) => {
      qc.setQueryData(['institute'], data);
      setStaff((data.staffPhones ?? []).map((p) => `+${p}`).join(', '));
      qc.invalidateQueries({ queryKey: ['public-courses'] });
      qc.invalidateQueries({ queryKey: ['public-home'] });
      qc.invalidateQueries({ queryKey: ['admin-public-site'] });
    },
  });
  const fields: { key: 'name' | 'signatory' | 'tagline' | 'phone' | 'email' | 'address'; label: string; placeholder: string; wide?: boolean; type?: string }[] = [
    { key: 'name', label: 'Name', placeholder: 'Skynet Linux Training Institute' },
    { key: 'signatory', label: 'Signatory', placeholder: 'Kishor Ahire, Director' },
    { key: 'tagline', label: 'Tagline on the course page', placeholder: 'Red Hat, AWS and DevOps training with real lab machines', wide: true },
    { key: 'phone', label: 'Phone', placeholder: '+91 98816 99810' },
    { key: 'email', label: 'Public email', placeholder: 'admissions@skynetlinux.in', type: 'email' },
    { key: 'address', label: 'Address', placeholder: 'Gangapur Rd, Nashik 422013', wide: true },
  ];
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {fields.map((x) => (
          <div key={x.key} className={cn(x.wide && 'sm:col-span-2')}>
            <label htmlFor={`inst-${x.key}`} className="field-label">
              {x.label}
            </label>
            <input
              id={`inst-${x.key}`}
              type={x.type ?? 'text'}
              className="field"
              placeholder={x.placeholder}
              value={f[x.key] ?? ''}
              required={x.key === 'name'}
              onChange={(e) => setF({ ...f, [x.key]: e.target.value })}
            />
          </div>
        ))}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={f.showLiveStats !== false}
          onChange={(e) => setF({ ...f, showLiveStats: e.target.checked })}
        />
        Show live certificate, pass-rate and placement counts on the public site
      </label>
      <fieldset className="space-y-4 border-t border-line pt-4">
        <legend className="float-left mb-1 w-full font-medium">New enquiries on WhatsApp</legend>
        <p className="clear-left text-sm text-ink-2">
          When someone sends an enquiry from the course page, the number you choose replies to them and tells your staff. Each enquiry gets this once; sending the form again within 10 minutes doesn’t repeat it.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="inst-enq-number" className="field-label">
              Send from
            </label>
            <select id="inst-enq-number" className="field" value={f.enquiryNumberId ?? ''} onChange={(e) => setF({ ...f, enquiryNumberId: e.target.value })}>
              <option value="">Don’t send WhatsApp messages</option>
              {numbers.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name}
                  {n.on ? '' : ' (switched off)'}
                </option>
              ))}
              {f.enquiryNumberId && !numbers.some((n) => n.id === f.enquiryNumberId) && <option value={f.enquiryNumberId}>A number that isn’t linked now</option>}
            </select>
            {numbers.length === 0 && (
              <p className="mt-1 text-xs text-ink-2">
                No linked numbers. Link one under{' '}
                <Link to="/admin/whatsapp" className="text-accent-ink underline underline-offset-2">
                  WhatsApp
                </Link>
                .
              </p>
            )}
          </div>
          <div>
            <label htmlFor="inst-enq-staff" className="field-label">
              Staff to alert
            </label>
            <input id="inst-enq-staff" className="field" inputMode="tel" placeholder="98000 00000, +91 98000 00001" value={staff} onChange={(e) => setStaff(e.target.value)} />
            <p className="mt-1 text-xs text-ink-2">Up to 5, separated by commas. Each gets “New enquiry: name, mobile, course, preference”.</p>
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="inst-enq-reply" className="field-label">
              Reply to the visitor
            </label>
            <textarea
              id="inst-enq-reply"
              className="field min-h-20 resize-y"
              maxLength={1000}
              value={f.enquiryReply ?? ''}
              onChange={(e) => setF({ ...f, enquiryReply: e.target.value })}
            />
            <p className="mt-1 text-xs text-ink-2">
              {'{name}'}, {'{course}'} and {'{institute}'} are filled in. Leave it empty to alert staff only.
            </p>
          </div>
        </div>
      </fieldset>
      {save.isError ? (
        <Alert>{explain(save.error)}</Alert>
      ) : (
        save.isSuccess && (
          <p role="status" className="flex items-center gap-1.5 text-sm text-ok">
            <Check className="h-4 w-4" /> Saved
          </p>
        )
      )}
      <Button type="submit" variant="primary" disabled={save.isPending || !f.name.trim()}>
        {save.isPending && <Loader2 className="animate-spin" />}
        Save
      </Button>
    </form>
  );
}

/* ── Host form (also the first-run setup on the sign-in page) ───────────── */

export function HostForm({
  initial,
  submitLabel,
  onDone,
}: {
  initial?: { host: string; port: number };
  submitLabel: string;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [host, setHost] = useState(initial?.host ?? '');
  const [port, setPort] = useState(String(initial?.port ?? 8006));
  const [username, setUsername] = useState('root@pam');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const save = useMutation({
    mutationFn: () => proxmoxApi.setHost({ host: host.trim(), port: Number(port), username: username.trim(), password }),
    onSuccess: () => {
      qc.invalidateQueries();
      onDone();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid grid-cols-[1fr_6rem] gap-3">
        <div>
          <label htmlFor="pve-host" className="field-label">
            Host or IP address
          </label>
          <input
            id="pve-host"
            className="field data"
            placeholder="192.168.1.10"
            autoCapitalize="none"
            spellCheck={false}
            value={host}
            // Pasting the Proxmox URL works too: keep only the host part.
            onChange={(e) => setHost(e.target.value.replace(/^https?:\/\//, '').replace(/[:/].*$/, ''))}
            required
          />
        </div>
        <div>
          <label htmlFor="pve-port" className="field-label">
            Port
          </label>
          <input
            id="pve-port"
            className="field data"
            inputMode="numeric"
            pattern="[0-9]{1,5}"
            value={port}
            onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))}
            required
          />
        </div>
      </div>
      <div>
        <label htmlFor="pve-user" className="field-label">
          Administrator
        </label>
        <input
          id="pve-user"
          className="field data"
          autoCapitalize="none"
          spellCheck={false}
          autoComplete="off"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          required
        />
      </div>
      <div>
        <label htmlFor="pve-pass" className="field-label">
          Password
        </label>
        <div className="relative">
          <input
            id="pve-pass"
            type={showPass ? 'text' : 'password'}
            className="field pr-10"
            autoComplete="off"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <button
            type="button"
            onClick={() => setShowPass((v) => !v)}
            aria-label={showPass ? 'Hide password' : 'Show password'}
            title={showPass ? 'Hide password' : 'Show password'}
            className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
          >
            {showPass ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
          </button>
        </div>
      </div>
      {save.isError && <Alert>{explain(save.error)}</Alert>}
      <Button type="submit" variant="primary" disabled={save.isPending}>
        {save.isPending && <Loader2 className="animate-spin" />}
        {save.isPending ? 'Checking…' : submitLabel}
      </Button>
    </form>
  );
}

/* ── Bits ───────────────────────────────────────────────────────────────── */

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[1.5rem_1fr] gap-x-2">
      <span aria-hidden className="data flex h-6 w-6 items-center justify-center rounded-full border border-line text-xs text-ink-2">
        {n}
      </span>
      <div>
        <p className="font-medium text-ink">
          <span className="sr-only">Step {n}: </span>
          {title}
        </p>
        <p className="mt-0.5 text-ink-2">{children}</p>
      </div>
    </li>
  );
}

const Code = ({ children }: { children: ReactNode }) => <span className="data rounded bg-surface-2 px-1 py-px text-[0.8125rem] text-ink">{children}</span>;
const Path = ({ children }: { children: ReactNode }) => <span className="font-medium text-ink">{children}</span>;

function CopyBlock({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative mt-2">
      <pre className="data overflow-x-auto rounded-md bg-surface-2 py-3 pl-3 pr-20 text-xs leading-relaxed text-ink">{text}</pre>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="absolute right-1.5 top-1.5"
        onClick={async () => {
          const ok = await copyText(text);
          if (ok) {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
            pushToast({ title: 'Copied shell commands', tone: 'ok', durationMs: 2000 });
          }
        }}
      >
        {copied ? <Check className="text-ok motion-safe:animate-check-pop" aria-hidden /> : <Copy aria-hidden />}
        <span>{copied ? 'Copied' : 'Copy'}</span>
      </Button>
    </div>
  );
}

function useSave() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: { labSnapshot?: string; apiToken?: string; defaultHoursPerVm?: number }) => proxmoxApi.saveSettings(patch),
    onSuccess: (data) => {
      qc.setQueryData(['adminSettings'], data);
      qc.invalidateQueries({ queryKey: ['publicSettings'] });
      qc.invalidateQueries({ queryKey: ['schedules'] });
    },
  });
}

function Status({ save }: { save: ReturnType<typeof useSave> }) {
  if (save.isError) return <Alert>{explain(save.error)}</Alert>;
  if (save.isSuccess)
    return (
      <p role="status" className="flex items-center gap-1.5 text-sm text-ok">
        <Check className="h-4 w-4" /> Saved
      </p>
    );
  return null;
}
