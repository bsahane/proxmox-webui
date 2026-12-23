import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * Press-and-hold destructive confirmation button (adapted from 21ar/open-ui snippets/007 & shots/2034 Opal Hold to Commit).
 * Prevents accidental single-click data loss on irreversible operations (like VM snapshot rebuild or lab deletion)
 * while remaining 100% operable via pointer or keyboard (hold Enter or Space).
 */
export function HoldToConfirmButton({
  label,
  holdingLabel = 'Keep holding…',
  durationMs = 900,
  onConfirm,
  disabled,
  className,
}: {
  label: ReactNode;
  holdingLabel?: string;
  durationMs?: number;
  onConfirm: () => void;
  disabled?: boolean;
  className?: string;
}) {
  const [progress, setProgress] = useState(0);
  const [holding, setHolding] = useState(false);
  const rafRef = useRef<number | null>(null);
  const startRef = useRef<number>(0);
  const firedRef = useRef(false);

  const cancelHold = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setHolding(false);
    if (!firedRef.current) setProgress(0);
  }, []);

  const startHold = useCallback(() => {
    if (disabled || firedRef.current || rafRef.current !== null) return;
    setHolding(true);
    startRef.current = performance.now();

    const tick = (now: number) => {
      const pct = Math.min(1, (now - startRef.current) / durationMs);
      setProgress(pct);
      if (pct >= 1) {
        rafRef.current = null;
        firedRef.current = true;
        setHolding(false);
        onConfirm();
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [disabled, durationMs, onConfirm]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      if (!e.repeat) startHold();
    }
  };

  const onKeyUp = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      cancelHold();
    }
  };

  return (
    <button
      type="button"
      disabled={disabled}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        startHold();
      }}
      onPointerUp={cancelHold}
      onPointerCancel={cancelHold}
      onLostPointerCapture={cancelHold}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={cancelHold}
      aria-describedby="hold-confirm-hint"
      className={cn(
        'relative inline-flex h-9 select-none items-center justify-center gap-2 overflow-hidden whitespace-nowrap rounded-control border border-danger/45 bg-danger-fill px-4 text-sm font-medium text-on-danger shadow-sm transition-transform duration-150 motion-safe:active:scale-[0.985] disabled:pointer-events-none disabled:opacity-50',
        className,
      )}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0 left-0 bg-white/25"
        style={{
          width: `${Math.round(progress * 100)}%`,
          transition: holding ? 'none' : 'width 160ms ease-out',
        }}
      />
      <span className="relative z-10">{holding ? holdingLabel : label}</span>
      <span id="hold-confirm-hint" className="sr-only">
        Press and hold for one second to confirm this irreversible action.
      </span>
    </button>
  );
}
