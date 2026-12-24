import { loadActor } from '@/features/auth/actor'
import { effectiveGrant } from '@/features/auth/capabilities'
import { resolveWorkDay } from '@/features/worklog/worklog-day'
import type { ProgressScope } from '@/features/worklog/progress-queries'
import {
  parseReportParams,
  resolveReportWindow,
  type RawReportParams,
  type ReportParams,
  type ReportWindow,
} from '@/features/worklog/report-params'
import {
  getReportDataset,
  listReportPeople,
  listReportProjects,
  type ReportFilterOption,
} from '@/features/worklog/report-queries'
import type { ReportDataset } from '@/features/worklog/report-build'

/**
 * The one entry point for /reports, /print/reports and /reports/export.
 *
 * Access is `worklog.view` — the SAME grant /progress redirects on — so the
 * three report surfaces and the sidebar row cannot disagree about who may
 * read other people's work logs. A person or project id in the URL that the
 * viewer cannot see is dropped here, before any read, rather than trusted.
 */

export type ReportLoad =
  | { ok: false; reason: 'deactivated' | 'forbidden' | 'no-scope' }
  | {
      ok: true
      params: ReportParams
      window: ReportWindow
      today: string
      people: ReportFilterOption[]
      projects: ReportFilterOption[]
      data: ReportDataset
      filterSummary: string
    }

export async function loadReport(raw: RawReportParams): Promise<ReportLoad> {
  const actor = await loadActor()
  if (!actor) return { ok: false, reason: 'deactivated' }

  const grant = effectiveGrant(actor.role, actor.employmentType, 'worklog.view')
  if (grant !== 'all' && grant !== 'scoped') return { ok: false, reason: 'forbidden' }
  const scope: ProgressScope = grant === 'all' ? 'all' : actor.scopeAppIds
  if (scope !== 'all' && scope.size === 0) return { ok: false, reason: 'no-scope' }

  const parsed = parseReportParams(raw)
  const today = resolveWorkDay(new Date())

  const [roster, projects] = await Promise.all([
    listReportPeople(scope, actor.id),
    listReportProjects(scope),
  ])

  const person = roster.find((p) => p.id === parsed.person) ?? null
  const project = projects.find((p) => p.id === parsed.app) ?? null
  const params: ReportParams = { ...parsed, person: person?.id ?? null, app: project?.id ?? null }
  const window = resolveReportWindow(params, today)

  const data = await getReportDataset({
    people: roster,
    from: window.from,
    to: window.to,
    today,
    personId: params.person,
    appId: params.app,
  })

  return {
    ok: true,
    params,
    window,
    today,
    people: roster.map((p) => ({ id: p.id, name: p.name })),
    projects,
    data,
    filterSummary: `${person ? person.name : 'All people'} · ${project ? project.name : 'All projects'}`,
  }
}
