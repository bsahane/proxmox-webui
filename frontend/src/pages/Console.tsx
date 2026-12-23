import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ExternalLink, Hand, Keyboard, Loader2, Maximize2, Minimize2, MousePointer, Play, RefreshCw, X } from 'lucide-react';
import { ConsoleViewport, ConsoleZoomControls } from '@/components/console-viewport';
import { ActionError, CopyBadge, MachineActions, MachineStatus } from '@/components/machine';
import { cn } from '@/lib/utils';
import { DockedNotes, NotesToggle } from '@/components/notes';
import { notesForPool, useNotes } from '@/lib/notes';
import { Button } from '@/components/ui/button';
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
  const vvh = useVisualViewportHeight();
  const reconnect = () => setReconnects((n) => n + 1);

  useEffect(() => {
    const h = () => setFull(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', h);
    return () => document.removeEventListener('fullscreenchange', h);
  }, []);

  // Safety net: noVNC's startup once hung on Android Chrome (WebCodecs probe; nginx now hides VideoDecoder).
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
            {notes.length > 0 && <NotesToggle open={notesOpen} onToggle={() => setNotesOpen((o) => !o)} className={cn('mr-1', up && 'max-sm:hidden')} />}
            <MachineActions m={m} act={act} tone="night" compact="sm" />
            <span className="mx-1 hidden h-5 w-px bg-night-line sm:inline-block" aria-hidden />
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

      <div className="relative flex min-h-0 flex-1">
        <main className="relative min-w-0 flex-1 bg-black">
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
        <DockedNotes notes={notes} open={notesOpen} onClose={() => setNotesOpen(false)} />
      </div>

      {up && (
        <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-night-line bg-night px-3 pb-[max(0.375rem,env(safe-area-inset-bottom))] pt-1.5 sm:hidden">
          <div className="flex items-center gap-1.5">
            {notes.length > 0 && <NotesToggle open={notesOpen} onToggle={() => setNotesOpen((o) => !o)} className="h-9" />}
            <Button
              size="sm"
              variant="night"
              onClick={() => toggleConsoleKeyboard(frame.current)}
              aria-label="Toggle on-screen keyboard"
              title="Toggle on-screen keyboard"
              className="h-9 gap-1.5 px-2.5"
            >
              <Keyboard className="h-4 w-4" />
              <span className={zoom.isZoomed ? 'max-[380px]:sr-only' : undefined}>Keyboard</span>
            </Button>
            {zoom.isZoomed && (
              <Button
                size="sm"
                variant={zoom.panMode ? 'night-active' : 'night'}
                onClick={zoom.togglePanMode}
                aria-pressed={zoom.panMode}
                className="h-9 gap-1.5 px-2.5"
              >
                {zoom.panMode ? <Hand className="h-4 w-4" /> : <MousePointer className="h-4 w-4" />}
                <span className={notes.length > 0 ? 'max-[380px]:sr-only' : undefined}>{zoom.panMode ? 'Pan' : 'Cursor'}</span>
              </Button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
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
    </div>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="night flex h-dvh flex-col items-center justify-center gap-4 bg-night px-6 text-center text-night-ink-2">
      {children}
    </div>
  );
}
