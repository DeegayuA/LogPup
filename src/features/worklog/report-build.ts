import { absenceKindLabel, exemptsWholeDay } from '@/features/worklog/absence-kinds'
import { addDaysIso, eachDayInclusive } from '@/features/worklog/progress-params'
import {
  MINUTES_PER_FULL_DAY,
  patternForDay,
  type ScheduleRow,
} from '@/features/worklog/schedules'
import type { ReportGroup } from '@/features/worklog/report-params'

/**
 * Pure report composition for /reports, its print view and its CSV export.
 *
 * Everything arrives as data (report-queries.ts does the reads) so the rules
 * that decide what a report SAYS — which day is missing, how leave reduces
 * expected hours, which days merge — are pinned by tests rather than found on
 * a month boundary.
 *
 * THE RULES, stated once:
 * - A day is LOGGED when the person has a work-log entry or a daily log on it.
 *   Work done on a holiday, a Sunday or a leave day is still reported.
 * - A day is MISSING when it is a working day (schedule fraction > 0), not a
 *   studio holiday, not covered by approved whole-day leave, on or after the
 *   person started, before today, and the person is expected to log. Today is
 *   never missing — it is not over — matching computeCoverage's rule.
 * - Started = the account's creation day, or the first day the person ever
 *   logged if earlier (resolved by report-queries.ts; the period's own logs
 *   are checked here as well, for callers that pass a plain creation day).
 * - Expected hours = schedule fraction × 8 h for every owed day before today,
 *   minus approved leave (a half day removes half).
 * - Pending, rejected or withdrawn leave never excuses a day — the caller
 *   passes approved absences only.
 * - Every entry is kept. Days merge only when their lines are identical.
 */

export type EmploymentType = 'permanent' | 'probation' | 'trainee' | 'intern' | 'contract'

export const EMPLOYMENT_LABEL: Record<EmploymentType, string> = {
  permanent: 'Permanent',
  probation: 'Probation',
  trainee: 'Trainee',
  intern: 'Intern',
  contract: 'Contract',
}

export const CATEGORY_LABEL: Record<string, string> = {
  task: 'Task',
  meeting: 'Meeting',
  review: 'Review',
  support: 'Support',
  admin: 'Admin',
  learning: 'Learning',
  other: 'Other',
}

export const NO_TEAM = 'No team'
export const NO_PROJECT = 'No project'
/** An entry whose project was trashed: the id survives, the live name does not. */
export const REMOVED_PROJECT = 'Removed project'

export function projectLabel(entry: { appId: string | null; appName: string | null }): string {
  if (!entry.appId) return NO_PROJECT
  return entry.appName ?? REMOVED_PROJECT
}

export type ReportPerson = {
  id: string
  name: string
  /** Free-text job title (users.title), shown beside the name. */
  title: string | null
  employmentType: EmploymentType
  /** First org tag, or null. Sections the progress report. */
  team: string | null
  /** First day this person owed a log (Colombo). */
  joinDay: string
  /** False when the current schedule says this person does not log. */
  logs: boolean
}

export type ReportEntry = {
  id: string
  userId: string
  day: string
  minutes: number
  appId: string | null
  appName: string | null
  taskTitle: string | null
  category: string
  note: string | null
}

export type ReportDailyLog = { userId: string; day: string; note: string | null }

export type ReportAbsence = {
  id: string
  userId: string
  startDate: string
  endDate: string
  kind: string
  reason: string | null
}

export type ReportDataset = {
  from: string
  to: string
  today: string
  people: ReportPerson[]
  entries: ReportEntry[]
  dailyLogs: ReportDailyLog[]
  /** APPROVED absences only. */
  absences: ReportAbsence[]
  /** Newest first per person, as patternForDay expects. */
  schedules: ReadonlyMap<string, readonly ScheduleRow[]>
  closedDays: ReadonlySet<string>
  holidayNames: ReadonlyMap<string, string>
  /**
   * `userId|day` for every day each person logged ANYTHING — set only when
   * `entries` is narrowed to one project. A day spent on another project is
   * still a logged day: without this, a project-filtered report would call
   * it missing. Absent means "derive it from entries and dailyLogs".
   */
  loggedDays?: ReadonlySet<string>
}

