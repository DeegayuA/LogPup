import { getSession } from '@/lib/session'
import { loadReport } from '@/features/worklog/report-load'
import { buildReportCsv } from '@/features/worklog/report-csv'
import type { RawReportParams } from '@/features/worklog/report-params'

/**
 * GET /reports/export — the report on screen as a CSV file for Excel.
 *
 * Same loader as the page, so the same access check and the same filters:
 * the file can never hold a row the page would not have shown.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await getSession()
  if (!session?.user) return new Response('Not signed in', { status: 401 })

  const url = new URL(request.url)
  const raw: RawReportParams = Object.fromEntries(url.searchParams.entries())
  const load = await loadReport(raw)
  if (!load.ok) return new Response('Not allowed', { status: 403 })

  const csv = buildReportCsv(load.params, load.data, load.projectFacts)
  const name = `logpup-${load.params.type}-report-${load.window.from}_to_${load.window.to}.csv`
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
