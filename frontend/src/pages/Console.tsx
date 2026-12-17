import { useEffect, useState, type ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Loader2, Maximize2, Minimize2, Play, RefreshCw, X } from 'lucide-react';
import { ActionError, MachineActions, MachineStatus } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { useMachineAction, useMachines } from '@/lib/lab';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { Machine } from '@/types/proxmox';

export default function Console() {
  const { node = '', type = 'qemu', vmid = '' } = useParams();
  const [params] = useSearchParams();
  const machines = useMachines();
  const m = machines.data?.find((x) => x.vmid === Number(vmid));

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

function ConsoleView({ m }: { m: Machine }) {
  const act = useMachineAction(m);
  const up = m.status === 'running' || m.status === 'paused';
  const [reconnects, setReconnects] = useState(0);
  const [full, setFull] = useState(false);

  useEffect(() => {
    const h = () => setFull(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', h);
    return () => document.removeEventListener('fullscreenchange', h);
  }, []);

  return (
    <div className="night flex h-screen flex-col bg-night text-night-ink">
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-night-line px-3 py-2 sm:px-4">
        <div className="flex min-w-0 items-baseline gap-3">
          <span className="truncate font-medium">{m.name}</span>
          <span className="data hidden text-xs text-night-ink-2 sm:inline">
            {m.type === 'qemu' ? 'VM' : 'CT'} {m.vmid} · {m.node}
          </span>
          <MachineStatus m={m} pending={act.pending} className="text-sm text-night-ink-2" />
        </div>
        <div className="ml-auto flex items-center gap-1">
          <MachineActions m={m} act={act} tone="night" />
          <span className="mx-1 h-5 w-px bg-night-line" aria-hidden />
          <Button
            size="icon"
            variant="night-ghost"
            disabled={!up}
            onClick={() => setReconnects((n) => n + 1)}
            aria-label="Reconnect console"
            title="Reconnect console"
          >
            <RefreshCw />
          </Button>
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
          <Button size="icon" variant="night-ghost" onClick={() => window.close()} aria-label="Close window" title="Close window">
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
          <iframe
            key={`${m.status}-${reconnects}`}
            src={proxmoxApi.consoleUrl(m)}
            title={`Console: ${m.name}`}
            className="absolute inset-0 h-full w-full border-0"
            allow="fullscreen; clipboard-read; clipboard-write"
          />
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
    <div className="night flex h-screen flex-col items-center justify-center gap-4 bg-night px-6 text-center text-night-ink-2">
      {children}
    </div>
  );
}