// ---------------------------------------------------------------------------
// Formatting — one place, so the page, the print view and the CSV agree.
// ---------------------------------------------------------------------------

/** Decimal hours, two places: 90 → "1.50". */
export function formatHours(minutes: number): string {
  return (Math.round((minutes / 60) * 100) / 100).toFixed(2)
}

/** Days, at most one decimal: 1 → "1", 0.5 → "0.5". */
export function formatDays(days: number): string {
  const rounded = Math.round(days * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const

function weekdayIndex(iso: string): number {
  return new Date(`${iso}T12:00:00Z`).getUTCDay()
}

/** "24 Dec 2026". */
export function formatDate(iso: string): string {
  return `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`
}

/** "Thu 24 Dec". */
export function formatDayShort(iso: string): string {
  return `${WEEKDAYS[weekdayIndex(iso)]} ${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`
}

/** "Mon 14 Dec" or "Mon 14 Dec – Wed 16 Dec". */
export function formatDayRange(from: string, to: string): string {
  return from === to ? formatDayShort(from) : `${formatDayShort(from)} – ${formatDayShort(to)}`
}

/** "14 Dec 2026 – 20 Dec 2026", or one date for a single day. */
export function formatPeriod(from: string, to: string): string {
  return from === to ? formatDate(from) : `${formatDate(from)} – ${formatDate(to)}`
}

export function categoryLabel(category: string): string {
  return CATEGORY_LABEL[category] ?? category
}

// ---------------------------------------------------------------------------
// Per person, per day
// ---------------------------------------------------------------------------

export type DayStatus =
  | 'logged'
  | 'missing'
  | 'leave'
  | 'holiday'
  | 'off'
  | 'before-join'
  | 'future'

type DayFact = {
  day: string
  status: DayStatus
  /** Schedule fraction for the day (0, 0.5 or 1 under the studio pattern). */
  fraction: number
  entries: ReportEntry[]
  hasDaily: boolean
  dailyNote: string | null
  /** Approved absence covering the day, whole or partial. */
  absence: ReportAbsence | null
  expectedMinutes: number
  leaveDays: number
}

function indexBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const row of rows) {
    const k = key(row)
    const list = out.get(k)
    if (list) list.push(row)
    else out.set(k, [row])
  }
  return out
}

type PersonFacts = { person: ReportPerson; days: DayFact[] }

function factsFor(data: ReportDataset): PersonFacts[] {
  const entriesBy = indexBy(data.entries, (e) => `${e.userId}|${e.day}`)
  const dailyBy = new Map(data.dailyLogs.map((d) => [`${d.userId}|${d.day}`, d]))
  const absencesBy = indexBy(data.absences, (a) => a.userId)
  const days = eachDayInclusive(data.from, data.to)

  // The account's creation day is only a proxy for when somebody started:
  // accounts are often made after a person's first day. Anyone who logged
  // work earlier plainly worked then, so their first logged day in the
  // period counts as their start when it comes first.
  const loggedKeys =
    data.loggedDays ??
    new Set([...data.entries, ...data.dailyLogs].map((row) => `${row.userId}|${row.day}`))
  const firstLogged = new Map<string, string>()
  for (const key of loggedKeys) {
    const [userId, day] = key.split('|')
    const seen = firstLogged.get(userId)
    if (!seen || day < seen) firstLogged.set(userId, day)
  }

  return data.people.map((listed) => {
    const earliest = firstLogged.get(listed.id)
    const person =
      earliest && earliest < listed.joinDay ? { ...listed, joinDay: earliest } : listed
    const schedule = data.schedules.get(person.id) ?? []
    const personAbsences = absencesBy.get(person.id) ?? []
    return {
      person,
      days: days.map((day): DayFact => {
        const key = `${person.id}|${day}`
        const entries = entriesBy.get(key) ?? []
        const daily = dailyBy.get(key)
        const fraction = patternForDay(schedule, day)[WEEKDAY_KEYS[weekdayIndex(day)]] ?? 0
        // A whole-day absence wins over a partial one on the same day.
        const covering = personAbsences.filter((a) => a.startDate <= day && day <= a.endDate)
        const absence = covering.find((a) => exemptsWholeDay(a.kind)) ?? covering[0] ?? null
        const wholeLeave = absence !== null && exemptsWholeDay(absence.kind)
        const halfLeave = absence !== null && absence.kind === 'half_day'

        const owed =
          day < data.today &&
          day >= person.joinDay &&
          !data.closedDays.has(day) &&
          fraction > 0 &&
          person.logs
        const fullMinutes = owed ? Math.round(fraction * MINUTES_PER_FULL_DAY) : 0
        const leaveDays = owed ? (wholeLeave ? fraction : halfLeave ? fraction / 2 : 0) : 0
        const expectedMinutes = wholeLeave ? 0 : halfLeave ? Math.round(fullMinutes / 2) : fullMinutes

        // Approved leave on a working day is always reported — even before
        // the account existed or later this period — because it is a fact
        // somebody approved, not a judgement about logging.
        let status: DayStatus
        if (entries.length > 0 || daily || loggedKeys.has(key)) status = 'logged'
        else if (data.closedDays.has(day)) status = 'holiday'
        else if (fraction <= 0) status = 'off'
        else if (wholeLeave) status = 'leave'
        else if (day >= data.today) status = 'future'
        else if (day < person.joinDay) status = 'before-join'
        else if (!person.logs) status = 'off'
        else status = 'missing'

        return {
          day,
          status,
          fraction,
          entries,
          hasDaily: daily !== undefined,
          dailyNote: daily?.note?.trim() || null,
          absence,
          expectedMinutes,
          leaveDays,
        }
      }),
    }
  })
}

