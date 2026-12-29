import { describe, expect, it } from 'vitest'
import type { ReportDataset, ReportEntry } from './report-build'
import {
  buildProjectSummaries,
  pickSprint,
  type ProjectFacts,
  type ProjectSprintFact,
  type ProjectTaskFact,
} from './project-summary'

// Week of Mon 14 Dec – Sun 20 Dec 2026, read on Sat 19 Dec.
let n = 0
function entry(over: Partial<ReportEntry>): ReportEntry {
  n += 1
  return {
    id: `e${n}`,
    userId: 'u1',
    day: '2026-12-14',
    minutes: 60,
    appId: 'a1',
    appName: 'Solar App',
    taskTitle: null,
    category: 'task',
    note: null,
    ...over,
  }
}

function task(over: Partial<ProjectTaskFact>): ProjectTaskFact {
  n += 1
  return {
    id: `t${n}`,
    appId: 'a1',
    ref: `SA-${n}`,
    title: `Task ${n}`,
    type: 'task',
    status: 'todo',
    assignee: 'Danu',
    dueDate: null,
    completedDay: null,
    storyPoints: null,
    sprintId: null,
    ...over,
  }
}

function sprint(over: Partial<ProjectSprintFact>): ProjectSprintFact {
  return {
    id: 's1',
    appId: 'a1',
    name: 'Sprint 1',
    goal: null,
    startDate: '2026-12-07',
    endDate: '2026-12-20',
    status: 'active',
    ...over,
  }
}

function dataset(entries: ReportEntry[]): ReportDataset {
  return {
    from: '2026-12-14',
    to: '2026-12-20',
    today: '2026-12-19',
    people: [
      { id: 'u1', name: 'Danu', title: null, employmentType: 'intern', team: null, joinDay: '2026-01-01', logs: true },
      { id: 'u2', name: 'Kasun', title: null, employmentType: 'permanent', team: null, joinDay: '2026-01-01', logs: true },
    ],
    entries,
    dailyLogs: [],
    absences: [],
    schedules: new Map(),
    closedDays: new Set(),
    holidayNames: new Map(),
  }
}

function facts(over: Partial<ProjectFacts> = {}): ProjectFacts {
  return {
    projects: [{ id: 'a1', name: 'Solar App', status: 'active', pm: 'Priya', lead: null, teamSize: 3 }],
    tasks: [],
    sprints: [],
    bugs: [],
    meetings: new Map(),
    ...over,
  }
}

describe('buildProjectSummaries', () => {
  it('adds up the project hours by person and by category, ignoring other projects', () => {
    const [s] = buildProjectSummaries(
      dataset([
        entry({ userId: 'u1', minutes: 120 }),
        entry({ userId: 'u1', minutes: 60, day: '2026-12-15', category: 'meeting' }),
        entry({ userId: 'u2', minutes: 240 }),
        entry({ userId: 'u2', minutes: 999, appId: 'other' }),
        entry({ userId: 'u2', minutes: 999, appId: null }),
      ]),
      facts(),
    )
    expect(s.minutes).toBe(420)
    expect(s.people).toBe(2)
    expect(s.byPerson).toEqual([
      { key: 'u2', label: 'Kasun', minutes: 240, days: 1 },
      { key: 'u1', label: 'Danu', minutes: 180, days: 2 },
    ])
    expect(s.byCategory.map((c) => [c.key, c.minutes])).toEqual([['task', 360], ['meeting', 60]])
  })

  it('counts finished tasks in the period and open and overdue tasks as they stand now', () => {
    const [s] = buildProjectSummaries(
      dataset([]),
      facts({
        tasks: [
          task({ status: 'done', completedDay: '2026-12-16', title: 'Done this week' }),
          task({ status: 'done', completedDay: '2026-12-01', title: 'Done earlier' }),
          task({ status: 'in_progress', dueDate: '2026-12-18', title: 'Late' }),
          task({ status: 'todo', dueDate: '2026-12-19', title: 'Due today' }),
          task({ status: 'blocked' }),
          task({ type: 'epic', status: 'todo', dueDate: '2026-12-01', title: 'An epic' }),
        ],
      }),
    )
    expect(s.doneInPeriod.map((t) => t.title)).toEqual(['Done this week'])
    expect(s.openTasks).toBe(3)
    // Due today is not late yet; the epic is a container and never counted.
    expect(s.overdue.map((t) => t.title)).toEqual(['Late'])
    expect(s.statusCounts).toEqual([
      { status: 'To do', count: 1 },
      { status: 'In progress', count: 1 },
      { status: 'Blocked', count: 1 },
      { status: 'Done', count: 2 },
    ])
  })

  it('reports the sprint progress in tasks and story points', () => {
    const [s] = buildProjectSummaries(
      dataset([]),
      facts({
        sprints: [sprint({})],
        tasks: [
          task({ sprintId: 's1', status: 'done', storyPoints: 3 }),
          task({ sprintId: 's1', status: 'qa', storyPoints: 5 }),
          task({ sprintId: null, status: 'done', storyPoints: 8 }),
        ],
      }),
    )
    expect(s.sprint).toMatchObject({ name: 'Sprint 1', tasks: 2, tasksDone: 1, points: 8, pointsDone: 3 })
  })

  it('counts bugs open now, opened in the period and resolved in the period', () => {
    const [s] = buildProjectSummaries(
      dataset([]),
      facts({
        bugs: [
          { appId: 'a1', status: 'open', createdDay: '2026-12-15', resolvedDay: null },
          { appId: 'a1', status: 'resolved', createdDay: '2026-12-01', resolvedDay: '2026-12-17' },
          { appId: 'a1', status: 'triaged', createdDay: '2026-11-20', resolvedDay: null },
          { appId: 'other', status: 'open', createdDay: '2026-12-15', resolvedDay: null },
        ],
        meetings: new Map([['a1', 2]]),
      }),
    )
    expect([s.bugsOpen, s.bugsOpened, s.bugsResolved, s.meetings]).toEqual([2, 1, 1, 2])
  })

  it('gives an empty summary for a quiet project rather than failing', () => {
    const [s] = buildProjectSummaries(dataset([]), facts())
    expect(s).toMatchObject({ minutes: 0, people: 0, openTasks: 0, sprint: null, bugsOpen: 0, meetings: 0 })
  })
})

describe('pickSprint', () => {
  it('prefers the active sprint, then the next planned one, then the last finished one', () => {
    const planned = sprint({ id: 'p', status: 'planned', startDate: '2027-01-04' })
    const done = sprint({ id: 'd', status: 'done', endDate: '2026-12-06' })
    expect(pickSprint([planned, done, sprint({ id: 'a' })])?.id).toBe('a')
    expect(pickSprint([planned, done])?.id).toBe('p')
    expect(pickSprint([done])?.id).toBe('d')
    expect(pickSprint([])).toBeNull()
  })
})
