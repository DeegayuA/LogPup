import { MAX_BACKFILL_DAYS } from '@/features/worklog/missing-days'
import { LOCK_HOUR_LABEL, isDayLocked, lockMomentFor, lockTimeLabel } from '@/features/worklog/worklog-lock'

/**
 * WHO GETS TOLD THEY ARE BEHIND, AND WHEN TO SAY NOTHING.
 *
 * The catch-up ledger only works on somebody who opens /worklog. The people it
 * is for are exactly the people not opening it — five days go by, the backlog
 * stops looking clearable, and an unclearable backlog is indistinguishable from
 * having given up. This is the half that runs with nobody logged in.
 *
 * PURE. No database, no clock, no model. The cron step gathers the days and
 * this decides, so "does this person get a message tonight" is answered by a
 * test rather than discovered in somebody's inbox.
 *
 * IT NOTIFIES; IT NEVER WRITES A WORKLOG. There is deliberately no draft, no
 * pre-filled score and no row created on anybody's behalf anywhere in this
 * module or its caller. A worklog is a first-person statement, and a background
 * job that filed one would be a machine's account of somebody's week wearing
 * their name — the same rule that keeps `worklog.write.any` out of every seat.
 *
 * HOW OFTEN. Once for EACH newly missed day, at the 9:00 am tick the morning
 * after — the team rule is "fill each day by the next day", and a day locks at
 * 10:00 am the next day (worklog-lock.ts), so the reminder is the one-hour
 * warning: "your work log closes within an hour, please complete it". Vercel
 * Hobby fires the cron somewhere inside its hour, so "within an hour" is the
 * honest wording only while the lock really is close — see CLOSING_SOON_MS.
 *
 *   1. ONE MESSAGE PER MISSED DAY, NOT ONE PER NIGHT. The rung is armed on the
 *      NEWEST unlogged day, so a re-run over the same gap dedupes to silence
 *      (the ladder mode in notify-rules.ts), each new missed day re-arms it,
 *      and an old locked gap nobody can fix directly never fires again.
 *   2. NOBODY IS TOLD ABOUT DAYS THEY DID NOT OWE. Weekends, holidays and
 *      approved whole-day leave never reach this function — coverage.ts has
 *      already dropped them — so the count in the message is the count on the
 *      page.
 *
 * (It used to wait for TWO missed days, on the reasoning that most people log
 * yesterday this morning. December's data said otherwise — over half of all
 * days were logged later than that — and the lock made the morning after the
 * moment that matters, so it now speaks from the first day.)
 */

/** One person's unlogged days, as coverage reported them. */
export type NudgeInput = {
  userId: string
  name: string
  /** Days with status 'missing', OLDEST FIRST. Empty for somebody up to date. */
  owed: readonly string[]
}

/**
 * Drops the days a person has already explained with a leave request that is
 * still WAITING for approval — whole-day kinds only (the caller filters).
 *
 * ONLY THE REMINDER skips them. Coverage, the reports and the page still count
 * the day as unlogged until the leave is approved, so nobody escapes a log by
 * filing a request; they are just not told "no work log" for a day they have
 * already said they were off. If the leave is rejected the day is unlogged
 * again on their page.
 */
export function withoutPendingLeave(
  owed: readonly string[],
  pending: readonly { startDate: string; endDate: string }[],
): string[] {
  return owed.filter((day) => !pending.some((leave) => leave.startDate <= day && day <= leave.endDate))
}

/** One missed day is enough — the morning after is when it still can be fixed. */
export const NUDGE_MIN_OWED = 1

export type WorklogNudge = {
  userId: string
  name: string
  /** How many days are unlogged, capped the way the ledger caps its own list. */
  owed: number
  /** The oldest unlogged day. */
  oldestDay: string
  /** The newest unlogged day — usually yesterday; what the message leads with. */
  newestDay: string
  /**
   * The ladder rung this nudge is armed on: the NEWEST unlogged day.
   *
   * The newest, not the oldest or the run date: armed on the run date the
   * same gap would message every morning; armed on the oldest, a person with
   * one old locked gap would never hear about yesterday. On the newest, each
   * newly missed day is said exactly once.
   */
  armedOn: string
}

