import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface SegmentedOption<T extends string | number> {
  value: T;
  label: ReactNode;
  ariaLabel?: string;
}

/**
 * Accessible segmented control with a smooth sliding selection pill
 * (adapted from 21ar/open-ui snippets/149 Canopi Date Mode Tabs & shots/2076 Tactile Tab).
 */
export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
  ariaLabelledBy,
  tone = 'day',
  size = 'md',
  mono = false,
  fullWidth = false,
  className,
}: {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  tone?: 'day' | 'night';
  size?: 'sm' | 'md';
  mono?: boolean;
  fullWidth?: boolean;
  className?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);
  const night = tone === 'night';

  const measure = useCallback(() => {
    const idx = options.findIndex((o) => o.value === value);
    const container = containerRef.current;
    const activeEl = idx >= 0 ? btnRefs.current[idx] : null;
    if (!container || !activeEl) {
      setPill(null);
      return;
    }
    setPill({
      left: activeEl.offsetLeft,
      width: activeEl.offsetWidth,
    });
  }, [options, value]);

  useLayoutEffect(() => {
    measure();
  }, [measure]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const cur = Math.max(0, options.findIndex((o) => o.value === value));
    const nextIdx =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? options.length - 1
          : (cur + (e.key === 'ArrowRight' ? 1 : options.length - 1)) % options.length;
    const next = options[nextIdx];
    if (!next) return;
    onChange(next.value);
    btnRefs.current[nextIdx]?.focus();
  };

  return (
    <div
      ref={containerRef}
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onKeyDown={onKeyDown}
      className={cn(
        'relative inline-flex select-none items-center gap-1 rounded-md border p-1',
        fullWidth && 'flex w-full',
        night ? 'border-night-line bg-night' : 'border-line bg-surface-2',
        className,
      )}
    >
      {pill && (
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-y-1 left-0 rounded-control border motion-safe:transition-[transform,width] motion-safe:duration-200 motion-safe:ease-[cubic-bezier(0.16,1,0.3,1)]',
            night ? 'border-night-accent bg-night-3 shadow-sm' : 'border-accent bg-surface shadow-sm',
          )}
          style={{
            width: `${pill.width}px`,
            transform: `translateX(${pill.left}px)`,
          }}
        />
      )}
      {options.map((opt, idx) => {
        const active = opt.value === value;
        return (
          <button
            key={String(opt.value)}
            ref={(el) => {
              btnRefs.current[idx] = el;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={opt.ariaLabel}
            tabIndex={active || (pill === null && idx === 0) ? 0 : -1}
            onClick={() => onChange(opt.value)}
            className={cn(
              'relative z-10 inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-control px-3 font-medium transition-colors duration-150 motion-safe:active:scale-[0.98]',
              fullWidth && 'flex-1',
              size === 'sm' ? 'h-7 text-xs sm:text-sm' : 'h-8 text-sm',
              mono && 'data',
              night
                ? active
                  ? 'text-night-ink'
                  : 'text-night-ink-2 hover:text-night-ink'
                : active
                  ? 'text-ink'
                  : 'text-ink-2 hover:text-ink',
              !pill &&
                active &&
                (night ? 'border border-night-accent bg-night-3' : 'border border-accent bg-surface shadow-sm'),
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
