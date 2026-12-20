import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ExternalLink, Loader2, Maximize2, Minimize2, Play, RefreshCw, Smartphone, X } from 'lucide-react';
import { ActionError, MachineActions, MachineStatus } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { useMachineAction, useMachines } from '@/lib/lab';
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
  const navigate = useNavigate();
  const up = m.status === 'running' || m.status === 'paused';
  const [reconnects, setReconnects] = useState(0);
  const [full, setFull] = useState(false);
  const [stuck, setStuck] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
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
    <div className="night flex h-dvh flex-col bg-night text-night-ink">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-night-line py-1.5 pl-3 pr-1.5 sm:gap-x-4 sm:px-4 sm:py-2">
        {/* Phones stack name over status so both fit beside the controls. */}
        <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-baseline sm:gap-3">
          <span className="truncate font-medium leading-tight">{m.name}</span>
          <span className="data hidden text-xs text-night-ink-2 sm:inline">
            {m.type === 'qemu' ? 'VM' : 'CT'} {m.vmid} · {m.node}
          </span>
          <MachineStatus m={m} pending={act.pending} className="shrink-0 text-xs text-night-ink-2 sm:text-sm" />
        </div>
        <div className="flex items-center gap-1 max-sm:gap-0.5 [@media(pointer:coarse)]:[&_button]:h-10 [@media(pointer:coarse)]:[&_button]:min-w-10">
          <MachineActions m={m} act={act} tone="night" compact="sm" />
          <span className="mx-1 h-5 w-px bg-night-line max-sm:mx-0.5" aria-hidden />
          <Button
            size="icon"
            variant="night-ghost"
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
            onClick={() => (window.opener ? window.close() : navigate('/'))}
            aria-label={window.opener ? 'Close window' : 'Back to lab'}
            title={window.opener ? 'Close window' : 'Back to lab'}
          >
            <X />
          </Button>
        </div>
        {act.error && (
          <div className="w-full">
            <ActionError act={act} tone="night" />
          </div>
        )}
      </header>

      <main className="relative min-h-0 flex-1 bg-black">
        {up ? (
          <>
            <iframe
              ref={frame}
              key={`${m.status}-${reconnects}`}
              src={proxmoxApi.consoleUrl(m)}
              title={`Console: ${m.name}`}
              className="absolute inset-0 h-full w-full border-0"
              allow="fullscreen; clipboard-read; clipboard-write"
            />
            {stuck && (
              <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-5 bg-night px-6 text-center">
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
            <p className="pointer-events-none absolute inset-x-0 bottom-0 hidden items-center justify-center gap-2 border-t border-night-line bg-night px-4 py-2.5 text-sm text-night-ink-2 max-sm:portrait:flex">
              <Smartphone className="h-4 w-4 rotate-90" aria-hidden /> Turn your phone sideways for a larger console.
            </p>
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
