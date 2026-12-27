import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import {
  ClipboardPaste,
  ExternalLink,
  Hand,
  Keyboard,
  Loader2,
  Maximize2,
  Minimize2,
  MousePointer,
  Play,
  RefreshCw,
  X,
} from 'lucide-react';
import { ConsoleViewport, ConsoleZoomControls } from '@/components/console-viewport';
import { ActionError, ConfirmDialog, CopyBadge, MachineActions, MachineStatus } from '@/components/machine';
import { cn } from '@/lib/utils';
import { DockedNotes, NotesToggle } from '@/components/notes';
import { notesForPool, useNotes } from '@/lib/notes';
import { Button } from '@/components/ui/button';
import {
  CONSOLE_STRIP_KEYS,
  sendConsoleSpecialKey,
  typeTextIntoConsole,
  type ConsoleIframeLike,
} from '@/lib/console-keys';
import { toggleConsoleKeyboard, useConsoleZoom, useVisualViewportHeight } from '@/lib/console-zoom';
import { useLabNetworks, useMachineAction, useMachines } from '@/lib/lab';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { Machine } from '@/types/proxmox';

export default function Console() {
  const { node = '', type = 'qemu', vmid = '' } = useParams();
  const [params] = useSearchParams();
  const machines = useMachines();
  const m =
    machines.data?.find((x) => x.vmid === Number(vmid) && (x.node === node || x.pveNode === node)) ??
    machines.data?.find((x) => x.vmid === Number(vmid));

  useEffect(() => {
    document.title = `${m?.name ?? params.get('name') ?? `VM ${vmid}`} · Console`;
  }, [m?.name, params, vmid]);

  if (machines.isError) {
    return (
      <Shell>
        <p>{explain(machines.error)}</p>
        <Button variant="night" onClick={() => machines.refetch()}>
          Try again
        </Button>
      </Shell>
    );
  }
  if (!m) {
    return (
      <Shell>
        {machines.isLoading ? (
          <span className="flex items-center gap-2">
            <Loader2 className="h-5 w-5 animate-spin" /> Connecting…
          </span>
        ) : (
          <p>
            Machine{' '}
            <span className="data">
              {type === 'lxc' ? 'CT' : 'VM'} {vmid}
            </span>{' '}
            on <span className="data">{node}</span> isn’t in your lab.
          </p>
        )}
      </Shell>
    );
  }
  return <ConsoleView m={m} />;
}

// noVNC keeps `noVNC_loading` on its <html> until its app has started; give a slow phone this long.
const STUCK_AFTER_MS = 20_000;

