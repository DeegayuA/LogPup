import { and, asc, count, desc, eq, gte, inArray, lte, min, or } from 'drizzle-orm'
import { db } from '@/db'
import { absences, assignments, dailyWorklogs, meetingApps, users, workSchedules } from '@/db/schema'
import {
  liveApps,
  liveBugReports,
  liveMeetings,
  liveSprints,
  liveTasks,
  liveWorklogEntries,
} from '@/db/live'
import { formatTaskKey } from '@/features/sprints/task-key'
import type { TaskStatus } from '@/features/sprints/board-view'
import type { ProjectFacts } from '@/features/worklog/project-summary'
import { canHoldWork } from '@/features/people/removal-queries'
import { LK_TIMEZONE, toIsoDateInTimeZone } from '@/lib/lk-holidays'
import { buildHolidayCalendar, closesTheStudio } from '@/features/worklog/holiday-listing'
import { companiesFromTags, type CompanyId } from '@/features/worklog/companies'
import { listOrgHolidays } from '@/features/worklog/org-holiday-queries'
import type { ProgressScope } from '@/features/worklog/progress-queries'
import type { ScheduleRow } from '@/features/worklog/schedules'
import type {
  EmploymentType,
  ReportDataset,
  ReportPerson,
} from '@/features/worklog/report-build'

/**
 * Read side of /reports: one roster read, then one parallel batch of range
 * reads — a fixed query count however many people or days a report covers.
 *
 * SCOPE IS THE SAME AS /progress (`worklog.view`): 'all' reads everybody who
 * can hold work; a set narrows the roster to people assigned to one of those
 * projects, plus the viewer. The caller decides the scope; nothing here
 * widens it.
 *
 * Read-only. Soft-deleted entries and trashed projects are excluded through
 * the live views, exactly as the progress matrix does.
 */

export type ReportFilterOption = { id: string; name: string }

