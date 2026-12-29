import { addDaysIso } from '@/features/worklog/progress-params'

/**
 * When a day's work log closes.
 *
 * THE RULE. A day can be logged, changed and deleted until 9:00 am Asia/Colombo
 * on the NEXT day. After that it is locked for everyone — no new hours, no
 * edits, no deletes, no score or note change — and the only way to change it
 * is a change request that an admin approves (day-change-request.ts).
 *
 * WHY. Reports are downloaded and handed on. Without a lock, hours could move
 * after a PM had already sent the numbers, and nobody would know. 9:00 am
 * gives the evening and the start of the next morning to finish yesterday.
 *
 * Colombo has no daylight saving, so 9:00 there is always 03:30 UTC.
 *
 * PURE. The clock is a parameter, so the boundary is pinned by a test and the
 * same function answers on the server (the real check) and in the browser
 * (only to show the right controls).
 */

export const LOCK_HOUR_LABEL = '9:00 am'

/** The moment `day` locks: 09:00 Colombo on the next day. */
export function lockMomentFor(day: string): Date {
  return new Date(`${addDaysIso(day, 1)}T03:30:00.000Z`)
}

export function isDayLocked(day: string, now: Date): boolean {
  return now.getTime() >= lockMomentFor(day).getTime()
}

const SHORT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
})

/** "9:00 am on Thu 25 Dec" — when this day locks (or locked). */
export function lockTimeLabel(day: string): string {
  return `${LOCK_HOUR_LABEL} on ${SHORT.format(new Date(`${addDaysIso(day, 1)}T12:00:00Z`))}`
}

/** What every refused write says, server and client alike. */
export const DAY_LOCKED_MESSAGE =
  'This day is locked — work logs close at 9:00 am the next day. Use "Request a change" on that day instead.'
