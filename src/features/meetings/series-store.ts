import { and, desc, eq, gte, inArray, isNotNull, isNull, max, or } from 'drizzle-orm'
import { db } from '@/db'
import { liveMeetingSeries } from '@/db/live'
import {
  meetingApps,
  meetingAttendeeHistory,
  meetingAttendees,
  meetingSeries,
  meetingSeriesAttendees,
  meetings,
  users,
} from '@/db/schema'
import { buildHolidayCalendar, closesTheStudio } from '@/features/worklog/holiday-listing'
import { listOrgHolidays } from '@/features/worklog/org-holiday-queries'
import { buildAttendanceEntry } from '@/features/meetings/attendance-history'
import {
  deleteCalendarEvent,
  instanceEventId,
  seriesEventIdOf,
} from '@/features/calendar/google-calendar'
import { expand, occurrenceInstant, type RecurrenceRule } from './recurrence'
import { localParts, withPicks } from './series-rule'

/**
 * Writing a repeating meeting's occurrences.
 *
 * Occurrences are REAL meetings rows (see meeting_series in schema.ts), made
 * `horizonDaysFor(freq)` ahead and topped up when the meetings page loads — no
 * cron. The horizon is long enough that the calendar looks the same as if each
 * meeting had been added by hand (90 days hid April onwards); a dense rule
 * fills it MAX_MADE_PER_RUN meetings per page load.
 *
 * READS THE RAW meetings TABLE, trashed rows included, for one thing only: the
 * occurrence keys a series already has. A cancelled occurrence is a trashed
 * row, and it must count as "already made" or the next top-up would bring it
 * back. Allowlisted in src/db/live.test.ts with this why.
 *
 * STUDIO HOLIDAYS ARE SKIPPED. No row is made for a day the studio is closed,
 * and when the series has a Google event that day's instance is cancelled.
 *
 * GOOGLE: one repeating event per series. Each occurrence stores its Google
 * INSTANCE id, so the existing move and cancel code acts on that one day.
 */

/** Most meetings one materialise call writes. */
const MAX_MADE_PER_RUN = 120

/** How far ahead a series keeps real meetings made. */
export function horizonDaysFor(freq: RecurrenceRule['freq']): number {
  if (freq === 'daily') return 366 // the Repeat picker's "every day" + filters; written MAX_MADE_PER_RUN at a time
  if (freq === 'weekly') return 366 // ≤ 53
  if (freq === 'monthly') return 731 // ≤ 24
  return 366 * 5 + 1 // yearly: the five years the picker offers
}

type SeriesRow = typeof meetingSeries.$inferSelect

