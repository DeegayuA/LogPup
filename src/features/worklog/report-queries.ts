import { and, asc, desc, eq, gte, inArray, lte, min, or } from 'drizzle-orm'
import { db } from '@/db'
import { absences, assignments, dailyWorklogs, users, workSchedules } from '@/db/schema'
import { liveApps, liveTasks, liveWorklogEntries } from '@/db/live'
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
