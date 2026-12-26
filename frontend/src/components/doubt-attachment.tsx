import { useRef, useState, type ChangeEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ImagePlus, Loader2, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { compressDoubtScreenshot } from '@/lib/academy';

export function DoubtAttachmentPicker({
  value,
  onChange,
  busy: externalBusy,
  error: externalError,
}: {
  value: string | null;
  onChange: (next: string | null) => void;
  busy?: boolean;
  error?: string | null;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [localBusy, setLocalBusy] = useState(false);
  const [localErr, setLocalErr] = useState<string | null>(null);

  const busy = Boolean(externalBusy || localBusy);
  const err = externalError ?? localErr;

  const onPick = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLocalErr(null);
    setLocalBusy(true);
    try {
      const dataUrl = await compressDoubtScreenshot(file);
      onChange(dataUrl);
    } catch (ex) {
      setLocalErr((ex as Error).message);
    } finally {
      setLocalBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2.5">
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="sr-only"
          onChange={onPick}
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          {busy ? <Loader2 className="animate-spin" /> : <ImagePlus aria-hidden />}
          {value ? 'Replace screenshot' : 'Attach screenshot'}
        </Button>
        <span className="text-xs text-ink-2">or paste a screenshot into the text box</span>
      </div>

      {err && (
        <p role="alert" className="text-xs text-danger">
          {err}
        </p>
      )}

      {value && (
        <div className="inline-flex items-start gap-2 rounded-md border border-line bg-surface p-2">
          <img
            src={value}
            alt="Screenshot preview"
            className="max-h-24 max-w-[14rem] rounded border border-line object-contain"
          />
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setLocalErr(null);
              onChange(null);
            }}
            aria-label="Remove attached screenshot"
          >
            <Trash2 aria-hidden /> Remove
          </Button>
        </div>
      )}
    </div>
  );
}

/** Clickable thumbnail inside a doubt message that opens full-size in an accessible lightbox dialog. */
export function DoubtMessageAttachment({ src }: { src: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mt-3 block overflow-hidden rounded-md border border-line bg-surface-2/40 p-1 text-left transition-colors hover:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        aria-label="View attached screenshot full size"
      >
        <img
          src={src}
          alt="Attached screenshot"
          className="max-h-60 max-w-full rounded object-contain"
        />
      </button>

      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim animate-fade" />
          <Dialog.Content
            aria-describedby={undefined}
            className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100vh-2rem)] w-[min(64rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-lg border border-line bg-surface p-3 text-ink shadow-pop animate-rise sm:p-4"
          >
            <div className="mb-2 flex items-center justify-between gap-3">
              <Dialog.Title className="text-sm font-semibold">Attached screenshot</Dialog.Title>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close screenshot"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </Dialog.Close>
            </div>
            <img src={src} alt="Attached screenshot full size" className="mx-auto max-h-[82vh] max-w-full rounded object-contain" />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
