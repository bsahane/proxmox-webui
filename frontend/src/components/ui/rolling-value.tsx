import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';

/**
 * Per-character rolling tabular readout (adapted from 21ar/open-ui snippets/107 Stepper Digit Roll
 * & snippets/105 Countdown Digit Fall/Replace).
 * Only character columns whose value changed animate vertically, while unchanged digits remain still
 * and assistive technologies read a single atomic string.
 */
export function RollingDigits({
  value,
  numericKey,
  className,
}: {
  value: string;
  /** Optional numeric value used to determine roll direction (up vs down). */
  numericKey?: number;
  className?: string;
}) {
  const prevValueRef = useRef(value);
  const prevNumRef = useRef(numericKey);
  const prevChars = prevValueRef.current;
  const dir =
    numericKey !== undefined && prevNumRef.current !== undefined && numericKey !== prevNumRef.current
      ? numericKey > prevNumRef.current
        ? 'up'
        : 'down'
      : 'down';

  useEffect(() => {
    prevValueRef.current = value;
    prevNumRef.current = numericKey;
  }, [value, numericKey]);

  const chars = [...value];
  const lenChanged = prevChars.length !== chars.length;

  return (
    <span className={cn('data inline-flex items-baseline', className)}>
      <span className="sr-only">{value}</span>
      <span aria-hidden className="inline-flex overflow-hidden leading-tight">
        {chars.map((ch, idx) => {
          const prevCh = lenChanged ? ch : prevChars[idx];
          const changed = prevCh !== ch && /\d/.test(ch);
          return (
            <span
              key={changed ? `${idx}-${ch}-${numericKey ?? value}` : `static-${idx}-${ch}`}
              className={cn(
                'inline-block',
                changed && (dir === 'up' ? 'motion-safe:animate-digit-up' : 'motion-safe:animate-digit-down'),
              )}
            >
              {ch === ' ' ? '\u00A0' : ch}
            </span>
          );
        })}
      </span>
    </span>
  );
}
