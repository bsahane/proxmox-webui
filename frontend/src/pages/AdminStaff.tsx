import { useState, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Eye, EyeOff, KeyRound, Loader2, Pencil, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { ConfirmDialog } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { useOwner } from '@/lib/admin-nav';
import { pushToast } from '@/lib/ui-store';
import { formatDay } from '@/lib/updates';
import { cn, copyText } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { StaffRole, StaffUser } from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const th = 'px-3 py-2.5 font-medium first:pl-4 sm:first:pl-5';
const td = 'px-3 py-3 align-top first:pl-4 sm:first:pl-5';

const ROLE_INFO: { role: StaffRole; label: string; description: string }[] = [
  {
    role: 'owner',
    label: 'Owner',
    description: 'Full access to staff & roles, courses, fees, admissions, teaching, and institute settings.',
  },
  {
    role: 'counsellor',
    label: 'Counsellor',
    description: 'Manages course enquiries, the WhatsApp enquiry desk, and walk-in student admissions.',
  },
  {
    role: 'trainer',
    label: 'Trainer',
    description: 'Runs batch timetables, attendance, syllabus, notes, practice exams, doubts, and announcements.',
  },
  {
    role: 'accountant',
    label: 'Accountant',
    description: 'Admits walk-in students, enrols students on courses, records fee payments, and sends fee reminders.',
  },
  {
    role: 'placement',
    label: 'Placement',
    description: 'Manages job & internship openings, applications, exam centre bookings, certificates, and corporate reports.',
  },
  {
    role: 'lab_admin',
    label: 'Lab admin',
    description: 'Manages WhatsApp numbers, audit log, and (when signed in via Proxmox) lab servers, templates, and jobs.',
  },
];

const ROLE_LABEL: Record<StaffRole, string> = Object.fromEntries(ROLE_INFO.map((r) => [r.role, r.label])) as Record<StaffRole, string>;

export default function AdminStaff() {
  const qc = useQueryClient();
  const { username: currentActor, hasPveAdmin, ownerClaimed: storeClaimed, refreshSession } = useAuthStore();
  const owner = useOwner();
  const staff = useQuery({ queryKey: ['staff-users'], queryFn: () => proxmoxApi.staffUsers() });

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<StaffUser | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<StaffUser | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<StaffUser | null>(null);
  const [revealedTotp, setRevealedTotp] = useState<{ staff: StaffUser; secret: string } | null>(null);

  const ownerClaimed = owner.data !== undefined ? owner.data.claimed : storeClaimed;

  const claimLegacyOwner = useMutation({
    mutationFn: () => proxmoxApi.setOwners(),
    onSuccess: async () => {
      await refreshSession().catch(() => {});
      await qc.invalidateQueries({ queryKey: ['owner'] });
      await qc.invalidateQueries({ queryKey: ['staff-users'] });
      pushToast({ title: 'Claimed institute owner access', tone: 'ok' });
    },
  });

  const del = useMutation({
    mutationFn: (id: number) => proxmoxApi.deleteStaffUser(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['staff-users'] });
      qc.invalidateQueries({ queryKey: ['owner'] });
      pushToast({ title: 'Staff account removed', tone: 'ok' });
    },
  });

  if (staff.isLoadingError) {
    return (
      <div className="mt-6">
        <Alert>{explain(staff.error)}</Alert>
      </div>
    );
  }
  if (!staff.data) return <Loading>Loading staff accounts…</Loading>;

  const users = staff.data;

  return (
    <div className="mt-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-prose text-pretty text-ink-2">
          Create separate accounts for counsellors, trainers, accountants, placement officers, and owners so nobody shares a Proxmox administrator password.
        </p>
        <Button variant="primary" onClick={() => setCreating(true)}>
          <UserPlus aria-hidden /> Add staff member
        </Button>
      </div>

      {!ownerClaimed && hasPveAdmin && (
        <section className={cn(panel, 'p-5')}>
          <h2 className="font-semibold">Set up the first institute owner</h2>
          <p className="mt-1.5 max-w-prose text-sm text-ink-2">
            No owner has been claimed yet. Create a dedicated owner staff account (recommended), or make your current Proxmox login{' '}
            <span className="data font-medium text-ink">{currentActor}</span> the owner.
          </p>
          {claimLegacyOwner.isError && (
            <div className="mt-3">
              <Alert>{explain(claimLegacyOwner.error)}</Alert>
            </div>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
              <UserPlus aria-hidden /> Create owner staff account
            </Button>
            <Button size="sm" disabled={claimLegacyOwner.isPending} onClick={() => claimLegacyOwner.mutate()}>
              {claimLegacyOwner.isPending && <Loader2 className="animate-spin" />}
              Make {currentActor} the owner
            </Button>
          </div>
        </section>
      )}

      {del.isError && <Alert>{explain(del.error)}</Alert>}

      <section className={cn(panel, 'overflow-hidden')} aria-label="Staff accounts">
        {users.length === 0 ? (
          <p className="px-5 py-12 text-center text-ink-2">
            No app staff accounts yet. Use <span className="font-medium text-ink">Add staff member</span> to invite your team.
          </p>
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-surface-2 text-xs font-medium uppercase tracking-[0.06em] text-ink-2">
                <tr>
                  <th scope="col" className={th}>Staff member</th>
                  <th scope="col" className={th}>Roles</th>
                  <th scope="col" className={cn(th, 'hidden md:table-cell')}>WhatsApp</th>
                  <th scope="col" className={cn(th, 'hidden sm:table-cell')}>Sign-in</th>
                  <th scope="col" className={th}>Status</th>
                  <th scope="col" className={cn(th, 'pr-4 text-right sm:pr-5')}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {users.map((u) => {
                  const isSelf =
                    currentActor !== null &&
                    (u.actor.toLowerCase() === currentActor.toLowerCase() ||
                      u.username.toLowerCase() === currentActor.toLowerCase());
                  const isPveLinked = u.username.includes('@');
                  return (
                    <tr key={u.id} className={cn(!u.enabled && 'opacity-70')}>
                      <td className={td}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-ink">{u.display_name}</span>
                          {isSelf && (
                            <span className="rounded-control border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-ink-2">
                              You
                            </span>
                          )}
                        </div>
                        <span className="data block text-xs text-ink-2">
                          {isPveLinked ? `${u.username} (Proxmox)` : u.username}
                        </span>
                        {u.phone && <span className="data mt-0.5 block text-xs text-ink-2 md:hidden">+{u.phone}</span>}
                      </td>
                      <td className={td}>
                        <div className="flex flex-wrap gap-1">
                          {u.roles.map((r) => (
                            <span
                              key={r}
                              className={cn(
                                'rounded-control border px-2 py-0.5 text-xs font-medium',
                                r === 'owner'
                                  ? 'border-accent bg-accent-soft/50 text-ink'
                                  : 'border-line bg-surface-2 text-ink-2',
                              )}
                            >
                              {ROLE_LABEL[r] ?? r}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className={cn(td, 'hidden whitespace-nowrap text-ink-2 md:table-cell')}>
                        {u.phone ? <span className="data">+{u.phone}</span> : 'No number'}
                      </td>
                      <td className={cn(td, 'hidden whitespace-nowrap text-xs text-ink-2 sm:table-cell')}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span>{u.has_password ? 'App password' : isPveLinked ? 'Proxmox login' : 'No password'}</span>
                          {u.has_totp && (
                            <span className="inline-flex items-center gap-1 rounded-control border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-ink">
                              <ShieldCheck className="h-3 w-3 text-ok" aria-hidden /> 2FA
                            </span>
                          )}
                        </div>
                        <span className="mt-0.5 block">
                          {u.last_login_at ? `Last sign-in ${formatDay(u.last_login_at)}` : 'Never signed in'}
                        </span>
                      </td>
                      <td className={cn(td, 'whitespace-nowrap')}>
                        <span className={u.enabled ? 'text-ok' : 'text-ink-2'}>
                          {u.enabled ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td className={cn(td, 'whitespace-nowrap pr-3 text-right sm:pr-4')}>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Edit ${u.display_name}`}
                          title="Edit roles and details"
                          onClick={() => setEditing(u)}
                        >
                          <Pencil aria-hidden />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Set password for ${u.display_name}`}
                          title="Set password"
                          onClick={() => setPasswordTarget(u)}
                        >
                          <KeyRound aria-hidden />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Delete ${u.display_name}`}
                          title={isSelf ? 'You cannot delete your own account' : 'Delete staff account'}
                          disabled={isSelf || del.isPending}
                          onClick={() => setDeleteTarget(u)}
                        >
                          <Trash2 aria-hidden />
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <CreateStaffModal
        open={creating}
        requireOwnerRole={!ownerClaimed && hasPveAdmin}
        onOpenChange={setCreating}
        onCreated={async (res) => {
          setCreating(false);
          await refreshSession().catch(() => {});
          qc.invalidateQueries({ queryKey: ['staff-users'] });
          qc.invalidateQueries({ queryKey: ['owner'] });
          if (res.totpSecret) {
            setRevealedTotp({ staff: res.staff, secret: res.totpSecret });
          } else {
            pushToast({ title: `Added ${res.staff.display_name}`, tone: 'ok' });
          }
        }}
      />

      <EditStaffModal
        staff={editing}
        onClose={() => setEditing(null)}
        onSaved={async (res) => {
          setEditing(null);
          await refreshSession().catch(() => {});
          qc.invalidateQueries({ queryKey: ['staff-users'] });
          qc.invalidateQueries({ queryKey: ['owner'] });
          if (res.totpSecret) {
            setRevealedTotp({ staff: res.staff, secret: res.totpSecret });
          } else {
            pushToast({ title: `Updated ${res.staff.display_name}`, tone: 'ok' });
          }
        }}
      />

      <SetStaffPasswordModal
        staff={passwordTarget}
        onClose={() => setPasswordTarget(null)}
        onSaved={() => {
          const name = passwordTarget?.display_name ?? 'staff account';
          setPasswordTarget(null);
          qc.invalidateQueries({ queryKey: ['staff-users'] });
          pushToast({ title: `Password updated for ${name}`, tone: 'ok' });
        }}
      />

      <TotpSecretModal
        revealed={revealedTotp}
        onClose={() => setRevealedTotp(null)}
      />

      <ConfirmDialog
        tone="day"
        open={deleteTarget !== null}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title={`Delete ${deleteTarget?.display_name ?? 'staff account'}?`}
        body={`${deleteTarget?.display_name ?? 'They'} (${deleteTarget?.actor ?? ''}) will be signed out immediately and lose staff access.`}
        confirmLabel="Delete staff account"
        onConfirm={() => {
          if (deleteTarget) del.mutate(deleteTarget.id);
          setDeleteTarget(null);
        }}
      />
    </div>
  );
}

function RoleCheckboxes({
  selected,
  onChange,
  lockOwner = false,
}: {
  selected: StaffRole[];
  onChange: (next: StaffRole[]) => void;
  lockOwner?: boolean;
}) {
  const toggle = (role: StaffRole) => {
    if (lockOwner && role === 'owner') return;
    onChange(selected.includes(role) ? selected.filter((r) => r !== role) : [...selected, role]);
  };
  return (
    <fieldset className="space-y-2">
      <legend className="field-label">Roles</legend>
      <div className="space-y-1.5">
        {ROLE_INFO.map((item) => {
          const checked = selected.includes(item.role);
          const locked = lockOwner && item.role === 'owner';
          return (
            <label
              key={item.role}
              className={cn(
                'flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2 text-sm transition-colors',
                checked ? 'border-accent bg-accent-soft/35' : 'border-line bg-surface hover:bg-surface-2/60',
              )}
            >
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 shrink-0 rounded accent-[var(--accent)]"
                checked={checked}
                disabled={locked}
                onChange={() => toggle(item.role)}
              />
              <span className="min-w-0">
                <span className="block font-medium text-ink">{item.label}</span>
                <span className="block text-xs text-ink-2">{item.description}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function CreateStaffModal({
  open,
  requireOwnerRole,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  requireOwnerRole: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (res: { staff: StaffUser; totpSecret?: string }) => void;
}) {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [phone, setPhone] = useState('');
  const [roles, setRoles] = useState<StaffRole[]>(requireOwnerRole ? ['owner'] : ['counsellor']);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [totp, setTotp] = useState(false);

  const isPveUser = username.includes('@') && !username.toLowerCase().endsWith('@staff');

  const create = useMutation({
    mutationFn: () =>
      proxmoxApi.createStaffUser({
        username: username.trim().toLowerCase(),
        displayName: displayName.trim(),
        phone: phone.trim() || null,
        roles,
        password: password || undefined,
        totp,
      }),
    onSuccess: (res) => onCreated(res),
  });

  const handleOpenChange = (next: boolean) => {
    onOpenChange(next);
    if (next) {
      setUsername('');
      setDisplayName('');
      setPhone('');
      setRoles(requireOwnerRole ? ['owner'] : ['counsellor']);
      setPassword('');
      setShowPassword(false);
      setTotp(false);
      create.reset();
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <Modal open={open} onOpenChange={handleOpenChange} title="Add staff member">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="staff-username" className="field-label">
              Username
            </label>
            <input
              id="staff-username"
              className="field data"
              placeholder="priya or instructor@pve"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value.toLowerCase())}
              required
            />
            <p className="mt-1 text-xs text-ink-2">
              Short handle (signs in directly) or an existing <span className="data">@pve</span> / <span className="data">@pam</span> user.
            </p>
          </div>
          <div>
            <label htmlFor="staff-display-name" className="field-label">
              Display name
            </label>
            <input
              id="staff-display-name"
              className="field"
              placeholder="Priya Sharma"
              maxLength={80}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              required
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="staff-phone" className="field-label">
              WhatsApp number <span className="font-normal text-ink-2">(for password reset)</span>
            </label>
            <input
              id="staff-phone"
              type="tel"
              className="field data"
              placeholder="+91 98000 00000"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="staff-password" className="field-label">
              Initial password {isPveUser && <span className="font-normal text-ink-2">(optional)</span>}
            </label>
            <div className="relative">
              <input
                id="staff-password"
                type={showPassword ? 'text' : 'password'}
                className="field pr-10"
                autoComplete="new-password"
                minLength={8}
                maxLength={200}
                placeholder={isPveUser ? 'Uses Proxmox password' : 'At least 8 characters'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required={!isPveUser}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
              >
                {showPassword ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
              </button>
            </div>
          </div>
        </div>

        <RoleCheckboxes selected={roles} onChange={setRoles} lockOwner={requireOwnerRole} />

        {!isPveUser && (
          <label className="flex items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              className="h-4 w-4 rounded accent-[var(--accent)]"
              checked={totp}
              onChange={(e) => setTotp(e.target.checked)}
            />
            Require 2-factor authenticator code (secret shown once after creating)
          </label>
        )}

        {create.isError && <Alert>{explain(create.error)}</Alert>}

        <div className="flex justify-end gap-2">
          <Dialog.Close asChild>
            <Button type="button">Cancel</Button>
          </Dialog.Close>
          <Button
            type="submit"
            variant="primary"
            disabled={create.isPending || !username.trim() || !displayName.trim() || roles.length === 0 || (!isPveUser && password.length < 8)}
          >
            {create.isPending && <Loader2 className="animate-spin" />}
            Create staff account
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function EditStaffModal({
  staff,
  onClose,
  onSaved,
}: {
  staff: StaffUser | null;
  onClose: () => void;
  onSaved: (res: { staff: StaffUser; totpSecret?: string }) => void;
}) {
  const [displayName, setDisplayName] = useState('');
  const [phone, setPhone] = useState('');
  const [roles, setRoles] = useState<StaffRole[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [totpChange, setTotpChange] = useState<'keep' | 'enable' | 'disable'>('keep');

  const [prevId, setPrevId] = useState<number | null>(null);
  if (staff && staff.id !== prevId) {
    setPrevId(staff.id);
    setDisplayName(staff.display_name);
    setPhone(staff.phone ? `+${staff.phone}` : '');
    setRoles(staff.roles);
    setEnabled(staff.enabled);
    setTotpChange('keep');
  }
  if (!staff && prevId !== null) setPrevId(null);

  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.updateStaffUser(staff!.id, {
        displayName: displayName.trim(),
        phone: phone.trim() || null,
        roles,
        enabled,
        ...(totpChange === 'enable' ? { totp: true } : totpChange === 'disable' ? { totp: false } : {}),
      }),
    onSuccess: (res) => onSaved(res),
  });

  const isPveLinked = Boolean(staff?.username.includes('@'));

  return (
    <Modal
      open={staff !== null}
      onOpenChange={(o) => {
        if (!o) {
          save.reset();
          onClose();
        }
      }}
      title={staff ? `Edit ${staff.display_name}` : 'Edit staff member'}
    >
      {staff && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="edit-staff-name" className="field-label">
                Display name
              </label>
              <input
                id="edit-staff-name"
                className="field"
                maxLength={80}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
              />
            </div>
            <div>
              <label htmlFor="edit-staff-phone" className="field-label">
                WhatsApp number
              </label>
              <input
                id="edit-staff-phone"
                type="tel"
                className="field data"
                placeholder="+91 98000 00000"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </div>
          </div>

          <RoleCheckboxes selected={roles} onChange={setRoles} />

          <div className="space-y-2 border-t border-line pt-3">
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                className="h-4 w-4 rounded accent-[var(--accent)]"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              Account enabled (uncheck to suspend sign-in and end active sessions)
            </label>

            {!isPveLinked && (
              staff.has_totp ? (
                <label className="flex items-center gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded accent-[var(--accent)]"
                    checked={totpChange === 'disable'}
                    onChange={(e) => setTotpChange(e.target.checked ? 'disable' : 'keep')}
                  />
                  Remove 2-factor authenticator requirement
                </label>
              ) : (
                <label className="flex items-center gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded accent-[var(--accent)]"
                    checked={totpChange === 'enable'}
                    onChange={(e) => setTotpChange(e.target.checked ? 'enable' : 'keep')}
                  />
                  Enable 2-factor authenticator (generates a new secret)
                </label>
              )
            )}
          </div>

          {save.isError && <Alert>{explain(save.error)}</Alert>}

          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button type="button">Cancel</Button>
            </Dialog.Close>
            <Button type="submit" variant="primary" disabled={save.isPending || !displayName.trim() || roles.length === 0}>
              {save.isPending && <Loader2 className="animate-spin" />}
              Save changes
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function SetStaffPasswordModal({
  staff,
  onClose,
  onSaved,
}: {
  staff: StaffUser | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);

  const save = useMutation({
    mutationFn: () => proxmoxApi.setStaffPassword(staff!.id, password),
    onSuccess: () => {
      setPassword('');
      onSaved();
    },
  });

  return (
    <Modal
      open={staff !== null}
      onOpenChange={(o) => {
        if (!o) {
          setPassword('');
          setShow(false);
          save.reset();
          onClose();
        }
      }}
      title={staff ? `Set password for ${staff.display_name}` : 'Set password'}
    >
      {staff && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <p className="text-sm text-ink-2">
            Sets a new app password for <span className="data font-medium text-ink">{staff.username}</span> and signs out their active sessions.
          </p>
          <div>
            <label htmlFor="set-staff-pw" className="field-label">
              New password
            </label>
            <div className="relative">
              <input
                id="set-staff-pw"
                type={show ? 'text' : 'password'}
                className="field pr-10"
                autoComplete="new-password"
                minLength={8}
                maxLength={200}
                placeholder="At least 8 characters"
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button
                type="button"
                onClick={() => setShow((v) => !v)}
                aria-label={show ? 'Hide password' : 'Show password'}
                className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
              >
                {show ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
              </button>
            </div>
          </div>
          {save.isError && <Alert>{explain(save.error)}</Alert>}
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button type="button">Cancel</Button>
            </Dialog.Close>
            <Button type="submit" variant="primary" disabled={save.isPending || password.length < 8}>
              {save.isPending && <Loader2 className="animate-spin" />}
              Save password
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function TotpSecretModal({
  revealed,
  onClose,
}: {
  revealed: { staff: StaffUser; secret: string } | null;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <Modal
      open={revealed !== null}
      onOpenChange={(o) => {
        if (!o) {
          setCopied(false);
          onClose();
        }
      }}
      title={revealed ? `2FA secret for ${revealed.staff.display_name}` : '2FA authenticator secret'}
    >
      {revealed && (
        <div className="space-y-4">
          <p className="rounded-md bg-warn-soft px-3 py-2.5 text-sm text-warn-ink">
            This authenticator key is shown only once. Enter it in {revealed.staff.display_name}’s authenticator app (Google Authenticator, Ente Auth, 1Password) before closing.
          </p>
          <div>
            <p className="field-label">Setup key (Base32)</p>
            <p className="data select-all break-all rounded-md border border-line bg-surface-2 px-3 py-2.5 text-sm font-semibold text-ink">
              {revealed.secret}
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              onClick={async () => {
                const ok = await copyText(revealed.secret);
                if (ok) {
                  setCopied(true);
                  pushToast({ title: 'Copied 2FA setup key', tone: 'ok' });
                }
              }}
            >
              {copied ? <Check className="text-ok motion-safe:animate-check-pop" aria-hidden /> : <Copy aria-hidden />}
              {copied ? 'Copied' : 'Copy secret'}
            </Button>
            <Button type="button" variant="primary" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