export async function getReportDataset(opts: {
  /** The viewer's roster, from listReportPeople (already scope-narrowed). */
  people: readonly Omit<ReportPerson, 'logs'>[]
  from: string
  to: string
  today: string
  /** Already validated against the people the viewer may see, or null. */
  personId: string | null
  /** Already validated against the projects the viewer may see, or null. */
  appId: string | null
}): Promise<ReportDataset> {
  let visible = opts.personId ? opts.people.filter((p) => p.id === opts.personId) : [...opts.people]

  const empty: ReportDataset = {
    from: opts.from,
    to: opts.to,
    today: opts.today,
    people: [],
    entries: [],
    dailyLogs: [],
    absences: [],
    schedules: new Map(),
    closedDays: new Set(),
    holidayNames: new Map(),
  }
  if (visible.length === 0) return empty

  let ids = visible.map((p) => p.id)

  const entryRows = await db
    .select({
      id: liveWorklogEntries.id,
      userId: liveWorklogEntries.userId,
      day: liveWorklogEntries.day,
      minutes: liveWorklogEntries.minutes,
      appId: liveWorklogEntries.appId,
      appName: liveApps.name,
      taskTitle: liveTasks.title,
      category: liveWorklogEntries.category,
      note: liveWorklogEntries.note,
    })
    .from(liveWorklogEntries)
    .leftJoin(liveApps, eq(liveWorklogEntries.appId, liveApps.id))
    .leftJoin(liveTasks, eq(liveWorklogEntries.taskId, liveTasks.id))
    .where(
      and(
        inArray(liveWorklogEntries.userId, ids),
        gte(liveWorklogEntries.day, opts.from),
        lte(liveWorklogEntries.day, opts.to),
        opts.appId ? eq(liveWorklogEntries.appId, opts.appId) : undefined,
      ),
    )
    .orderBy(asc(liveWorklogEntries.day), asc(liveWorklogEntries.createdAt))

  // A project filter means "people on this project": assigned to it, or
  // logged time on it in the period.
  if (opts.appId) {
    const assigned = await db
      .select({ userId: assignments.userId })
      .from(assignments)
      .where(and(eq(assignments.appId, opts.appId), inArray(assignments.userId, ids)))
    const keep = new Set([...assigned.map((r) => r.userId), ...entryRows.map((r) => r.userId)])
    visible = visible.filter((p) => keep.has(p.id))
    if (visible.length === 0) return empty
    ids = visible.map((p) => p.id)
  }

  const [dailyRows, absenceRows, scheduleRows, orgRows, otherLoggedRows] = await Promise.all([
    // A project-filtered report is about time on that project; a daily log
    // has no project, so it does not count there.
    opts.appId
      ? Promise.resolve([] as { userId: string; day: string; note: string | null }[])
      : db
          .select({ userId: dailyWorklogs.userId, day: dailyWorklogs.day, note: dailyWorklogs.note })
          .from(dailyWorklogs)
          .where(
            and(
              inArray(dailyWorklogs.userId, ids),
              gte(dailyWorklogs.day, opts.from),
              lte(dailyWorklogs.day, opts.to),
            ),
          ),
    db
      .select({
        id: absences.id,
        userId: absences.userId,
        startDate: absences.startDate,
        endDate: absences.endDate,
        kind: absences.kind,
        reason: absences.reason,
      })
      .from(absences)
      .where(
        and(
          inArray(absences.userId, ids),
          // APPROVED ONLY — a pending request is not yet a fact.
          eq(absences.status, 'approved'),
          lte(absences.startDate, opts.to),
          gte(absences.endDate, opts.from),
        ),
      ),
    db
      .select({
        userId: workSchedules.userId,
        pattern: workSchedules.pattern,
        logging: workSchedules.logging,
        effectiveFrom: workSchedules.effectiveFrom,
        effectiveTo: workSchedules.effectiveTo,
      })
      .from(workSchedules)
      .where(inArray(workSchedules.userId, ids))
      .orderBy(desc(workSchedules.effectiveFrom)),
    listOrgHolidays(),
    // Project-filtered only: every day each person logged anything at all,
    // so a day spent on another project is not reported as missing.
    opts.appId
      ? Promise.all([
          db
            .selectDistinct({ userId: liveWorklogEntries.userId, day: liveWorklogEntries.day })
            .from(liveWorklogEntries)
            .where(
              and(
                inArray(liveWorklogEntries.userId, ids),
                gte(liveWorklogEntries.day, opts.from),
                lte(liveWorklogEntries.day, opts.to),
              ),
            ),
          db
            .select({ userId: dailyWorklogs.userId, day: dailyWorklogs.day })
            .from(dailyWorklogs)
            .where(
              and(
                inArray(dailyWorklogs.userId, ids),
                gte(dailyWorklogs.day, opts.from),
                lte(dailyWorklogs.day, opts.to),
              ),
            ),
        ]).then(([a, b]) => [...a, ...b])
      : Promise.resolve(null),
  ])

  const closedDays = new Set<string>()
  const holidayNames = new Map<string, string>()
  for (const row of buildHolidayCalendar(orgRows)) {
    if (row.day < opts.from || row.day > opts.to) continue
    if (!closesTheStudio(row)) continue
    closedDays.add(row.day)
    if (!holidayNames.has(row.day)) holidayNames.set(row.day, row.name)
  }

  const schedules = new Map<string, ScheduleRow[]>()
  const loggingNow = new Map<string, 'daily' | 'none'>()
  for (const row of scheduleRows) {
    const from = toIsoDateInTimeZone(row.effectiveFrom, LK_TIMEZONE)
    const to = row.effectiveTo ? toIsoDateInTimeZone(row.effectiveTo, LK_TIMEZONE) : null
    const list = schedules.get(row.userId) ?? []
    list.push({ effectiveFrom: from, effectiveTo: to, pattern: row.pattern })
    schedules.set(row.userId, list)
    // Same half-open rule as patternForDay: the row in force today decides
    // whether this person is expected to log at all.
    if (!loggingNow.has(row.userId) && from <= opts.today && (to === null || to > opts.today)) {
      loggingNow.set(row.userId, row.logging)
    }
  }

  return {
    from: opts.from,
    to: opts.to,
    today: opts.today,
    people: visible.map((p) => ({ ...p, logs: loggingNow.get(p.id) !== 'none' })),
    entries: entryRows,
    dailyLogs: dailyRows,
    absences: absenceRows,
    schedules,
    closedDays,
    holidayNames,
    loggedDays: otherLoggedRows
      ? new Set(otherLoggedRows.map((row) => `${row.userId}|${row.day}`))
      : undefined,
  }
}

/** A roster row: the person, plus the companies their org tags name. */
export type ReportRosterPerson = Omit<ReportPerson, 'logs'> & { companies: CompanyId[] }

