'use server'

import { z } from 'zod'
import { and, asc, eq, gte, gt, inArray, isNull } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { db } from '@/db'
import { liveApps, liveMeetings, liveMeetingSeries } from '@/db/live'
import { meetingApps, meetingSeries, meetingSeriesAttendees, meetings, users } from '@/db/schema'
import { auth } from '@/lib/auth'
import { ok, err, type ActionResult } from '@/lib/action-result'
import { revalidateAdmin } from '@/lib/revalidate-admin'
import { can } from '@/features/auth/capabilities'
import { loadActor } from '@/features/auth/actor'
import { logActivity } from '@/features/activity/log'
import { createNotifications } from '@/features/notifications/notify'
import {
  createCalendarEvent,
  describeCalendarError,
  seriesEventIdOf,
  setCalendarEventRecurrence,
} from '@/features/calendar/google-calendar'
import { meetingUrlSchema } from '@/features/meetings/meeting-url'
import { createMeeting } from './actions'
import { describeRule, expand, occurrenceInstant, rruleFor, rruleGaps, type RecurrenceRule } from './recurrence'
import { meetingVisibleTo } from './visibility'
import { buildRule, localParts, picksOf, repeatInput, SERIES_TIME_ZONE } from './series-rule'
import { horizonDaysFor, materialiseSeries, ruleOf, studioClosedDays } from './series-store'

/**
 * Repeating meetings: create, stop, change.
 *
 * Kept apart from actions.ts (already the size of a book) and written on the
 * same rules: a session for create, the meeting.manage matrix for changing a
 * series, Google best-effort and never failing the save.
 *
 * PAST MEETINGS ARE NEVER TOUCHED. Stop and change act on this occurrence and
 * the ones after it that have not started yet. A meeting that already
 * happened keeps its notes, recording and attendance exactly as they were.
 */

const createInput = z
  .object({
    appIds: z.array(z.uuid()),
    title: z.string().min(2).max(120),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
    agenda: z.string().max(2000).optional(),
    meetingUrl: meetingUrlSchema.optional(),
    attendeeIds: z.array(z.uuid()).min(1),
    withMeet: z.boolean().optional(),
    visibility: z.enum(['workspace', 'attendees']).default('workspace'),
    repeat: repeatInput,
  })
  .refine((d) => new Date(d.endsAt) > new Date(d.startsAt), {
    message: 'End time must be after the start time',
    path: ['endsAt'],
  })

const INVITE_HINT = 'Use “Add to calendar” on a meeting to get the invite file instead.'

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** RRULE plus EXDATEs for known holidays, as Google wants them. */
function googleRecurrence(rule: RecurrenceRule, closedDates: readonly string[]): string[] {
  const lines = [`RRULE:${rruleFor(rule)}`]
  if (closedDates.length > 0) {
    const hh = String(Math.floor(rule.startMinutes / 60)).padStart(2, '0')
    const mm = String(rule.startMinutes % 60).padStart(2, '0')
    lines.push(`EXDATE;TZID=${rule.timeZone}:${closedDates.map((d) => `${d.replace(/-/g, '')}T${hh}${mm}00`).join(',')}`)
  }
  return lines
}

async function revalidateSeries(appIds: readonly string[]) {
  if (appIds.length > 0) {
    const rows = await db.select({ slug: liveApps.slug }).from(liveApps).where(inArray(liveApps.id, [...appIds]))
    for (const row of rows) revalidatePath('/apps/' + row.slug)
  }
  revalidatePath('/meetings')
  revalidatePath('/')
  revalidateAdmin()
}

type CreateResult = {
  meetingId: string
  seriesId: string
  summary: string
  calendarWarning?: string
  /** The series' first meeting date and its Meet link, for the one-off below. */
  firstDate?: string
  meetUrl?: string
}

/**
 * Create a repeating meeting: the series, its standing invite list, ONE Google
 * repeating event, and the first `horizonDaysFor(freq)` days of real meetings.
 */
