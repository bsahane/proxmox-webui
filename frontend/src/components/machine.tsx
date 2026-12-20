import { useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Loader2, MoreHorizontal, Play, Power, PowerOff, RotateCcw, RotateCw, History, AlertCircle, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ACTIONS, statusOf, usePublicSettings, type LabAction, type useMachineAction } from '@/lib/lab';
import type { Machine } from '@/types/proxmox';

type Tone = 'day' | 'night';
type Act = ReturnType<typeof useMachineAction>;

/* ── Status ─────────────────────────────────────────────────────────────── */

export function StatusDot({ className, busy }: { className: string; busy?: boolean }) {
  return (
    <span aria-hidden className="relative inline-flex h-2 w-2 shrink-0">
      {busy && <span className={cn('absolute inset-0 animate-ping rounded-full opacity-60', className)} />}
      <span className={cn('relative inline-flex h-2 w-2 rounded-full', className)} />
    </span>
  );
}

export function MachineStatus({ m, pending, className }: { m: Machine; pending: LabAction | null; className?: string }) {
  const s = statusOf(m, pending);
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <StatusDot className={s.dot} busy={s.busy} />
      {s.label}
    </span>
  );
}

/* ── Confirm dialog ─────────────────────────────────────────────────────── */

function SnapshotName() {
  const s = usePublicSettings();
  return <span className="data">{s.data?.labSnapshot ?? '…'}</span>;
}

const CONFIRM: Partial<Record<LabAction, (m: Machine) => { title: string; body: ReactNode }>> = {
  reset: (m) => ({
    title: `Reset ${m.name}?`,
    body: 'Like pressing the reset button: the machine restarts immediately and anything not saved to disk is lost. Disk contents stay.',
  }),
  stop: (m) => ({
    title: `Power off ${m.name}?`,
    body: 'Like pulling the power cord: the operating system gets no chance to shut down cleanly. Use Shut down unless the machine is stuck.',
  }),
  rebuild: (m) => ({
    title: `Rebuild ${m.name}?`,
    body: (
      <>
        The machine goes back to its <SnapshotName /> snapshot. Everything you changed on it since
        then is erased, and this can’t be undone.
      </>
    ),
  }),
};

export function ConfirmDialog({
  tone,
  open,
  onOpenChange,
  title,
  body,
  confirmLabel,
  onConfirm,
}: {
  tone: Tone;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
}) {
  const night = tone === 'night';
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim animate-fade" />
        <Dialog.Content
          className={cn(
            'fixed left-1/2 top-1/2 z-50 w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-lg p-6 shadow-pop animate-rise',
            night ? 'night border border-night-line bg-night-2 text-night-ink' : 'bg-surface text-ink',
          )}
        >
          <Dialog.Title className="text-lg font-semibold leading-snug">{title}</Dialog.Title>
          <Dialog.Description className={cn('mt-2 text-sm', night ? 'text-night-ink-2' : 'text-ink-2')}>
            {body}
          </Dialog.Description>
          <div className="mt-6 flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button variant={night ? 'night' : 'secondary'}>Cancel</Button>
            </Dialog.Close>
            <Button
              variant="danger"
              onClick={() => {
                onOpenChange(false);
                onConfirm();
              }}
            >
              {confirmLabel}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/* ── Actions ────────────────────────────────────────────────────────────── */

/**
 * Start / Shut down as the visible primary action; Reboot, Reset, Power off and Rebuild in the overflow menu.
 * Destructive ones ask first.
 */
/** compact: true hides the primary label always, 'sm' only below the sm breakpoint. */
export function MachineActions({
  m,
  act,
  tone = 'day',
  compact,
  startDisabled,
  startDisabledReason,
}: {
  m: Machine;
  act: Act;
  tone?: Tone;
  compact?: boolean | 'sm';
  startDisabled?: boolean;
  startDisabledReason?: string;
}) {
  const [confirming, setConfirming] = useState<LabAction | null>(null);
  const night = tone === 'night';
  const running = m.status === 'running' || m.status === 'paused';
  const busy = act.pending !== null;

  const ask = (a: LabAction) => (CONFIRM[a] ? setConfirming(a) : act.run(a));
  const conf = confirming ? CONFIRM[confirming]!(m) : null;

  const item = cn(
    'flex cursor-default select-none items-center gap-2.5 rounded px-2.5 py-2 text-sm outline-none',
    night ? 'data-[highlighted]:bg-night-3' : 'data-[highlighted]:bg-surface-2',
    'data-[disabled]:opacity-40',
  );
  const primary = running ? 'shutdown' : 'start';
  const blockPrimary = !running && Boolean(startDisabled);

  return (
    <div className="flex items-center gap-1.5">
      <Button
        size="sm"
        variant={night ? 'night' : 'secondary'}
        disabled={busy || blockPrimary}
        title={blockPrimary ? startDisabledReason : undefined}
        onClick={() => ask(primary)}
      >
        {act.pending === primary ? <Loader2 className="animate-spin" /> : running ? <Power /> : <Play />}
        <span className={cn(compact === true && 'sr-only', compact === 'sm' && 'max-sm:sr-only')}>{ACTIONS[primary].label}</span>
      </Button>

      <Menu.Root>
        <Menu.Trigger asChild>
          <Button size="icon" variant={night ? 'night-ghost' : 'ghost'} disabled={busy} aria-label={`More actions for ${m.name}`}>
            <MoreHorizontal />
          </Button>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content
            align="end"
            sideOffset={6}
            className={cn(
              'z-50 min-w-[13rem] rounded-md p-1 shadow-pop animate-fade',
              night ? 'night border border-night-line bg-night-2 text-night-ink' : 'border border-line bg-surface text-ink',
            )}
          >
            <Menu.Item className={item} disabled={!running} onSelect={() => ask('reboot')}>
              <RotateCw className="h-4 w-4" /> Reboot
            </Menu.Item>
            {m.type === 'qemu' && (
              <Menu.Item className={item} disabled={!running} onSelect={() => ask('reset')}>
                <RotateCcw className="h-4 w-4" /> Reset
              </Menu.Item>
            )}
            <Menu.Item className={item} disabled={!running} onSelect={() => ask('stop')}>
              <PowerOff className="h-4 w-4" /> Power off
            </Menu.Item>
            <Menu.Separator className={cn('my-1 h-px', night ? 'bg-night-line' : 'bg-line')} />
            <Menu.Item className={cn(item, night ? 'text-night-danger' : 'text-danger')} onSelect={() => ask('rebuild')}>
              <History className="h-4 w-4" /> Rebuild from snapshot…
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>

      {conf && confirming && (
        <ConfirmDialog
          tone={tone}
          open
          onOpenChange={(o) => !o && setConfirming(null)}
          title={conf.title}
          body={conf.body}
          confirmLabel={ACTIONS[confirming].label}
          onConfirm={() => act.run(confirming)}
        />
      )}
    </div>
  );
}

/** Inline, dismissible error for the machine it belongs to. */
export function ActionError({ act, tone = 'day' }: { act: Act; tone?: Tone }) {
  if (!act.error) return null;
  return (
    <div
      role="alert"
      className={cn(
        'flex items-start gap-2 rounded-md px-3 py-2 text-sm',
        tone === 'night' ? 'bg-night-danger-soft text-night-ink' : 'bg-danger-soft text-danger',
      )}
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
      <span className="flex-1">{act.error}</span>
      <button onClick={act.clearError} className="opacity-70 hover:opacity-100" aria-label="Dismiss">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