export function ruleOf(series: SeriesRow): RecurrenceRule {
  return withPicks({
    freq: series.freq,
    interval: series.interval,
    byWeekday: [],
    monthlyMode: series.monthlyMode ?? null,
    timeZone: series.timeZone,
    startMinutes: series.startMinutes,
    durationMinutes: series.durationMinutes,
    anchorDate: series.anchorDate,
    untilDate: series.untilDate,
  }, series.byWeekday)
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** Days the studio is closed (gazette holidays that excuse work, org holidays in force). */
export async function studioClosedDays(): Promise<(iso: string) => boolean> {
  const closed = new Set(
    buildHolidayCalendar(await listOrgHolidays())
      .filter(closesTheStudio)
      .map((row) => row.day),
  )
  return (iso) => closed.has(iso)
}

export type SeriesTemplate = {
  appIds: string[]
  visibility: 'workspace' | 'attendees'
  /** The Google repeating event, when the series has one. */
  googleSeriesEventId: string | null
}

/**
 * Make the series' meetings for local dates in [fromIso, toIso], skipping days
 * that already have a row (live or trashed) and studio holidays. Returns how
 * many were made.
 */
export async function materialiseSeries(
  series: SeriesRow,
  template: SeriesTemplate,
  fromIso: string,
  toIso: string,
  isClosed: (iso: string) => boolean,
): Promise<number> {
  const rule = ruleOf(series)
  const dates = expand(rule, fromIso, toIso)
  if (dates.length === 0) return 0

  const existing = await db
    .select({ key: meetings.occurrenceKey })
    .from(meetings)
    .where(and(eq(meetings.seriesId, series.id), gte(meetings.occurrenceKey, fromIso)))
  const made = new Set(existing.map((r) => r.key))

  const attendees = await db
    .select({ userId: meetingSeriesAttendees.userId, optional: meetingSeriesAttendees.optional })
    .from(meetingSeriesAttendees)
    .where(eq(meetingSeriesAttendees.seriesId, series.id))

  const todo = dates.filter((d) => !made.has(d))
  const closedDates = todo.filter(isClosed)
  // Capped per run so "every day for a year" is written in a few page loads,
  // not one request holding hundreds of inserts; the next top-up continues.
  const openDates = todo.filter((d) => !isClosed(d)).slice(0, MAX_MADE_PER_RUN)

  // A holiday inside a Google repeating event: cancel that one instance.
  // Best-effort — an instance already excluded comes back 404/410.
  if (template.googleSeriesEventId && closedDates.length > 0) {
    const [organiser] = await db
      .select({ token: users.googleRefreshToken })
      .from(users)
      .where(eq(users.id, series.calendarOrganiserId))
    if (organiser?.token) {
      for (const day of closedDates) {
        try {
          await deleteCalendarEvent(organiser.token, instanceEventId(template.googleSeriesEventId, occurrenceInstant(rule, day).startsAt))
        } catch {
          // Already excluded or already gone — nothing to do.
        }
      }
    }
  }

  if (openDates.length === 0) return 0
  const at = new Date()
  const rows = openDates.map((day) => {
    const { startsAt, endsAt } = occurrenceInstant(rule, day)
    return { id: crypto.randomUUID(), day, startsAt, endsAt }
  })

  type BatchWrite = Parameters<typeof db.batch>[0][number]
  const writes: BatchWrite[] = []
  writes.push(
    db.insert(meetings).values(
      rows.map((r) => ({
        id: r.id,
        seriesId: series.id,
        occurrenceKey: r.day,
        calendarOrganiserId: series.calendarOrganiserId,
        appId: template.appIds[0] ?? series.appId ?? null,
        title: series.title,
        startsAt: r.startsAt,
        endsAt: r.endsAt,
        agenda: series.agenda,
        meetingUrl: series.meetingUrl,
        visibility: template.visibility,
        autoAssignTasks: series.autoAssignTasks,
        googleEventId: template.googleSeriesEventId ? instanceEventId(template.googleSeriesEventId, r.startsAt) : null,
        createdBy: series.createdBy,
        createdAt: at,
      })),
    ),
  )
  if (attendees.length > 0) {
    writes.push(
      db.insert(meetingAttendees).values(
        rows.flatMap((r) => attendees.map((a) => ({ meetingId: r.id, userId: a.userId, optional: a.optional }))),
      ),
      db.insert(meetingAttendeeHistory).values(
        rows.flatMap((r) =>
          attendees.map((a) =>
            buildAttendanceEntry({
              meetingId: r.id,
              userId: a.userId,
              response: 'pending',
              changeKind: 'added',
              changedBy: series.createdBy,
              at,
            }),
          ),
        ),
      ),
    )
  }
  if (template.appIds.length > 0) {
    writes.push(db.insert(meetingApps).values(rows.flatMap((r) => template.appIds.map((appId) => ({ meetingId: r.id, appId })))))
  }
  await db.batch(writes as [BatchWrite, ...BatchWrite[]])
  return rows.length
}

/**
 * What new occurrences copy: the projects, visibility and Google event of the
 * series' most recent occurrence. The series table holds one app id; a
 * meeting on several projects keeps all of them this way.
 */
async function templateFor(series: SeriesRow): Promise<SeriesTemplate> {
  const [latest] = await db
    .select({ id: meetings.id, visibility: meetings.visibility, googleEventId: meetings.googleEventId })
    .from(meetings)
    .where(and(eq(meetings.seriesId, series.id), isNull(meetings.deletedAt)))
    .orderBy(desc(meetings.occurrenceKey))
    .limit(1)
  const [withGoogle] = await db
    .select({ googleEventId: meetings.googleEventId })
    .from(meetings)
    .where(and(eq(meetings.seriesId, series.id), isNotNull(meetings.googleEventId)))
    .limit(1)
  const apps = latest
    ? await db.select({ appId: meetingApps.appId }).from(meetingApps).where(eq(meetingApps.meetingId, latest.id))
    : []
  return {
    appIds: apps.length > 0 ? apps.map((a) => a.appId) : series.appId ? [series.appId] : [],
    visibility: latest?.visibility ?? 'workspace',
    googleSeriesEventId: seriesEventIdOf(withGoogle?.googleEventId ?? null),
  }
}

/**
 * Keep every open series `horizonDaysFor(freq)` ahead. Cheap when nothing is due: one
 * read of the live series and one grouped read of their latest occurrence.
 * Called from the meetings page; a failure is logged, never shown.
 */
export async function ensureSeriesHorizons(now: Date = new Date()): Promise<void> {
  const today = localParts(now).date
  const open = await db
    .select()
    .from(liveMeetingSeries)
    .where(or(isNull(liveMeetingSeries.untilDate), gte(liveMeetingSeries.untilDate, today)))
  if (open.length === 0) return

  const latest = await db
    .select({ seriesId: meetings.seriesId, last: max(meetings.occurrenceKey) })
    .from(meetings)
    .where(inArray(meetings.seriesId, open.map((s) => s.id)))
    .groupBy(meetings.seriesId)
  const lastBySeries = new Map(latest.map((r) => [r.seriesId, r.last]))

  // Due = the horizon holds dates not made yet. Exact rather than "fewer than
  // N days made", which misfires for a sparse rule: a monthly series whose
  // last meeting is two months out is not behind, and a finished yearly one
  // must not be re-read on every page load.
  const fromFor = (s: (typeof open)[number]) => {
    const last = lastBySeries.get(s.id)
    return last && last >= today ? addDays(last, 1) : today
  }
  const untilFor = (s: (typeof open)[number]) => addDays(today, horizonDaysFor(s.freq))
  let due = open.filter((s) => expand(ruleOf(s as SeriesRow), fromFor(s), untilFor(s)).length > 0)
  if (due.length === 0) return

  const isClosed = await studioClosedDays()
  // Holidays are never made, so a series whose only missing dates are
  // holidays is not due either.
  due = due.filter((s) => expand(ruleOf(s as SeriesRow), fromFor(s), untilFor(s)).some((d) => !isClosed(d)))
  for (const series of due) {
    await materialiseSeries(series as SeriesRow, await templateFor(series as SeriesRow), fromFor(series), untilFor(series), isClosed)
  }
}
