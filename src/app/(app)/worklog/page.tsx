import { Suspense } from 'react'
import Link from 'next/link'
import { format } from 'date-fns'
import { PawPrint, TriangleAlert } from 'lucide-react'
import { getSession } from '@/lib/session'
import { cn } from '@/lib/utils'
import { getLkHoliday, excusesWork, LK_TIMEZONE } from '@/lib/lk-holidays'
import { bilingualText } from '@/features/meetings/components/meeting-chips'
import { loadActor } from '@/features/auth/actor'
import { can, isAdminRole } from '@/features/auth/capabilities'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { PageHeader } from '@/components/ui/page-header'
import { Skeleton } from '@/components/ui/skeleton'
import { HelpDetail, HelpNote } from '@/components/shared/help-note'
import { DayPanel } from '@/features/worklog/components/day-panel'
import {
  getEntryAppsInRange,
  getMyEntryDaysInRange,
  getMyEntryTotalsInRange,
  listDayEntriesForDisplay,
  listLoggableTasks,
} from '@/features/worklog/entry-queries'
import { LoggedDaysList } from '@/features/worklog/components/logged-days-list'
import { scheduledMinutesForFraction } from '@/features/worklog/schedules'
import {
  WorklogCalendar,
  shiftMonth,
  type CalendarDayFacts,
} from '@/features/worklog/components/worklog-calendar'
import { MonthSummary } from '@/features/worklog/components/month-summary'
import { LogBox, type LogBoxGap } from '@/features/worklog/components/log-box'
import { ABSENCE_KIND_LABELS, exemptingAbsences } from '@/features/worklog/absence-kinds'
import { type FiledAbsence } from '@/features/worklog/components/declare-absence-dialog'
import { PendingAbsenceList } from '@/features/worklog/components/pending-absence-list'
import {
  DAY_STATE_LABEL,
  classifyDay,
  dayStateText,
  isHalfDay,
  loggedTone,
  DAY_STATE_CLASS,
} from '@/features/worklog/day-state'
import { splitNoteAppTags, type AppRef } from '@/features/worklog/note-app-tags'
import {
  countMyWorklogDays,
  getMyApprovedAbsences,
  getMyAssignedApps,
  getMyDecidedAbsences,
  getMyPendingAbsences,
  getMyWorkSchedule,
  getMyWorklogsInRange,
  getTeamApprovedAbsences,
  getTeamRoster,
  getTeamWorklogs,
  listAllLiveAppsForPicker,
  listAppTagTargets,
  getUserJoinDay,
} from '@/features/worklog/queries'
import { computeCoverage, computeStreak, formatCoverage } from '@/features/worklog/coverage'
import { buildHolidayCalendar, closesTheStudio } from '@/features/worklog/holiday-listing'
import { listOrgHolidays, type OrgHolidayRow } from '@/features/worklog/org-holiday-queries'
import { absenceDays } from '@/features/worklog/absence-days'
import { patternForDay } from '@/features/worklog/schedules'
import { MAX_BACKFILL_DAYS } from '@/features/worklog/missing-days'
import { WORK_DAY_PATTERN, resolveWorkDay, worklogDaysBack, isFutureWorkDay } from '@/features/worklog/worklog-day'
import { isDayLocked } from '@/features/worklog/worklog-lock'
import { pendingDayRequest } from '@/features/worklog/day-change-server'
import { getAiPrefs } from '@/features/gemini/prefs'

export const metadata = { title: 'Work log' }

/** How far the admin team view looks back. */
const TEAM_DAYS = 7

/**
 * How far back the catch-up panel and the streak look — the same safety bound
 * missing-days.ts walked. Long enough to still find MAX_BACKFILL_DAYS owed
 * days on the far side of a long absence, short enough that the window is a
 * fixed cost however long somebody has been here.
 */
const LOOKBACK_WINDOW_DAYS = 120

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/

/**
 * "What did I do each day, and how much of what I planned did I get through?"
 *
 * CALENDAR-FIRST since 2026-08-20 (see the UI-intelligence redesign spec):
 * the month is the page's heart — every day painted with the shared
 * day-state vocabulary — and clicking any own past day opens that day's form
 * beside it. That closes the oldest gap this page had: a logged earlier day
 * (typo, wrong percent) had NO edit path anywhere in the app, even though
 * `upsertDailyWorklog` accepted the correction all along.
 *
 * One entry per person per day. The percentage is self-scored against the
 * person's own plan rather than derived from closed tickets, so a day of
 * meetings, review or debugging is not silently reported as zero — see
 * dailyWorklogs in src/db/schema.ts for why this is not sprintCheckins.
 * DAYS, NEVER HOURS, everywhere on this page: percent-of-plan multiplied
 * into hours would be a fabricated timesheet.
 *
 * The month and the selected day live in the URL (?month=YYYY-MM&day=…), so
 * any view of this page is linkable and the calendar needs no client state.
 *
 * Every zone below fetches for itself inside its own try/catch: one failed
 * Neon read costs its card, not the page. The route-level error.tsx is the
 * backstop, not the plan.
 */
