import Link from 'next/link'
import { redirect } from 'next/navigation'
import { FolderKanban, UserX } from 'lucide-react'
import { getSession } from '@/lib/session'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { PageHeader } from '@/components/ui/page-header'
import { formatPeriod } from '@/features/worklog/report-build'
import { loadReport } from '@/features/worklog/report-load'
import type { RawReportParams } from '@/features/worklog/report-params'
import { ReportControls } from '@/features/worklog/components/report-controls'
import { ReportDocument } from '@/features/worklog/components/report-document'

export const metadata = { title: 'Reports' }

/**
 * /reports — every work-log report on one page: pick the report and the
 * period, read it as a document, export it. Same access as /progress
 * (worklog.view); a seat without it is sent to its own work log.
 */
export default async function ReportsPage(props: { searchParams: Promise<RawReportParams> }) {
  const session = await getSession()
  if (!session?.user) return null

  const load = await loadReport(await props.searchParams)
  const header = (
    <PageHeader title="Reports" description="Work-log reports by day, week or month." />
  )

  if (!load.ok) {
    if (load.reason === 'forbidden') redirect('/worklog')
    return (
      <div className="flex flex-1 flex-col gap-6 p-6 md:p-8">
        {header}
        {load.reason === 'deactivated' ? (
          <EmptyState
            icon={UserX}
            title="This account is deactivated"
            description="Reports are read through your seat, and a deactivated account holds none."
          />
        ) : (
          <EmptyState
            icon={FolderKanban}
            title="No projects assigned yet"
            description="Reports cover the people on your projects, and you don't hold any yet."
            action={
              <Button variant="outline" size="sm" render={<Link href="/worklog" />}>
                Your own work log
              </Button>
            }
          />
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-1 flex-col gap-6 p-6 md:p-8">
      {header}
      <div className="rounded-xl border border-border bg-card p-4">
        <ReportControls
          params={load.params}
          window={load.window}
          periodLabel={formatPeriod(load.window.from, load.window.to)}
          people={load.people}
          projects={load.projects}
        />
      </div>
      <div className="overflow-x-auto rounded-xl bg-muted/40 p-4 md:p-8">
        <ReportDocument
          params={load.params}
          data={load.data}
          projectFacts={load.projectFacts}
          filterSummary={load.filterSummary}
          generatedOn={load.today}
        />
      </div>
    </div>
  )
}