export async function createRepeatingMeeting(input: unknown): Promise<ActionResult<CreateResult>> {
  const session = await auth()
  if (!session?.user?.id) return err('Sign in required')
  const parsed = createInput.safeParse(input)
  if (!parsed.success) return err(parsed.error.issues[0].message)
  const created = await createSeries(session.user.id, session.user.name ?? 'Someone', parsed.data)
  if (!created.ok) return created

  // THE DAY YOU SCHEDULED IS ALWAYS A MEETING. When it is not one of the
  // ticked days (or is a holiday), the series starts later — so that day is
  // made as an ordinary one-off, through createMeeting like any hand-made
  // meeting, in the same Meet room. It does not repeat; only the ticked days do.
  const scheduledDay = localParts(new Date(parsed.data.startsAt)).date
  if (created.data.firstDate && created.data.firstDate !== scheduledDay) {
    const d = parsed.data
    const single = await createMeeting({
      appIds: d.appIds,
      title: d.title,
      startsAt: d.startsAt,
      endsAt: d.endsAt,
      agenda: d.agenda,
      meetingUrl: d.meetingUrl ?? created.data.meetUrl,
      attendeeIds: d.attendeeIds,
      visibility: d.visibility,
      withMeet: d.withMeet === true && !d.meetingUrl && !created.data.meetUrl ? true : undefined,
    })
    if (!single.ok) {
      return ok({ ...created.data, calendarWarning: `The repeat is saved, but the meeting on the day you picked was not — ${single.error}` })
    }
    return ok({
      ...created.data,
      // The scheduled day comes first, so it is the one to share.
      meetingId: single.data.meetingId,
      summary: `${created.data.summary}, plus the day you picked`,
      calendarWarning: created.data.calendarWarning ?? single.data.calendarWarning,
    })
  }
  return created
}

