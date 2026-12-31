import { WORK_DAY_PATTERN } from '@/features/worklog/worklog-day'
import { addDaysIso, mondayOf } from '@/features/worklog/progress-params'
import { COMPANY_IDS, type CompanyId } from '@/features/worklog/companies'

/**
 * URL params for /reports, and the hrefs that set them.
 *
 * Same house rule as progress-params.ts: the whole report lives in the query
 * string, so a report somebody shaped is a link they can send or bookmark, and
 * the page, the print view and the CSV export all read the SAME parse — three
 * surfaces can never disagree about which days or people a report covers.
 *
 * Parsing is total: a malformed value falls back to the default instead of
 * throwing, because these arrive from bookmarks and hand-edited URLs.
 */

export const REPORT_TYPES = ['progress', 'hours', 'entries', 'leave', 'missing', 'project'] as const
export type ReportType = (typeof REPORT_TYPES)[number]

export const REPORT_TYPE_LABEL: Record<ReportType, string> = {
  progress: 'Progress report',
  hours: 'Hours summary',
  entries: 'All work-log entries',
  leave: 'Leave report',
  missing: 'Missing work logs',
  project: 'Project summary',
}

/** One line under the report picker, saying what the report answers. */
export const REPORT_TYPE_HINT: Record<ReportType, string> = {
  progress: 'What each person worked on, day by day, with leave and missing days.',
  hours: 'Hours logged against expected hours, grouped the way you choose.',
  entries: 'Every work-log entry in the period, one row each.',
  leave: 'Approved leave in the period.',
  missing: 'Working days with no work log and no approved leave.',
  project:
    'Where a project stands: hours, tasks, sprint, bugs and meetings. Pick a project, or leave it on All projects for one row each.',
}

export const REPORT_PERIODS = ['day', 'week', 'month', 'year'] as const
export type ReportPeriod = (typeof REPORT_PERIODS)[number]

export const REPORT_PERIOD_LABEL: Record<ReportPeriod, string> = {
  day: 'Day',
  week: 'Week',
  month: 'Month',
  year: 'Year',
}

export const REPORT_GROUPS = ['person', 'project', 'team', 'employment', 'category'] as const
export type ReportGroup = (typeof REPORT_GROUPS)[number]

export const REPORT_GROUP_LABEL: Record<ReportGroup, string> = {
  person: 'Person',
  project: 'Project',
  team: 'Team',
  employment: 'Employment type',
  category: 'Category',
}

export type ReportParams = {
  type: ReportType
  period: ReportPeriod
  /** Any ISO day inside the wanted period, or null for the current one. */
  date: string | null
  /** Hours summary only: what the rows are. */
  group: ReportGroup
  /** One person id, or null for everybody the viewer may see. */
  person: string | null
  /** One project id, or null for every project. */
  app: string | null
  /** One company (from people's org tags), or null for every company. */
  company: CompanyId | null
}

export type RawReportParams = {
  type?: string | string[]
  period?: string | string[]
  date?: string | string[]
  group?: string | string[]
  person?: string | string[]
  app?: string | string[]
  company?: string | string[]
}

export const DEFAULT_REPORT_PARAMS: ReportParams = {
  type: 'progress',
  period: 'week',
  date: null,
  group: 'person',
  person: null,
  app: null,
  company: null,
}

const MAX_ID_CHARS = 60
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function oneOf<T extends string>(list: readonly T[], value: string | undefined, fallback: T): T {
  return (list as readonly string[]).includes(value ?? '') ? (value as T) : fallback
}

