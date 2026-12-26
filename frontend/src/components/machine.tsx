import { useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Menu from '@radix-ui/react-dropdown-menu';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Copy,
  History,
  Loader2,
  MoreHorizontal,
  Play,
  Power,
  PowerOff,
  RotateCcw,
  RotateCw,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { HoldToConfirmButton } from '@/components/ui/hold-button';
import { pushToast, useWhileOpen } from '@/lib/ui-store';
import { cn, copyText } from '@/lib/utils';
import { ACTIONS, statusOf, usePublicSettings, type LabAction, type useMachineAction } from '@/lib/lab';
import type { Machine } from '@/types/proxmox';

type Tone = 'day' | 'night';
type Act = ReturnType<typeof useMachineAction>;

/* ── Status ─────────────────────────────────────────────────────────────── */

export function StatusDot({ className, busy }: { className: string; busy?: boolean }) {
  // The busy pulse lands once more when a new state settles, so a machine that comes up in the background is noticed.
  const [settled, setSettled] = useState(className);
  const [landing, setLanding] = useState(false);
  if (!busy && settled !== className) {
    setSettled(className);
    setLanding(true);
  }
  return (
    <span aria-hidden className="relative inline-flex h-2 w-2 shrink-0">
      {busy && <span className={cn('absolute inset-0 animate-ping rounded-full opacity-60', className)} />}
      {!busy && landing && (
        <span
          key={className}
          onAnimationEnd={() => setLanding(false)}
          className={cn('absolute inset-0 animate-ping rounded-full opacity-60 [animation-iteration-count:1]', className)}
        />
      )}
      <span className={cn('relative inline-flex h-2 w-2 rounded-full transition-colors', className)} />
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

/** One-click copyable IP or FQDN badge for SSH / console convenience. */
export function CopyBadge({
  value,
  display,
  tone = 'day',
  className,
}: {
  value: string;
  display?: string;
  tone?: Tone;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const night = tone === 'night';

  return (
    <button
      type="button"
      onClick={async () => {
        const ok = await copyText(value);
        if (ok) {
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
          pushToast({ title: 'Copied to clipboard', detail: value, tone: 'ok', durationMs: 2000 });
        } else {
          pushToast({ title: 'Couldn’t copy automatically', detail: value, tone: 'warn' });
        }
      }}
      title={copied ? `Copied ${value}` : `Copy ${value}`}
      aria-label={copied ? `Copied ${value}` : `Copy ${value}`}
      className={cn(
        'data group inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs transition-[background-color,color,transform] duration-150 motion-safe:active:scale-[0.97]',
        copied
          ? night
            ? 'bg-night-3 text-ok'
            : 'bg-surface-2 text-ok'
          : night
            ? 'bg-night-3/70 text-night-ink-2 hover:bg-night-3 hover:text-night-ink'
            : 'bg-surface-2 text-ink-2 hover:text-ink',
        className,
      )}
    >
      <span>{display ?? value}</span>
      {copied ? (
        <Check className="h-3 w-3 shrink-0 text-ok motion-safe:animate-check-pop" aria-hidden />
      ) : (
        <Copy className="h-3 w-3 shrink-0 opacity-60 transition-opacity group-hover:opacity-100" aria-hidden />
      )}
    </button>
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
  holdToConfirm = false,
  onConfirm,
}: {
  tone: Tone;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  /** Require a deliberate 1s press-and-hold (or Space/Enter hold) for irreversible data-wiping actions. */
  holdToConfirm?: boolean;
  onConfirm: () => void;
}) {
  const night = tone === 'night';
  const fire = () => {
    if (!open) return; // already confirmed, still animating out
    onOpenChange(false);
    onConfirm();
  };
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim animate-fade" />
        <Dialog.Content
          className={cn(
            'fixed left-1/2 top-1/2 z-50 w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-lg border p-6 shadow-pop animate-rise',
            night ? 'night border-night-line bg-night-2 text-night-ink' : 'border-line bg-surface text-ink',
          )}
        >
          <div className="flex items-start gap-3">
            <span
              aria-hidden
              className={cn(
                'mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md',
                night ? 'bg-night-danger-soft text-night-danger-ink' : 'bg-danger-soft text-danger',
              )}
            >
              <AlertTriangle className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-lg font-semibold leading-snug">{title}</Dialog.Title>
              <Dialog.Description className={cn('mt-2 text-sm', night ? 'text-night-ink-2' : 'text-ink-2')}>
                {body}
              </Dialog.Description>
            </div>
          </div>
          <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
            <Dialog.Close asChild>
              <Button variant={night ? 'night' : 'secondary'}>Cancel</Button>
            </Dialog.Close>
            {holdToConfirm ? (
              <HoldToConfirmButton label={`Hold to ${confirmLabel.toLowerCase()}`} onConfirm={fire} />
            ) : (
              <Button variant="danger" onClick={fire}>
                {confirmLabel}
              </Button>
            )}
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
  rebuildDisabled,
  rebuildDisabledReason,
}: {
  m: Machine;
  act: Act;
  tone?: Tone;
  compact?: boolean | 'sm';
  startDisabled?: boolean;
  startDisabledReason?: string;
  rebuildDisabled?: boolean;
  rebuildDisabledReason?: string;
}) {
  const [confirming, setConfirming] = useState<LabAction | null>(null);
  const night = tone === 'night';
  const running = m.status === 'running' || m.status === 'paused';
  const busy = act.pending !== null;

  const ask = (a: LabAction) => (CONFIRM[a] ? setConfirming(a) : act.run(a));
  const asked = useWhileOpen(confirming !== null, confirming);
  const conf = asked ? CONFIRM[asked]!(m) : null;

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
              'menu-pop z-50 min-w-[13rem] rounded-md p-1 shadow-pop animate-pop',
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
            <Menu.Item
              className={cn(item, night ? 'text-night-danger' : 'text-danger')}
              disabled={Boolean(rebuildDisabled)}
              title={rebuildDisabled ? rebuildDisabledReason : undefined}
              onSelect={() => ask('rebuild')}
            >
              <History className="h-4 w-4" /> Rebuild from snapshot…
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>

      {conf && asked && (
        <ConfirmDialog
          tone={tone}
          open={confirming !== null}
          onOpenChange={(o) => !o && setConfirming(null)}
          title={conf.title}
          body={conf.body}
          confirmLabel={ACTIONS[asked].label}
          holdToConfirm={asked === 'rebuild'}
          onConfirm={() => act.run(asked)}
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
        'flex animate-fade items-start gap-2 rounded-md border px-3 py-2 text-sm',
        tone === 'night'
          ? 'border-night-danger/40 bg-night-danger-soft text-night-danger-ink'
          : 'border-danger/30 bg-danger-soft text-danger',
      )}
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
      <span className="flex-1">{act.error}</span>
      <button type="button" onClick={act.clearError} className="opacity-70 hover:opacity-100" aria-label="Dismiss">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
