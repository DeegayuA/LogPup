import { describe, expect, it } from 'vitest'
import {
  buildEntryRows,
  buildHoursSummary,
  buildLeaveRows,
  buildMissingRows,
  buildPersonTotals,
  buildProgressReport,
  entryLine,
  formatDate,
  formatDayRange,
  formatHours,
  mergeBlocks,
  NO_TEAM,
  type ReportDataset,
  type ReportEntry,
  type ReportPerson,
} from './report-build'

// Week of Mon 14 Dec – Sun 20 Dec 2026, read on Sat 19 Dec.
function person(over: Partial<ReportPerson> = {}): ReportPerson {
  return {
    id: 'u1',
    name: 'Danu',
    title: 'UI/UX',
    employmentType: 'intern',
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
    day: '2026-12-14',
    minutes: 480,
    appId: 'a1',
    appName: 'Solar App',
    taskTitle: null,
    category: 'task',
    note: 'Purchase pages',
    ...over,
  }
}

function dataset(over: Partial<ReportDataset> = {}): ReportDataset {
  return {
    from: '2026-12-14',
    to: '2026-12-20',
    today: '2026-12-19',
    people: [person()],
    entries: [],
    dailyLogs: [],
    absences: [],
    schedules: new Map(),
    closedDays: new Set(),
    holidayNames: new Map(),
    ...over,
  }
}

describe('formatting', () => {
  it('uses decimal hours and plain dates', () => {
    expect(formatHours(90)).toBe('1.50')
    expect(formatHours(0)).toBe('0.00')
    expect(formatDate('2026-12-24')).toBe('24 Dec 2026')
    expect(formatDayRange('2026-12-14', '2026-12-16')).toBe('Mon 14 Dec – Wed 16 Dec')
  })

  it('an entry line names the project, task and note; non-task time names its category', () => {
    expect(entryLine(entry({ taskTitle: 'Login page', note: 'added validation' }))).toBe(
      'Solar App: Login page — added validation',
    )
    expect(entryLine(entry({ category: 'meeting', note: null, appId: null, appName: null }))).toBe('No project · Meeting')
    expect(entryLine(entry({ note: null, appName: null }))).toBe('Removed project')
  })
})

describe('buildPersonTotals', () => {
  it('counts expected hours on owed days only, up to today', () => {
    // Mon–Fri 8 h = 40 h; today (Sat 19) is not over, so it owes nothing yet.
    const [t] = buildPersonTotals(dataset())
    expect(t.expectedMinutes).toBe(40 * 60)
    expect(t.daysMissed).toBe(5)
  })

  it('holidays and whole-day leave are not missing and reduce expected hours', () => {
    const [t] = buildPersonTotals(
      dataset({
        closedDays: new Set(['2026-12-15']),
        absences: [{ id: 'l1', userId: 'u1', startDate: '2026-12-16', endDate: '2026-12-17', kind: 'annual', reason: null }],
        entries: [entry({ day: '2026-12-14' })],
      }),
    )
    expect(t.missedDays).toEqual(['2026-12-18'])
    expect(t.leaveDays).toBe(2)
    expect(t.expectedMinutes).toBe((8 + 8) * 60) // Mon, Fri
    expect(t.loggedMinutes).toBe(480)
  })

  it('a half day still owes a log and halves the expected hours', () => {
    const [t] = buildPersonTotals(
      dataset({
        from: '2026-12-14',
        to: '2026-12-14',
        absences: [{ id: 'l1', userId: 'u1', startDate: '2026-12-14', endDate: '2026-12-14', kind: 'half_day', reason: null }],
      }),
    )
    expect(t.missedDays).toEqual(['2026-12-14'])
    expect(t.expectedMinutes).toBe(240)
    expect(t.leaveDays).toBe(0.5)
  })

  it('days before joining, and people who do not log, owe nothing', () => {
    const [late, exempt] = buildPersonTotals(
      dataset({ people: [person({ joinDay: '2026-12-18' }), person({ id: 'u2', logs: false })] }),
    )
    expect(late.missedDays).toEqual(['2026-12-18'])
    expect(exempt.daysMissed).toBe(0)
    expect(exempt.expectedMinutes).toBe(0)
  })

  it('work logged before the account was created moves the start back', () => {
    const [t] = buildPersonTotals(
      dataset({ people: [person({ joinDay: '2026-12-22' })], entries: [entry({ day: '2026-12-16' })] }),
    )
    // Owed Wed 16 to Fri 18 (today, Sat 19, is not due): 24 h; Thu–Fri missed.
    expect(t.expectedMinutes).toBe(24 * 60)
    expect(t.missedDays).toEqual(['2026-12-17', '2026-12-18'])
  })

  it('a daily log without entries still counts as logged', () => {
    const [t] = buildPersonTotals(
      dataset({ from: '2026-12-14', to: '2026-12-14', dailyLogs: [{ userId: 'u1', day: '2026-12-14', note: 'Site visit' }] }),
    )
    expect(t.daysLogged).toBe(1)
    expect(t.daysMissed).toBe(0)
  })
})

