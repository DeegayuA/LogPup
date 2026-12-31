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
  getProjectFacts,
  getReportDataset,
  listReportPeople,
  listReportProjects,
  type ReportFilterOption,
} from '@/features/worklog/report-queries'
import type { ReportDataset } from '@/features/worklog/report-build'
import type { ProjectFacts } from '@/features/worklog/project-summary'
import { companyName } from '@/features/worklog/companies'

/**
 * The one entry point for /reports, /print/reports and /reports/export.
 *
 * Access is `worklog.view` — the SAME grant /progress redirects on — so the
 * three report surfaces and the sidebar row cannot disagree about who may
 * read other people's work logs. A person or project id in the URL that the
 * viewer cannot see is dropped here, before any read, rather than trusted.
 *
 * A company narrows the roster FIRST, so the People list, the report and the
 * exports all cover only that company's people, and a person from another
 * company left in the URL is dropped like any other unknown id.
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
      /** Project summary only: tasks, sprints, bugs and meetings. */
      projectFacts: ProjectFacts | null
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

  const company = parsed.company
  const people = company ? roster.filter((p) => p.companies.includes(company)) : roster

  // No person filter on the project summary: it is about a project, and the
  // Person choice is hidden there, so a person left in the URL is ignored.
  const person =
    parsed.type === 'project' ? null : (people.find((p) => p.id === parsed.person) ?? null)
  const project = projects.find((p) => p.id === parsed.app) ?? null
  const params: ReportParams = { ...parsed, person: person?.id ?? null, app: project?.id ?? null }
  const window = resolveReportWindow(params, today)

  // The project summary reads its tasks, sprints, bugs and meetings only for
  // projects the viewer may filter by — the same list the Project choice
  // offers — so it can never show a project the scope does not reach.
  const [data, projectFacts] = await Promise.all([
    getReportDataset({
      people,
      from: window.from,
      to: window.to,
      today,
      personId: params.person,
      appId: params.app,
    }),
    params.type === 'project'
      ? getProjectFacts({
          appIds: project ? [project.id] : projects.map((p) => p.id),
          from: window.from,
          to: window.to,
        })
      : Promise.resolve(null),
  ])

  return {
    ok: true,
    params,
    window,
    today,
    people: people.map((p) => ({ id: p.id, name: p.name })),
    projects,
    data,
    projectFacts,
    filterSummary: [
      company ? companyName(company) : 'All companies',
      ...(parsed.type === 'project' ? [] : [person ? person.name : 'All people']),
      project ? project.name : 'All projects',
    ].join(' · '),
  }
}
