import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { plainDay } from '@/lib/academy';
import { formatDuration, formatPoints } from '@/lib/lab';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { useAuthStore } from '@/stores/auth-store';
import type { PointDailyUsageEntry, PointLedgerEntry } from '@/types/proxmox';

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

/** Daily VM runtime and point deduction grouped by date and lab pool. */
export function PointsDailyUsage({ entries, className }: { entries: PointDailyUsageEntry[]; className?: string }) {
  return (
    <div className={cn('overflow-auto rounded-md border border-line text-xs', className)}>
      <table className="w-full text-left">
        <thead className="sticky top-0 bg-surface-2 text-ink-2">
          <tr>
            {['Day', 'Lab', 'Runtime', 'Points used'].map((h) => (
              <th key={h} scope="col" className="px-2.5 py-1.5 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {entries.map((e, idx) => (
            <tr key={`${e.day}-${e.pool}-${idx}`}>
              <td className="whitespace-nowrap px-2.5 py-1.5 text-ink-2">{plainDay(e.day)}</td>
              <td className="data px-2.5 py-1.5 font-medium text-ink">{e.pool || 'Lab'}</td>
              <td className="whitespace-nowrap px-2.5 py-1.5 text-ink-2">{formatDuration(e.used_seconds)}</td>
              <td className="data whitespace-nowrap px-2.5 py-1.5 font-medium text-ink">
                −{formatPoints(e.used_points)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Switchable view between daily lab usage and manual grants/adjustments. */
export function PointsActivityPanel({
  ledger,
  dailyUsage,
  maxHeightClass = 'max-h-[50vh]',
}: {
  ledger: PointLedgerEntry[];
  dailyUsage?: PointDailyUsageEntry[];
  maxHeightClass?: string;
}) {
  const hasUsageList = dailyUsage !== undefined;
  const usageRows = dailyUsage ?? [];
  const [tab, setTab] = useState<'usage' | 'ledger'>(() => (usageRows.length > 0 ? 'usage' : 'ledger'));

  if (!hasUsageList) {
    return ledger.length === 0 ? (
      <p className="text-sm text-ink-2">No grants or adjustments yet.</p>
    ) : (
      <PointsLedger entries={ledger} className={maxHeightClass} />
    );
  }

  return (
    <div className="space-y-3">
      <SegmentedControl
        size="sm"
        fullWidth
        ariaLabel="Points breakdown"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'usage', label: `Daily usage by lab${usageRows.length ? ` (${usageRows.length})` : ''}` },
          { value: 'ledger', label: `Grants & adjustments${ledger.length ? ` (${ledger.length})` : ''}` },
        ]}
      />
      {tab === 'usage' ? (
        usageRows.length === 0 ? (
          <p className="py-3 text-sm text-ink-2">No running machine time recorded in the last 30 days.</p>
        ) : (
          <PointsDailyUsage entries={usageRows} className={maxHeightClass} />
        )
      ) : ledger.length === 0 ? (
        <p className="py-3 text-sm text-ink-2">No grants or adjustments yet.</p>
      ) : (
        <PointsLedger entries={ledger} className={maxHeightClass} />
      )}
    </div>
  );
}

/** A student's own record of daily lab runtime and balance adjustments. */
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
        Running machine time is grouped below by day and lab (1 point = 15 minutes of one machine), alongside grants and adjustments from your instructor.
      </p>
      {history.isLoadingError ? (
        <Alert>{explain(history.error)}</Alert>
      ) : !history.data ? (
        <Loading>Loading your history…</Loading>
      ) : (
        <PointsActivityPanel ledger={history.data.ledger} dailyUsage={history.data.dailyUsage} maxHeightClass="max-h-[50vh]" />
      )}
    </Modal>
  );
}
