import { describe, expect, it } from 'vitest'
import { buildReportCsv, csvCell } from './report-csv'
import { DEFAULT_REPORT_PARAMS } from './report-params'
import type { ReportDataset } from './report-build'

const data: ReportDataset = {
  from: '2026-12-14',
  to: '2026-12-14',
  today: '2026-12-19',
  people: [
    { id: 'u1', name: 'Danu', title: null, employmentType: 'intern', team: 'R&D', joinDay: '2026-01-01', logs: true },
  ],
  entries: [
    { id: 'e1', userId: 'u1', day: '2026-12-14', minutes: 90, appId: 'a1', appName: 'Solar App', taskTitle: null, category: 'task', note: '=HYPERLINK("x"), "quoted"' },
  ],
  dailyLogs: [],
  absences: [],
  schedules: new Map(),
  closedDays: new Set(),
  holidayNames: new Map(),
}

describe('csvCell', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell(3)).toBe('3')
    expect(csvCell(null)).toBe('')
  })

  it('neutralises formulas typed into notes', () => {
    expect(csvCell('=1+1')).toBe("'=1+1")
    expect(csvCell('@cmd')).toBe("'@cmd")
  })
})

describe('buildReportCsv', () => {
  it('starts with a BOM and writes ISO dates and decimal hours', () => {
    const csv = buildReportCsv({ ...DEFAULT_REPORT_PARAMS, type: 'entries' }, data)
    expect(csv.startsWith('\uFEFFDate,Person,Team,Project,Task,Category,Hours,Note\r\n')).toBe(true)
    expect(csv).toContain('2026-12-14,Danu,R&D,Solar App,,Task,1.50,"\'=HYPERLINK(""x""), ""quoted"""')
  })

  it('writes a header for every report type', () => {
    for (const type of ['progress', 'hours', 'leave', 'missing'] as const) {
      const csv = buildReportCsv({ ...DEFAULT_REPORT_PARAMS, type }, data)
      expect(csv.split('\r\n')[0].length).toBeGreaterThan(5)
    }
  })
})

describe('project summary CSV', () => {
  it('writes one row per project with its hours and counts, and a safe project name', () => {
    const csv = buildReportCsv({ ...DEFAULT_REPORT_PARAMS, type: 'project' }, data, {
      projects: [{ id: 'a1', name: '=Solar App', status: 'active', pm: 'Priya', lead: null, teamSize: 2 }],
      tasks: [],
      sprints: [],
      bugs: [{ appId: 'a1', status: 'open', createdDay: '2026-12-14', resolvedDay: null }],
      meetings: new Map([['a1', 1]]),
    })
    const lines = csv.replace('\uFEFF', '').trim().split('\r\n')
    expect(lines[0]).toMatch(/^Project,Status,PM,Lead,Team size,Hours,People,/)
    expect(lines[1]).toBe("'=Solar App,active,Priya,,2,1.50,1,0,0,0,,,,,,1,1,0,1")
  })

  it('writes only the header when there is nothing to report', () => {
    const csv = buildReportCsv({ ...DEFAULT_REPORT_PARAMS, type: 'project' }, data, null)
    expect(csv.replace('\uFEFF', '').trim().split('\r\n')).toHaveLength(1)
  })
})
