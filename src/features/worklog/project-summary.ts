import { STATUS_LABEL, TASK_STATUSES, isTerminal, type TaskStatus } from '@/features/sprints/board-view'
import { categoryLabel, type ReportDataset } from '@/features/worklog/report-build'

/**
 * The Project summary report, pure: everything one project (or every project)
 * looks like in a period, built from facts the loader read.
 *
 * TWO CLOCKS, on purpose. Hours, finished tasks, opened and resolved bugs and
 * meetings are COUNTED IN THE PERIOD — "what happened this week". Open tasks,
 * overdue tasks, open bugs and the sprint are the STATE NOW — "where the
 * project stands". A project report that showed only one of the two would
 * either hide the backlog or hide the week's work.
 *
 * Hours come from the report's own entries, so they already honour the
 * viewer's scope and the company / person filters, like every other report.
 * Epics and features are containers, not work, so they are left out of the
 * task counts — counting them would double every story under them.
 */

const CONTAINER_TYPES: ReadonlySet<string> = new Set(['epic', 'feature'])

export type ProjectTaskFact = {
  id: string
  appId: string
  ref: string | null
  title: string
  type: string
  status: TaskStatus
  assignee: string | null
  /** ISO day or null. */
  dueDate: string | null
  /** ISO day (Colombo) the task was finished, or null. */
  completedDay: string | null
  storyPoints: number | null
  sprintId: string | null
}

export type ProjectSprintFact = {
  id: string
  appId: string
  name: string
  goal: string | null
  startDate: string
  endDate: string
  status: 'planned' | 'active' | 'done'
}

export type ProjectBugFact = {
  appId: string
  status: string
  /** ISO day (Colombo). */
  createdDay: string
  resolvedDay: string | null
}

export type ProjectFact = {
  id: string
  name: string
  status: string
  pm: string | null
  lead: string | null
  teamSize: number
}

export type ProjectFacts = {
  projects: ProjectFact[]
  tasks: ProjectTaskFact[]
  sprints: ProjectSprintFact[]
  bugs: ProjectBugFact[]
  /** Meetings held in the period, per project id. */
  meetings: ReadonlyMap<string, number>
}

export type NamedMinutes = { key: string; label: string; minutes: number; days: number }

export type ProjectSprintSummary = {
  name: string
  goal: string | null
  startDate: string
  endDate: string
  status: ProjectSprintFact['status']
  tasks: number
  tasksDone: number
  points: number
  pointsDone: number
}

export type ProjectTaskLine = {
  ref: string | null
  title: string
  assignee: string | null
  status: string
  dueDate: string | null
}

export type ProjectSummary = {
  project: ProjectFact
  minutes: number
  people: number
  byPerson: NamedMinutes[]
  byCategory: NamedMinutes[]
  /** Every status that has at least one task, in board order. */
  statusCounts: { status: string; count: number }[]
  openTasks: number
  doneInPeriod: ProjectTaskLine[]
  overdue: ProjectTaskLine[]
  sprint: ProjectSprintSummary | null
  bugsOpen: number
  bugsOpened: number
  bugsResolved: number
  meetings: number
}

const BUG_CLOSED: ReadonlySet<string> = new Set(['resolved', 'closed'])

function inPeriod(day: string | null, from: string, to: string): boolean {
  return day !== null && day >= from && day <= to
}

function line(task: ProjectTaskFact): ProjectTaskLine {
  return {
    ref: task.ref,
    title: task.title,
    assignee: task.assignee,
    status: STATUS_LABEL[task.status],
    dueDate: task.dueDate,
  }
}

/**
 * The sprint to show: the active one; otherwise the next planned one;
 * otherwise the most recently finished. A project with no sprints shows none.
 */
export function pickSprint(sprints: readonly ProjectSprintFact[]): ProjectSprintFact | null {
  const active = sprints.filter((s) => s.status === 'active').sort((a, b) => a.startDate.localeCompare(b.startDate))
  if (active.length > 0) return active[active.length - 1]
  const planned = sprints.filter((s) => s.status === 'planned').sort((a, b) => a.startDate.localeCompare(b.startDate))
  if (planned.length > 0) return planned[0]
  const done = sprints.filter((s) => s.status === 'done').sort((a, b) => a.endDate.localeCompare(b.endDate))
  return done.length > 0 ? done[done.length - 1] : null
}