/** Everybody the viewer's `worklog.view` reaches, by name. */
export async function listReportPeople(
  scope: ProgressScope,
  actorId: string,
): Promise<ReportRosterPerson[]> {
  if (scope !== 'all' && scope.size === 0) return []
  const identity = {
    id: users.id,
    name: users.name,
    title: users.title,
    employmentType: users.employmentType,
    orgTags: users.orgTags,
    createdAt: users.createdAt,
  }
  const rows =
    scope === 'all'
      ? await db.select(identity).from(users).where(canHoldWork()).orderBy(asc(users.name))
      : await db
          .selectDistinct(identity)
          .from(users)
          .leftJoin(assignments, eq(assignments.userId, users.id))
          .where(
            and(
              canHoldWork(),
              or(inArray(assignments.appId, [...scope]), eq(users.id, actorId)),
            ),
          )
          .orderBy(asc(users.name))
  if (rows.length === 0) return []

  // The first day each person EVER logged. An account is often created after
  // somebody's real first day, so whichever comes first — the account or the
  // first log — is their start. Looking only inside the report period would
  // treat a leave day before their first log of the week as "before they
  // started" and drop it from the leave count.
  const ids = rows.map((row) => row.id)
  const [firstEntries, firstDaily] = await Promise.all([
    db
      .select({ userId: liveWorklogEntries.userId, day: min(liveWorklogEntries.day) })
      .from(liveWorklogEntries)
      .where(inArray(liveWorklogEntries.userId, ids))
      .groupBy(liveWorklogEntries.userId),
    db
      .select({ userId: dailyWorklogs.userId, day: min(dailyWorklogs.day) })
      .from(dailyWorklogs)
      .where(inArray(dailyWorklogs.userId, ids))
      .groupBy(dailyWorklogs.userId),
  ])
  const firstLogged = new Map<string, string>()
  for (const row of [...firstEntries, ...firstDaily]) {
    if (!row.day) continue
    const seen = firstLogged.get(row.userId)
    if (!seen || row.day < seen) firstLogged.set(row.userId, row.day)
  }

  return rows.map((row) => {
    const created = toIsoDateInTimeZone(row.createdAt, LK_TIMEZONE)
    const logged = firstLogged.get(row.id)
    return {
      id: row.id,
      name: row.name,
      title: row.title?.trim() || null,
      employmentType: row.employmentType as EmploymentType,
      team: row.orgTags.find((tag) => tag.trim() !== '')?.trim() ?? null,
      joinDay: logged && logged < created ? logged : created,
      companies: companiesFromTags(row.orgTags),
    }
  })
}

/** Projects the viewer may filter by, live and not archived. */
export async function listReportProjects(scope: ProgressScope): Promise<ReportFilterOption[]> {
  const rows = await db
    .select({ id: liveApps.id, name: liveApps.name, status: liveApps.status })
    .from(liveApps)
    .orderBy(asc(liveApps.name))
  return rows
    .filter((row) => row.status !== 'archived' && (scope === 'all' || scope.has(row.id)))
    .map(({ id, name }) => ({ id, name }))
}

