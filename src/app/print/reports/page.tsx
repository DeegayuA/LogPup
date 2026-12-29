import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/session'
import { loadReport } from '@/features/worklog/report-load'
import { REPORT_TYPE_LABEL, reportHref, type RawReportParams } from '@/features/worklog/report-params'
import { ReportDocument } from '@/features/worklog/components/report-document'
import { ReportPrintToolbar } from './report-print-toolbar'

/**
 * Print-clean A4 view of a report — the PDF path. The browser's own "Save as
 * PDF" produces the file, because browser text shaping is the only renderer
 * that gets Sinhala names and notes right. No app chrome on this route.
 */

export async function generateMetadata(props: {
  searchParams: Promise<RawReportParams>
}): Promise<Metadata> {
  const raw = await props.searchParams
  const type = Array.isArray(raw.type) ? raw.type[0] : raw.type
  const label = REPORT_TYPE_LABEL[type as keyof typeof REPORT_TYPE_LABEL] ?? REPORT_TYPE_LABEL.progress
  return { title: label }
}

export default async function PrintReportPage(props: { searchParams: Promise<RawReportParams> }) {
  const session = await getSession()
  if (!session?.user) redirect('/sign-in')

  const load = await loadReport(await props.searchParams)
  if (!load.ok) redirect('/worklog')

  return (
    <div className="min-h-screen bg-neutral-100 text-neutral-900 [color-scheme:light] print:min-h-0 print:bg-white">
      <style>{`
        @page { size: A4; margin: 14mm 12mm; }
        @media print {
          html, body { background: #fff !important; }
          .report-sheet { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
        }
      `}</style>
      <ReportPrintToolbar backHref={reportHref(load.params)} />
      <main className="px-4 py-8 print:p-0">
        <ReportDocument
          params={load.params}
          data={load.data}
          projectFacts={load.projectFacts}
          filterSummary={load.filterSummary}
          generatedOn={load.today}
        />
      </main>
    </div>
  )
}