/** Matches the shape AND survives a calendar round trip (no 2026-02-31). */
export function isValidIsoDay(value: string): boolean {
  if (!WORK_DAY_PATTERN.test(value)) return false
  const date = new Date(`${value}T12:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/** An id is only ever compared against ids we loaded, but it must look like one. */
function parseId(value: string | undefined): string | null {
  if (!value || value.length > MAX_ID_CHARS) return null
  return UUID_PATTERN.test(value) ? value.toLowerCase() : null
}

export function parseReportParams(raw: RawReportParams): ReportParams {
  const date = first(raw.date)
  return {
    type: oneOf(REPORT_TYPES, first(raw.type), DEFAULT_REPORT_PARAMS.type),
    period: oneOf(REPORT_PERIODS, first(raw.period), DEFAULT_REPORT_PARAMS.period),
    date: date && isValidIsoDay(date) ? date : null,
    group: oneOf(REPORT_GROUPS, first(raw.group), DEFAULT_REPORT_PARAMS.group),
    person: parseId(first(raw.person)),
    app: parseId(first(raw.app)),
    company: (COMPANY_IDS as readonly string[]).includes(first(raw.company) ?? '')
      ? (first(raw.company) as CompanyId)
      : null,
  }
}

export type ReportWindow = {
  /** Inclusive bounds, Asia/Colombo ISO days. */
  from: string
  to: string
  /** A day inside the previous / next period, for the arrows. */
  prevDate: string
  nextDate: string
  /** False when the next period starts after today. */
  hasNext: boolean
}

function shiftMonthFirst(iso: string, months: number): string {
  const total = Number(iso.slice(0, 4)) * 12 + (Number(iso.slice(5, 7)) - 1) + months
  const year = Math.floor(total / 12)
  const month = (total % 12) + 1
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`
}

/**
 * The days a report covers. A week runs Monday to Sunday — Sunday is in the
 * range but owes no hours under the studio pattern, so it costs nothing and a
 * Sunday entry is still reported rather than silently dropped.
 */
export function resolveReportWindow(params: ReportParams, today: string): ReportWindow {
  const anchor = params.date ?? today
  let from: string
  let to: string
  let prevDate: string
  let nextDate: string
  if (params.period === 'day') {
    from = anchor
    to = anchor
    prevDate = addDaysIso(anchor, -1)
    nextDate = addDaysIso(anchor, 1)
  } else if (params.period === 'week') {
    from = mondayOf(anchor)
    to = addDaysIso(from, 6)
    prevDate = addDaysIso(from, -7)
    nextDate = addDaysIso(from, 7)
  } else if (params.period === 'year') {
    // A calendar year, January to December (not a financial year).
    const year = Number(anchor.slice(0, 4))
    from = `${String(year).padStart(4, '0')}-01-01`
    to = `${String(year).padStart(4, '0')}-12-31`
    prevDate = `${String(year - 1).padStart(4, '0')}-01-01`
    nextDate = `${String(year + 1).padStart(4, '0')}-01-01`
  } else {
    from = shiftMonthFirst(anchor, 0)
    nextDate = shiftMonthFirst(anchor, 1)
    to = addDaysIso(nextDate, -1)
    prevDate = shiftMonthFirst(anchor, -1)
  }
  return { from, to, prevDate, nextDate, hasNext: nextDate <= today }
}

function toSearch(params: ReportParams): string {
  const search = new URLSearchParams()
  if (params.type !== DEFAULT_REPORT_PARAMS.type) search.set('type', params.type)
  if (params.period !== DEFAULT_REPORT_PARAMS.period) search.set('period', params.period)
  if (params.date) search.set('date', params.date)
  if (params.type === 'hours' && params.group !== DEFAULT_REPORT_PARAMS.group) {
    search.set('group', params.group)
  }
  if (params.person) search.set('person', params.person)
  if (params.company) search.set('company', params.company)
  if (params.app) search.set('app', params.app)
  return search.toString()
}

function withSearch(path: string, params: ReportParams): string {
  const query = toSearch(params)
  return query ? `${path}?${query}` : path
}

export function reportHref(params: ReportParams, patch: Partial<ReportParams> = {}): string {
  return withSearch('/reports', { ...params, ...patch })
}

/**
 * The "who and what" filters: company, person, project. They live in the URL,
 * so they stay set when the report or period changes — and a filter left on
 * from an earlier report is easy to miss. "Clear filters" applies this patch
 * (period and date kept); switching report clears only person and project.
 */
export const CLEAR_REPORT_FILTERS = { company: null, person: null, app: null } satisfies Partial<ReportParams>

/** How many of company, person and project are narrowing the report. */
export function activeFilterCount(params: ReportParams): number {
  return [params.company, params.person, params.app].filter((value) => value != null).length
}

export function reportPrintHref(params: ReportParams): string {
  return withSearch('/print/reports', params)
}

export function reportCsvHref(params: ReportParams): string {
  return withSearch('/reports/export', params)
}