async function createSeries(
  userId: string,
  userName: string,
  data: z.infer<typeof createInput>,
): Promise<ActionResult<CreateResult>> {
  const attendeeIds = [...new Set(data.attendeeIds)]
  const appIds = [...new Set(data.appIds)]
  const startsAt = new Date(data.startsAt)
  const endsAt = new Date(data.endsAt)

  let isClosed: (iso: string) => boolean
  try {
    isClosed = await studioClosedDays()
  } catch (error) {
    console.error('[series] holidays', error)
    return err('Something went wrong — try again')
  }
  const built = buildRule(data.repeat, startsAt, endsAt, isClosed)
  if (!built.ok) return err(built.message)
  const { rule, firstDate } = built

  const seriesId = crypto.randomUUID()
  const series = {
    id: seriesId,
    title: data.title,
    appId: appIds[0] ?? null,
    agenda: data.agenda || null,
    meetingUrl: data.meetingUrl ?? null,
    freq: rule.freq,
    interval: rule.interval,
    // The ticked circles for this frequency — see picksOf.
    byWeekday: picksOf(rule),
    monthlyMode: rule.monthlyMode,
    timeZone: rule.timeZone,
    startMinutes: rule.startMinutes,
    durationMinutes: rule.durationMinutes,
    anchorDate: rule.anchorDate,
    untilDate: rule.untilDate,
    calendarOrganiserId: userId,
    googleCalendarId: 'primary',
    autoAssignTasks: true,
    createdBy: userId,
    createdAt: new Date(),
  }

  try {
    await db.batch([
      db.insert(meetingSeries).values(series),
      db.insert(meetingSeriesAttendees).values(attendeeIds.map((id) => ({ seriesId, userId: id, optional: false }))),
    ])
  } catch (error) {
    console.error('[series] create', error)
    return err('Invalid project or attendee')
  }

  // ONE Google event for the whole series — one invite per person, not one a day.
  const horizonEnd = addDays(localParts(new Date()).date, horizonDaysFor(rule.freq))
  let googleSeriesEventId: string | null = null
  let calendarWarning: string | undefined
  let meetUrl: string | null = null
  try {
    const [organiser] = await db.select({ token: users.googleRefreshToken }).from(users).where(eq(users.id, userId))
    if (!organiser?.token) {
      calendarWarning = `No Google invite was sent — the organiser has no Google Calendar connection. ${INVITE_HINT}`
    } else {
      const emails = await db.select({ email: users.email }).from(users).where(inArray(users.id, attendeeIds))
      const first = occurrenceInstant(rule, firstDate)
      // Holidays in the next two years go out as EXDATEs; later ones are
      // cancelled instance by instance as the series is topped up.
      // Plus the years a "these years" pick leaves out, which RRULE cannot say.
      const knownClosed = [...expand(rule, firstDate, addDays(firstDate, 730)).filter(isClosed), ...rruleGaps(rule)].sort()
      const created = await createCalendarEvent({
        refreshToken: organiser.token,
        title: data.title,
        agenda: data.agenda || undefined,
        startsAt: first.startsAt,
        endsAt: first.endsAt,
        attendeeEmails: emails.map((e) => ({ email: e.email, optional: false })),
        withMeet: data.withMeet === true && !data.meetingUrl,
        recurrence: googleRecurrence(rule, knownClosed),
        timeZone: SERIES_TIME_ZONE,
      })
      googleSeriesEventId = created.eventId
      meetUrl = created.meetLink
      if (meetUrl && !series.meetingUrl) {
        await db.update(meetingSeries).set({ meetingUrl: meetUrl }).where(eq(meetingSeries.id, seriesId))
        series.meetingUrl = meetUrl
      }
    }
  } catch (error) {
    const reason = describeCalendarError(error)
    console.error(`[series] Google invite failed for series ${seriesId}: ${reason}`, error)
    calendarWarning = `Saved, but the Google invite did not go out — ${reason}. ${INVITE_HINT}`
  }

  try {
    await materialiseSeries(
      { ...series, deletedAt: null, deletedBy: null },
      { appIds, visibility: data.visibility, googleSeriesEventId },
      firstDate,
      horizonEnd > firstDate ? horizonEnd : addDays(firstDate, horizonDaysFor(rule.freq)),
      isClosed,
    )
  } catch (error) {
    console.error('[series] first occurrences', error)
    return err('The repeat was saved but its meetings could not be made — open Meetings to retry')
  }

  const [firstMeeting] = await db
    .select({ id: liveMeetings.id })
    .from(liveMeetings)
    .where(eq(liveMeetings.seriesId, seriesId))
    .orderBy(asc(liveMeetings.startsAt))
    .limit(1)

  const summary = describeRule(rule)
  await logActivity({
    actorId: userId,
    verb: 'created',
    entityType: 'meeting',
    entityId: firstMeeting?.id ?? seriesId,
    entityLabel: data.title,
    appId: appIds[0] ?? null,
    appName: null,
    pagePath: '/meetings',
    detail: `repeating: ${summary}`,
    metadata: { seriesId, appIds, attendeeCount: attendeeIds.length },
  })

  // One notification per person for the whole series.
  try {
    await createNotifications(
      attendeeIds
        .filter((id) => id !== userId)
        .map((id) => ({
          userId: id,
          actorId: userId,
          type: 'meeting' as const,
          title: `${userName} invited you to “${data.title}”`,
          body: summary,
          link: '/meetings',
          meetingId: firstMeeting?.id,
        })),
    )
  } catch (error) {
    console.error('[notifications] series invite failed:', error)
  }

  await revalidateSeries(appIds)
  return ok({ meetingId: firstMeeting?.id ?? '', seriesId, summary, calendarWarning, firstDate, meetUrl: series.meetingUrl ?? undefined })
}