// ---------------------------------------------------------------------------
// Person totals — the base of every number report
// ---------------------------------------------------------------------------

export type PersonTotals = {
  person: ReportPerson
  loggedMinutes: number
  expectedMinutes: number
  daysLogged: number
  daysMissed: number
  leaveDays: number
  missedDays: string[]
}

export function buildPersonTotals(data: ReportDataset): PersonTotals[] {
  return factsFor(data).map(({ person, days }) => {
    let loggedMinutes = 0
    let expectedMinutes = 0
    let daysLogged = 0
    let leaveDays = 0
    const missedDays: string[] = []
    for (const fact of days) {
      loggedMinutes += fact.entries.reduce((sum, e) => sum + e.minutes, 0)
      expectedMinutes += fact.expectedMinutes
      leaveDays += fact.leaveDays
      if (fact.status === 'logged') daysLogged += 1
      if (fact.status === 'missing') missedDays.push(fact.day)
    }
    return {
      person,
      loggedMinutes,
      expectedMinutes,
      daysLogged,
      daysMissed: missedDays.length,
      leaveDays,
      missedDays,
    }
  })
}

/** One person's numbers for one calendar month ('YYYY-MM'). */
export type PersonMonth = {
  loggedMinutes: number
  expectedMinutes: number
  daysMissed: number
  leaveDays: number
}

/**
 * Person totals split by calendar month, for the year summaries. Built from
 * the SAME day facts as every other report, so a year's months add up to
 * what the twelve month reports would show.
 */
export function buildPersonMonths(
  data: ReportDataset,
): { person: ReportPerson; months: Map<string, PersonMonth> }[] {
  return factsFor(data).map(({ person, days }) => {
    const months = new Map<string, PersonMonth>()
    for (const fact of days) {
      const key = fact.day.slice(0, 7)
      const cell =
        months.get(key) ?? { loggedMinutes: 0, expectedMinutes: 0, daysMissed: 0, leaveDays: 0 }
      cell.loggedMinutes += fact.entries.reduce((sum, e) => sum + e.minutes, 0)
      cell.expectedMinutes += fact.expectedMinutes
      cell.leaveDays += fact.leaveDays
      if (fact.status === 'missing') cell.daysMissed += 1
      months.set(key, cell)
    }
    return { person, months }
  })
}

// ---------------------------------------------------------------------------
// Progress report (the text report)
// ---------------------------------------------------------------------------

export type ProgressBlock = {
  from: string
  to: string
  kind: 'work' | 'leave' | 'missing'
  /** One line per entry (or the leave / no-entry wording). */
  lines: string[]
  minutes: number
}

export type ProgressPersonSection = {
  person: ReportPerson
  blocks: ProgressBlock[]
  totalMinutes: number
}