/**
 * Who to notify tonight.
 *
 * Returns them in the order they were given; the caller's roster order is
 * already a stable sort by name, and re-sorting here would be a second opinion
 * about something that does not need one.
 */
export function planWorklogNudges(
  rows: readonly NudgeInput[],
  options: { minOwed?: number } = {},
): WorklogNudge[] {
  const minOwed = options.minOwed ?? NUDGE_MIN_OWED
  const out: WorklogNudge[] = []

  for (const row of rows) {
    if (row.owed.length < minOwed) continue

    // Oldest first is the contract, but a caller that sorted the other way
    // would otherwise arm every rung on the newest day and re-fire nightly.
    // Cheap to be certain about the one value the dedupe depends on.
    const sorted = [...row.owed].sort()
    const oldestDay = sorted[0]
    const newestDay = sorted[sorted.length - 1]

    out.push({
      userId: row.userId,
      name: row.name,
      // Capped at what the ledger itself will show. Telling somebody they are
      // 60 days behind when the page offers them 14 to fill in is a number they
      // cannot act on.
      owed: Math.min(row.owed.length, MAX_BACKFILL_DAYS),
      oldestDay,
      newestDay,
      armedOn: newestDay,
    })
  }

  return out
}

/** The notification's title. */
export function nudgeTitle(nudge: WorklogNudge, dayLabel: (iso: string) => string): string {
  return nudge.owed === 1
    ? `Work log for ${dayLabel(nudge.newestDay)} closes at ${LOCK_HOUR_LABEL}`
    : `${nudge.owed} days to log`
}

/**
 * Up to this long before the lock, the message says "within an hour". The cron
 * slot is 9:00 Colombo but Hobby may fire it anywhere in that hour (8:30–9:29
 * with the 03:30 UTC slot), so 90 minutes covers every real tick; a run later
 * or earlier than that (a manual trigger) falls back to naming the lock time.
 */
const CLOSING_SOON_MS = 90 * 60 * 1000

function closesSoon(day: string, now: Date): boolean {
  const left = lockMomentFor(day).getTime() - now.getTime()
  return left > 0 && left <= CLOSING_SOON_MS
}

/**
 * The message body, in the studio's own voice.
 *
 * It leads with the day that can still be filled and when it locks, because
 * that is the one thing the person can act on right now. Days already locked
 * are counted and pointed at the change request, never listed as a scolding.
 * A blank day is not a fault — people take leave and spend days on other
 * work — so this is a reminder, not a reprimand.
 */
export function nudgeBody(
  nudge: WorklogNudge,
  dayLabel: (iso: string) => string,
  now: Date,
  owedDays: readonly string[] = [nudge.newestDay],
): string {
  const locked = owedDays.filter((day) => isDayLocked(day, now)).length
  const newestOpen = !isDayLocked(nudge.newestDay, now)
  const lockedNote =
    locked > 0
      ? ` ${locked} older ${locked === 1 ? 'day is' : 'days are'} already locked — open ${locked === 1 ? 'it' : 'each'} and send a change request.`
      : ''

  if (!newestOpen) {
    return `${nudge.owed} ${nudge.owed === 1 ? 'day' : 'days'} without a log, and locked now — open each day and send a change request.`
  }
  const day = dayLabel(nudge.newestDay)
  const closing = closesSoon(nudge.newestDay, now)
    ? `Your work log closes within an hour, at ${LOCK_HOUR_LABEL}. Please complete your work log for ${day}.`
    : `Please complete your work log for ${day} before it locks at ${lockTimeLabel(nudge.newestDay)}.`
  if (nudge.owed === 1) return closing
  return `${closing} ${nudge.owed} days are without a log in all.${lockedNote}`
}