/** The occurrence, its series, and whether this person may change the series. */
async function seriesForMeeting(meetingId: string) {
  const actor = await loadActor()
  if (!actor) return { error: 'Sign in required' as const }
  const [meeting] = await db
    .select({ id: liveMeetings.id, seriesId: liveMeetings.seriesId, occurrenceKey: liveMeetings.occurrenceKey, startsAt: liveMeetings.startsAt, endsAt: liveMeetings.endsAt, googleEventId: liveMeetings.googleEventId })
    .from(liveMeetings)
    .where(eq(liveMeetings.id, meetingId))
  if (!meeting) return { error: 'Meeting not found' as const }
  if (!meeting.seriesId || !meeting.occurrenceKey) return { error: 'This meeting does not repeat' as const }
  const [series] = await db.select().from(liveMeetingSeries).where(eq(liveMeetingSeries.id, meeting.seriesId))
  if (!series) return { error: 'This repeat no longer exists' as const }
  const apps = await db.select({ appId: meetingApps.appId }).from(meetingApps).where(eq(meetingApps.meetingId, meetingId))
  const appIds = apps.map((a) => a.appId)
  if (!can(actor, 'meeting.manage', { ownerId: series.createdBy, appIds })) {
    return { error: 'Only the organiser, the project manager or an admin can change this repeat' as const }
  }
  return { actor, meeting: { ...meeting, occurrenceKey: meeting.occurrenceKey }, series, appIds }
}

/**
 * End the series from this occurrence: it and every later one that has not
 * started yet go to the Trash (restorable), the rule gets an end date, and the
 * Google event stops repeating there. Earlier meetings stay.
 */
export async function stopRepeating(meetingId: string): Promise<ActionResult<{ removed: number; calendarWarning?: string }>> {
  const found = await seriesForMeeting(meetingId)
  if ('error' in found) return err(found.error as string)
  const { actor, meeting, series, appIds } = found
  const result = await endSeriesFrom(actor.id, series, meeting.occurrenceKey)
  if (!result.ok) return result
  await revalidateSeries(appIds)
  return result
}

async function endSeriesFrom(
  actorId: string,
  series: typeof meetingSeries.$inferSelect,
  fromKey: string,
): Promise<ActionResult<{ removed: number; calendarWarning?: string }>> {
  const untilDate = addDays(fromKey, -1)
  const now = new Date()
  let removed = 0
  try {
    const gone = await db
      .update(meetings)
      .set({ deletedAt: now, deletedBy: actorId })
      .where(
        and(
          eq(meetings.seriesId, series.id),
          gte(meetings.occurrenceKey, fromKey),
          gt(meetings.startsAt, now),
          isNull(meetings.deletedAt),
        ),
      )
      .returning({ id: meetings.id })
    removed = gone.length
    await db
      .update(meetingSeries)
      .set(untilDate < series.anchorDate ? { untilDate, deletedAt: now, deletedBy: actorId } : { untilDate })
      .where(eq(meetingSeries.id, series.id))
  } catch (error) {
    console.error('[series] stop', error)
    return err('Something went wrong — try again')
  }

  // Google: give the repeating event an end. Best-effort, like every invite.
  let calendarWarning: string | undefined
  try {
    const [withGoogle] = await db
      .select({ googleEventId: meetings.googleEventId })
      .from(meetings)
      .where(eq(meetings.seriesId, series.id))
      .limit(1)
    const googleSeries = seriesEventIdOf(withGoogle?.googleEventId ?? null)
    const [organiser] = await db.select({ token: users.googleRefreshToken }).from(users).where(eq(users.id, series.calendarOrganiserId))
    if (googleSeries && organiser?.token) {
      // The patch REPLACES the recurrence, so the holiday and year skips go
      // out again with the new end, or Google would put them back.
      const ended = { ...ruleOf(series), untilDate }
      const isClosed = await studioClosedDays()
      const skipped = [...expand(ended, ended.anchorDate, untilDate).filter(isClosed), ...rruleGaps(ended)].sort()
      await setCalendarEventRecurrence(organiser.token, googleSeries, googleRecurrence(ended, skipped))
    }
  } catch (error) {
    const reason = describeCalendarError(error)
    console.error(`[series] Google stop failed for series ${series.id}: ${reason}`, error)
    calendarWarning = `Stopped in LogPup, but Google Calendar was not updated — ${reason}.`
  }

  await logActivity({
    actorId,
    verb: 'updated',
    entityType: 'meeting',
    entityId: series.id,
    entityLabel: series.title,
    appId: series.appId,
    appName: null,
    pagePath: '/meetings',
    detail: `stopped repeating from ${fromKey}`,
    metadata: { seriesId: series.id, removed },
  })
  return ok({ removed, calendarWarning })
}