/** Shift an ISO day by whole days (UTC arithmetic; ISO days have no zone). */
function shiftIsoDay(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/**
 * Everything the Project summary needs besides hours, for the given projects
 * (already checked against the viewer's scope by the caller). One parallel
 * batch: projects, team sizes, tasks, sprints, bugs and the period's meetings.
 * Read-only; trashed tasks, sprints, bugs and meetings are excluded through
 * the live views. Meetings are only COUNTED — no title or detail leaves this
 * function — so an attendees-only meeting adds one to its project's count
 * without revealing anything about it (allowlisted in meetings/visibility.test.ts).
 */
export async function getProjectFacts(opts: {
  appIds: readonly string[]
  from: string
  to: string
}): Promise<ProjectFacts> {
  const ids = [...opts.appIds]
  if (ids.length === 0) return { projects: [], tasks: [], sprints: [], bugs: [], meetings: new Map() }

  const [apps, teams, taskRows, sprintRows, bugRows, meetingRows] = await Promise.all([
    db
      .select({
        id: liveApps.id,
        name: liveApps.name,
        status: liveApps.status,
        key: liveApps.key,
        number: liveApps.number,
        pmId: liveApps.pmId,
        leadId: liveApps.leadId,
      })
      .from(liveApps)
      .where(inArray(liveApps.id, ids))
      .orderBy(asc(liveApps.name)),
    // Only people who can still hold work: a deactivated or removed person
    // keeps their assignment row but is no longer on the team.
    db
      .select({ appId: assignments.appId, people: count() })
      .from(assignments)
      .innerJoin(users, eq(users.id, assignments.userId))
      .where(and(inArray(assignments.appId, ids), canHoldWork()))
      .groupBy(assignments.appId),
    db
      .select({
        id: liveTasks.id,
        appId: liveTasks.appId,
        number: liveTasks.number,
        title: liveTasks.title,
        type: liveTasks.type,
        status: liveTasks.status,
        assigneeId: liveTasks.assigneeId,
        dueDate: liveTasks.dueDate,
        completedAt: liveTasks.completedAt,
        storyPoints: liveTasks.storyPoints,
        sprintId: liveTasks.sprintId,
      })
      .from(liveTasks)
      .where(inArray(liveTasks.appId, ids)),
    db
      .select({
        id: liveSprints.id,
        appId: liveSprints.appId,
        name: liveSprints.name,
        goal: liveSprints.goal,
        startDate: liveSprints.startDate,
        endDate: liveSprints.endDate,
        status: liveSprints.status,
      })
      .from(liveSprints)
      .where(inArray(liveSprints.appId, ids)),
    db
      .select({
        appId: liveBugReports.appId,
        status: liveBugReports.status,
        createdAt: liveBugReports.createdAt,
        resolvedAt: liveBugReports.resolvedAt,
      })
      .from(liveBugReports)
      .where(inArray(liveBugReports.appId, ids)),
    // A day of slack each side, then the exact Colombo day is decided below:
    // the stored time is not a Colombo day, so a SQL date compare would put a
    // meeting near midnight in the wrong period.
    db
      .select({ appId: meetingApps.appId, meetingId: liveMeetings.id, startsAt: liveMeetings.startsAt })
      .from(meetingApps)
      .innerJoin(liveMeetings, eq(liveMeetings.id, meetingApps.meetingId))
      .where(
        and(
          inArray(meetingApps.appId, ids),
          gte(liveMeetings.startsAt, new Date(`${shiftIsoDay(opts.from, -1)}T00:00:00Z`)),
          lte(liveMeetings.startsAt, new Date(`${shiftIsoDay(opts.to, 2)}T00:00:00Z`)),
        ),
      ),
  ])

  const personIds = new Set<string>()
  for (const a of apps) {
    if (a.pmId) personIds.add(a.pmId)
    if (a.leadId) personIds.add(a.leadId)
  }
  for (const t of taskRows) if (t.assigneeId) personIds.add(t.assigneeId)
  const nameRows =
    personIds.size === 0
      ? []
      : await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...personIds]))
  const names = new Map(nameRows.map((r) => [r.id, r.name]))
  const appById = new Map(apps.map((a) => [a.id, a]))
  const teamSize = new Map(teams.map((t) => [t.appId, Number(t.people)]))

  const meetings = new Map<string, number>()
  for (const m of meetingRows) {
    const day = toIsoDateInTimeZone(m.startsAt, LK_TIMEZONE)
    if (day < opts.from || day > opts.to) continue
    meetings.set(m.appId, (meetings.get(m.appId) ?? 0) + 1)
  }

  return {
    projects: apps.map((a) => ({
      id: a.id,
      name: a.name,
      status: a.status,
      pm: a.pmId ? (names.get(a.pmId) ?? null) : null,
      lead: a.leadId ? (names.get(a.leadId) ?? null) : null,
      teamSize: teamSize.get(a.id) ?? 0,
    })),
    tasks: taskRows.map((t) => {
      const app = appById.get(t.appId)
      return {
        id: t.id,
        appId: t.appId,
        ref: app && t.number !== null ? formatTaskKey(app, t.number) : null,
        title: t.title,
        type: t.type,
        status: t.status as TaskStatus,
        assignee: t.assigneeId ? (names.get(t.assigneeId) ?? null) : null,
        dueDate: t.dueDate,
        completedDay: t.completedAt ? toIsoDateInTimeZone(t.completedAt, LK_TIMEZONE) : null,
        storyPoints: t.storyPoints === null ? null : Number(t.storyPoints),
        sprintId: t.sprintId,
      }
    }),
    sprints: sprintRows.map((s) => ({ ...s, goal: s.goal?.trim() || null })),
    bugs: bugRows.map((b) => ({
      appId: b.appId,
      status: b.status,
      createdDay: toIsoDateInTimeZone(b.createdAt, LK_TIMEZONE),
      resolvedDay: b.resolvedAt ? toIsoDateInTimeZone(b.resolvedAt, LK_TIMEZONE) : null,
    })),
    meetings,
  }
}