function minutesBy(
  entries: ReportDataset['entries'],
  keyOf: (e: ReportDataset['entries'][number]) => { key: string; label: string },
): NamedMinutes[] {
  const rows = new Map<string, { label: string; minutes: number; days: Set<string> }>()
  for (const entry of entries) {
    const { key, label } = keyOf(entry)
    const row = rows.get(key) ?? { label, minutes: 0, days: new Set<string>() }
    row.minutes += entry.minutes
    row.days.add(entry.day)
    rows.set(key, row)
  }
  return [...rows.entries()]
    .map(([key, r]) => ({ key, label: r.label, minutes: r.minutes, days: r.days.size }))
    .sort((a, b) => b.minutes - a.minutes || a.label.localeCompare(b.label))
}

export function buildProjectSummaries(data: ReportDataset, facts: ProjectFacts): ProjectSummary[] {
  const names = new Map(data.people.map((p) => [p.id, p.name]))
  return facts.projects.map((project) => {
    const entries = data.entries.filter((e) => e.appId === project.id)
    const tasks = facts.tasks.filter((t) => t.appId === project.id && !CONTAINER_TYPES.has(t.type))
    const bugs = facts.bugs.filter((b) => b.appId === project.id)

    const counts = new Map<TaskStatus, number>()
    for (const t of tasks) counts.set(t.status, (counts.get(t.status) ?? 0) + 1)
    const open = tasks.filter((t) => !isTerminal(t.status))

    const sprintFact = pickSprint(facts.sprints.filter((s) => s.appId === project.id))
    let sprint: ProjectSprintSummary | null = null
    if (sprintFact) {
      const inSprint = tasks.filter((t) => t.sprintId === sprintFact.id)
      const done = inSprint.filter((t) => isTerminal(t.status))
      const points = (list: ProjectTaskFact[]) => list.reduce((s, t) => s + (t.storyPoints ?? 0), 0)
      sprint = {
        name: sprintFact.name,
        goal: sprintFact.goal,
        startDate: sprintFact.startDate,
        endDate: sprintFact.endDate,
        status: sprintFact.status,
        tasks: inSprint.length,
        tasksDone: done.length,
        points: points(inSprint),
        pointsDone: points(done),
      }
    }

    const byPerson = minutesBy(entries, (e) => ({ key: e.userId, label: names.get(e.userId) ?? 'Unknown person' }))

    return {
      project,
      minutes: entries.reduce((s, e) => s + e.minutes, 0),
      people: byPerson.length,
      byPerson,
      byCategory: minutesBy(entries, (e) => ({ key: e.category, label: categoryLabel(e.category) })),
      statusCounts: TASK_STATUSES.filter((s) => counts.has(s)).map((s) => ({
        status: STATUS_LABEL[s],
        count: counts.get(s) ?? 0,
      })),
      openTasks: open.length,
      doneInPeriod: tasks
        .filter((t) => isTerminal(t.status) && inPeriod(t.completedDay, data.from, data.to))
        .sort((a, b) => (a.completedDay ?? '').localeCompare(b.completedDay ?? '') || a.title.localeCompare(b.title))
        .map(line),
      // Due BEFORE today: a task due today is not late yet.
      overdue: open
        .filter((t) => t.dueDate !== null && t.dueDate < data.today)
        .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? '') || a.title.localeCompare(b.title))
        .map(line),
      sprint,
      bugsOpen: bugs.filter((b) => !BUG_CLOSED.has(b.status)).length,
      bugsOpened: bugs.filter((b) => inPeriod(b.createdDay, data.from, data.to)).length,
      bugsResolved: bugs.filter((b) => inPeriod(b.resolvedDay, data.from, data.to)).length,
      meetings: facts.meetings.get(project.id) ?? 0,
    }
  })
}
