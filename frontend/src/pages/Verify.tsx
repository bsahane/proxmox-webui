import { useMemo, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BadgeCheck, Printer, ShieldX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Loading } from '@/components/ui/feedback';
import { plainDay, typedCode } from '@/lib/academy';
import { useInstituteName } from '@/lib/lab';
import { encodeQrMatrix, qrSvgPath } from '@/lib/qr';
import { usePageTitle } from '@/lib/ui-store';
import { APP_NAME, cn } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';
import type { PublicCertificate } from '@/types/proxmox';
import { PublicHeader } from './Courses';

const CODE_RE = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;

/** Anyone can check a certificate by its code; the holder can print it from the same page. */
export default function Verify() {
  const brand = useInstituteName();
  usePageTitle('Verify a certificate', brand);
  const { code: raw = '' } = useParams();
  const code = typedCode(raw);
  const navigate = useNavigate();
  const [typed, setTyped] = useState(code);
  const cert = useQuery({ queryKey: ['certificate', code], queryFn: () => proxmoxApi.checkCertificate(code), enabled: CODE_RE.test(code), retry: false });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    navigate(`/verify/${typed}`);
  };

  return (
    <div className="min-h-screen">
      <PublicHeader institute={cert.data?.institute} />
      <main className="mx-auto max-w-5xl px-4 pb-20 pt-8 sm:px-6 sm:pt-12 print:p-0">
        <div className="max-w-xl print:hidden">
          <h1 className="text-3xl font-semibold tracking-tight">Verify a certificate</h1>
          <p className="mt-2 text-ink-2">Type the code printed at the bottom of the certificate, for example ABCD-EFGH-JKLM.</p>
          <form onSubmit={submit} className="mt-5 flex gap-2">
            <label htmlFor="code" className="sr-only">
              Certificate code
            </label>
            <input
              id="code"
              className="field data max-w-xs uppercase tracking-wider"
              autoComplete="off"
              spellCheck={false}
              placeholder="XXXX-XXXX-XXXX"
              value={typed}
              onChange={(e) => setTyped(typedCode(e.target.value))}
              required
            />
            <Button type="submit" variant="primary" disabled={!CODE_RE.test(typed)}>
              Check
            </Button>
          </form>
        </div>

        <div className="mt-8 print:mt-0">
          {code && !CODE_RE.test(code) ? (
            <Alert>That isn’t a certificate code. Codes are three groups of four letters and digits.</Alert>
          ) : cert.isError ? (
            <Alert>{explain(cert.error)}</Alert>
          ) : cert.isLoading ? (
            <Loading>Checking…</Loading>
          ) : cert.data ? (
            <Result c={cert.data} />
          ) : null}
        </div>
      </main>
    </div>
  );
}

function Result({ c }: { c: PublicCertificate }) {
  if (c.revoked)
    return (
      <div role="alert" className="flex max-w-xl items-start gap-3 rounded-lg border border-danger/30 bg-danger-soft p-5 text-danger">
        <ShieldX className="mt-0.5 h-6 w-6 shrink-0" aria-hidden />
        <div>
          <p className="font-semibold">This certificate is no longer valid</p>
          <p className="mt-1 text-sm">
            Code <span className="data">{c.code}</span> was issued to {c.student} for {c.course}, and has since been withdrawn by the institute.
          </p>
        </div>
      </div>
    );
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <p role="status" className="flex items-center gap-2 font-medium text-ok">
          <BadgeCheck className="h-5 w-5" aria-hidden /> Genuine certificate, issued {plainDay(c.issued_on)}
        </p>
        <Button onClick={() => window.print()}>
          <Printer aria-hidden /> Print or save as PDF
        </Button>
      </div>
      <CertificateSheet c={c} />
    </>
  );
}