export default async function WorklogPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [session, raw] = await Promise.all([getSession(), props.searchParams])
  if (!session?.user) return null

  const today = resolveWorkDay(new Date())
  const isAdmin = isAdminRole(session.user.role)

  // Hand-edited params degrade to the defaults, never to an error page.
  const rawDay = firstParam(raw.day)
  const rawMonth = firstParam(raw.month)
  const selectedDay =
    rawDay && WORK_DAY_PATTERN.test(rawDay) && isRealDay(rawDay) && rawDay <= today
      ? rawDay
      : today
  const month = rawMonth && MONTH_PATTERN.test(rawMonth) ? rawMonth : selectedDay.slice(0, 7)
  /* WHICH VIEW OF THE MONTH. The calendar paints every square, gaps included,
     which is what you want for spotting a hole and not what you want for
     reading back what you logged. `?view=logged` swaps it for the days that
     have a record and nothing else. In the URL, like the month and the day, so
     the view is linkable and needs no client state. Anything unrecognised
     degrades to the calendar rather than to an error. */
  const view = firstParam(raw.view) === 'logged' ? 'logged' : 'calendar'
  const retryHref = `/worklog?month=${month}&day=${selectedDay}&view=${view}`

  return (
    <div className="relative flex flex-1 flex-col gap-6 p-4 sm:p-6 md:p-8">
      {/* Decorative only. The orbs are wider than the viewport by design, so
          they need clipping — but the clip belongs on THIS wrapper, not on the
          page root. `overflow-hidden` on the root makes it the nearest scroll
          container for everything inside, which silently stops `position:
          sticky` working for its descendants: the activity trail's day markers
          and the progress matrix's frozen person column both stick to a
          container that never scrolls. Same paint, without taking sticky
          positioning away from the whole page. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
      <div
        className="pointer-events-none absolute -top-40 right-1/4 -z-10 h-[450px] w-[600px] rounded-full bg-primary/8 blur-3xl"
        aria-hidden
      />
      <div
        className="pointer-events-none absolute top-1/2 -left-40 -z-10 h-[400px] w-[500px] rounded-full bg-chart-1/5 blur-3xl"
        aria-hidden
      />
      </div>

      <div className="flex flex-col gap-3">
        <PageHeader
          title="Daily Work Log"
          description={`${format(new Date(`${today}T12:00:00`), 'EEEE, MMMM d, yyyy')} — one line about your day, and how far you got.`}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 font-mono text-2xs font-medium text-primary">
                🇱🇰 Asia/Colombo (UTC+05:30)
              </span>
              <span className="hidden sm:inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/30 px-2.5 py-0.5 font-mono text-2xs text-muted-foreground">
                Shop &amp; Office Standard
              </span>
            </div>
          }
        />
        <HelpDetail summary="How days are counted • Sri Lanka Studio Policy & Counting Rules">
          <div className="grid gap-3 sm:grid-cols-3 pt-1">
            <div className="flex flex-col gap-1 rounded-lg border border-border/50 bg-muted/20 p-2.5">
              <span className="font-heading text-2xs font-bold text-foreground">
                Working Days &amp; Weekends
              </span>
              <span className="text-2xs text-muted-foreground leading-relaxed">
                <strong>Mon &ndash; Fri</strong> are 100% full sprint days. <strong>Saturday</strong> is a 50% half-day (4h). <strong>Sunday</strong> is standard studio rest.
              </span>
            </div>
            <div className="flex flex-col gap-1 rounded-lg border border-border/50 bg-muted/20 p-2.5">
              <span className="font-heading text-2xs font-bold text-foreground">
                Mercantile &amp; Poya Holidays
              </span>
              <span className="text-2xs text-muted-foreground leading-relaxed">
                Gazetted Full Moon Poya days and Mercantile holidays are official studio rest days (0% expected).
              </span>
            </div>
            <div className="flex flex-col gap-1 rounded-lg border border-border/50 bg-muted/20 p-2.5">
              <span className="font-heading text-2xs font-bold text-foreground">
                Catch-Up &amp; Privacy
              </span>
              <span className="text-2xs text-muted-foreground leading-relaxed">
                Unlogged owed days wait in the catch-up queue (up to {MAX_BACKFILL_DAYS} days). Only you can log your days.
              </span>
            </div>
          </div>
        </HelpDetail>
      </div>

      <Suspense fallback={<SummarySkeleton />}>
        <SummaryZone userId={session.user.id} month={month} today={today} retryHref={retryHref} />
      </Suspense>

      {/* THE ONE BOX, ABOVE THE CALENDAR.
          It used to be two panels in two places: a one-line field inside the
          selected day's card, and a whole second copy of the day form under the
          catch-up ledger's day chips, several screens further down. Whichever
          one you found first decided how much work it was to log a week. The
          box is now the first thing on the page after the month's numbers, it
          covers today and every unlogged day at once, and "Not a working day"
          sits beside it at the same weight rather than inside the ledger nobody
          scrolled to. */}
      <Suspense fallback={<LogSkeleton />}>
        <LogZone
          userId={session.user.id}
          selectedDay={selectedDay}
          today={today}
          retryHref={retryHref}
        />
      </Suspense>

      <Suspense fallback={<CalendarSkeleton />}>
        <CalendarZone
          userId={session.user.id}
          month={month}
          selectedDay={selectedDay}
          today={today}
          view={view}
          retryHref={retryHref}
        />
      </Suspense>

      {isAdmin ? (
        <Suspense fallback={<TeamSkeleton />}>
          <TeamZone today={today} viewerId={session.user.id} retryHref={retryHref} />
        </Suspense>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Shared day plumbing
// ---------------------------------------------------------------------------

function firstParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null
  return value ?? null
}

/** '2026-02-31' matches the day pattern and is not a day. */
function isRealDay(iso: string): boolean {
  const date = new Date(`${iso}T12:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso
}

/**
 * One ISO day, `days` steps away. Anchored at midday for the same reason
 * worklog-day.ts and coverage.ts are: at ±05:30 no other hour survives a step
 * across a date boundary intact. Calendar arithmetic only — which days are
 * working days is decided in working-days.ts and nowhere else.
 */
function shiftDay(iso: string, days: number): string {
  const cursor = new Date(`${iso}T12:00:00Z`)
  cursor.setUTCDate(cursor.getUTCDate() + days)
  return cursor.toISOString().slice(0, 10)
}

/**
 * ISO day → holiday name for every day in `[from, to]` the studio is
 * actually shut: gazetted mercantile days plus in-force company rows, both
 * through `closesTheStudio` — THE composition the spec names, and the same
 * question coverage asks, so the calendar cannot paint a day the denominator
 * still counts. Notably NOT `getOrgHolidayDays`, which would count a revoked
 * company row as closed.
 */
function closedStudioDays(orgRows: OrgHolidayRow[], from: string, to: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const row of buildHolidayCalendar(orgRows)) {
    if (row.day < from || row.day > to) continue
    if (!closesTheStudio(row)) continue
    if (!map.has(row.day)) map.set(row.day, row.name)
  }
  return map
}

const minIso = (a: string, b: string) => (a < b ? a : b)
const maxIso = (a: string, b: string) => (a > b ? a : b)

// ---------------------------------------------------------------------------
// Summary zone — the month in four numbers
// ---------------------------------------------------------------------------

async function SummaryZone({
  userId,
  month,
  today,
  retryHref,
}: {
  userId: string
  month: string
  today: string
  retryHref: string
}) {
  const monthStart = `${month}-01`
  const nextMonthStart = `${shiftMonth(month, 1)}-01`
  const monthEnd = shiftDay(nextMonthStart, -1)
  const streakFrom = shiftDay(today, -LOOKBACK_WINDOW_DAYS)
  const streakTo = shiftDay(today, 1)
  // One window covering both the viewed month and the streak's lookback.
  const from = minIso(monthStart, streakFrom)
  const to = maxIso(monthEnd, today)
  const toExclusive = maxIso(nextMonthStart, streakTo)

  /* All fetching and derivation lives in here so ONE try/catch covers it —
     and no JSX does: the render below happens after the catch has already
     decided between data and the error card (same shape as admin/bugs). */
  const load = async () => {
    const [joinedOn, everLogged, rows, approved, schedule, orgRows] = await Promise.all([
      getUserJoinDay(userId),
      countMyWorklogDays(userId),
      getMyWorklogsInRange(userId, from, to),
      getMyApprovedAbsences(userId, from, to),
      getMyWorkSchedule(userId),
      listOrgHolidays(),
    ])
    if (!joinedOn || everLogged === 0) {
      return { joinedOn, everLogged, summary: null }
    }

    const closed = closedStudioDays(orgRows, from, to)
    const isHoliday = (iso: string) => closed.has(iso)
    const loggedDays = new Set(rows.map((row) => row.day))
    // WHOLE-DAY KINDS ONLY. A half day or a short leave is filed and approved
    // like anything else and still leaves the day owed — two hours at the
    // dentist must not write off a working day in the denominator. See
    // exemptsWholeDay in absence-kinds.ts.
    const exemptDays = absenceDays(exemptingAbsences(approved), from, toExclusive)
    const patternFor = (iso: string) => patternForDay(schedule, iso)

    /* The whole month's expectation, whatever today is: computeCoverage with
       a synthetic `today` past the month's end makes every day due, so
       `expected` sums the month's owed fractions — working days minus
       studio-closing holidays minus approved leave, halves kept as halves.
       Not a private re-derivation: same function, same inputs, one opinion. */
    const wholeMonth = computeCoverage({
      from: monthStart,
      to: nextMonthStart,
      loggedDays,
      exemptDays,
      isHoliday,
      patternFor,
      joinedOn,
      today: nextMonthStart,
    })

    /* The same window against the REAL today: days ahead fall out as
       not-yet-due, so this is "of what was due so far, how much is filed". */
    const soFar = computeCoverage({
      from: monthStart,
      to: nextMonthStart,
      loggedDays,
      exemptDays,
      isHoliday,
      patternFor,
      joinedOn,
      today,
    })
    const coveragePct =
      soFar.expected > 0 ? Math.round((soFar.logged / soFar.expected) * 100) : null

    /* Streak: consecutive owed days answered, walking back from today.
       Non-owed days — weekends, holidays, approved leave — are stepped over
       rather than breaking the run, and today breaks nothing while it is
       still in progress. Capped by the lookback window, which at 120 days is
       a boast, not a limit. The walk itself is computeStreak (coverage.ts) —
       pinned by its own tests rather than re-derived here. */
    const streakCoverage = computeCoverage({
      from: streakFrom,
      to: streakTo,
      loggedDays,
      exemptDays,
      isHoliday,
      patternFor,
      joinedOn,
      today,
    })
    const streak = computeStreak(streakCoverage.days)

    const loggedCount = rows.filter((row) => row.day >= monthStart && row.day <= monthEnd).length

    return {
      joinedOn,
      everLogged,
      summary: {
        expected: wholeMonth.expected,
        loggedCount,
        coveragePct,
        coverageDetail: formatCoverage(soFar),
        streak,
      },
    }
  }

  let data: Awaited<ReturnType<typeof load>> | null = null
  try {
    data = await load()
  } catch (cause) {
    console.error('[worklog] month summary failed', cause)
  }
  if (!data) return <ZoneError title="The month summary could not be read." retryHref={retryHref} />
  if (!data.joinedOn) return null

  // First run: teach the page instead of showing four zeroes.
  if (data.everLogged === 0 || !data.summary) {
    return (
      <EmptyState
        icon={PawPrint}
        title="Log your first day — it takes 20 seconds"
        description="Score how much of what you planned you got through, write one line about the day (or let AI draft it from your own activity), and save. The calendar fills in as you go."
        action={<Button render={<a href="#day-panel" />}>Log today</Button>}
        className="rounded-xl border border-dashed"
      />
    )
  }

  return (
    <MonthSummary
      monthLabel={format(new Date(`${monthStart}T12:00:00`), 'MMMM')}
      expected={data.summary.expected}
      loggedCount={data.summary.loggedCount}
      coveragePct={data.summary.coveragePct}
      coverageDetail={data.summary.coverageDetail}
      streak={data.summary.streak}
    />
  )
}

// ---------------------------------------------------------------------------
// Calendar zone — the month grid and the selected day's panel
// ---------------------------------------------------------------------------

async function CalendarZone({
  userId,
  month,
  selectedDay,
  today,
  view,
  retryHref,
}: {
  userId: string
  month: string
  selectedDay: string
  today: string
  /** 'calendar' paints the whole month; 'logged' lists only days with a record. */
  view: 'calendar' | 'logged'
  retryHref: string
}) {
  const monthStart = `${month}-01`
  const nextMonthStart = `${shiftMonth(month, 1)}-01`
  const monthEnd = shiftDay(nextMonthStart, -1)
  // The selected day can sit outside the viewed month (paging away keeps the
  // panel open); the fetch window covers both.
  const from = minIso(monthStart, selectedDay)
  const to = maxIso(monthEnd, selectedDay)

  /* Fetching and derivation only — the JSX below renders after the catch has
     already decided between data and the error card. */
  const load = async () => {
    const [
      actor,
      joinedOn,
      rows,
      hourDays,
      hourTotals,
      dayApps,
      approved,
      pending,
      schedule,
      orgRows,
      aiPrefs,
      assignedApps,
      allApps,
    ] = await Promise.all([
        loadActor(),
        getUserJoinDay(userId),
        getMyWorklogsInRange(userId, from, to),
        // The OTHER half of "did I log this day". Batched with the rest, one
        // distinct-day read over the same window the scores are read over.
        getMyEntryDaysInRange(userId, from, to),
        // Per-day totals, for the logged-days list. One grouped read in the
        // same batch — the calendar ignores it, and paying for it either way is
        // cheaper than a second round trip when somebody switches view.
        getMyEntryTotalsInRange(userId, from, to),
        // The projects each day's hours went to, for the logged-days list.
        getEntryAppsInRange([userId], from, to),
        getMyApprovedAbsences(userId, from, to),
        getMyPendingAbsences(userId),
        getMyWorkSchedule(userId),
        listOrgHolidays(),
        getAiPrefs(userId),
        getMyAssignedApps(userId),
        // Every active project, not just this person's — logging work never
        // required assignment, and the panel's pickers must stop implying it.
        listAllLiveAppsForPicker(),
      ])

    const closed = closedStudioDays(orgRows, from, to)
    // Whole-day kinds only — the calendar must not paint a half day as absent.
    const absent = absenceDays(exemptingAbsences(approved), from, shiftDay(to, 1))
    const facts: CalendarDayFacts = {
      loggedPercent: Object.fromEntries(
        rows
          .filter((row) => row.day >= monthStart && row.day <= monthEnd)
          .map((row) => [row.day, row.percent]),
      ),
      absentDays: absent,
      closedDays: Object.fromEntries(closed),
      hourDays,
    }

    // The selected day's own facts, for the panel's heading and form.
    const selectedRow = rows.find((row) => row.day === selectedDay) ?? null
    const selectedState = classifyDay({
      iso: selectedDay,
      percent: selectedRow?.percent,
      hasHours: hourDays.has(selectedDay),
      absent: absent.has(selectedDay),
      holiday: closed.has(selectedDay),
      today,
      joinDay: joinedOn,
    })
    const selectedHalf = isHalfDay(selectedDay, closed.has(selectedDay))
    const selectedHolidayName = closed.get(selectedDay) ?? null

    /* Days in the viewed month the studio expected work on — fraction > 0,
       schedule-aware via coverage, whatever each day's status. Kept for the
       selected day's scheduled length below; the declare control it used to
       feed now lives in the log box at the top of the page, where "I worked"
       and "I owed no work" sit side by side. */
    const monthCoverage = computeCoverage({
      from: monthStart,
      to: nextMonthStart,
      loggedDays: new Set(rows.map((row) => row.day)),
      exemptDays: absent,
      isHoliday: (iso) => closed.has(iso),
      patternFor: (iso) => patternForDay(schedule, iso),
      joinedOn: joinedOn ?? monthStart,
      today: nextMonthStart,
    })

    // The selected day's logged hours. Fetched here rather than in a nested
    // Suspense: it is one indexed read on (user_id, day) and the panel it
    // feeds sits beside the form, so a second boundary would flash an empty
    // card next to a full one.
    // Batched with the task picker's list: both feed the same panel, and the
    // task read does not depend on which day is selected — a task entry names
    // work, not a date. Awaiting them in sequence would add a round trip to
    // every day you page to for a list that does not change between them.
    const [dayEntries, loggableTasks] = await Promise.all([
      listDayEntriesForDisplay(userId, selectedDay),
      listLoggableTasks(userId),
    ])

    // Scheduled minutes for the selected day, taken from the coverage pass
    // already computed above rather than re-derived: that fraction is
    // schedule-aware AND holiday-folded, so a closed day reads as 0 here for
    // the same reason it does everywhere else. A day outside the month window
    // yields null, which the card renders as "cannot say" rather than
    // assuming a working day — there is deliberately no ?? 480 in this repo.
    const selectedFraction =
      monthCoverage.days.find((d) => d.day === selectedDay)?.fraction ?? null
    const scheduledMinutes =
      selectedFraction === null ? null : scheduledMinutesForFraction(selectedFraction)
    // A day closes at 9:00 am two days later (worklog-lock.ts). After that it
    // is read-only here and the panel offers a change request instead; the
    // write actions refuse it on the server either way.
    const dayLocked = isDayLocked(selectedDay, new Date())
    const canLogHours = !isFutureWorkDay(selectedDay, new Date()) && !dayLocked
    const pendingRequest = dayLocked ? await pendingDayRequest(userId, selectedDay) : null

    return {
      dayEntries,
      loggableTasks,
      scheduledMinutes,
      canLogHours,
      dayLocked,
      pendingRequest: pendingRequest
        ? {
            id: pendingRequest.id,
            sentOn: pendingRequest.createdAt.toISOString().slice(0, 10),
            reason: pendingRequest.reason,
          }
        : null,
      // A SEPARATE pref from 'worklog-draft': that one drafts the day's NOTE,
      // this one proposes hours rows. Somebody may reasonably want prose help
      // and not want a model estimating durations they will be paid against,
      // so the two switches stay independent.
      entriesAiEnabled: aiPrefs['worklog-entries-draft'].enabled,
      joinedOn,
      facts,
      selectedRow,
      selectedState,
      selectedHalf,
      selectedHolidayName,
      /* The month's logged days, for the `?view=logged` list. Built here rather
         than in the component so the component stays a renderer — and filtered
         to the VIEWED MONTH, unlike `rows`, whose window is stretched to cover
         a selected day outside it. */
      loggedDays: rows
        .filter((row) => row.day >= monthStart && row.day <= monthEnd)
        .map((row) => ({
          day: row.day,
          percent: row.percent,
          scoreSource: row.scoreSource,
          note: row.note,
          minutes: hourTotals.get(row.day)?.minutes ?? 0,
          entryCount: hourTotals.get(row.day)?.count ?? 0,
          apps: dayApps.get(`${userId}|${row.day}`) ?? [],
        })),
      aiDraftEnabled: aiPrefs['worklog-draft'].enabled,
      assignedApps,
      // The rest of the studio, for the day someone helped out elsewhere.
      // Derived once here so every picker below agrees on what "other" means.
      otherApps: allApps.filter(
        (app) => !assignedApps.some((assigned) => assigned.id === app.id),
      ),
    }
  }

  let data: Awaited<ReturnType<typeof load>> | null = null
  try {
    data = await load()
  } catch (cause) {
    console.error('[worklog] calendar failed', cause)
  }
  if (!data) return <ZoneError title="The calendar could not be read." retryHref={retryHref} />

  const {
    dayEntries,
    loggableTasks,
    scheduledMinutes,
    canLogHours,
    dayLocked,
    pendingRequest,
    entriesAiEnabled,
    joinedOn,
    facts,
    selectedRow,
    selectedState,
    selectedHalf,
    selectedHolidayName,
    loggedDays,
    aiDraftEnabled,
    assignedApps,
    otherApps,
  } = data

  const selectedLkHoliday = getLkHoliday(new Date(`${selectedDay}T12:00:00Z`), LK_TIMEZONE)
  const isSelectedMercantile = selectedLkHoliday
    ? excusesWork(selectedLkHoliday.categories)
    : Boolean(selectedHolidayName)

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
      <div className="flex min-w-0 flex-col gap-3">
        {/* TWO QUESTIONS, TWO VIEWS. The calendar answers "what does my month
            look like" and has to paint the gaps to do it. This answers "what
            have I actually logged", where a gap is not a fact but noise. Plain
            links rather than a client toggle: the view is in the URL beside the
            month and the day, so a particular view of a particular month is a
            link somebody can send. */}
        <div className="flex items-center gap-1 self-start rounded-lg border border-border/60 bg-card/40 p-0.5">
          {(
            [
              { id: 'calendar', label: 'Calendar' },
              { id: 'logged', label: 'Logged days' },
            ] as const
          ).map((option) => (
            <Link
              key={option.id}
              href={`/worklog?month=${month}&day=${selectedDay}&view=${option.id}`}
              aria-current={view === option.id ? 'page' : undefined}
              className={cn(
                'rounded-md px-2.5 py-1 text-2xs font-medium outline-none',
                'transition-colors motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring',
                view === option.id
                  ? 'bg-primary/15 text-primary'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {option.label}
            </Link>
          ))}
        </div>

        {view === 'logged' ? (
          <LoggedDaysList
            days={loggedDays}
            month={month}
            monthLabel={format(new Date(`${monthStart}T12:00:00`), 'MMMM')}
          />
        ) : (
          <WorklogCalendar
            month={month}
            today={today}
            joinDay={joinedOn}
            selectedDay={selectedDay}
            facts={facts}
          />
        )}
      </div>

      <section
        id="day-panel"
        aria-label={`Selected day, ${format(new Date(`${selectedDay}T12:00:00`), 'EEEE, MMMM d, yyyy')}`}
        className="flex min-w-0 flex-col gap-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-heading text-base font-bold text-foreground">
              {format(new Date(`${selectedDay}T12:00:00`), 'EEEE, MMMM d')}
            </h2>
            {selectedHalf ? (
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-2xs font-semibold text-foreground">
                Half day (50%)
              </span>
            ) : null}
            {selectedState === 'holiday' ? (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-chart-1/40 bg-chart-1/15 px-2.5 py-0.5 font-sans text-2xs font-semibold text-chart-1">
                <span>🌕 {selectedHolidayName ?? 'Holiday'}</span>
                <span className="rounded bg-chart-1/25 px-1.5 py-0.2 font-mono text-[9px] font-bold uppercase tracking-wider">
                  {isSelectedMercantile ? 'Mercantile (Studio Off)' : 'Public / Bank'}
                </span>
              </span>
            ) : selectedState === 'absence' || selectedState === 'off' ? (
              <span className="rounded bg-muted px-1.5 py-0.5 font-sans text-2xs font-medium text-muted-foreground">
                {DAY_STATE_LABEL[selectedState]}
              </span>
            ) : null}
          </div>

          {/* No second "Not a working day" here. It sits in the log box at the
              top of the page, on the same day this panel is showing, beside the
              field you would otherwise type into — two identical buttons on one
              screen only raise the question of whether they do the same thing. */}
        </div>

        {selectedState === 'holiday' || selectedState === 'off' || selectedState === 'absence' ? (
          <HelpNote>
            Nobody expected work from you this day — log it only if you actually worked. It
            counts as extra, never against you.
          </HelpNote>
        ) : null}

        {/* THE HALF-LOGGED DAY, SAID OUT LOUD. Hours and the score are written
            by two actions to two tables, and every "is this day done?" answer
            on this page reads only the score — so this day counts as owed on
            the calendar, in coverage and in the ledger, despite the hours
            sitting right there in the panel below. That was true before and is
            still true; the only thing that was missing was anybody saying it.
            Server-rendered, so it does not depend on an AI pref being on. */}
        {selectedState === 'partial' ? (
          <HelpNote>
            Your hours for this day are recorded — the day still needs a score. They are two
            separate answers: the hours say where the time went, the score says how much of
            what you planned you got through. Score it below and the day is complete.
          </HelpNote>
        ) : null}

        {/* One panel, not three cards: the score, the note and the hours are
            three answers to one question, and they now share a single
            "Fill my day" rather than carrying two overlapping AI buttons. */}
        <DayPanel
          day={selectedDay}
          initial={selectedRow ? { percent: selectedRow.percent, note: selectedRow.note } : null}
          scoreSource={selectedRow?.scoreSource ?? 'self'}
          entries={dayEntries}
          tasks={loggableTasks}
          scheduledMinutes={scheduledMinutes}
          assignedApps={assignedApps}
          otherApps={otherApps}
          canEdit={canLogHours}
          locked={dayLocked}
          pendingRequest={pendingRequest}
          noteAiEnabled={aiDraftEnabled}
          entriesAiEnabled={entriesAiEnabled}
        />

      </section>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Log zone — the one box, the owed days, and filings waiting on approval
// ---------------------------------------------------------------------------

/**
 * WHERE YOU TYPE. One field for today and for every day you have not logged,
 * with "Not a working day" beside it at the same weight.
 *
 * THREE groups, because "I have not dealt with this day", "I have dealt with it
 * and somebody else has not" and "somebody decided" are different states and
 * only the first is a to-do list:
 *
 *   owed, nothing filed        chips over the box, and the box logs them
 *   filed, awaiting approval   named below, with its kind and its dates
 *   decided                    the reviewer's own sentence, verbatim
 *   approved                   gone — the day is not owed
 *
 * Which days are owed comes from `computeCoverage`: approved whole-day leave,
 * company holidays and a person's own work schedule, each as a status per day,
 * so ONE filter (`status === 'missing'`) drops exempt, off and not-yet-due days
 * at once, today's own day included, by rule rather than by special case.
 *
 * The box itself renders whether or not there are gaps — it is the page's
 * writing surface, not a warning — while the two groups below it appear only
 * when they have something to say. A permanently-present panel showing zero is
 * noise that teaches people to ignore the area where the real prompt appears.
 */
async function LogZone({
  userId,
  selectedDay,
  today,
  retryHref,
}: {
  userId: string
  /**
   * The day the calendar is pointing at. A one-line entry with no date in it is
   * about THIS day, and so is the leave dialog's default range — clicking a day
   * on the calendar below and then typing must not file against today.
   */
  selectedDay: string
  today: string
  retryHref: string
}) {
  // Half-open [from, to), and `to` is tomorrow so today sits INSIDE the window
  // and falls out of the gap list as `not-yet-due` — the same rule that drops
  // a Sunday, rather than a special case that has to be remembered.
  const from = shiftDay(today, -LOOKBACK_WINDOW_DAYS)
  const to = shiftDay(today, 1)

  const load = async () => {
    const [
      actor,
      joinedOn,
      rows,
      hourTotals,
      pending,
      decided,
      approved,
      schedule,
      orgRows,
      aiPrefs,
      assignedApps,
      allApps,
      loggableTasks,
    ] = await Promise.all([
        loadActor(),
        getUserJoinDay(userId),
        getMyWorklogsInRange(userId, from, today),
        getMyEntryTotalsInRange(userId, from, today),
        getMyPendingAbsences(userId),
        // Decided absences are bounded by DECISION time, not by the calendar
        // window: a refusal is news about the person, and scoping it to the
        // viewed month is how a rejection for next month goes unseen.
        getMyDecidedAbsences(userId, new Date(`${from}T00:00:00Z`)),
        getMyApprovedAbsences(userId, from, today),
        getMyWorkSchedule(userId),
        listOrgHolidays(),
        getAiPrefs(userId),
        getMyAssignedApps(userId),
        // Same reason as CalendarZone: a caught-up day may name a project the
        // person was never assigned to, and the box must be able to offer it.
        listAllLiveAppsForPicker(),
        // The one-line reader matches a task by name, so the box needs the same
        // list the hours card has. Day-independent — a task entry names work,
        // not a date.
        listLoggableTasks(userId),
      ])
    if (!joinedOn) return null

    const closed = closedStudioDays(orgRows, from, today)
    const loggedDaySet = new Set(rows.map((row) => row.day))
    const coverage = computeCoverage({
      from,
      to,
      loggedDays: loggedDaySet,
      // APPROVED AND WHOLE-DAY ONLY, deliberately. A pending absence exempts
      // nothing, so nobody can lower their own denominator by typing; and a
      // half day or a short leave exempts nothing either, because the rest of
      // that day was worked and is still theirs to describe.
      exemptDays: absenceDays(exemptingAbsences(approved), from, to),
      isHoliday: (iso) => closed.has(iso),
      patternFor: (iso) => patternForDay(schedule, iso),
      joinedOn,
      today,
    })

    // A day covered by a pending absence has been dealt with, so it leaves
    // the gap list — but coverage still counts it missing, which is exactly
    // why the second group below says so out loud instead of letting it
    // disappear.
    const filedDays = absenceDays(pending, from, to)
    const gaps: LogBoxGap[] = coverage.days
      .filter((day) => day.status === 'missing' && !filedDays.has(day.day))
      // The most recent MAX_BACKFILL_DAYS, oldest first — an unclearable
      // backlog is indistinguishable from disengagement.
      .slice(-MAX_BACKFILL_DAYS)
      .map(({ day, fraction }) => ({
        day,
        fraction,
        hasHours: (hourTotals.get(day)?.minutes ?? 0) > 0,
      }))

    const canDeclare = actor !== null && can(actor, 'absence.create', { ownerId: actor.id })
    const filed: FiledAbsence[] = [
      ...pending.map((row) => ({
        startDate: row.startDate,
        endDate: row.endDate,
        kind: row.kind,
        status: 'pending' as const,
      })),
      ...approved.map((row) => ({
        startDate: row.startDate,
        endDate: row.endDate,
        kind: row.kind,
        status: 'approved' as const,
      })),
    ]
    // Every day in the window that is a working day for this person, whatever
    // its status — today's included, so declaring leave for today is not
    // mistaken for a no-op. A range containing none of them exempts nothing.
    const owedDays = coverage.days.filter((day) => day.fraction > 0).map((day) => day.day)

    // The selected day's own record, for the box's fast path: a score-only line
    // must not blank a note written earlier, and the button says "Update score"
    // rather than "Score day" once the day already carries one.
    const selectedRow = rows.find((row) => row.day === selectedDay) ?? null

    /* The date vocabulary BOTH readers share. The prompt is built from this
       list server-side and the offline reader is handed the same one, so "sep
       3" resolves to the same day whichever runs — and neither can name a day
       the page has no facts for. Labels are formatted here because this file
       owns the timezone. */
    const candidateDays = coverage.days.map((entry) => ({
      day: entry.day,
      label: format(new Date(`${entry.day}T12:00:00`), 'EEE d MMM'),
      fraction: entry.fraction,
      logged: loggedDaySet.has(entry.day),
      closedFor: closed.get(entry.day) ?? null,
      loggedMinutes: hourTotals.get(entry.day)?.minutes ?? 0,
    }))

    return {
      gaps,
      pending,
      decided,
      canDeclare,
      filed,
      owedDays,
      candidateDays,
      selectedNote: selectedRow?.note ?? null,
      selectedScored: selectedRow !== null,
      loggableTasks,
      // A SEPARATE pref from the per-day drafters: this one reads text the
      // person wrote rather than evidence LogPup gathered, and somebody may
      // reasonably want one and not the other.
      catchUpAiEnabled: aiPrefs['worklog-catch-up'].enabled,
      assignedApps,
      otherApps: allApps.filter(
        (app) => !assignedApps.some((assigned) => assigned.id === app.id),
      ),
    }
  }

  let data: Awaited<ReturnType<typeof load>> | undefined
  try {
    data = await load()
  } catch (cause) {
    console.error('[worklog] log zone failed', cause)
  }
  if (data === undefined)
    return <ZoneError title="The log box could not be loaded." retryHref={retryHref} />
  // No join day on record: there is no window to log against yet, and the empty
  // state in the summary above already says so.
  if (data === null) return null

  const {
    gaps,
    pending,
    decided,
    canDeclare,
    filed,
    owedDays,
    selectedNote,
    selectedScored,
    loggableTasks,
    candidateDays,
    catchUpAiEnabled,
    assignedApps,
    otherApps,
  } = data

  // ASSIGNED FIRST, then the rest of the studio. The reader and the parser hear
  // every project either way; the order only decides which one-tap chips are
  // promoted, and somebody's own assignments are the ones they are expected on.
  // Aliases ride along so the INSTANT reader knows the same vocabulary the
  // catch-up prompt is given — "2h SGX" typed as one line and the same words
  // inside a week-long paste must reach the same project.
  const assignedPickerApps = assignedApps.map((app) => ({
    id: app.id,
    name: app.name,
    aliases: app.aliases,
  }))
  const pickerApps = [
    ...assignedPickerApps,
    ...otherApps.map((app) => ({ id: app.id, name: app.name, aliases: app.aliases })),
  ]

  return (
    <section className="flex flex-col gap-4">
      <LogBox
        day={selectedDay}
        apps={pickerApps}
        suggestFrom={assignedPickerApps}
        tasks={loggableTasks}
        savedNote={selectedNote}
        scored={selectedScored}
        gaps={gaps}
        filed={filed}
        owedDays={owedDays}
        knownFrom={from}
        knownTo={to}
        canDeclare={canDeclare}
        catchUpAiEnabled={catchUpAiEnabled}
        candidateDays={candidateDays}
        today={today}
      />

      {pending.length > 0 ? (
        <div className="flex flex-col gap-3 rounded-2xl border border-border/70 bg-card/40 p-5 shadow-xs backdrop-blur-sm">
          <div className="flex flex-col gap-0.5">
            <h2 className="font-heading text-sm font-semibold">Filed, waiting on approval</h2>
            <p className="text-2xs text-muted-foreground">
              A day still counts as unlogged until it&rsquo;s approved. It left the list above
              because you have dealt with it, not because it has stopped counting.
            </p>
          </div>
          <PendingAbsenceList absences={pending} />
        </div>
      ) : null}

      {/* THE DECISION REACHES THE PERSON WHO FILED IT.
          review() has always written reviewNote (absence-actions.ts), and
          until now nothing in the app read it. A refusal arrived as the
          request quietly no longer being listed — so somebody could take
          leave they had been refused, or chase a decision already made and
          explained. The reviewer's own sentence is the whole point. */}
      {decided.length > 0 ? (
        <div className="flex flex-col gap-3 rounded-2xl border border-border/70 bg-card/40 p-5 shadow-xs backdrop-blur-sm">
          <div className="flex flex-col gap-0.5">
            <h2 className="font-heading text-sm font-semibold">Decided</h2>
            <p className="text-2xs text-muted-foreground">
              What came back on the time off you filed. An approved range stops counting
              against you; a refused one does not, so those days are still yours to log.
            </p>
          </div>
          <ul className="flex flex-col gap-2">
            {decided.map((row) => (
              <li
                key={row.id}
                className="flex flex-col gap-1 rounded-xl border border-border/50 bg-background/40 px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 font-sans text-2xs font-semibold',
                      row.status === 'approved'
                        ? 'bg-primary/15 text-primary'
                        : 'bg-destructive/15 text-destructive',
                    )}
                  >
                    {row.status === 'approved' ? 'Approved' : 'Not approved'}
                  </span>
                  <span className="font-heading text-xs font-semibold">
                    {ABSENCE_KIND_LABELS[row.kind]}
                  </span>
                  <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                    {row.startDate === row.endDate
                      ? format(new Date(`${row.startDate}T12:00:00`), 'EEE, MMM d')
                      : `${format(new Date(`${row.startDate}T12:00:00`), 'MMM d')} – ${format(
                          new Date(`${row.endDate}T12:00:00`),
                          'MMM d',
                        )}`}
                  </span>
                </div>
                {/* The reviewer's words, verbatim, never paraphrased into a
                    status. "Not approved" without the reason is the same dead
                    end this section exists to remove. */}
                {row.reviewNote ? (
                  <p className="text-2xs text-muted-foreground">{row.reviewNote}</p>
                ) : row.status === 'rejected' ? (
                  <p className="text-2xs text-muted-foreground italic">
                    No reason was given — ask whoever reviewed it.
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Team zone — admins only
// ---------------------------------------------------------------------------

async function TeamZone({
  today,
  viewerId,
  retryHref,
}: {
  today: string
  /**
   * Who is reading. Their OWN row's days link into the editor.
   *
   * Not everybody's: a worklog is a first-person statement and there is no
   * worklog.write.any capability for any seat — capabilities.test.ts asserts
   * the key does not exist. An admin editing somebody's day would be putting
   * words in their mouth in the one record that is meant to be theirs, so the
   * card links to the person instead and the row stays read-only.
   */
  viewerId: string
  retryHref: string
}) {
  const days = worklogDaysBack(TEAM_DAYS, new Date(`${today}T12:00:00Z`))
  const from = days[days.length - 1]
  const strip = [...days].reverse() // chronological, oldest → today

  type Person = {
    userId: string
    name: string
    entries: Map<string, { percent: number; note: string | null }>
  }

  const load = async () => {
    const roster = await getTeamRoster()
    const [rows, teamAbsences, orgRows, apps, dayApps] = await Promise.all([
      getTeamWorklogs(from, today),
      getTeamApprovedAbsences(from, today),
      listOrgHolidays(),
      listAppTagTargets(),
      // WHICH PROJECTS EACH DAY'S HOURS WENT TO. From the entries' own app_id,
      // which is what every per-project total already reads — the `[Project]`
      // tags in a note are what somebody typed, and a day logged through the
      // catch-up box sets app_id and writes no tag at all.
      getEntryAppsInRange(roster.map((member) => member.userId), from, today),
    ])

    const closed = closedStudioDays(orgRows, from, today)

    // THE ROSTER SEEDS THE MAP, not the worklog rows. Built the other way
    // round, a person who logged nothing in the window produced no rows and
    // therefore no card — so the view an admin opens to find who is behind
    // could show everyone EXCEPT the people who are behind. Seeding from the
    // roster means somebody with no logs renders as a full strip of amber
    // squares, which is the news this zone exists to deliver.
    const byUser = new Map<string, Person>(
      roster.map((member) => [
        member.userId,
        { userId: member.userId, name: member.name, entries: new Map() },
      ]),
    )
    for (const row of rows) {
      // A row for somebody NOT on the roster is somebody deactivated or
      // removed since they logged. Their days are not this view's business —
      // it reports on who is expected to log now — so the row is skipped
      // rather than resurrecting a card the people surfaces have dropped.
      const person = byUser.get(row.userId)
      if (!person) continue
      person.entries.set(row.day, { percent: row.percent, note: row.note })
    }
    const people = [...byUser.values()].sort((a, b) => a.name.localeCompare(b.name))

    const absentByUser = new Map<string, Set<string>>()
    // Whole-day kinds only, the same rule the personal calendar follows: an
    // approved half day left the person owing that day, and painting the strip
    // square as leave would have this view disagreeing with their own page.
    for (const range of exemptingAbsences(teamAbsences)) {
      const set = absentByUser.get(range.userId) ?? new Set<string>()
      for (const day of absenceDays([range], from, shiftDay(today, 1))) set.add(day)
      absentByUser.set(range.userId, set)
    }

    return { people, absentByUser, closed, apps, dayApps }
  }

  let data: Awaited<ReturnType<typeof load>> | null = null
  try {
    data = await load()
  } catch (cause) {
    console.error('[worklog] team view failed', cause)
  }
  if (!data) return <ZoneError title="The team view could not be read." retryHref={retryHref} />

  const { people, absentByUser, closed, apps, dayApps } = data

  return (
      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="font-heading text-sm font-semibold">The team, last {TEAM_DAYS} days</h2>
          <p className="text-2xs text-muted-foreground">
            Each person&rsquo;s own account of their day. The percentages are self-scored against
            what each of them planned, so they read as a trend per person rather than a league
            table.
          </p>
        </div>

        {people.length === 0 ? (
          <EmptyState
            title="Nobody is on the roster yet"
            description="This view covers everybody active and approved. Cards appear as soon as somebody is."
            className="rounded-xl border border-dashed"
          />
        ) : (
          /* COLUMNS, NOT A GRID. Every card is a different height — one
             person's four logged days against another's empty strip — and in
             a two-column grid the whole row stretches to the tallest card,
             so a short card leaves a screen-high hole beside a long one. CSS
             columns pack by height instead. break-inside-avoid keeps a card
             from being split across the column boundary. */
          <div className="gap-3 md:columns-2 [&>*]:mb-3 [&>*]:break-inside-avoid">
            {people.map((person) => {
              // A working day this person neither logged nor was away for —
              // the amber squares in the strip. Counted from the same
              // classifier the strip renders, so the number and the squares
              // can never disagree.
              const owed = strip.filter(
                (iso) =>
                  classifyDay({
                    iso,
                    percent: person.entries.get(iso)?.percent,
                    absent: absentByUser.get(person.userId)?.has(iso) ?? false,
                    holiday: closed.has(iso),
                    today,
                  }) === 'owed',
              ).length
              const isSelf = person.userId === viewerId
              return (
              <div
                key={person.userId}
                className={cn(
                  'flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-3',
                  isSelf && 'border-primary/40',
                )}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <Link
                    href={`/people/${person.userId}`}
                    className="min-w-0 truncate rounded-sm text-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {person.name}
                  </Link>
                  {/* Both halves, because the strip below shows both. "3 days
                      logged" beside three amber squares left the amber ones
                      unnamed, and an unnamed state reads as decoration. */}
                  <span className="shrink-0 text-2xs text-muted-foreground">
                    {isSelf ? <span className="text-primary">You · </span> : null}
                    <span className="font-mono tabular-nums">{person.entries.size}</span> logged
                    {owed > 0 ? (
                      <>
                        {' · '}
                        <span className="font-mono tabular-nums text-chart-1">{owed}</span>
                        <span className="text-chart-1"> not logged</span>
                      </>
                    ) : null}
                  </span>
                </div>

                {/* The 7-day strip speaks the calendar's own language — same
                    classifier, same classes — so "what kind of day was that"
                    has one answer on this page. */}
                <ul className="flex gap-1">
                  {strip.map((iso) => {
                    const entry = person.entries.get(iso)
                    const input = {
                      iso,
                      percent: entry?.percent,
                      absent: absentByUser.get(person.userId)?.has(iso) ?? false,
                      holiday: closed.has(iso),
                      today,
                    }
                    const state = classifyDay(input)
                    const half = isHalfDay(iso, closed.has(iso))
                    // Own row only, and never a day that cannot be logged
                    // against — the same rule the calendar's own cells follow.
                    const editable =
                      isSelf && state !== 'future' && state !== 'outside'
                    const paint = (
                      <>
                        <span
                          aria-hidden
                          className={cn(
                            'absolute inset-0 flex items-center justify-center rounded-[inherit]',
                            DAY_STATE_CLASS[state],
                            state === 'logged' &&
                              entry !== undefined &&
                              loggedTone(entry.percent),
                            half && 'top-1/2 rounded-t-none',
                          )}
                        >
                          <span className="font-mono text-2xs tabular-nums">
                            {Number(iso.slice(8, 10))}
                          </span>
                        </span>
                        <span className="sr-only">
                          {dayStateText(input)}
                          {editable ? ' — open to edit' : ''}
                        </span>
                      </>
                    )
                    return (
                      <li key={iso} className="relative size-8 overflow-hidden rounded-sm">
                        {editable ? (
                          <Link
                            href={`/worklog?day=${iso}&month=${iso.slice(0, 7)}`}
                            className="absolute inset-0 rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            {paint}
                          </Link>
                        ) : (
                          paint
                        )}
                      </li>
                    )
                  })}
                </ul>

                <ul className="flex flex-col gap-1.5">
                  {[...person.entries.entries()]
                    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
                    .map(([iso, entry]) => (
                      <li key={iso} className="flex flex-col gap-0.5 text-sm sm:flex-row sm:gap-3">
                        <span className="flex shrink-0 items-baseline gap-2 sm:w-28">
                          <span className="font-mono text-xs tabular-nums text-muted-foreground">
                            {format(new Date(`${iso}T12:00:00`), 'EEE d')}
                          </span>
                          <span className="font-mono text-sm font-semibold tabular-nums">
                            {entry.percent}%
                          </span>
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col gap-1">
                          <NoteWithAppTags note={entry.note} apps={apps} />
                          <WorkedApps apps={dayApps.get(`${person.userId}|${iso}`) ?? []} />
                        </span>
                      </li>
                    ))}
                </ul>
              </div>
              )
            })}
          </div>
        )}
      </section>
  )
}

// ---------------------------------------------------------------------------
// Zone states
/**
 * A day's note, with the `[Project Name]` tags people write at the end lifted
 * out and rendered as links.
 *
 * The tags were showing as literal brackets mid-paragraph, which is both ugly
 * and a dead end — the project they name is one click away and the note could
 * not take you there. An unmatched tag still renders, just without a link: the
 * person wrote it, and a project renamed last month must not silently eat a
 * word out of their own account of their day.
 */
/**
 * The projects a day's hours actually went to.
 *
 * SEPARATE FROM the `[Project]` tags below, and not a duplicate of them. A tag
 * is what somebody typed into their note; this is what the hours are attributed
 * to in `worklog_entries.app_id` — the column every per-project total, cost
 * figure and allocation report reads. They agree when a note names its project
 * and diverge whenever it does not, which is most days logged through the box.
 *
 * Renders nothing for a day whose time went to no project: admin and learning
 * hours legitimately belong to none, and an empty label would imply otherwise.
 */
function WorkedApps({ apps }: { apps: { id: string; name: string; slug: string }[] }) {
  if (apps.length === 0) return null
  return (
    <span className="flex flex-wrap items-center gap-1">
      {apps.map((app) => (
        <Link
          key={app.id}
          href={`/apps/${app.slug}`}
          className="rounded border border-event-3/40 bg-event-3/15 px-1.5 py-px font-mono text-2xs text-foreground outline-none transition-colors hover:bg-event-3/25 focus-visible:ring-2 focus-visible:ring-ring"
        >
          {app.name}
        </Link>
      ))}
    </span>
  )
}

function NoteWithAppTags({ note, apps }: { note: string | null; apps: AppRef[] }) {
  const { text, tags } = splitNoteAppTags(note, apps)

  if (!text && tags.length === 0) {
    return <span className="min-w-0 flex-1 text-muted-foreground">No note</span>
  }

  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1">
      {text ? <span className={cn(bilingualText, 'min-w-0')}>{text}</span> : null}
      {tags.length > 0 ? (
        <span className="flex flex-wrap gap-1">
          {tags.map((tag, i) =>
            tag.slug ? (
              <Link
                key={`${tag.label}-${i}`}
                href={`/apps/${tag.slug}`}
                className="rounded border border-primary/30 bg-primary/10 px-1.5 py-px font-mono text-2xs text-primary outline-none transition-colors hover:bg-primary/20 focus-visible:ring-2 focus-visible:ring-ring"
              >
                {tag.label}
              </Link>
            ) : (
              <span
                key={`${tag.label}-${i}`}
                className="rounded border border-border bg-muted/50 px-1.5 py-px font-mono text-2xs text-muted-foreground"
                title="No project answers to this name"
              >
                {tag.label}
              </span>
            ),
          )}
        </span>
      ) : null}
    </span>
  )
}

// ---------------------------------------------------------------------------

/**
 * One zone's failure, contained: an inline card with a retry, following the
 * admin/bugs pattern (role=alert, worded, no stack trace). A plain anchor
 * rather than a Link so retrying re-runs the server render even when the
 * router would have served the same URL from cache.
 */
function ZoneError({ title, retryHref }: { title: string; retryHref: string }) {
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-4"
    >
      <p className="flex items-center gap-2 text-sm font-medium">
        <TriangleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
        {title}
      </p>
      <p className="text-sm text-muted-foreground">
        Usually the database being briefly unreachable. The rest of the page still works.
      </p>
      <Button variant="outline" size="sm" render={<a href={retryHref} />}>
        Try again
      </Button>
    </div>
  )
}

function SummarySkeleton() {
  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      <span className="sr-only" role="status">
        Loading the month summary…
      </span>
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={i} className="h-[74px] rounded-lg" />
      ))}
    </div>
  )
}

function CalendarSkeleton() {
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
      <span className="sr-only" role="status">
        Loading the calendar…
      </span>
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <Skeleton className="h-6 w-36" />
          <Skeleton className="h-7 w-28" />
        </div>
        <div className="grid grid-cols-7 gap-1">
          {Array.from({ length: 35 }, (_, i) => (
            <Skeleton key={i} className="min-h-10 rounded-md sm:min-h-12" />
          ))}
        </div>
        <Skeleton className="h-4 w-3/4" />
      </div>
      <Skeleton className="h-72 rounded-xl" />
    </div>
  )
}

function LogSkeleton() {
  return (
    <div className="flex flex-col gap-3 rounded-2xl border bg-muted/40 p-4 sm:p-5">
      <span className="sr-only" role="status">
        Loading the log box…
      </span>
      <div className="flex items-center justify-between gap-2">
        <Skeleton className="h-5 w-28" />
        <Skeleton className="h-9 w-40" />
      </div>
      <Skeleton className="h-12 rounded-xl" />
      <Skeleton className="h-16 rounded-lg" />
    </div>
  )
}

function TeamSkeleton() {
  return (
    <div className="flex flex-col gap-3">
      <span className="sr-only" role="status">
        Loading the team view…
      </span>
      <Skeleton className="h-4 w-44" />
      <div className="grid gap-3 md:grid-cols-2">
        <Skeleton className="h-36 rounded-xl" />
        <Skeleton className="h-36 rounded-xl" />
      </div>
    </div>
  )
}