export type ProgressTeamSection = { team: string; people: ProgressPersonSection[] }

export type RollupRow = {
  /** appId, or '' for time on no project. Two projects may share a name. */
  key: string
  project: string
  minutes: number
  people: { name: string; days: number; minutes: number }[]
}

export type ProgressReport = {
  teams: ProgressTeamSection[]
  rollup: RollupRow[]
  totalMinutes: number
}

/** "Solar App · Login page — added validation". Hours sit in the block total. */
export function entryLine(entry: ReportEntry): string {
  const project = projectLabel(entry)
  const head = entry.category === 'task' ? project : `${project} · ${categoryLabel(entry.category)}`
  const detail = [entry.taskTitle?.trim(), entry.note?.trim()].filter(Boolean).join(' — ')
  return detail ? `${head}: ${detail}` : head
}

function dayBlock(fact: DayFact): ProgressBlock | null {
  if (fact.status === 'logged') {
    // Logged only on a project this report filters out: nothing to say here.
    if (fact.entries.length === 0 && !fact.hasDaily) return null
    const lines = fact.entries.map(entryLine)
    if (lines.length === 0) lines.push(fact.dailyNote ?? 'Logged the day (no details given)')
    if (fact.absence && !exemptsWholeDay(fact.absence.kind)) {
      lines.push(absenceKindLabel(fact.absence.kind))
    }
    return {
      from: fact.day,
      to: fact.day,
      kind: 'work',
      lines,
      minutes: fact.entries.reduce((sum, e) => sum + e.minutes, 0),
    }
  }
  if (fact.status === 'leave' && fact.absence) {
    return {
      from: fact.day,
      to: fact.day,
      kind: 'leave',
      lines: [`On leave — ${absenceKindLabel(fact.absence.kind)}`],
      minutes: 0,
    }
  }
  if (fact.status === 'missing') {
    const lines = ['No entry']
    if (fact.absence) lines.push(absenceKindLabel(fact.absence.kind))
    return { from: fact.day, to: fact.day, kind: 'missing', lines, minutes: 0 }
  }
  return null
}

/**
 * Consecutive reported days with identical lines become one block. Days that
 * owe nothing (Sunday, a holiday) sit between them without breaking a run, so
 * "Fri – Mon: Solar App" survives the weekend.
 */
export function mergeBlocks(blocks: readonly ProgressBlock[]): ProgressBlock[] {
  const out: ProgressBlock[] = []
  for (const block of blocks) {
    const last = out[out.length - 1]
    if (
      last &&
      last.kind === block.kind &&
      last.lines.length === block.lines.length &&
      last.lines.every((line, i) => line === block.lines[i])
    ) {
      out[out.length - 1] = { ...last, to: block.to, minutes: last.minutes + block.minutes }
    } else {
      out.push({ ...block, lines: [...block.lines] })
    }
  }
  return out
}

function teamSort(a: string, b: string): number {
  if (a === b) return 0
  if (a === NO_TEAM) return 1
  if (b === NO_TEAM) return -1
  return a.localeCompare(b)
}

export function buildProgressReport(data: ReportDataset): ProgressReport {
  const byTeam = new Map<string, ProgressPersonSection[]>()
  let totalMinutes = 0

  for (const { person, days } of factsFor(data)) {
    const raw = days.map(dayBlock).filter((b): b is ProgressBlock => b !== null)
    const blocks = mergeBlocks(raw)
    const minutes = blocks.reduce((sum, b) => sum + b.minutes, 0)
    totalMinutes += minutes
    const team = person.team ?? NO_TEAM
    const list = byTeam.get(team) ?? []
    list.push({ person, blocks, totalMinutes: minutes })
    byTeam.set(team, list)
  }

  const teams = [...byTeam.entries()]
    .sort(([a], [b]) => teamSort(a, b))
    .map(([team, people]) => ({
      team,
      people: people.sort((a, b) => a.person.name.localeCompare(b.person.name)),
    }))

  return { teams, rollup: buildRollup(data), totalMinutes }
}

