import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { Button } from '@/components/ui/button';
import { formatPoints } from '@/lib/lab';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { PointLedgerEntry } from '@/types/proxmox';

/** Points added and taken away, newest first. */
export function PointsLedger({ entries, className }: { entries: PointLedgerEntry[]; className?: string }) {
  return (
    <div className={cn('overflow-auto rounded-md border border-line text-xs', className)}>
      <table className="w-full text-left">
        <thead className="sticky top-0 bg-surface-2 text-ink-2">
          <tr>
            {['When', 'Change', 'Balance', 'Reason'].map((h) => (
              <th key={h} scope="col" className="px-2.5 py-1.5 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {entries.map((e) => (
            <tr key={e.id}>
              <td className="whitespace-nowrap px-2.5 py-1.5 text-ink-2">
                {new Date(e.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
              </td>
              <td className={cn('data whitespace-nowrap px-2.5 py-1.5 font-medium', e.delta_points >= 0 ? 'text-ok' : 'text-danger')}>
                {e.delta_points >= 0 ? `+${formatPoints(e.delta_points)}` : `−${formatPoints(-e.delta_points)}`}
              </td>
              <td className="data whitespace-nowrap px-2.5 py-1.5">{formatPoints(e.balance_after_points)}</td>
              <td className="px-2.5 py-1.5 text-ink-2">{e.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A student's own record of what changed their balance. */
export function PointsHistoryButton() {
  const username = useAuthStore((s) => s.username);
  const [open, setOpen] = useState(false);
  const history = useQuery({ queryKey: ['my-points', username], queryFn: () => proxmoxApi.myPoints(), enabled: open });
  return (
    <Modal
      open={open}
      onOpenChange={setOpen}
      title="Points history"
      trigger={
        <Button size="sm" variant="ghost" className="-mr-2">
          <History aria-hidden /> History
        </Button>
      }
    >
      <p className="mb-4 text-sm text-ink-2">
        Points your instructor added or changed. Time used by running machines comes off your balance as you go and isn’t listed line by line.
      </p>
      {history.isLoadingError ? (
        <Alert>{explain(history.error)}</Alert>
      ) : !history.data ? (
        <Loading>Loading your history…</Loading>
      ) : history.data.ledger.length === 0 ? (
        <p className="text-sm">No changes yet.</p>
      ) : (
        <PointsLedger entries={history.data.ledger} className="max-h-[50vh]" />
      )}
    </Modal>
  );
}
