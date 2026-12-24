import { cn } from '@/lib/utils';

export type MeterTone = keyof typeof FILL;

const FILL = { calm: 'bg-ink-2', ok: 'bg-ok', warn: 'bg-warn', danger: 'bg-danger', active: 'bg-accent' } as const;

/**
 * A thin level bar. Always beside the number it draws, so it is hidden from screen readers.
 * Neutral by default: the accent colour is for actions and selection, not for quantities.
 */
export function Meter({ value, tone = 'calm', className }: { value: number; tone?: MeterTone; className?: string }) {
  const pct = Math.min(100, Math.max(0, Math.round((Number.isFinite(value) ? value : 0) * 100)));
  return (
    <span className={cn('block h-1.5 overflow-hidden rounded-full bg-surface-2 ring-1 ring-inset ring-line', className)} aria-hidden>
      <span className={cn('block h-full rounded-full transition-[width] duration-200', FILL[tone])} style={{ width: `${pct}%` }} />
    </span>
  );
}