describe('buildProgressReport', () => {
  it('merges identical consecutive days, keeps every entry, and shows leave and No entry', () => {
    const report = buildProgressReport(
      dataset({
        entries: [
          entry({ day: '2026-12-14' }),
          entry({ day: '2026-12-15' }),
          entry({ day: '2026-12-16', note: 'Finance page review', minutes: 300 }),
          entry({ day: '2026-12-16', appName: 'AmpereArc', note: 'Bug fixes', minutes: 180 }),
        ],
        absences: [{ id: 'l1', userId: 'u1', startDate: '2026-12-17', endDate: '2026-12-17', kind: 'annual', reason: null }],
      }),
    )
    const blocks = report.teams[0].people[0].blocks
    expect(blocks.map((b) => [b.from, b.to, b.kind])).toEqual([
      ['2026-12-14', '2026-12-15', 'work'],
      ['2026-12-16', '2026-12-16', 'work'],
      ['2026-12-17', '2026-12-17', 'leave'],
      ['2026-12-18', '2026-12-18', 'missing'],
    ])
    expect(blocks[0].minutes).toBe(960)
    expect(blocks[1].lines).toEqual(['Solar App: Finance page review', 'AmpereArc: Bug fixes'])
    expect(blocks[2].lines[0]).toMatch(/^On leave — /)
    expect(report.totalMinutes).toBe(1440)
  })

  it('approved leave shows even before the join day or later in the period; today is never No entry', () => {
    const report = buildProgressReport(
      dataset({
        people: [person({ joinDay: '2026-12-18' })],
        absences: [
          { id: 'l1', userId: 'u1', startDate: '2026-12-16', endDate: '2026-12-16', kind: 'sick', reason: null },
          { id: 'l2', userId: 'u1', startDate: '2026-12-19', endDate: '2026-12-21', kind: 'annual', reason: null },
        ],
        to: '2026-12-21',
        today: '2026-12-18',
      }),
    )
    expect(report.teams[0].people[0].blocks.map((b) => [b.from, b.to, b.kind])).toEqual([
      ['2026-12-16', '2026-12-16', 'leave'],
      ['2026-12-19', '2026-12-21', 'leave'],
    ])
  })

  it('sections by team with "No team" last, and rolls up projects', () => {
    const report = buildProgressReport(
      dataset({
        people: [person({ id: 'u2', name: 'Kopuraj', team: null }), person(), person({ id: 'u3', name: 'Pasindu', team: 'Syntax Genie' })],
        entries: [entry({}), entry({ userId: 'u3', minutes: 120 })],
      }),
    )
    expect(report.teams.map((t) => t.team)).toEqual(['R&D', 'Syntax Genie', NO_TEAM])
    expect(report.rollup).toEqual([
      {
        key: 'a1',
        project: 'Solar App',
        minutes: 600,
        people: [
          { name: 'Danu', days: 1, minutes: 480 },
          { name: 'Pasindu', days: 1, minutes: 120 },
        ],
      },
    ])
  })

  it('a project-filtered report does not call a day on another project missing', () => {
    const report = buildProgressReport(
      dataset({
        from: '2026-12-14',
        to: '2026-12-15',
        entries: [entry({ day: '2026-12-14' })],
        loggedDays: new Set(['u1|2026-12-14', 'u1|2026-12-15']),
      }),
    )
    expect(report.teams[0].people[0].blocks.map((b) => [b.from, b.kind])).toEqual([['2026-12-14', 'work']])
    const [t] = buildPersonTotals(
      dataset({ from: '2026-12-14', to: '2026-12-15', loggedDays: new Set(['u1|2026-12-15']) }),
    )
    expect(t.missedDays).toEqual(['2026-12-14'])
  })

  it('people and projects with the same name stay separate rows', () => {
    const data = dataset({
      people: [person(), person({ id: 'u2' })],
      entries: [entry({}), entry({ userId: 'u2', appId: 'a2' })],
    })
    expect(buildHoursSummary(data, 'person').rows).toHaveLength(2)
    expect(buildHoursSummary(data, 'project').rows).toHaveLength(2)
    expect(buildProgressReport(data).rollup.map((r) => r.key)).toEqual(['a1', 'a2'])
  })

  it('mergeBlocks never merges different kinds or different lines', () => {
    const merged = mergeBlocks([
      { from: 'a', to: 'a', kind: 'work', lines: ['x'], minutes: 1 },
      { from: 'b', to: 'b', kind: 'work', lines: ['y'], minutes: 1 },
      { from: 'c', to: 'c', kind: 'missing', lines: ['y'], minutes: 0 },
    ])
    expect(merged).toHaveLength(3)
  })
})

