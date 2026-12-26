import { Link } from 'react-router-dom';
import { MapPin, Phone } from 'lucide-react';
import { useInstituteName, usePublicCourses } from '@/lib/lab';
import { usePageTitle } from '@/lib/ui-store';
import { APP_NAME, cn } from '@/lib/utils';
import { PublicFooter, PublicHeader } from './Courses';

const panel = 'rounded-lg border border-line bg-surface p-5 shadow-panel sm:p-6';

/** Plain-English privacy notice (India DPDP Act, 2023) and student lab/certificate terms. */
export default function Privacy() {
  const brand = useInstituteName();
  usePageTitle('Privacy & data protection', brand);
  const page = usePublicCourses();
  const institute = page.data?.institute;
  const org = institute?.name || brand || APP_NAME;
  const tel = institute?.phone ? `tel:${institute.phone.replace(/[^\d+]/g, '')}` : '';

  return (
    <div className="min-h-screen">
      <PublicHeader institute={institute} />
      <main className="mx-auto max-w-3xl px-4 pb-20 pt-8 sm:px-6 sm:pt-12">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Privacy &amp; data protection</h1>
          <p className="mt-2 max-w-prose text-ink-2">
            How {org} collects, uses, retains, and protects personal data for course enquiries, enrolled students, and certificate verification in line with India’s{' '}
            <strong className="font-medium text-ink">Digital Personal Data Protection (DPDP) Act, 2023</strong>.
          </p>
        </div>

        <div className="mt-8 space-y-5">
          <section className={panel} aria-labelledby="dpdp-collect">
            <h2 id="dpdp-collect" className="text-lg font-semibold">
              1. What information we collect
            </h2>
            <ul className="mt-3 max-w-prose list-disc space-y-2 pl-5 text-ink-2">
              <li>
                <strong className="font-medium text-ink">Course and demo enquiries:</strong> your name, mobile number, email address (when provided), course interest, preferred class mode, and messages you send through our website or official WhatsApp numbers.
              </li>
              <li>
                <strong className="font-medium text-ink">Student enrolment and fees:</strong> your contact details, batch assignment, agreed fee schedule, payment receipts, and billing references.
              </li>
              <li>
                <strong className="font-medium text-ink">Attendance, lab usage, and exam records:</strong> class attendance marks, assigned virtual lab machines, machine runtime and lab point balances, practice and graded exam attempts, check-by-check scores, and completion certificates.
              </li>
              <li>
                <strong className="font-medium text-ink">Optional placement profiles:</strong> your resume link, listed skills, preferred work cities, and applications to openings posted on our placement board when you opt in to career support.
              </li>
            </ul>
          </section>

          <section className={panel} aria-labelledby="dpdp-use">
            <h2 id="dpdp-use" className="text-lg font-semibold">
              2. How we use it &amp; WhatsApp / AI desk disclosure
            </h2>
            <div className="mt-3 max-w-prose space-y-2.5 text-ink-2">
              <p>
                We use your details only to answer enquiries, schedule demo sessions, run your practice labs and exams, send timetable or fee updates, issue verifiable certificates, and forward placement applications you choose to submit.
              </p>
              <p>
                <strong className="font-medium text-ink">WhatsApp &amp; AI-assisted replies:</strong> enquiries and student support chats on our official WhatsApp numbers may be assisted by configured AI models to draft or send timely answers about courses, batches, and schedules. Authorised institute staff supervise the desk, and you can ask to speak directly with a counsellor or trainer at any time.
              </p>
              <p>
                <strong className="font-medium text-ink">Never sold to marketers:</strong> we do not sell, rent, or trade your personal data or phone number with third-party marketers or external lead brokers.
              </p>
            </div>
          </section>

          <section className={panel} aria-labelledby="dpdp-retention">
            <h2 id="dpdp-retention" className="text-lg font-semibold">
              3. Data retention
            </h2>
            <ul className="mt-3 max-w-prose list-disc space-y-2 pl-5 text-ink-2">
              <li>
                <strong className="font-medium text-ink">Unconverted enquiries:</strong> kept for up to <strong className="font-medium text-ink">12 months</strong> so we can follow up on upcoming batches you asked about, and removed after that.
              </li>
              <li>
                <strong className="font-medium text-ink">WhatsApp desk transcripts:</strong> message history on the admissions and support desk is cleared after <strong className="font-medium text-ink">90 quiet days</strong> with no new messages.
              </li>
              <li>
                <strong className="font-medium text-ink">Fee, tax, and verified certificate records:</strong> fee receipts, accounting ledgers, and issued certificate records (holder name, course, batch, issue date, and verification code) are retained as required by Indian tax and accounting law and to keep public credential verification working at{' '}
                <Link to="/verify" className="text-accent-ink underline underline-offset-2">
                  /verify
                </Link>
                .
              </li>
            </ul>
          </section>

          <section className={panel} aria-labelledby="dpdp-rights">
            <h2 id="dpdp-rights" className="text-lg font-semibold">
              4. Your rights &amp; Data Protection Grievance contact
            </h2>
            <div className="mt-3 max-w-prose space-y-2.5 text-ink-2">
              <p>Under the Digital Personal Data Protection Act, 2023, you can contact us at any time to:</p>
              <ul className="list-disc space-y-1.5 pl-5">
                <li>Ask for a clear summary of the personal data we hold about you.</li>
                <li>Correct or update inaccurate contact, enrolment, or placement details.</li>
                <li>Opt out of non-essential WhatsApp updates at any time by replying <span className="data text-ink">STOP</span> or telling our office.</li>
                <li>Request erasure of personal data that is no longer needed for active training, public certificate verification, or statutory tax records.</li>
              </ul>
              <div className={cn('mt-4 rounded-md border border-line bg-surface-2 p-4 text-sm')}>
                <p className="font-medium text-ink">Data Protection Grievance contact — {org}</p>
                {institute?.address || institute?.phone ? (
                  <div className="mt-2 space-y-1 text-ink-2">
                    {institute.address && (
                      <p className="flex items-start gap-2">
                        <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                        <span>{institute.address}</span>
                      </p>
                    )}
                    {institute.phone && (
                      <p className="flex items-center gap-2">
                        <Phone className="h-4 w-4 shrink-0" aria-hidden />
                        <a href={tel} className="text-accent-ink underline underline-offset-2">
                          {institute.phone}
                        </a>
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="mt-1 text-ink-2">
                    Reach our Data Protection Grievance contact on the institute phone number or at the office address shown on our{' '}
                    <Link to="/courses" className="text-accent-ink underline underline-offset-2">
                      Courses
                    </Link>{' '}
                    page.
                  </p>
                )}
              </div>
            </div>
          </section>

          <section className={panel} aria-labelledby="lab-terms">
            <h2 id="lab-terms" className="text-lg font-semibold">
              5. Lab &amp; certificate terms of use
            </h2>
            <p className="mt-3 max-w-prose text-ink-2">
              Lab accounts and virtual machines are provided solely for hands-on coursework and exams by the enrolled student; sharing sign-in credentials, attacking external networks, or running unrelated workloads is not permitted. Assigned lab machines are reclaimed after batch end dates, while genuine completion certificates remain publicly verifiable by code or QR scan unless withdrawn by the institute.
            </p>
          </section>
        </div>
      </main>
      <PublicFooter institute={institute} />
    </div>
  );
}
