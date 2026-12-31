import {
  NO_PROJECT,
  NO_TEAM,
  buildPersonMonths,
  categoryLabel,
  projectLabel,
  type ReportDataset,
} from '@/features/worklog/report-build'
import type { ReportParams } from '@/features/worklog/report-params'

/**
 * The year summaries: month-by-month tables in place of day-by-day lists.
 *
 * WHY. A year of the Progress report or All entries is every day for every
 * person — about 14,000 rows for 40 people — too slow to load and hundreds of
 * pages to print. Missing work logs would list hundreds of dates per person.
 * So for a YEAR those three reports become monthly totals; pick Month to see
 * the days. Hours summary, Leave and Project summary are already summaries
 * and stay as they are.
 *
 * The numbers come from the same day facts as the other reports, so a
 * year's months add up to the twelve month reports.
 */

export const YEAR_SUMMARY_TYPES = ['progress', 'entries', 'missing'] as const

export function isYearSummary(params: Pick<ReportParams, 'type' | 'period'>): boolean {
  return (
    params.period === 'year' && (YEAR_SUMMARY_TYPES as readonly string[]).includes(params.type)
  )
}

export type MonthGridRow = {
  key: string
  label: string
  /** Second column (team), when the grid has one. */
  sub: string | null
  /** One value per month in `MonthGrid.months` order. */
  values: number[]
  total: number
}

export type MonthGrid = {
  /** 'YYYY-MM', first to last month of the period. */
  months: string[]
  rows: MonthGridRow[]
  /** Column totals, one per month. */
  totals: number[]
  grandTotal: number
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** 'YYYY-MM' → 'Jan'. */
export function monthShort(month: string): string {
  return MONTH_SHORT[Number(month.slice(5, 7)) - 1] ?? month
}

/** Every 'YYYY-MM' from the month of `from` to the month of `to`. */
export function monthKeys(from: string, to: string): string[] {
  const out: string[] = []
  let year = Number(from.slice(0, 4))
  let month = Number(from.slice(5, 7))
  const last = to.slice(0, 7)
  for (let guard = 0; guard < 240; guard += 1) {
    const key = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
    out.push(key)
    if (key >= last) break
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
  }
  return out
}

function grid(months: string[], rows: MonthGridRow[]): MonthGrid {
  const totals = months.map((_, i) => rows.reduce((sum, row) => sum + row.values[i], 0))
  return { months, rows, totals, grandTotal: totals.reduce((a, b) => a + b, 0) }
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0)
}

function byTeamThenName(a: MonthGridRow, b: MonthGridRow): number {
  const ta = a.sub ?? NO_TEAM
  const tb = b.sub ?? NO_TEAM
  if (ta !== tb) {
    if (ta === NO_TEAM) return 1
    if (tb === NO_TEAM) return -1
    return ta.localeCompare(tb)
  }
  return a.label.localeCompare(b.label)
}

/** Hours logged (minutes) per person per month. Everyone in the report is listed, 0 included. */
export function buildYearHoursByPerson(data: ReportDataset): MonthGrid {
  const months = monthKeys(data.from, data.to)
  const rows = buildPersonMonths(data).map(({ person, months: cells }) => {
    const values = months.map((m) => cells.get(m)?.loggedMinutes ?? 0)
    return { key: person.id, label: person.name, sub: person.team ?? NO_TEAM, values, total: sum(values) }
  })
  return grid(months, rows.sort(byTeamThenName))
}

/** Missing work-log days per person per month. Only people who missed a day. */
export function buildYearMissingByPerson(data: ReportDataset): MonthGrid {
  const months = monthKeys(data.from, data.to)
  const rows = buildPersonMonths(data)
    .map(({ person, months: cells }) => {
      const values = months.map((m) => cells.get(m)?.daysMissed ?? 0)
      return { key: person.id, label: person.name, sub: person.team ?? NO_TEAM, values, total: sum(values) }
    })
    .filter((row) => row.total > 0)
    .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label))
  return grid(months, rows)
}

function entryGrid(
  data: ReportDataset,
  keyOf: (entry: ReportDataset['entries'][number]) => { key: string; label: string },
  lastKey: string | null,
): MonthGrid {
  const months = monthKeys(data.from, data.to)
  const index = new Map(months.map((m, i) => [m, i]))
  const people = new Set(data.people.map((p) => p.id))
  const rows = new Map<string, MonthGridRow>()
  for (const entry of data.entries) {
    if (!people.has(entry.userId)) continue
    const col = index.get(entry.day.slice(0, 7))
    if (col === undefined) continue
    const { key, label } = keyOf(entry)
    const row = rows.get(key) ?? { key, label, sub: null, values: months.map(() => 0), total: 0 }
    row.values[col] += entry.minutes
    row.total += entry.minutes
    rows.set(key, row)
  }
  const list = [...rows.values()].sort((a, b) => {
    if (a.key === lastKey) return 1
    if (b.key === lastKey) return -1
    return b.total - a.total || a.label.localeCompare(b.label)
  })
  return grid(months, list)
}

/** Hours (minutes) per project per month; "No project" last. */
export function buildYearHoursByProject(data: ReportDataset): MonthGrid {
  return entryGrid(data, (e) => ({ key: e.appId ?? '', label: e.appId ? projectLabel(e) : NO_PROJECT }), '')
}

/** Hours (minutes) per entry category per month. */
export function buildYearHoursByCategory(data: ReportDataset): MonthGrid {
  return entryGrid(data, (e) => ({ key: e.category, label: categoryLabel(e.category) }), null)
}
