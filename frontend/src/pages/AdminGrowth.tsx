import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Gift, Loader2, Search, Send, Star, Users } from 'lucide-react';
import { ConfirmDialog } from '@/components/machine';
import { Button } from '@/components/ui/button';
import { Alert, Loading, Modal } from '@/components/ui/feedback';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { ENQUIRY_LABEL, showPhone } from '@/lib/academy';
import { rupees, typedAmount } from '@/lib/fees';
import { useHasRole } from '@/lib/lab';
import { pushToast } from '@/lib/ui-store';
import { formatDay, plural, useWhatsApp } from '@/lib/updates';
import { cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type {
  AdminReferralItem,
  CampaignSegmentId,
  GrowthSettings,
  ReferralStatus,
} from '@/types/proxmox';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';
const thead = 'border-b border-line bg-surface-2 text-xs uppercase tracking-wide text-ink-2';
const th = 'px-3 py-2.5 font-medium first:pl-5';
const td = 'px-3 py-3 first:pl-5 align-top';

type GrowthTab = 'referrals' | 'campaigns' | 'reviews';

const REFERRAL_STATUS_LABEL: Record<ReferralStatus, string> = {
  lead: 'Lead',
  admitted: 'Admitted',
  rewarded: 'Rewarded',
  cancelled: 'Cancelled',
};

const SEGMENTS: {
  id: CampaignSegmentId;
  label: string;
  description: string;
  starterTemplate: string;
}[] = [
  {
    id: 'graduates_next_course',
    label: 'Certified graduates (next-course upsell)',
    description: 'Students who hold a course certificate and have not enrolled in an advanced follow-up track yet.',
    starterTemplate:
      'Hi {name}, congratulations again on completing your certification at Skynet! Our next hands-on RHCE Ansible & OpenShift batch starts soon with alumni fee benefits. Reply here if you would like the syllabus and schedule.',
  },
  {
    id: 'warm_leads',
    label: 'Warm leads (new, contacted & demo)',
    description: 'Open enquiries in New, Contacted, or Demo status who have not joined yet.',
    starterTemplate:
      'Hi {name}, we are hosting a free live Linux & DevOps lab demo session this week at Skynet. Reply YES if you would like us to reserve a seat and share joining details.',
  },
  {
    id: 'alumni_all',
    label: 'All alumni',
    description: 'Past graduates and alumni accounts across cohorts.',
    starterTemplate:
      'Hi {name}, hope your engineering career is going great! Refer a colleague or friend to Skynet using your referral link on your Course page and earn a referral reward when they join.',
  },
  {
    id: 'active_students',
    label: 'Active students',
    description: 'Currently active enrolled students across running batches.',
    starterTemplate:
      'Hi {name}, quick reminder from Skynet: practice labs are available 24x7 this week. Log in to run a timed practice drill before your next class!',
  },
  {
    id: 'overdue_fees',
    label: 'Students with overdue fees',
    description: 'Active enrolments with one or more past-due fee instalments.',
    starterTemplate:
      'Hi {name}, a friendly reminder from Skynet that a course fee instalment on your account is past due. You can pay online or via UPI QR under My Course › Fees, or visit the office.',
  },
];

export default function AdminGrowth() {
  const canReward = useHasRole('owner', 'accountant');
  const canCampaigns = useHasRole('owner', 'counsellor', 'lab_admin');
  const canReviews = useHasRole('owner', 'counsellor');

  const options = useMemo(() => {
    const list: { value: GrowthTab; label: string }[] = [{ value: 'referrals', label: 'Referrals' }];
    if (canCampaigns) list.push({ value: 'campaigns', label: 'Campaigns' });
    if (canReviews) list.push({ value: 'reviews', label: 'Google reviews' });
    return list;
  }, [canCampaigns, canReviews]);

  const [tab, setTab] = useState<GrowthTab>('referrals');
  const activeTab = options.some((o) => o.value === tab) ? tab : options[0].value;

  return (
    <div className="mt-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-64 max-w-prose flex-1 text-ink-2">
          Track student and alumni referrals, credit fee scholarships or referral rewards, queue opted-in WhatsApp outreach campaigns, and automate Google review invites.
        </p>
        {options.length > 1 && (
          <div className="max-w-full overflow-x-auto">
            <SegmentedControl
              size="sm"
              ariaLabel="Growth workspace section"
              value={activeTab}
              onChange={setTab}
              options={options}
            />
          </div>
        )}
      </div>

      {activeTab === 'referrals' && <ReferralsSection canReward={canReward} canReviews={canReviews} />}
      {activeTab === 'campaigns' && canCampaigns && <CampaignsSection />}
      {activeTab === 'reviews' && canReviews && <GoogleReviewsSection />}
    </div>
  );
}

/* ── 1. Referrals Tab ─────────────────────────────────────────────────── */

function ReferralsSection({ canReward, canReviews }: { canReward: boolean; canReviews: boolean }) {
  const referrals = useQuery({
    queryKey: ['admin-referrals'],
    queryFn: () => proxmoxApi.adminReferrals(),
  });
  const growth = useQuery({
    queryKey: ['growth-settings'],
    queryFn: () => proxmoxApi.growthSettings(),
    enabled: canReviews,
  });

  const [statusFilter, setStatusFilter] = useState<'all' | ReferralStatus>('all');
  const [search, setSearch] = useState('');
  const [rewarding, setRewarding] = useState<AdminReferralItem | null>(null);

  if (referrals.isError) return <Alert>{explain(referrals.error)}</Alert>;
  if (!referrals.data) return <Loading>Loading referrals…</Loading>;

  const rows = referrals.data;
  const shown = rows.filter((r) => {
    if (statusFilter !== 'all' && r.status !== statusFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return [
      r.referrer_name,
      r.referrer_userid,
      r.referrer_cohort,
      r.referral_code ?? '',
      r.referred_name,
      r.referred_userid ?? '',
      r.enquiry_course ?? '',
    ].some((v) => v.toLowerCase().includes(q));
  });

  const admittedCount = rows.filter((r) => r.status === 'admitted').length;
  const rewardedRows = rows.filter((r) => r.status === 'rewarded');
  const totalRewardedInr = rewardedRows.reduce((sum, r) => sum + (r.reward_amount || 0), 0);

  return (
    <div className="space-y-4">
      <dl className="grid gap-3 sm:grid-cols-4">
        <div className={cn(panel, 'p-4')}>
          <dt className="text-xs uppercase tracking-wide text-ink-2">Total referrals</dt>
          <dd className="data mt-1 text-2xl font-semibold">{rows.length}</dd>
        </div>
        <div className={cn(panel, 'p-4')}>
          <dt className="text-xs uppercase tracking-wide text-ink-2">Admitted (awaiting reward)</dt>
          <dd className="data mt-1 text-2xl font-semibold text-accent-ink">{admittedCount}</dd>
        </div>
        <div className={cn(panel, 'p-4')}>
          <dt className="text-xs uppercase tracking-wide text-ink-2">Rewarded</dt>
          <dd className="data mt-1 text-2xl font-semibold text-ok">{rewardedRows.length}</dd>
        </div>
        <div className={cn(panel, 'p-4')}>
          <dt className="text-xs uppercase tracking-wide text-ink-2">Total rewards credited</dt>
          <dd className="data mt-1 text-2xl font-semibold">{rupees(totalRewardedInr)}</dd>
        </div>
      </dl>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter referrals by status">
          {(['all', 'lead', 'admitted', 'rewarded', 'cancelled'] as const).map((st) => {
            const active = statusFilter === st;
            const label = st === 'all' ? 'All' : REFERRAL_STATUS_LABEL[st];
            return (
              <button
                key={st}
                type="button"
                aria-pressed={active}
                onClick={() => setStatusFilter(st)}
                className={cn(
                  'inline-flex h-8 items-center rounded-control border px-3 text-xs font-medium transition-colors',
                  active
                    ? 'border-accent bg-accent-soft text-ink'
                    : 'border-line bg-surface text-ink-2 hover:bg-surface-2 hover:text-ink',
                )}
              >
                {label}
              </button>
            );
          })}
        </div>

        <label className="relative block">
          <span className="sr-only">Search referrals</span>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
          <input
            type="search"
            className="field h-9 w-64 max-w-full pl-8 text-sm"
            placeholder="Referrer, code, referred friend…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>

      {shown.length === 0 ? (
        <p className={cn(panel, 'px-5 py-12 text-center text-ink-2')}>
          {rows.length === 0
            ? 'No student referrals recorded yet. Students share their personal SKY-XXXX link from their Course page.'
            : 'No referrals match this filter.'}
        </p>
      ) : (
        <section className={cn(panel, 'overflow-x-auto')} aria-label="Student referrals">
          <table className="w-full text-left text-sm">
            <thead className={thead}>
              <tr>
                <th scope="col" className={th}>Referrer</th>
                <th scope="col" className={th}>Code</th>
                <th scope="col" className={th}>Referred lead / student</th>
                <th scope="col" className={th}>Status</th>
                <th scope="col" className={cn(th, 'text-right')}>Reward</th>
                {canReward && (
                  <th scope="col" className={th}>
                    <span className="sr-only">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((r) => (
                <tr key={r.id}>
                  <td className={td}>
                    <span className="font-medium text-ink">{r.referrer_name}</span>
                    <span className="data block text-xs text-ink-2">
                      {r.referrer_userid.replace(/@pve$/, '')}
                      {r.referrer_cohort && ` · ${r.referrer_cohort}`}
                    </span>
                  </td>
                  <td className={td}>
                    <span className="data rounded-control border border-line bg-surface-2 px-2 py-0.5 text-xs font-medium">
                      {r.referral_code || '—'}
                    </span>
                  </td>
                  <td className={td}>
                    <span className="font-medium text-ink">
                      {r.referred_name || (r.referred_userid ? r.referred_userid.replace(/@pve$/, '') : '—')}
                    </span>
                    <span className="block text-xs text-ink-2">
                      {[
                        r.referred_userid && r.referred_userid.replace(/@pve$/, ''),
                        r.enquiry_course,
                        r.enquiry_status && `Enquiry: ${ENQUIRY_LABEL[r.enquiry_status]}`,
                        `Referred ${formatDay(r.created_at)}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </td>
                  <td className={td}>
                    <ReferralStatusBadge status={r.status} />
                  </td>
                  <td className={cn(td, 'text-right')}>
                    <span className="data font-medium">{rupees(r.reward_amount || 0)}</span>
                    {r.reward_note && <span className="mt-0.5 block text-xs text-ink-2">{r.reward_note}</span>}
                    {r.rewarded_at && (
                      <span className="block text-xs text-ink-2">Credited {formatDay(r.rewarded_at)}</span>
                    )}
                  </td>
                  {canReward && (
                    <td className={cn(td, 'whitespace-nowrap text-right')}>
                      {r.status !== 'rewarded' && (
                        <Button
                          size="sm"
                          variant={r.status === 'admitted' ? 'primary' : 'secondary'}
                          onClick={() => setRewarding(r)}
                        >
                          <Gift aria-hidden /> Credit reward
                        </Button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <Modal
        open={rewarding !== null}
        onOpenChange={(o) => !o && setRewarding(null)}
        title={rewarding ? `Credit referral reward — ${rewarding.referrer_name}` : 'Credit reward'}
      >
        {rewarding && (
          <CreditRewardForm
            item={rewarding}
            defaultRewardInr={growth.data?.defaultReferralRewardInr ?? 1000}
            onDone={() => setRewarding(null)}
          />
        )}
      </Modal>
    </div>
  );
}

function ReferralStatusBadge({ status }: { status: ReferralStatus }) {
  return (
    <span
      className={cn(
        'inline-flex h-6 items-center rounded-control border px-2 text-xs font-medium',
        status === 'rewarded'
          ? 'border-ok/40 text-ok'
          : status === 'admitted'
            ? 'border-accent text-accent-ink'
            : status === 'lead'
              ? 'border-warn/40 bg-warn-soft text-warn-ink'
              : 'border-line text-ink-2',
      )}
    >
      {REFERRAL_STATUS_LABEL[status]}
    </span>
  );
}

function CreditRewardForm({
  item,
  defaultRewardInr,
  onDone,
}: {
  item: AdminReferralItem;
  defaultRewardInr: number;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const enrolments = item.referrerActiveEnrolments ?? [];
  const [mode, setMode] = useState<'rewarded' | 'cancelled'>('rewarded');
  const [amountStr, setAmountStr] = useState(
    String(item.reward_amount > 0 ? item.reward_amount : defaultRewardInr || 1000),
  );
  const [applyToCourse, setApplyToCourse] = useState(
    enrolments.some((e) => e.unpaidBalance > 0),
  );
  const [enrolmentId, setEnrolmentId] = useState<number>(
    enrolments.find((e) => e.unpaidBalance > 0)?.id ?? enrolments[0]?.id ?? 0,
  );
  const [note, setNote] = useState(item.reward_note ?? '');

  const selectedEnrolment = enrolments.find((e) => e.id === enrolmentId) ?? null;
  const amountNum = Number(amountStr) || 0;
  const exceedsBalance =
    mode === 'rewarded' &&
    applyToCourse &&
    selectedEnrolment !== null &&
    amountNum > selectedEnrolment.unpaidBalance;

  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.rewardReferral(item.id, {
        status: mode,
        rewardAmount: mode === 'cancelled' ? 0 : amountNum,
        rewardNote: note.trim(),
        applyToEnrolmentId:
          mode === 'rewarded' && applyToCourse && enrolmentId > 0 ? enrolmentId : null,
      }),
    onSuccess: (res) => {
      pushToast({
        title:
          res.status === 'cancelled'
            ? 'Referral marked cancelled'
            : res.adjustmentId !== null
              ? `Credited ${rupees(res.rewardAmount)} fee scholarship`
              : `Recorded ${rupees(res.rewardAmount)} referral reward`,
        tone: 'ok',
      });
      qc.invalidateQueries({ queryKey: ['admin-referrals'] });
      qc.invalidateQueries({ queryKey: ['fees'] });
      onDone();
    },
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="rounded-md border border-line bg-surface-2 px-3.5 py-2.5 text-sm">
        <p className="font-medium text-ink">
          Referrer: {item.referrer_name}{' '}
          <span className="data text-xs text-ink-2">({item.referrer_userid.replace(/@pve$/, '')})</span>
        </p>
        <p className="mt-0.5 text-xs text-ink-2">
          Referred: {item.referred_name || item.referred_userid || 'Student'} · Current status:{' '}
          {REFERRAL_STATUS_LABEL[item.status]}
        </p>
      </div>

      <SegmentedControl
        size="sm"
        fullWidth
        ariaLabel="Referral reward decision"
        value={mode}
        onChange={setMode}
        options={[
          { value: 'rewarded', label: 'Credit reward' },
          { value: 'cancelled', label: 'Cancel referral' },
        ]}
      />

      {mode === 'rewarded' && (
        <>
          <div>
            <label htmlFor="ref-reward-amt" className="field-label">
              Reward amount (₹)
            </label>
            <input
              id="ref-reward-amt"
              className="field data"
              inputMode="numeric"
              pattern="[0-9]+"
              value={amountStr}
              onChange={(e) => setAmountStr(typedAmount(e.target.value))}
              required
            />
          </div>

          <div className="space-y-2 rounded-md border border-line p-3">
            <label className="flex items-start gap-2.5 text-sm">
              <input
                type="checkbox"
                className="mt-0.5"
                disabled={enrolments.length === 0}
                checked={applyToCourse && enrolments.length > 0}
                onChange={(e) => setApplyToCourse(e.target.checked)}
              />
              <span>
                <span className="block font-medium">
                  Apply as fee scholarship on referrer’s active course
                </span>
                <span className="text-xs text-ink-2">
                  {enrolments.length === 0
                    ? 'Referrer has no active fee enrolment — reward will be recorded as a direct cash/UPI payout.'
                    : 'Automatically deducts this amount as an audited scholarship adjustment on the chosen enrolment.'}
                </span>
              </span>
            </label>

            {applyToCourse && enrolments.length > 0 && (
              <div className="pt-1">
                <label htmlFor="ref-enrol-pick" className="field-label">
                  Active enrolment to credit
                </label>
                <select
                  id="ref-enrol-pick"
                  className="field"
                  value={enrolmentId}
                  onChange={(e) => setEnrolmentId(Number(e.target.value))}
                >
                  {enrolments.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.course} — {rupees(e.unpaidBalance)} unpaid
                    </option>
                  ))}
                </select>
                {exceedsBalance && selectedEnrolment && (
                  <p className="mt-1.5 text-xs text-warn-ink">
                    Only {rupees(selectedEnrolment.unpaidBalance)} is unpaid on this enrolment. Reduce the credit amount or untick to record a direct payout.
                  </p>
                )}
              </div>
            )}
          </div>
        </>
      )}

      <div>
        <label htmlFor="ref-reward-note" className="field-label">
          {mode === 'cancelled' ? 'Reason for cancelling (optional)' : 'Payout / credit note (optional)'}
        </label>
        <input
          id="ref-reward-note"
          className="field"
          maxLength={300}
          placeholder={
            mode === 'cancelled'
              ? 'Duplicate enquiry / did not complete admission'
              : applyToCourse && enrolments.length > 0
                ? 'Referral scholarship credit'
                : 'Paid via UPI Ref 412345678901'
          }
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>

      {save.isError && <Alert>{explain(save.error)}</Alert>}

      <div className="flex gap-2">
        <Button
          type="submit"
          variant={mode === 'cancelled' ? 'danger' : 'primary'}
          disabled={
            save.isPending ||
            (mode === 'rewarded' && (amountNum <= 0 || exceedsBalance))
          }
        >
          {save.isPending && <Loader2 className="animate-spin" />}
          {mode === 'cancelled' ? 'Cancel referral' : `Credit ${rupees(amountNum)}`}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Back
        </Button>
      </div>
    </form>
  );
}

/* ── 2. Segmented WhatsApp Campaigns Tab ──────────────────────────────── */

function CampaignsSection() {
  const [segment, setSegment] = useState<CampaignSegmentId>('graduates_next_course');
  const currentMeta = SEGMENTS.find((s) => s.id === segment) ?? SEGMENTS[0];
  const [template, setTemplate] = useState(currentMeta.starterTemplate);
  const [numberId, setNumberId] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);

  const wa = useWhatsApp();
  const readyNumbers = useMemo(
    () => (wa.data?.numbers ?? []).filter((n) => n.on && n.status === 'ready'),
    [wa.data?.numbers],
  );

  useEffect(() => {
    if (!numberId && readyNumbers[0]?.id) {
      setNumberId(readyNumbers[0].id);
    }
  }, [numberId, readyNumbers]);

  const preview = useQuery({
    queryKey: ['campaign-preview', segment],
    queryFn: () => proxmoxApi.previewCampaign(segment),
  });

  const send = useMutation({
    mutationFn: () =>
      proxmoxApi.sendCampaign({
        segment,
        numberId,
        template: template.trim(),
      }),
    onSuccess: (res) => {
      pushToast({
        title: `Campaign queued for ${plural(res.queued, 'recipient')}`,
        detail: 'Messages go out steadily through your WhatsApp outbox.',
        tone: 'ok',
      });
      setConfirmOpen(false);
    },
  });

  const sampleFirst = preview.data?.sample[0];
  const sampleFirstName = sampleFirst?.name.split(/\s+/)[0] || 'Rahul';
  const renderedSample = template.replace(/\{name\}/gi, sampleFirstName);
  const selectedSender = readyNumbers.find((n) => n.id === numberId);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
      <section className={cn(panel, 'space-y-4 p-5')} aria-label="Compose segmented WhatsApp campaign">
        <div>
          <h2 className="font-semibold">Segmented WhatsApp campaign</h2>
          <p className="mt-1 text-sm text-ink-2">
            Pick an audience segment, preview opted-in recipients, and personalise your message with{' '}
            <code className="data rounded border border-line bg-surface-2 px-1 py-0.5 text-xs">{'{name}'}</code>.
            Contacts who stopped WhatsApp messages are automatically excluded.
          </p>
        </div>

        <div>
          <label htmlFor="camp-segment" className="field-label">
            Audience segment
          </label>
          <select
            id="camp-segment"
            className="field"
            value={segment}
            onChange={(e) => {
              const next = e.target.value as CampaignSegmentId;
              const prevStarter = currentMeta.starterTemplate;
              const nextStarter = SEGMENTS.find((s) => s.id === next)?.starterTemplate ?? '';
              setSegment(next);
              if (!template.trim() || template === prevStarter) {
                setTemplate(nextStarter);
              }
            }}
          >
            {SEGMENTS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-ink-2">{currentMeta.description}</p>
        </div>

        <div>
          <label htmlFor="camp-sender" className="field-label">
            Send from WhatsApp number
          </label>
          {readyNumbers.length === 0 ? (
            <p className="rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-xs text-warn-ink">
              No ready WhatsApp sender number is active right now. Link or enable a number under{' '}
              <Link to="/admin/whatsapp" className="font-medium underline underline-offset-2">
                Admin › WhatsApp
              </Link>
              .
            </p>
          ) : (
            <select
              id="camp-sender"
              className="field"
              value={numberId}
              onChange={(e) => setNumberId(e.target.value)}
            >
              {readyNumbers.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name}
                  {n.phone ? ` (+${n.phone})` : ''}
                </option>
              ))}
            </select>
          )}
        </div>

        <div>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <label htmlFor="camp-template" className="field-label">
              Message template (use {'{name}'} for first name)
            </label>
            <button
              type="button"
              onClick={() => setTemplate(currentMeta.starterTemplate)}
              className="text-xs text-accent-ink underline underline-offset-2"
            >
              Use suggested wording
            </button>
          </div>
          <textarea
            id="camp-template"
            className="field min-h-32 py-2"
            maxLength={3500}
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
          />
          <p className="mt-1 text-xs text-ink-2">
            <span className="data">{template.length}</span> / 3,500 characters
          </p>
        </div>

        {template.trim() && (
          <div className="rounded-md border border-line bg-surface-2 px-3.5 py-2.5 text-xs">
            <p className="font-medium text-ink-2">Preview for {sampleFirstName}:</p>
            <p className="mt-1 whitespace-pre-line text-sm text-ink">{renderedSample}</p>
          </div>
        )}

        {send.isError && <Alert>{explain(send.error)}</Alert>}

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button
            type="button"
            variant="primary"
            disabled={
              send.isPending ||
              !template.trim() ||
              readyNumbers.length === 0 ||
              !numberId ||
              (preview.data?.count ?? 0) === 0
            }
            onClick={() => setConfirmOpen(true)}
          >
            {send.isPending ? <Loader2 className="animate-spin" /> : <Send aria-hidden />}
            Queue campaign
            {preview.data ? ` (${preview.data.count})` : ''}
          </Button>
        </div>
      </section>

      <section className={panel} aria-label="Audience preview">
        <div className="flex items-center justify-between gap-2 border-b border-line px-5 py-3">
          <h2 className="flex items-center gap-2 font-semibold">
            <Users className="h-4 w-4 text-ink-2" aria-hidden /> Audience preview
          </h2>
          {preview.data && (
            <span className="data rounded-control border border-line bg-surface-2 px-2 py-0.5 text-xs font-semibold">
              {plural(preview.data.count, 'recipient')}
            </span>
          )}
        </div>
        {preview.isError ? (
          <div className="p-4">
            <Alert>{explain(preview.error)}</Alert>
          </div>
        ) : !preview.data ? (
          <div className="px-5 py-6">
            <Loading>Matching recipients…</Loading>
          </div>
        ) : preview.data.count === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-ink-2">
            No opted-in contacts with a valid WhatsApp number match this segment right now.
          </p>
        ) : (
          <div>
            <ul className="max-h-96 divide-y divide-line overflow-y-auto text-sm">
              {preview.data.sample.map((m, idx) => (
                <li key={`${m.phone}-${idx}`} className="px-5 py-2.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-medium text-ink">{m.name}</span>
                    <span className="data shrink-0 text-xs text-ink-2">{showPhone(m.phone)}</span>
                  </div>
                  {m.detail && <p className="mt-0.5 truncate text-xs text-ink-2">{m.detail}</p>}
                </li>
              ))}
            </ul>
            {preview.data.count > preview.data.sample.length && (
              <p className="border-t border-line bg-surface-2 px-5 py-2 text-xs text-ink-2">
                Showing {preview.data.sample.length} of {preview.data.count} opted-in recipients.
              </p>
            )}
          </div>
        )}
      </section>

      <ConfirmDialog
        tone="day"
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Queue WhatsApp campaign to ${plural(preview.data?.count ?? 0, 'recipient')}?`}
        body={`This queues "${currentMeta.label}" via ${selectedSender?.name ?? 'your selected WhatsApp number'}. Opted-out numbers are skipped automatically.`}
        confirmLabel="Queue campaign"
        onConfirm={() => send.mutate()}
      />
    </div>
  );
}

/* ── 3. Google Reviews & Referral Defaults Tab ────────────────────────── */

function GoogleReviewsSection() {
  const settingsQuery = useQuery({
    queryKey: ['growth-settings'],
    queryFn: () => proxmoxApi.growthSettings(),
  });
  const studentsQuery = useQuery({
    queryKey: ['students'],
    queryFn: () => proxmoxApi.students(),
  });

  if (settingsQuery.isError) return <Alert>{explain(settingsQuery.error)}</Alert>;
  if (!settingsQuery.data) return <Loading>Loading Google review settings…</Loading>;

  return (
    <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
      <GrowthSettingsForm initial={settingsQuery.data} />
      <ManualReviewInviteCard
        hasReviewUrl={Boolean(settingsQuery.data.googleReviewUrl)}
        students={studentsQuery.data ?? []}
      />
    </div>
  );
}

function GrowthSettingsForm({ initial }: { initial: GrowthSettings }) {
  const qc = useQueryClient();
  const [url, setUrl] = useState(initial.googleReviewUrl);
  const [autoSend, setAutoSend] = useState(initial.googleReviewAutoSend);
  const [rewardStr, setRewardStr] = useState(String(initial.defaultReferralRewardInr));

  useEffect(() => {
    setUrl(initial.googleReviewUrl);
    setAutoSend(initial.googleReviewAutoSend);
    setRewardStr(String(initial.defaultReferralRewardInr));
  }, [initial.googleReviewUrl, initial.googleReviewAutoSend, initial.defaultReferralRewardInr]);

  const save = useMutation({
    mutationFn: () =>
      proxmoxApi.saveGrowthSettings({
        googleReviewUrl: url.trim(),
        googleReviewAutoSend: autoSend,
        defaultReferralRewardInr: Number(rewardStr) || 0,
      }),
    onSuccess: () => {
      pushToast({ title: 'Growth & Google review settings saved', tone: 'ok' });
      qc.invalidateQueries({ queryKey: ['growth-settings'] });
    },
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    save.mutate();
  };

  return (
    <form onSubmit={submit} className={cn(panel, 'space-y-4 p-5')} aria-label="Google review and referral settings">
      <div className="flex items-center gap-2">
        <Star className="h-4 w-4 text-warn-ink" aria-hidden />
        <h2 className="font-semibold">Google reviews & referral defaults</h2>
      </div>

      <div>
        <label htmlFor="growth-review-url" className="field-label">
          Google review link (https://…)
        </label>
        <input
          id="growth-review-url"
          type="url"
          className="field"
          placeholder="https://g.page/r/your-institute/review"
          maxLength={400}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <p className="mt-1 text-xs text-ink-2">
          Paste your Google Business Profile “Ask for reviews” link. Each student receives at most one review invite across in-app and WhatsApp.
        </p>
      </div>

      <label className="flex items-start gap-2.5 rounded-md border border-line bg-surface-2/50 p-3 text-sm">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={autoSend}
          onChange={(e) => setAutoSend(e.target.checked)}
        />
        <span>
          Automatically send a Google review invite when a certificate is issued or an official Red Hat pass is recorded
        </span>
      </label>

      <div>
        <label htmlFor="growth-default-reward" className="field-label">
          Default student referral reward (₹)
        </label>
        <input
          id="growth-default-reward"
          className="field data max-w-48"
          inputMode="numeric"
          pattern="[0-9]+"
          value={rewardStr}
          onChange={(e) => setRewardStr(typedAmount(e.target.value))}
          required
        />
        <p className="mt-1 text-xs text-ink-2">
          Shown on the student’s Refer a Friend card and prefilled when crediting admitted referrals (₹0 to ₹1,00,000).
        </p>
      </div>

      {save.isError && <Alert>{explain(save.error)}</Alert>}

      <Button type="submit" variant="primary" disabled={save.isPending || (autoSend && !url.trim())}>
        {save.isPending && <Loader2 className="animate-spin" />}
        Save settings
      </Button>
    </form>
  );
}

function ManualReviewInviteCard({
  hasReviewUrl,
  students,
}: {
  hasReviewUrl: boolean;
  students: { userid: string; username: string; firstname: string; lastname: string; cohort: string }[];
}) {
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students
      .filter(
        (s) =>
          !q ||
          [s.username, s.firstname, s.lastname, s.cohort].some((v) => v.toLowerCase().includes(q)),
      )
      .slice(0, 60);
  }, [students, search]);

  const send = useMutation({
    mutationFn: () => proxmoxApi.sendReviewRequests([...picked]),
    onSuccess: (res) => {
      pushToast({
        title: `Sent ${plural(res.sent, 'Google review invite')}`,
        detail: res.deduped > 0 ? `${plural(res.deduped, 'student')} already invited earlier (skipped).` : undefined,
        tone: 'ok',
      });
      setPicked(new Set());
      setConfirmOpen(false);
    },
  });

  const toggle = (userid: string) => {
    const next = new Set(picked);
    if (next.has(userid)) next.delete(userid);
    else next.add(userid);
    setPicked(next);
  };

  return (
    <section className={cn(panel, 'space-y-4 p-5')} aria-label="Send manual Google review invites">
      <div>
        <h2 className="font-semibold">Send review invite to selected students</h2>
        <p className="mt-1 text-sm text-ink-2">
          Invite recent graduates or placed students to share an honest Google review. Duplicate invites to the same student are automatically skipped.
        </p>
      </div>

      {!hasReviewUrl && (
        <p className="rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-xs text-warn-ink">
          Save your Google review link on the left before sending review invites.
        </p>
      )}

      <label className="relative block">
        <span className="sr-only">Search students to invite</span>
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" aria-hidden />
        <input
          type="search"
          className="field h-9 pl-8 text-sm"
          placeholder="Search student or batch…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>

      <div className="max-h-56 divide-y divide-line overflow-y-auto rounded-md border border-line text-sm">
        {filtered.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-ink-2">No matching students.</p>
        ) : (
          filtered.map((s) => {
            const fullName = `${s.firstname} ${s.lastname}`.trim() || s.username;
            const checked = picked.has(s.userid);
            return (
              <label
                key={s.userid}
                className={cn(
                  'flex cursor-pointer items-center justify-between gap-2 px-3.5 py-2 hover:bg-surface-2',
                  checked && 'bg-accent-soft/35',
                )}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <input type="checkbox" checked={checked} onChange={() => toggle(s.userid)} />
                  <span className="truncate font-medium">{fullName}</span>
                </span>
                <span className="data shrink-0 text-xs text-ink-2">{s.cohort || s.username}</span>
              </label>
            );
          })
        )}
      </div>

      {send.isError && <Alert>{explain(send.error)}</Alert>}

      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-ink-2">{plural(picked.size, 'student')} selected</span>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!hasReviewUrl || picked.size === 0 || send.isPending}
          onClick={() => setConfirmOpen(true)}
        >
          {send.isPending ? <Loader2 className="animate-spin" /> : <Send aria-hidden />}
          Send review invite
        </Button>
      </div>

      <ConfirmDialog
        tone="day"
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Send Google review invite to ${plural(picked.size, 'student')}?`}
        body="Each selected student receives a congratulations message with your Google review link (any student already invited earlier is skipped)."
        confirmLabel="Send invites"
        onConfirm={() => send.mutate()}
      />
    </section>
  );
}
