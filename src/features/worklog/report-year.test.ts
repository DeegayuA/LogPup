import { describe, expect, it } from 'vitest'
import {
  buildPersonTotals,
  NO_PROJECT,
  type ReportDataset,
  type ReportEntry,
  type ReportPerson,
} from './report-build'
import { buildReportCsv } from './report-csv'
import { DEFAULT_REPORT_PARAMS } from './report-params'
import {
  buildYearHoursByCategory,
  buildYearHoursByPerson,
  buildYearHoursByProject,
  buildYearMissingByPerson,
  isYearSummary,
  monthKeys,
  monthShort,
} from './report-year'

function person(over: Partial<ReportPerson> = {}): ReportPerson {
  return {
    id: 'u1',
    name: 'Danu',
    title: null,
    employmentType: 'permanent',
    team: 'R&D',
    joinDay: '2026-01-01',
    logs: true,
    ...over,
  }
}

let n = 0
function entry(over: Partial<ReportEntry>): ReportEntry {
  n += 1
  return {
    id: `e${n}`,
    userId: 'u1',
    day: '2026-11-03',
    minutes: 60,
    appId: 'a1',
    appName: 'Solar App',
    taskTitle: null,
    category: 'task',
    note: null,
    ...over,
  }
}

// The whole of 2026, read on 19 Dec.
function year(over: Partial<ReportDataset> = {}): ReportDataset {
  return {
    from: '2026-01-01',
    to: '2026-12-31',
    today: '2026-12-19',
    people: [person(), person({ id: 'u2', name: 'Asha', team: 'Ops' })],
    entries: [],
    dailyLogs: [],
    absences: [],
    schedules: new Map(),
    closedDays: new Set(),
    holidayNames: new Map(),
    ...over,
  }
}

describe('which reports become a year summary', () => {
  it('is progress, entries and missing over a year only', () => {
    for (const type of ['progress', 'entries', 'missing'] as const) {
      expect(isYearSummary({ type, period: 'year' })).toBe(true)
      expect(isYearSummary({ type, period: 'month' })).toBe(false)
    }
    for (const type of ['hours', 'leave', 'project'] as const) {
      expect(isYearSummary({ type, period: 'year' })).toBe(false)
    }
  })
})

describe('months', () => {
  it('lists every month of the period', () => {
    expect(monthKeys('2026-01-01', '2026-12-31')).toHaveLength(12)
    expect(monthKeys('2026-11-15', '2027-02-01')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02'])
    expect(monthShort('2026-03')).toBe('Mar')
  })
})

describe('year grids', () => {
  const data = year({
    entries: [
      entry({ day: '2026-11-03', minutes: 120 }),
      entry({ day: '2026-12-01', minutes: 60, appId: null, appName: null, category: 'admin' }),
      entry({ userId: 'u2', day: '2026-12-02', minutes: 30, appId: 'a2', appName: 'Store' }),
      // Someone not in the report is never counted.
      entry({ userId: 'gone', day: '2026-12-02', minutes: 999 }),
    ],
  })

  it('puts each person’s hours in the right month, and everyone is listed', () => {
    const grid = buildYearHoursByPerson(data)
    expect(grid.months).toHaveLength(12)
    expect(grid.rows.map((r) => r.label)).toEqual(['Asha', 'Danu']) // Ops before R&D
    const danu = grid.rows.find((r) => r.key === 'u1')!
    expect(danu.values[10]).toBe(120)
    expect(danu.values[11]).toBe(60)
    expect(danu.total).toBe(180)
    expect(grid.grandTotal).toBe(210)
    expect(grid.totals[11]).toBe(90)
  })

  it('groups hours by project with No project last, and by category', () => {
    const projects = buildYearHoursByProject(data)
    expect(projects.rows.map((r) => r.label)).toEqual(['Solar App', 'Store', NO_PROJECT])
    expect(projects.grandTotal).toBe(210)
    const categories = buildYearHoursByCategory(data)
    expect(categories.rows.map((r) => r.label)).toEqual(['Task', 'Admin'])
  })

  it('missing days by month add up to the same total as the normal report', () => {
    const grid = buildYearMissingByPerson(data)
    const totals = new Map(buildPersonTotals(data).map((t) => [t.person.id, t.daysMissed]))
    expect(grid.rows.length).toBeGreaterThan(0)
    for (const row of grid.rows) expect(row.total).toBe(totals.get(row.key))
    // Nothing is owed after today.
    expect(grid.rows.every((r) => r.values[11] <= 19)).toBe(true)
  })
})

describe('year CSV', () => {
  it('writes month columns, not one row per day', () => {
    const csv = buildReportCsv(
      { ...DEFAULT_REPORT_PARAMS, type: 'entries', period: 'year' },
      year({ entries: [entry({ minutes: 90 })] }),
    )
    const lines = csv.replace('\uFEFF', '').trim().split('\r\n')
    expect(lines[0]).toBe('Hours by project')
    expect(lines[1]).toBe(
      'Project,Jan 2026,Feb 2026,Mar 2026,Apr 2026,May 2026,Jun 2026,Jul 2026,Aug 2026,Sep 2026,Oct 2026,Nov 2026,Dec 2026,Total',
    )
    expect(lines[2]).toMatch(/^Solar App,.*,1\.50,0\.00,1\.50$/)
    expect(lines).toContain('Hours by category')
  })

  it('leaves a month report as it was', () => {
    const csv = buildReportCsv(
      { ...DEFAULT_REPORT_PARAMS, type: 'entries', period: 'month' },
      year({ entries: [entry({ minutes: 90 })] }),
    )
    expect(csv.replace('\uFEFF', '').startsWith('Date,Person')).toBe(true)
  })
})