describe('buildHoursSummary', () => {
  const data = dataset({
    people: [person(), person({ id: 'u2', name: 'Yeheni', employmentType: 'permanent', team: null })],
    entries: [entry({}), entry({ userId: 'u2', category: 'meeting', minutes: 60, appId: null, appName: null })],
  })

  it('by person carries expected, missed and leave', () => {
    const s = buildHoursSummary(data, 'person')
    expect(s.shape).toBe('capacity')
    expect(s.rows.map((r) => r.label)).toEqual(['Danu', 'Yeheni'])
    expect(s.total.loggedMinutes).toBe(540)
    expect(s.total.expectedMinutes).toBe(2 * 40 * 60)
    expect(s.total.people).toBe(2)
  })

  it('by employment type groups people', () => {
    expect(buildHoursSummary(data, 'employment').rows.map((r) => [r.label, r.people])).toEqual([
      ['Intern', 1],
      ['Permanent', 1],
    ])
  })

  it('by project and category are effort-only', () => {
    const byProject = buildHoursSummary(data, 'project')
    expect(byProject.shape).toBe('effort')
    expect(byProject.rows.map((r) => [r.label, r.loggedMinutes])).toEqual([
      ['Solar App', 480],
      ['No project', 60],
    ])
    expect(byProject.rows[0].expectedMinutes).toBeNull()
    expect(buildHoursSummary(data, 'category').rows.map((r) => r.label)).toEqual(['Task', 'Meeting'])
  })
})

describe('lists', () => {
  it('entries are sorted by day then person and keep the note', () => {
    const rows = buildEntryRows(
      dataset({
        people: [person(), person({ id: 'u2', name: 'Amal' })],
        entries: [entry({ day: '2026-12-15' }), entry({ userId: 'u2', day: '2026-12-15', note: '  ' }), entry({ day: '2026-12-14' })],
      }),
    )
    expect(rows.map((r) => [r.day, r.person, r.note])).toEqual([
      ['2026-12-14', 'Danu', 'Purchase pages'],
      ['2026-12-15', 'Amal', ''],
      ['2026-12-15', 'Danu', 'Purchase pages'],
    ])
  })

  it('leave counts only working days inside the period', () => {
    const [row] = buildLeaveRows(
      dataset({
        absences: [{ id: 'l1', userId: 'u1', startDate: '2026-12-10', endDate: '2026-12-20', kind: 'annual', reason: 'Trip' }],
        closedDays: new Set(['2026-12-15']),
      }),
    )
    // Mon 14, Wed–Fri (3), Sat 0.5; Tue 15 closed; Sun 0.
    expect(row.days).toBe(4.5)
    expect(row.reason).toBe('Trip')
  })

  it('missing lists only people with gaps, most first', () => {
    const rows = buildMissingRows(
      dataset({
        people: [person(), person({ id: 'u2', name: 'Amal' })],
        entries: [entry({ userId: 'u2', day: '2026-12-14' })],
      }),
    )
    expect(rows.map((r) => [r.person, r.days.length])).toEqual([
      ['Danu', 5],
      ['Amal', 4],
    ])
  })
})
