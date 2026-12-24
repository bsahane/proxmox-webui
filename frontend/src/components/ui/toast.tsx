import { useEffect, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { dismissToast, useToastAnnouncement, useToasts, type ToastItem } from '@/lib/ui-store';
import { cn } from '@/lib/utils';

function ToastCard({ item }: { item: ToastItem }) {
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setLeaving(true), item.durationMs);
    return () => window.clearTimeout(timer);
  }, [item.durationMs]);
  // A timer, not animationend: a covered window pauses animations, and the toast must still go.
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => dismissToast(item.id), 150); // toast-out in index.css
    return () => window.clearTimeout(timer);
  }, [leaving, item.id]);

  const Icon =
    item.tone === 'ok'
      ? CheckCircle2
      : item.tone === 'warn'
        ? AlertTriangle
        : item.tone === 'danger'
          ? AlertCircle
          : Info;

  const iconClass =
    item.tone === 'ok'
      ? 'text-ok'
      : item.tone === 'warn'
        ? 'text-warn'
        : item.tone === 'danger'
          ? 'text-night-danger'
          : 'text-night-accent';

  return (
    <div
      data-state={leaving ? 'closed' : 'open'}
      className={cn(
        'night pointer-events-auto flex max-w-sm items-start gap-2.5 rounded-md border bg-night-2 px-3.5 py-2.5 text-sm text-night-ink shadow-pop animate-toast-in',
        item.tone === 'danger' ? 'border-night-danger/50' : 'border-night-line',
      )}
    >
      <Icon className={cn('mt-0.5 h-4 w-4 shrink-0 animate-check-pop', iconClass)} aria-hidden />
      <div className="min-w-0 flex-1 leading-snug">
        <p className="font-medium text-night-ink">{item.title}</p>
        {item.detail && <p className="data mt-0.5 truncate text-xs text-night-ink-2">{item.detail}</p>}
      </div>
      <button
        type="button"
        onClick={() => setLeaving(true)}
        aria-label="Dismiss notification"
        className="-mr-1 -mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-control text-night-ink-2 transition-colors hover:bg-night-3 hover:text-night-ink"
      >
        <X className="h-3.5 w-3.5" aria-hidden />
      </button>
    </div>
  );
}

/**
 * Non-intrusive toast stack + persistent ARIA live status region
 * (adapted from 21ar/open-ui snippets/078 & snippets/054 + Modern Web Guidance).
 */
export function ToastViewport() {
  const list = useToasts();
  const liveText = useToastAnnouncement();

  return (
    <>
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {liveText}
      </p>
      {list.length > 0 && (
        <div
          aria-hidden
          className="pointer-events-none fixed bottom-4 right-4 z-[60] flex flex-col items-end gap-2 max-sm:left-4 max-sm:items-stretch"
        >
          {list.map((item) => (
            <ToastCard key={item.id} item={item} />
          ))}
        </div>
      )}
    </>
  );
}