/** The certificate itself, laid out for an A4 landscape page. */
function CertificateSheet({ c }: { c: PublicCertificate }) {
  const name = c.institute.name || APP_NAME;
  const verifyUrl = `${window.location.origin}/verify/${encodeURIComponent(c.code)}`;
  const qr = useMemo(() => {
    const matrix = encodeQrMatrix(verifyUrl);
    return matrix.length > 0 ? { size: matrix.length, path: qrSvgPath(matrix) } : null;
  }, [verifyUrl]);
  return (
    <article
      aria-label={`Certificate for ${c.student}`}
      className={cn(
        'mt-5 w-full rounded-lg sm:aspect-[1.414] print:aspect-[1.414] border border-line bg-white p-3 text-neutral-900 shadow-panel sm:p-5',
        'print:mt-0 print:rounded-none print:border-0 print:shadow-none',
      )}
    >
      <div className="flex flex-col items-center justify-between gap-6 rounded border-[3px] sm:h-full print:h-full border-double border-neutral-400 px-6 py-6 text-center sm:px-12 sm:py-10">
        <style>{'@media print { @page { size: A4 landscape; margin: 10mm; } body { background: #fff !important; } }'}</style>
        <div>
          <p className="font-display text-lg font-extrabold uppercase tracking-[0.2em] sm:text-2xl">{name}</p>
          {c.institute.address && <p className="mt-1 text-[10px] text-neutral-600 sm:text-xs">{c.institute.address}</p>}
        </div>
        <div>
          <p className="text-xs uppercase tracking-[0.3em] text-neutral-500 sm:text-sm">Certificate of completion</p>
          <p className="mt-3 text-xs text-neutral-600 sm:mt-5 sm:text-base">This is to certify that</p>
          <p className="mt-1 font-display text-2xl font-semibold sm:mt-2 sm:text-5xl">{c.student}</p>
          <p className="mt-2 text-xs text-neutral-600 sm:mt-4 sm:text-base">has successfully completed the course</p>
          <p className="mt-1 text-lg font-semibold sm:text-3xl">{c.course}</p>
          {(c.cohort || c.remark) && <p className="mt-1 text-xs text-neutral-600 sm:mt-2 sm:text-sm">{[c.cohort && `Batch ${c.cohort}`, c.remark].filter(Boolean).join(' · ')}</p>}
        </div>
        <div className="flex w-full flex-wrap items-end justify-between gap-4 text-left text-[10px] sm:grid sm:grid-cols-2 sm:gap-6 sm:text-sm print:grid print:grid-cols-2 print:gap-6 print:text-sm">
          <div className="flex min-w-0 items-center gap-3 sm:gap-4 print:gap-4">
            {qr && (
              <div className="h-14 w-14 shrink-0 rounded-sm border border-neutral-300 bg-white p-1 sm:h-20 sm:w-20 sm:p-1.5 print:h-20 print:w-20 print:p-1.5">
                <svg
                  viewBox={`0 0 ${qr.size} ${qr.size}`}
                  shapeRendering="crispEdges"
                  role="img"
                  aria-label={`QR code to verify certificate ${c.code}`}
                  className="h-full w-full"
                >
                  <rect width={qr.size} height={qr.size} fill="#ffffff" />
                  <path d={qr.path} fill="#171717" />
                </svg>
              </div>
            )}
            <div className="min-w-0">
              <p className="text-neutral-500">Date of issue</p>
              <p className="font-medium">{plainDay(c.issued_on)}</p>
              <p className="mt-1.5 break-all text-neutral-500 sm:mt-2">Verify at {location.host}/verify</p>
              <p className="data font-medium tracking-wider">{c.code}</p>
            </div>
          </div>
          <div className="ml-auto justify-self-end text-right">
            <div className="mb-1 ml-auto h-8 w-36 border-b border-neutral-500 sm:h-12 sm:w-56 print:h-12 print:w-56" aria-hidden />
            <p className="font-medium">{c.institute.signatory || 'Authorised signatory'}</p>
            <p className="text-neutral-500">{name}</p>
          </div>
        </div>
      </div>
    </article>
  );
}
