import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { Award, CheckCircle2, FileSpreadsheet, Loader2, Server } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { currentAttribution, dialDigits } from '@/lib/academy';
import { tPublic, usePublicLocale } from '@/lib/i18n';
import { usePublicCourses } from '@/lib/lab';
import { useSeoMeta } from '@/lib/seo';
import { APP_NAME, cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import { MobileContactBar, PublicFooter, PublicHeader } from './Courses';

const panel = 'rounded-lg border border-line bg-surface shadow-panel';

const EMPTY_FORM = {
  company: '',
  headcount: '',
  name: '',
  phone: '',
  email: '',
  mode: '' as '' | 'online' | 'offline',
  message: '',
  website: '',
};

export default function CorporateTraining() {
  const [locale] = usePublicLocale();
  const page = usePublicCourses();
  const institute = page.data?.institute;
  const brand = institute?.name || APP_NAME;

  useSeoMeta({
    title: `Corporate Linux, Cloud & DevOps Training · ${brand}`,
    description:
      'Hands-on Red Hat, OpenShift, Ansible, AWS and DevOps upskilling on dedicated multi-VM lab pods, with live HR attendance, lab-hour and certification reports.',
    canonicalPath: '/corporate',
  });

  const [f, setF] = useState(EMPTY_FORM);
  const [consent, setConsent] = useState(false);

  const send = useMutation({
    mutationFn: () =>
      proxmoxApi.sendCorporateEnquiry({
        company: f.company,
        headcount: f.headcount.trim() ? Number(f.headcount) : null,
        name: f.name,
        phone: f.phone,
        email: f.email,
        mode: f.mode,
        message: f.message,
        website: f.website,
        consent,
        ...currentAttribution(),
      }),
  });

  const phone = institute?.phone ? dialDigits(institute.phone) : '';
  const tel = institute?.phone ? `tel:${institute.phone.replace(/[^\d+]/g, '')}` : '';

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    send.mutate();
  };

  return (
    <div className={cn('min-h-screen', phone && 'max-sm:pb-16')}>
      <PublicHeader institute={institute} />
      <main className="mx-auto max-w-6xl px-4 pb-20 pt-8 sm:px-6 sm:pt-12">
        <div className="max-w-3xl">
          <p className="inline-flex items-center gap-1.5 rounded-control border border-line bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink">
            {tPublic(locale, 'corporateBadge')}
          </p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">
            {tPublic(locale, 'corporateHeading')}
          </h1>
          <p className="mt-2 text-lg text-ink-2">
            {tPublic(locale, 'corporateSubtext')}
          </p>
        </div>

        <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_25rem] lg:items-start">
          <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-3">
              <article className={cn(panel, 'p-5')}>
                <Server className="h-5 w-5 text-accent-ink" aria-hidden />
                <h2 className="mt-3 font-semibold">Dedicated lab pods</h2>
                <p className="mt-1.5 text-sm text-ink-2">
                  Every engineer gets isolated virtual networks and multi-node RHEL, OpenShift, Ansible, and container lab environments accessible straight from the browser, with instant snapshot rebuilds.
                </p>
              </article>
              <article className={cn(panel, 'p-5')}>
                <Award className="h-5 w-5 text-accent-ink" aria-hidden />
                <h2 className="mt-3 font-semibold">Red Hat &amp; DevOps tracks</h2>
                <p className="mt-1.5 text-sm text-ink-2">
                  Tailored cohorts for RHCSA (EX200), RHCE Ansible Automation (EX294), OpenShift Administration (EX280), Kubernetes, AWS, Terraform, and CI/CD security — delivered online, onsite, or hybrid.
                </p>
              </article>
              <article className={cn(panel, 'p-5')}>
                <FileSpreadsheet className="h-5 w-5 text-accent-ink" aria-hidden />
                <h2 className="mt-3 font-semibold">Live HR &amp; L&amp;D reports</h2>
                <p className="mt-1.5 text-sm text-ink-2">
                  Training sponsors receive a read-only live report tracking session attendance, syllabus coverage, hands-on lab hours, timed practice exam scores, and QR-verifiable completion certificates.
                </p>
              </article>
            </div>

            <section className={cn(panel, 'p-5 sm:p-6')} aria-labelledby="corp-how-heading">
              <h2 id="corp-how-heading" className="text-lg font-semibold">
                How corporate batches run
              </h2>
              <ol className="mt-3 space-y-2.5 text-sm text-ink-2">
                <li>
                  <strong className="font-medium text-ink">1. Stack &amp; skill baseline:</strong> We align modules and lab blueprints with your production OS versions, automation playbooks, and certification goals.
                </li>
                <li>
                  <strong className="font-medium text-ink">2. Flexible delivery:</strong> Instructor-led live online cohorts, weekend/evening schedules without disrupting sprint delivery, or intensive onsite bootcamps.
                </li>
                <li>
                  <strong className="font-medium text-ink">3. Graded practical assessments:</strong> Learners run timed, auto-graded task exams on live VMs before sitting official certification exams at our authorised centre.
                </li>
              </ol>
            </section>
          </div>

          <div className="lg:sticky lg:top-6">
            {send.isSuccess ? (
              <div className={cn(panel, 'p-6')} role="status">
                <CheckCircle2 className="h-6 w-6 text-ok" aria-hidden />
                <h2 className="mt-3 text-lg font-semibold">{tPublic(locale, 'proposalReceivedTitle')}</h2>
                <p className="mt-1.5 text-sm text-ink-2">
                  {tPublic(locale, 'proposalReceivedBody', {
                    name: f.name.split(' ')[0],
                    company: f.company,
                    phone: f.phone,
                  })}
                </p>
                <Button
                  className="mt-5"
                  onClick={() => {
                    setF(EMPTY_FORM);
                    setConsent(false);
                    send.reset();
                  }}
                >
                  {tPublic(locale, 'submitAnotherRequest')}
                </Button>
              </div>
            ) : (
              <form
                onSubmit={submit}
                className={cn(panel, 'space-y-4 p-5 sm:p-6')}
                aria-labelledby="corp-proposal-title"
              >
                <div>
                  <h2 id="corp-proposal-title" className="text-lg font-semibold">
                    {tPublic(locale, 'requestProposal')}
                  </h2>
                  <p className="mt-1 text-sm text-ink-2">
                    {tPublic(locale, 'requestProposalSub')}
                  </p>
                </div>
                <div className="grid gap-3 sm:grid-cols-[1fr_7.5rem]">
                  <Field id="corp-company" label={tPublic(locale, 'companyName')}>
                    <input
                      id="corp-company"
                      className="field"
                      autoComplete="organization"
                      maxLength={120}
                      placeholder="Acme Cloud Systems"
                      value={f.company}
                      onChange={(e) => setF({ ...f, company: e.target.value })}
                      required
                    />
                  </Field>
                  <Field id="corp-headcount" label={tPublic(locale, 'teamSize')}>
                    <input
                      id="corp-headcount"
                      type="number"
                      min={1}
                      max={100000}
                      className="field data"
                      placeholder="15"
                      value={f.headcount}
                      onChange={(e) => setF({ ...f, headcount: e.target.value.replace(/\D/g, '') })}
                    />
                  </Field>
                </div>
                <Field id="corp-name" label={tPublic(locale, 'yourName')}>
                  <input
                    id="corp-name"
                    className="field"
                    autoComplete="name"
                    maxLength={80}
                    value={f.name}
                    onChange={(e) => setF({ ...f, name: e.target.value })}
                    required
                  />
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field id="corp-phone" label={tPublic(locale, 'mobileWhatsapp')}>
                    <input
                      id="corp-phone"
                      type="tel"
                      className="field"
                      autoComplete="tel"
                      inputMode="tel"
                      placeholder="98000 00000"
                      maxLength={20}
                      value={f.phone}
                      onChange={(e) => setF({ ...f, phone: e.target.value })}
                      required
                    />
                  </Field>
                  <Field id="corp-email" label={tPublic(locale, 'workEmail')}>
                    <input
                      id="corp-email"
                      type="email"
                      className="field"
                      autoComplete="email"
                      maxLength={200}
                      value={f.email}
                      onChange={(e) => setF({ ...f, email: e.target.value })}
                    />
                  </Field>
                </div>
                <fieldset>
                  <legend className="field-label">{tPublic(locale, 'deliveryMode')}</legend>
                  <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
                    {(
                      [
                        ['', tPublic(locale, 'modeFlexibleHybrid')],
                        ['online', tPublic(locale, 'modeLiveOnline')],
                        ['offline', tPublic(locale, 'modeOnsiteClassroom')],
                      ] as const
                    ).map(([v, label]) => (
                      <label key={v} className="inline-flex items-center gap-2">
                        <input
                          type="radio"
                          name="corp-mode"
                          checked={f.mode === v}
                          onChange={() => setF({ ...f, mode: v })}
                        />{' '}
                        {label}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <Field id="corp-message" label={tPublic(locale, 'trainingGoals')}>
                  <textarea
                    id="corp-message"
                    className="field min-h-20"
                    maxLength={1000}
                    placeholder="e.g. RHCSA + Ansible automation for 15 L2 Linux engineers in Q1"
                    value={f.message}
                    onChange={(e) => setF({ ...f, message: e.target.value })}
                  />
                </Field>
                <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
                  <label htmlFor="corp-website">Website</label>
                  <input
                    id="corp-website"
                    tabIndex={-1}
                    autoComplete="off"
                    value={f.website}
                    onChange={(e) => setF({ ...f, website: e.target.value })}
                  />
                </div>
                <label className="flex items-start gap-2.5 text-xs text-ink-2">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={consent}
                    onChange={(e) => setConsent(e.target.checked)}
                    required
                  />
                  <span>
                    {tPublic(locale, 'dpdpConsentPrefix')}
                    <Link to="/privacy" className="text-accent-ink underline underline-offset-2">
                      {tPublic(locale, 'dpdpPrivacyLink')}
                    </Link>
                    {tPublic(locale, 'dpdpConsentSuffix')}
                  </span>
                </label>
                {send.isError && <Alert>{explain(send.error)}</Alert>}
                <Button type="submit" variant="primary" className="w-full" disabled={send.isPending || !consent}>
                  {send.isPending && <Loader2 className="animate-spin" />}
                  {send.isPending ? tPublic(locale, 'sending') : tPublic(locale, 'sendProposalRequest')}
                </Button>
              </form>
            )}
          </div>
        </div>
      </main>
      <PublicFooter institute={institute} />
      <MobileContactBar phone={phone} tel={tel} text="Hi, we'd like a corporate Linux/DevOps training proposal." />
    </div>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      {children}
    </div>
  );
}