function buildRollup(data: ReportDataset): RollupRow[] {
  const names = new Map(data.people.map((p) => [p.id, p.name]))
  const byProject = new Map<string, Map<string, { days: Set<string>; minutes: number }>>()
  const projectNames = new Map<string, string>()
  for (const entry of data.entries) {
    if (!names.has(entry.userId)) continue
    const project = entry.appId ?? ''
    projectNames.set(project, projectLabel(entry))
    const people = byProject.get(project) ?? new Map()
    const row = people.get(entry.userId) ?? { days: new Set<string>(), minutes: 0 }
    row.days.add(entry.day)
    row.minutes += entry.minutes
    people.set(entry.userId, row)
    byProject.set(project, people)
  }
  return [...byProject.entries()]
    .map(([key, people]) => {
      const list = [...people.entries()]
        .map(([userId, row]) => ({
          name: names.get(userId) ?? 'Unknown',
          days: row.days.size,
          minutes: row.minutes,
        }))
        .sort((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name))
      const project = projectNames.get(key) ?? NO_PROJECT
      return { key, project, minutes: list.reduce((s, p) => s + p.minutes, 0), people: list }
    })
    .sort((a, b) => {
      if (a.key === '') return 1
      if (b.key === '') return -1
      return b.minutes - a.minutes || a.project.localeCompare(b.project)
    })
}

// ---------------------------------------------------------------------------
// Hours summary (the number report)
// ---------------------------------------------------------------------------

export type HoursRow = {
  /** Grouping identity (person id, project id…); labels can repeat. */
  key: string
  label: string
  people: number
  entries: number
  loggedMinutes: number
  /** null where it does not apply (project and category rows). */
  expectedMinutes: number | null
  daysLogged: number | null
  daysMissed: number | null
  leaveDays: number | null
}

export type HoursSummary = {
  group: ReportGroup
  /** 'capacity' rows carry expected/missed/leave; 'effort' rows do not. */
  shape: 'capacity' | 'effort'
  rows: HoursRow[]
  total: HoursRow
}

function groupOf(group: ReportGroup, person: ReportPerson): { key: string; label: string } {
  if (group === 'team') {
    const label = person.team ?? NO_TEAM
    return { key: label, label }
  }
  if (group === 'employment') return { key: person.employmentType, label: EMPLOYMENT_LABEL[person.employmentType] }
  return { key: person.id, label: person.name }
}

export function buildHoursSummary(data: ReportDataset, group: ReportGroup): HoursSummary {
  const entryCount = new Map<string, number>()
  for (const e of data.entries) entryCount.set(e.userId, (entryCount.get(e.userId) ?? 0) + 1)

  if (group === 'project' || group === 'category') {
    const rows = new Map<string, { label: string; people: Set<string>; entries: number; minutes: number }>()
    const known = new Set(data.people.map((p) => p.id))
    for (const e of data.entries) {
      if (!known.has(e.userId)) continue
      const key = group === 'project' ? (e.appId ?? '') : e.category
      const label = group === 'project' ? projectLabel(e) : categoryLabel(e.category)
      const row = rows.get(key) ?? { label, people: new Set<string>(), entries: 0, minutes: 0 }
      row.people.add(e.userId)
      row.entries += 1
      row.minutes += e.minutes
      rows.set(key, row)
    }
    const list: HoursRow[] = [...rows.entries()]
      .map(([key, row]) => ({
        key,
        label: row.label,
        people: row.people.size,
        entries: row.entries,
        loggedMinutes: row.minutes,
        expectedMinutes: null,
        daysLogged: null,
        daysMissed: null,
        leaveDays: null,
      }))
      .sort((a, b) => b.loggedMinutes - a.loggedMinutes || a.label.localeCompare(b.label))
    const everyone = new Set(data.entries.filter((e) => known.has(e.userId)).map((e) => e.userId))
    return {
      group,
      shape: 'effort',
      rows: list,
      total: {
        key: 'total',
        label: 'Total',
        people: everyone.size,
        entries: list.reduce((s, r) => s + r.entries, 0),
        loggedMinutes: list.reduce((s, r) => s + r.loggedMinutes, 0),
        expectedMinutes: null,
        daysLogged: null,
        daysMissed: null,
        leaveDays: null,
      },
    }
  }

  const rows = new Map<string, HoursRow>()
  const total: HoursRow = {
    key: 'total',
    label: 'Total',
    people: 0,
    entries: 0,
    loggedMinutes: 0,
    expectedMinutes: 0,
    daysLogged: 0,
    daysMissed: 0,
    leaveDays: 0,
  }
  for (const t of buildPersonTotals(data)) {
    const { key, label } = groupOf(group, t.person)
    const row = rows.get(key) ?? {
      key,
      label,
      people: 0,
      entries: 0,
      loggedMinutes: 0,
      expectedMinutes: 0,
      daysLogged: 0,
      daysMissed: 0,
      leaveDays: 0,
    }
    for (const target of [row, total]) {
      target.people += 1
      target.entries += entryCount.get(t.person.id) ?? 0
      target.loggedMinutes += t.loggedMinutes
      target.expectedMinutes = (target.expectedMinutes ?? 0) + t.expectedMinutes
      target.daysLogged = (target.daysLogged ?? 0) + t.daysLogged
      target.daysMissed = (target.daysMissed ?? 0) + t.daysMissed
      target.leaveDays = (target.leaveDays ?? 0) + t.leaveDays
    }
    rows.set(key, row)
  }
  const list = [...rows.values()].sort((a, b) =>
    group === 'team' ? teamSort(a.label, b.label) : a.label.localeCompare(b.label),
  )
  return { group, shape: 'capacity', rows: list, total }
}

