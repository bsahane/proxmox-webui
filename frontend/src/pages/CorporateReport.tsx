import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, Loading } from '@/components/ui/feedback';
import { CorporateReportSheet } from '@/pages/AdminCorporate';
import { PublicFooter, PublicHeader } from '@/pages/Courses';
import { useSeoMeta } from '@/lib/seo';
import { formatDay } from '@/lib/updates';
import { APP_NAME } from '@/lib/utils';
import { explain, proxmoxApi } from '@/services/proxmox-api';

/** Public read-only HR training report for a corporate client's cohorts (/corporate/:code). */
export default function CorporateReport() {
  const { code = '' } = useParams();
  const report = useQuery({
    queryKey: ['public-corporate-report', code],
    queryFn: () => proxmoxApi.publicCorporateReport(code),
    enabled: Boolean(code),
    retry: false,
  });

  const brand = report.data?.institute?.name || APP_NAME;
  useSeoMeta({
    title: report.data
      ? `${report.data.company} — Corporate training report · ${brand}`
      : `Corporate training report · ${brand}`,
    noindex: true,
  });

  return (
    <div className="min-h-screen">
      <PublicHeader institute={report.data?.institute} />
      <main className="mx-auto max-w-6xl px-4 pb-20 pt-8 sm:px-6 sm:pt-10">
        {report.isError ? (
          <Alert>{explain(report.error)}</Alert>
        ) : !report.data ? (
          <Loading>Loading corporate training report…</Loading>
        ) : (
          <div className="space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h1 className="text-3xl font-semibold tracking-tight">{report.data.company} — Training report</h1>
                <p className="mt-1 text-sm text-ink-2">
                  {[
                    report.data.contactName && `Prepared for ${report.data.contactName}`,
                    `Updated ${formatDay(report.data.generatedAt)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <Button className="print:hidden" onClick={() => window.print()}>
                <Printer aria-hidden /> Print or save as PDF
              </Button>
            </div>
            <CorporateReportSheet report={report.data} />
          </div>
        )}
      </main>
      <PublicFooter institute={report.data?.institute} />
    </div>
  );
}