function ConsoleView({ m }: { m: Machine }) {
  const act = useMachineAction(m);
  const networks = useLabNetworks([m]);
  const net = m.pool ? networks.data?.[m.pool] : undefined;
  const ip = net?.machines[m.name] ?? null;
  const prefix = net?.cidr.split('/')[1] ?? null;
  const navigate = useNavigate();
  const up = m.status === 'running' || m.status === 'paused';
  const [reconnects, setReconnects] = useState(0);
  const [full, setFull] = useState(false);
  const [stuck, setStuck] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const zoom = useConsoleZoom();
  const notes = notesForPool(useNotes(), m.pool);
  const [notesOpen, setNotesOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [typeOpen, setTypeOpen] = useState(false);
  const vvh = useVisualViewportHeight();
  const reconnect = () => setReconnects((n) => n + 1);

  useEffect(() => {
    const h = () => setFull(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', h);
    return () => document.removeEventListener('fullscreenchange', h);
  }, []);

  // Safety net: noVNC's startup once hung on Android Chrome (WebCodecs probe; the backend's console proxy now hides VideoDecoder).
  // Same origin, so look inside and offer a way out. Only noVNC pages carry the class; xterm.js is never flagged.
  useEffect(() => {
    setStuck(null);
    if (!up) return;
    const t = setTimeout(() => {
      const doc = frame.current?.contentDocument;
      if (!doc || (doc.readyState === 'complete' && !doc.documentElement.classList.contains('noVNC_loading'))) return;
      const error = doc.getElementById('noVNC_fallback_errormsg')?.textContent?.trim();
      setStuck(error ? `noVNC reported: ${error}.` : 'It stayed on the loading screen.');
    }, STUCK_AFTER_MS);
    return () => clearTimeout(t);
  }, [up, m.status, reconnects]);

  return (
    <div
      className="night flex h-dvh flex-col overflow-hidden bg-night text-night-ink"
      style={vvh ? { height: `${vvh}px` } : undefined}
    >
      <header className="flex shrink-0 flex-col gap-2 border-b border-night-line px-3 py-1.5 sm:px-4 sm:py-2">
        <div className="flex items-center justify-between gap-2 sm:gap-4">
          {/* Phones group name + status on row 1 and copyable IP on row 2 so everything fits cleanly at 360px. */}
          <div className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-3">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-medium leading-tight">{m.name}</span>
              <MachineStatus m={m} pending={act.pending} className="shrink-0 text-xs text-night-ink-2 sm:hidden" />
            </div>
            {ip && <CopyBadge tone="night" value={ip} display={`${ip}${prefix ? `/${prefix}` : ''}`} className="w-fit max-w-full" />}
            <span className="data hidden min-w-0 truncate text-xs text-night-ink-2 lg:inline">
              {m.type === 'qemu' ? 'VM' : 'CT'} {m.vmid} · {m.node}
            </span>
            <MachineStatus m={m} pending={act.pending} className="hidden shrink-0 text-sm text-night-ink-2 sm:inline-flex" />
          </div>
          <div className="flex shrink-0 items-center gap-0.5 sm:gap-1 [@media(pointer:coarse)]:[&_button]:h-9 [@media(pointer:coarse)]:[&_button]:min-w-9">
            {notes.length > 0 && <NotesToggle open={notesOpen} onToggle={() => setNotesOpen((o) => !o)} className="sm:mr-1" />}
            <MachineActions m={m} act={act} tone="night" compact="sm" />
            <span className="mx-1 hidden h-5 w-px bg-night-line sm:inline-block" aria-hidden />
            <Button
              size="sm"
              variant={keysOpen ? 'night-active' : 'night-ghost'}
              disabled={!up}
              onClick={() => setKeysOpen((o) => !o)}
              aria-pressed={keysOpen}
              aria-controls="console-key-bar"
              title={keysOpen ? 'Hide special keys' : 'Show special keys (Esc, Tab, Ctrl+Alt+Del)'}
              className="hidden gap-1.5 px-2.5 sm:inline-flex"
            >
              <Keyboard />
              <span className="max-md:sr-only">Keys</span>
            </Button>
            <Button
              size="sm"
              variant="night-ghost"
              disabled={!up}
              onClick={() => setTypeOpen(true)}
              title="Paste or type text into console"
              className="hidden gap-1.5 px-2.5 sm:inline-flex"
            >
              <ClipboardPaste />
              <span className="max-md:sr-only">Type</span>
            </Button>
            <ConsoleZoomControls controller={zoom} disabled={!up} className="hidden sm:flex" />
            <span className="mx-1 h-5 w-px bg-night-line" aria-hidden />
            <Button
              size="icon"
              variant="night-ghost"
              className={cn(!up && 'max-sm:hidden')}
              disabled={!up}
              onClick={reconnect}
              aria-label="Reconnect console"
              title="Reconnect console"
            >
              <RefreshCw />
            </Button>
            {document.fullscreenEnabled && (
              <Button
                size="icon"
                variant="night-ghost"
                className="hidden sm:inline-flex"
                onClick={() =>
                  document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()
                }
                aria-label={full ? 'Exit full screen' : 'Full screen'}
                title={full ? 'Exit full screen' : 'Full screen'}
              >
                {full ? <Minimize2 /> : <Maximize2 />}
              </Button>
            )}
            {/* Only a window the lab opened can close itself; otherwise go back to the lab. */}
            <Button
              size="icon"
              variant="night-ghost"
              onClick={() => (window.opener ? window.close() : navigate('/dashboard'))}
              aria-label={window.opener ? 'Close window' : 'Back to lab'}
              title={window.opener ? 'Close window' : 'Back to lab'}
            >
              <X />
            </Button>
          </div>
        </div>
        {act.error && <ActionError act={act} tone="night" />}
      </header>

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
        <main className="relative min-h-0 min-w-0 flex-1 bg-black">
          {up ? (
            <>
              <ConsoleViewport
                m={m}
                src={proxmoxApi.consoleUrl(m)}
                frameKey={`${m.status}-${reconnects}`}
                frameRef={frame}
                controller={zoom}
              />
              {stuck && (
                <div role="alert" className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-5 bg-night px-6 text-center">
                  <div className="max-w-sm space-y-1.5">
                    <p className="font-medium text-night-ink">The console for {m.name} didn’t start.</p>
                    <p className="text-sm text-night-ink-2">
                      {stuck} Reload it, or open the console as its own page; that works on browsers that won’t run it here.
                    </p>
                  </div>
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button variant="night" onClick={reconnect}>
                      <RefreshCw /> Reload console
                    </Button>
                    <Button variant="night-ghost" asChild>
                      <a href={proxmoxApi.consoleUrl(m)}>
                        <ExternalLink /> Open on its own
                      </a>
                    </Button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
              <p className="text-night-ink-2">
                <span className="font-medium text-night-ink">{m.name}</span> is {act.pending ? 'starting' : 'powered off'}.
              </p>
              <Button variant="night" disabled={act.pending !== null} onClick={() => act.run('start')}>
                {act.pending ? <Loader2 className="animate-spin" /> : <Play />}
                {act.pending ? 'Starting…' : `Start ${m.name}`}
              </Button>
            </div>
          )}
        </main>
        {/* Bottom drawer on portrait phones (<sm), side sheet on landscape/tablets (sm..lg), docked column on desktop (lg+). */}
        <div
          className={cn(
            'relative z-30 shrink-0 border-t border-night-line bg-night sm:max-lg:absolute sm:max-lg:inset-y-0 sm:max-lg:right-0 sm:max-lg:w-[min(24rem,85vw)] sm:max-lg:border-l sm:max-lg:border-t-0',
            notesOpen && notes.length > 0 ? 'h-[clamp(9rem,50%,20rem)] max-h-full sm:max-lg:h-auto lg:contents' : 'hidden',
          )}
        >
          <DockedNotes notes={notes} open={notesOpen} onClose={() => setNotesOpen(false)} />
        </div>
      </div>

      {up && (
        <ConsoleSpecialKeyBar
          machineName={m.name}
          isQemu={m.type === 'qemu'}
          desktopOpen={keysOpen}
          frameRef={frame}
        />
      )}

      {up && (
        <footer className="flex shrink-0 items-center justify-between gap-1.5 border-t border-night-line bg-night px-3 pb-[max(0.375rem,env(safe-area-inset-bottom))] pt-1.5 sm:hidden">
          <div className="flex items-center gap-1">
            {notes.length > 0 && <NotesToggle open={notesOpen} onToggle={() => setNotesOpen((o) => !o)} className="h-9" />}
            <Button
              size="sm"
              variant="night"
              onClick={() => toggleConsoleKeyboard(frame.current)}
              aria-label="Toggle on-screen keyboard"
              title="Toggle on-screen keyboard"
              className="h-9 gap-1.5 px-2.5 max-[420px]:w-9 max-[420px]:px-0"
            >
              <Keyboard className="h-4 w-4" />
              <span className="max-[420px]:sr-only">Keyboard</span>
            </Button>
            <Button
              size="sm"
              variant="night"
              onClick={() => setTypeOpen(true)}
              aria-label="Paste or type text into console"
              title="Paste or type text into console"
              className={cn('h-9 gap-1.5 px-2.5', zoom.isZoomed && 'max-[400px]:w-9 max-[400px]:px-0')}
            >
              <ClipboardPaste className="h-4 w-4" />
              <span className={zoom.isZoomed ? 'max-[400px]:sr-only' : undefined}>Type</span>
            </Button>
            {zoom.isZoomed && (
              <Button
                size="sm"
                variant={zoom.panMode ? 'night-active' : 'night'}
                onClick={zoom.togglePanMode}
                aria-pressed={zoom.panMode}
                aria-label={zoom.panMode ? 'Pan drag mode active' : 'Cursor touch mode active'}
                className="h-9 gap-1.5 px-2.5 max-[420px]:w-9 max-[420px]:px-0"
              >
                {zoom.panMode ? <Hand className="h-4 w-4" /> : <MousePointer className="h-4 w-4" />}
                <span className="max-[420px]:sr-only">{zoom.panMode ? 'Pan' : 'Cursor'}</span>
              </Button>
            )}
          </div>
          <div className="flex items-center gap-1">
            <ConsoleZoomControls controller={zoom} showPan={false} />
            {document.fullscreenEnabled && (
              <Button
                size="icon"
                variant="night"
                className="h-9 w-9"
                onClick={() =>
                  document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()
                }
                aria-label={full ? 'Exit full screen' : 'Full screen'}
                title={full ? 'Exit full screen' : 'Full screen'}
              >
                {full ? <Minimize2 /> : <Maximize2 />}
              </Button>
            )}
          </div>
        </footer>
      )}

      <ConsoleTypeDialog
        open={typeOpen && up}
        onOpenChange={setTypeOpen}
        machineName={m.name}
        frameRef={frame}
      />
    </div>
  );
}

function ConsoleSpecialKeyBar({
  machineName,
  isQemu,
  desktopOpen,
  frameRef,
}: {
  machineName: string;
  isQemu: boolean;
  desktopOpen: boolean;
  frameRef: RefObject<HTMLIFrameElement>;
}) {
  const [ctrl, setCtrl] = useState(false);
  const [alt, setAlt] = useState(false);
  const [confirmCad, setConfirmCad] = useState(false);

  const clearMods = useCallback(() => {
    setCtrl(false);
    setAlt(false);
  }, []);

  // When Ctrl or Alt is latched, intercept the very next keystroke typed into the same-origin console iframe.
  useEffect(() => {
    if (!ctrl && !alt) return;
    const doc = frameRef.current?.contentDocument;
    if (!doc) return;
    let handledKeydown = false;

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'Unidentified' ||
        e.key === 'Process' ||
        e.key === 'Control' ||
        e.key === 'Alt' ||
        e.key === 'Shift' ||
        e.key === 'Meta'
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      handledKeydown = true;
      sendConsoleSpecialKey(frameRef.current, e.key, { ctrl, alt });
      clearMods();
    };

    const onBeforeInput = (e: InputEvent) => {
      if (handledKeydown) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const chars = e.data ? Array.from(e.data) : [];
      const ch = chars[chars.length - 1];
      if (!ch) return;
      e.preventDefault();
      e.stopPropagation();
      sendConsoleSpecialKey(frameRef.current, ch, { ctrl, alt });
      clearMods();
    };

    doc.addEventListener('keydown', onKeyDown, true);
    doc.addEventListener('beforeinput', onBeforeInput, true);
    return () => {
      doc.removeEventListener('keydown', onKeyDown, true);
      doc.removeEventListener('beforeinput', onBeforeInput, true);
    };
  }, [ctrl, alt, frameRef, clearMods]);

  const keys = CONSOLE_STRIP_KEYS.filter((k) => !k.qemuOnly || isQemu);
  const keyBase =
    'data inline-flex h-8 min-w-[2.25rem] shrink-0 select-none items-center justify-center gap-1.5 rounded-control border px-2.5 text-xs font-medium transition-colors duration-150 motion-safe:active:scale-[0.97] [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:min-w-9';

  return (
    <>
      <div
        id="console-key-bar"
        role="toolbar"
        aria-label="Console special keys"
        className={cn('shrink-0 border-t border-night-line bg-night-2', !desktopOpen && 'sm:hidden')}
      >
        <div className="scroll-fade-x flex items-center gap-1.5 overflow-x-auto px-3 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <button
            type="button"
            aria-pressed={ctrl}
            title={ctrl ? 'Ctrl latched for next key — tap to release' : 'Latch Ctrl for next key'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setCtrl((v) => !v)}
            className={cn(
              keyBase,
              ctrl
                ? 'border-night-accent bg-night-3 text-night-ink ring-1 ring-night-accent/40'
                : 'border-night-line bg-night text-night-ink-2 hover:bg-night-3 hover:text-night-ink',
            )}
          >
            <span
              aria-hidden
              className={cn('h-1.5 w-1.5 rounded-full', ctrl ? 'bg-night-accent' : 'bg-night-line')}
            />
            Ctrl
          </button>
          <button
            type="button"
            aria-pressed={alt}
            title={alt ? 'Alt latched for next key — tap to release' : 'Latch Alt for next key'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAlt((v) => !v)}
            className={cn(
              keyBase,
              alt
                ? 'border-night-accent bg-night-3 text-night-ink ring-1 ring-night-accent/40'
                : 'border-night-line bg-night text-night-ink-2 hover:bg-night-3 hover:text-night-ink',
            )}
          >
            <span
              aria-hidden
              className={cn('h-1.5 w-1.5 rounded-full', alt ? 'bg-night-accent' : 'bg-night-line')}
            />
            Alt
          </button>

          <span className="mx-0.5 h-4 w-px shrink-0 bg-night-line" aria-hidden />

          {keys.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-label={item.ariaLabel ?? item.label}
              title={item.ariaLabel ?? item.label}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (item.confirm) {
                  clearMods();
                  setConfirmCad(true);
                  return;
                }
                sendConsoleSpecialKey(frameRef.current, item.id, { ctrl, alt });
                clearMods();
              }}
              className={cn(
                keyBase,
                item.confirm
                  ? 'ml-1 border-night-danger/40 bg-night text-night-danger-ink hover:bg-night-danger-soft'
                  : 'border-night-line bg-night text-night-ink hover:bg-night-3',
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <ConfirmDialog
        tone="night"
        open={confirmCad}
        onOpenChange={setConfirmCad}
        title={`Send Ctrl+Alt+Del to ${machineName}?`}
        body="On Linux machines this usually starts an immediate reboot, and unsaved work in open programs is lost. On Windows it opens the sign-in or security screen."
        confirmLabel="Send Ctrl+Alt+Del"
        onConfirm={() => sendConsoleSpecialKey(frameRef.current, 'ctrl_alt_del')}
      />
    </>
  );
}

function ConsoleTypeDialog({
  open,
  onOpenChange,
  machineName,
  frameRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  machineName: string;
  frameRef: RefObject<ConsoleIframeLike>;
}) {
  const [text, setText] = useState('');
  const [pressEnter, setPressEnter] = useState(false);
  const [progress, setProgress] = useState<{ sent: number; total: number } | null>(null);
  const [stoppedNote, setStoppedNote] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sending = progress !== null;

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const cancelSending = () => {
    abortRef.current?.abort();
  };

  const handleOpenChange = (next: boolean) => {
    if (!next && sending) {
      abortRef.current?.abort();
    }
    if (next) {
      setStoppedNote(null);
    }
    onOpenChange(next);
  };

  const handleSend = async (e?: FormEvent) => {
    e?.preventDefault();
    if (sending || (!text && !pressEnter)) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setStoppedNote(null);
    let latestSent = 0;
    let latestTotal = 0;

    try {
      await typeTextIntoConsole(frameRef.current, text, {
        enter: pressEnter,
        signal: controller.signal,
        onProgress: (sent, total) => {
          latestSent = sent;
          latestTotal = total;
          setProgress({ sent, total });
        },
      });
      setProgress(null);
      setText('');
      onOpenChange(false);
    } catch (err) {
      setProgress(null);
      if (err instanceof Error && err.name === 'AbortError') {
        setStoppedNote(`Stopped after ${latestSent} of ${latestTotal} characters.`);
        return;
      }
      setStoppedNote('Could not send text to the console.');
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  };

  const pct = progress && progress.total > 0 ? Math.min(100, Math.round((progress.sent / progress.total) * 100)) : 0;

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim animate-fade" />
        <Dialog.Content
          aria-describedby="console-type-help"
          className="night fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-1.5rem)] w-[min(30rem,calc(100vw-1.5rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-night-line bg-night-2 p-5 text-night-ink shadow-pop animate-rise"
        >
          <div className="mb-3 flex items-start justify-between gap-3">
            <Dialog.Title className="text-base font-semibold leading-snug">
              Type text into {machineName}
            </Dialog.Title>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close dialog"
                className="-mr-1.5 -mt-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-control text-night-ink-2 transition-colors hover:bg-night-3 hover:text-night-ink"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSend} className="space-y-3.5">
            <div>
              <label htmlFor="console-type-textarea" className="mb-1.5 block text-sm font-medium text-night-ink">
                Paste or type a command to send to the console
              </label>
              <textarea
                id="console-type-textarea"
                rows={4}
                value={text}
                disabled={sending}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder="nmcli con show"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                className="data block w-full rounded-md border border-night-line bg-night px-3 py-2 text-sm text-night-ink placeholder:text-night-ink-2/50 focus:border-night-accent focus:outline-none disabled:opacity-60"
              />
            </div>

            <label className="flex select-none items-center gap-2.5 text-sm text-night-ink">
              <input
                type="checkbox"
                checked={pressEnter}
                disabled={sending}
                onChange={(e) => setPressEnter(e.target.checked)}
                className="h-4 w-4 rounded border-night-line bg-night"
              />
              <span>Press Enter at the end</span>
            </label>

            <p id="console-type-help" className="text-xs text-night-ink-2">
              Text is typed straight into the console. Don’t paste passwords here if your screen is shared.
            </p>

            {progress && (
              <div className="space-y-1.5" role="status" aria-live="polite">
                <div className="flex items-center justify-between text-xs text-night-ink-2">
                  <span>Sending to console…</span>
                  <span className="data">
                    {progress.sent} / {progress.total}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-night-3">
                  <div
                    className="h-full rounded-full bg-night-ink-2 transition-[width] duration-75"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            )}

            {stoppedNote && !progress && (
              <p role="status" className="text-xs text-warn">
                {stoppedNote}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              {sending ? (
                <Button type="button" variant="night" onClick={cancelSending}>
                  Cancel
                </Button>
              ) : (
                <>
                  <Dialog.Close asChild>
                    <Button type="button" variant="night">
                      Cancel
                    </Button>
                  </Dialog.Close>
                  <Button type="submit" variant="primary" disabled={!text && !pressEnter}>
                    Send to console
                  </Button>
                </>
              )}
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="night flex h-dvh flex-col items-center justify-center gap-4 bg-night px-6 text-center text-night-ink-2">
      {children}
    </div>
  );
}