// ---------------------------------------------------------------------------
// Entries, leave, missing
// ---------------------------------------------------------------------------

export type EntryRow = {
  id: string
  day: string
  person: string
  team: string
  project: string
  task: string
  category: string
  minutes: number
  note: string
}

export function buildEntryRows(data: ReportDataset): EntryRow[] {
  const people = new Map(data.people.map((p) => [p.id, p]))
  return data.entries
    .filter((e) => people.has(e.userId))
    .map((e) => {
      const person = people.get(e.userId) as ReportPerson
      return {
        id: e.id,
        day: e.day,
        person: person.name,
        team: person.team ?? NO_TEAM,
        project: projectLabel(e),
        task: e.taskTitle?.trim() ?? '',
        category: categoryLabel(e.category),
        minutes: e.minutes,
        note: e.note?.trim() ?? '',
      }
    })
    .sort(
      (a, b) =>
        a.day.localeCompare(b.day) ||
        a.person.localeCompare(b.person) ||
        a.project.localeCompare(b.project),
    )
}

export type LeaveRow = {
  id: string
  person: string
  team: string
  kind: string
  startDate: string
  endDate: string
  /** Working days inside the report period that this leave covers. */
  days: number
  reason: string
}

export function buildLeaveRows(data: ReportDataset): LeaveRow[] {
  const people = new Map(data.people.map((p) => [p.id, p]))
  return data.absences
    .filter((a) => people.has(a.userId) && a.startDate <= data.to && a.endDate >= data.from)
    .map((a) => {
      const person = people.get(a.userId) as ReportPerson
      const schedule = data.schedules.get(a.userId) ?? []
      let days = 0
      const start = a.startDate < data.from ? data.from : a.startDate
      const end = a.endDate > data.to ? data.to : a.endDate
      for (let day = start; day <= end; day = addDaysIso(day, 1)) {
        if (data.closedDays.has(day)) continue
        const fraction = patternForDay(schedule, day)[WEEKDAY_KEYS[weekdayIndex(day)]] ?? 0
        days += exemptsWholeDay(a.kind) ? fraction : a.kind === 'half_day' ? fraction / 2 : 0
      }
      return {
        id: a.id,
        person: person.name,
        team: person.team ?? NO_TEAM,
        kind: absenceKindLabel(a.kind),
        startDate: a.startDate,
        endDate: a.endDate,
        days,
        reason: a.reason?.trim() ?? '',
      }
    })
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.person.localeCompare(b.person))
}

export type MissingRow = {
  id: string
  person: string
  team: string
  title: string
  days: string[]
}

export function buildMissingRows(data: ReportDataset): MissingRow[] {
  return buildPersonTotals(data)
    .filter((t) => t.missedDays.length > 0)
    .map((t) => ({
      id: t.person.id,
      person: t.person.name,
      team: t.person.team ?? NO_TEAM,
      title: t.person.title ?? '',
      days: t.missedDays,
    }))
    .sort((a, b) => b.days.length - a.days.length || a.person.localeCompare(b.person))
}