const changeInput = z.object({
  meetingId: z.uuid(),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  repeat: repeatInput,
})

/**
 * "This and following": end the old series from this occurrence and start a
 * new one from it with the new rule and time. Same title, agenda, link,
 * projects and invite list.
 */
export async function changeRepeat(input: unknown): Promise<ActionResult<CreateResult>> {
  const parsed = changeInput.safeParse(input)
  if (!parsed.success) return err(parsed.error.issues[0].message)
  const found = await seriesForMeeting(parsed.data.meetingId)
  if ('error' in found) return err(found.error as string)
  const { actor, meeting, series, appIds } = found
  if (meeting.startsAt <= new Date()) return err('This meeting has already started — change the repeat from a later one')

  const people = await db
    .select({ userId: meetingSeriesAttendees.userId })
    .from(meetingSeriesAttendees)
    .where(eq(meetingSeriesAttendees.seriesId, series.id))
  const [visibility] = await db.select({ v: liveMeetings.visibility }).from(liveMeetings).where(eq(liveMeetings.id, meeting.id))

  const ended = await endSeriesFrom(actor.id, series, meeting.occurrenceKey)
  if (!ended.ok) return ended

  const session = await auth()
  const created = await createSeries(actor.id, session?.user?.name ?? 'Someone', {
    appIds,
    title: series.title,
    startsAt: parsed.data.startsAt,
    endsAt: parsed.data.endsAt,
    agenda: series.agenda ?? undefined,
    meetingUrl: series.meetingUrl ?? undefined,
    attendeeIds: people.length > 0 ? people.map((p) => p.userId) : [actor.id],
    visibility: visibility?.v ?? 'workspace',
    repeat: parsed.data.repeat,
  })
  if (created.ok && ended.data.calendarWarning && !created.data.calendarWarning) {
    return ok({ ...created.data, calendarWarning: ended.data.calendarWarning })
  }
  return created
}

export type SeriesInfo = {
  summary: string
  nextStartsAt: string | null
  canChange: boolean
  /** What the Change repeat dialog starts from. */
  rule: RecurrenceRule
}

/** The repeat sentence and next date for a meeting that is part of a series, or null. */
export async function getSeriesInfo(meetingId: string): Promise<ActionResult<SeriesInfo | null>> {
  const actor = await loadActor()
  if (!actor) return err('Sign in required')
  try {
    const [meeting] = await db
      .select({ seriesId: liveMeetings.seriesId })
      .from(liveMeetings)
      .where(and(eq(liveMeetings.id, meetingId), meetingVisibleTo(actor.id)))
    if (!meeting?.seriesId) return ok(null)
    const [series] = await db.select().from(liveMeetingSeries).where(eq(liveMeetingSeries.id, meeting.seriesId))
    if (!series) return ok(null)
    const [next] = await db
      .select({ startsAt: liveMeetings.startsAt })
      .from(liveMeetings)
      .where(and(eq(liveMeetings.seriesId, series.id), gt(liveMeetings.startsAt, new Date())))
      .orderBy(asc(liveMeetings.startsAt))
      .limit(1)
    const apps = await db.select({ appId: meetingApps.appId }).from(meetingApps).where(eq(meetingApps.meetingId, meetingId))
    const rule = ruleOf(series)
    return ok({
      summary: describeRule(rule),
      nextStartsAt: next?.startsAt.toISOString() ?? null,
      canChange: can(actor, 'meeting.manage', { ownerId: series.createdBy, appIds: apps.map((a) => a.appId) }),
      rule,
    })
  } catch (error) {
    console.error('[series] info', error)
    return err('Could not read the repeat')
  }
}
