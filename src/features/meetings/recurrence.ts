/**
 * Meeting recurrence: a rule, the local dates it fires on, and the instants
 * those dates mean.
 *
 * Pure. No I/O, no `Date.now()`, nothing that reads the machine's own
 * timezone — every answer is a function of the rule and the window it is
 * asked about, so the same series expands identically on a laptop in Colombo
 * and a build agent in Virginia.
 *
 * WHAT THIS DELIBERATELY IS NOT. There is no RRULE *parser* here. We generate
 * the handful of patterns a studio actually schedules and we emit RFC 5545
 * outward (`rruleFor`, for .ics and eventually Google), but we never accept an
 * arbitrary one. Parsing RRULE means BYSETPOS, WKST, EXDATE and the rest of a
 * specification that took a committee years, and every one of those branches
 * would be a branch nothing in LogPup can produce or test. Generating a closed
 * set is a tested module; parsing an open one is vendoring a calendar library
 * and pretending it is ours.
 *
 * DATES AND INSTANTS ARE DIFFERENT THINGS HERE, on purpose. `expand` deals
 * only in `yyyy-mm-dd` local dates and does plain calendar arithmetic on them
 * — no timezone enters, because "the second Tuesday" is a claim about a
 * calendar, not about an offset. `occurrenceInstant` is the ONLY place a zone
 * is applied, and it is the only place that can be wrong about DST.
 */

import { zoneOffsetMs } from './calendar-grid'

export type RecurrenceFreq = 'daily' | 'weekly' | 'monthly' | 'yearly'
export type MonthlyMode = 'day-of-month' | 'nth-weekday'

export interface RecurrenceRule {
  freq: RecurrenceFreq
  /** Every N days/weeks/months/years. Values below 1 are read as 1 — see `stride`. */
  interval: number
  /**
   * 0 = Sunday. Weekly: the days it fires on; empty falls back to the anchor's
   * own weekday. Daily: a FILTER — "every day, Mon–Fri only" is daily with
   * [1,2,3,4,5]; empty means every day. Ignored for monthly and yearly.
   */
  byWeekday: number[]
  /** Monthly only; ignored otherwise. */
  monthlyMode: MonthlyMode | null
  /** IANA zone the wall clock below is expressed in. */
  timeZone: string
  /** Minutes past local midnight. */
  startMinutes: number
  durationMinutes: number
  /** First candidate day, local `yyyy-mm-dd`. Also fixes the phase of every
   *  interval and, for monthly rules, WHICH day of the month is meant. */
  anchorDate: string
  /** Inclusive last day, local. `null` means open-ended. */
  untilDate: string | null
  /**
   * Weekly and daily: which weeks of the month (1–4, 5 = the LAST one) —
   * for a date, its week is which of that weekday it is (the 2nd Monday…).
   * Missing or empty = every week. A weekly rule with it set fires on the
   * anchor's weekday only.
   */
  byWeekOfMonth?: number[]
  /** Monthly and daily: which months (1–12). Missing or empty = every month. */
  byMonth?: number[]
  /** Yearly and daily: which years. Missing or empty = every year. */
  byYear?: number[]
}

/** A filter list, or null when it lets everything through. */
function filterOf(list: number[] | undefined, size: number): Set<number> | null {
  if (!list || list.length === 0) return null
  const set = new Set(list)
  return set.size >= size ? null : set
}

/** Whether a date falls in one of the picked weeks of its month (5 = the last one). */
function weekPicked(weeks: Set<number> | null, iso: string): boolean {
  if (!weeks) return true
  const [year, month, day] = partsOf(iso)
  const last = day + 7 > daysInMonth(year, month)
  return weeks.has(Math.ceil(day / 7)) || (last && weeks.has(5))
}

/**
 * Hard ceiling on one `expand` call.
 *
 * An open-ended daily series asked about a hundred-year window is not a
 * request anyone typed; it is a bug upstream, and the honest failure is a
 * truncated list rather than a hung request holding a database connection.
 * The horizon that materialises occurrences asks for 90 days at a time, so
 * real callers are three orders of magnitude below this.
 */
export const MAX_EXPANDED_OCCURRENCES = 1000

const MS_PER_DAY = 86_400_000
/** RFC 5545 weekday codes, indexed by JS `getUTCDay()`. */
const RRULE_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const

/** An interval of 0 or a negative one would step nowhere and loop forever. */
function stride(interval: number): number {
  return Number.isFinite(interval) && interval >= 1 ? Math.floor(interval) : 1
}

function partsOf(iso: string): [number, number, number] {
  const [year, month, day] = iso.split('-').map(Number)
  return [year, month, day]
}

function isoOf(year: number, month: number, day: number): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${year}-${pad(month)}-${pad(day)}`
}

/** Days since the epoch. Pure calendar arithmetic — `Date.UTC` is used as a
 *  day counter here, never as an instant anyone will see. */
function dayNumber(iso: string): number {
  const [year, month, day] = partsOf(iso)
  return Date.UTC(year, month - 1, day) / MS_PER_DAY
}

function isoFromDayNumber(n: number): string {
  const d = new Date(n * MS_PER_DAY)
  return isoOf(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate())
}

function weekdayOf(iso: string): number {
  const [year, month, day] = partsOf(iso)
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay()
}

/** Sunday-start week index. Epoch day 0 was a Thursday, so +4 moves the
 *  boundary onto a Sunday before the floor. */
function weekIndex(iso: string): number {
  return Math.floor((dayNumber(iso) + 4) / 7)
}

function monthIndex(iso: string): number {
  const [year, month] = partsOf(iso)
  return year * 12 + (month - 1)
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/** Which ordinal the anchor's weekday is within its month: 1st, 2nd… 5th. */
function nthOfMonth(iso: string): number {
  const [, , day] = partsOf(iso)
  return Math.ceil(day / 7)
}

/**
 * The date of the `nth` `weekday` in a month, or `null` when the month has no
 * such day. `nth` of 5 means THE LAST one — see the `expand` note below.
 */
function nthWeekdayOf(year: number, month: number, weekday: number, nth: number): string | null {
  const total = daysInMonth(year, month)
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay()
  const firstMatch = 1 + ((weekday - firstWeekday + 7) % 7)
  if (nth >= 5) {
    const last = firstMatch + Math.floor((total - firstMatch) / 7) * 7
    return isoOf(year, month, last)
  }
  const day = firstMatch + (nth - 1) * 7
  return day <= total ? isoOf(year, month, day) : null
}

/**
 * The local dates this rule fires on, within `[fromIso, toIso]` inclusive.
 *
 * INTERVALS ARE PHASED FROM THE ANCHOR, never from the window. Asking a
 * fortnightly series about a window that happens to open on an off week must
 * not shift the series onto it — otherwise the same series expands to
 * different dates depending on what the caller asked for, and the horizon
 * top-up would fight the calendar view forever.
 *
 * MONTHS WITH NO SUCH DAY ARE SKIPPED, not clamped. A series on the 31st has
 * no February. Clamping it to the 28th would invent a meeting on a date the
 * rule never described, and the person who scheduled "month end" would find a
 * standup they did not put there.
 *
 * A FIFTH-WEEKDAY ANCHOR MEANS THE LAST of the month. Read literally, "the
 * fifth Monday" fires about four times a year, which is never what someone
 * picking the last Monday of the month meant.
 */
export function expand(rule: RecurrenceRule, fromIso: string, toIso: string): string[] {
  const step = stride(rule.interval)
  const startIso = fromIso > rule.anchorDate ? fromIso : rule.anchorDate
  const endIso = rule.untilDate && rule.untilDate < toIso ? rule.untilDate : toIso
  if (startIso > endIso) return []

  const out: string[] = []
  const push = (iso: string) => {
    if (iso >= startIso && iso <= endIso) out.push(iso)
    return out.length < MAX_EXPANDED_OCCURRENCES
  }

  if (rule.freq === 'yearly') {
    // The anchor's month and day, every N years. 29 February has no date in a
    // common year and is skipped there — same reasoning as the 31st below.
    const [anchorYear, anchorMonth, anchorDay] = partsOf(rule.anchorDate)
    const [firstYear] = partsOf(startIso)
    const [lastYear] = partsOf(endIso)
    const years = rule.byYear && rule.byYear.length > 0 ? new Set(rule.byYear) : null
    let year = anchorYear + Math.ceil(Math.max(0, firstYear - anchorYear) / step) * step
    while (year <= lastYear) {
      const picked = years === null || years.has(year)
      if (picked && anchorDay <= daysInMonth(year, anchorMonth) && !push(isoOf(year, anchorMonth, anchorDay))) break
      year += step
    }
    return out
  }

  if (rule.freq === 'monthly') {
    const mode: MonthlyMode = rule.monthlyMode ?? 'day-of-month'
    const anchorMonth = monthIndex(rule.anchorDate)
    const [, , anchorDay] = partsOf(rule.anchorDate)
    const anchorWeekday = weekdayOf(rule.anchorDate)
    const anchorNth = nthOfMonth(rule.anchorDate)
    // Start from the anchor's own month so the phase is right, then walk by
    // whole steps — the first candidate month at or after the window.
    const firstMonth = monthIndex(startIso)
    const behind = Math.max(0, firstMonth - anchorMonth)
    let month = anchorMonth + Math.ceil(behind / step) * step
    const lastMonth = monthIndex(endIso)
    const months = filterOf(rule.byMonth, 12)
    while (month <= lastMonth) {
      const year = Math.floor(month / 12)
      const monthOfYear = (month % 12) + 1
      if (months && !months.has(monthOfYear)) {
        month += step
        continue
      }
      const iso =
        mode === 'day-of-month'
          ? anchorDay <= daysInMonth(year, monthOfYear)
            ? isoOf(year, monthOfYear, anchorDay)
            : null
          : nthWeekdayOf(year, monthOfYear, anchorWeekday, anchorNth)
      if (iso && !push(iso)) break
      month += step
    }
    return out
  }

  const weeks = rule.freq === 'weekly' ? filterOf(rule.byWeekOfMonth, 5) : null
  const weekdays =
    rule.freq === 'weekly'
      ? rule.byWeekday.length > 0 && !weeks
        ? new Set(rule.byWeekday)
        : new Set([weekdayOf(rule.anchorDate)])
      : null
  // Daily's optional filter: "every day, but only these weekdays".
  const dailyDays = rule.freq === 'daily' ? filterOf(rule.byWeekday, 7) : null
  // The Repeat picker's filters, combined: a day fires only when it passes
  // every one (Mon–Fri AND not May AND 2027–2028…).
  const dailyWeeks = rule.freq === 'daily' ? filterOf(rule.byWeekOfMonth, 5) : null
  const dailyMonths = rule.freq === 'daily' ? filterOf(rule.byMonth, 12) : null
  const dailyYears = rule.freq === 'daily' && rule.byYear && rule.byYear.length > 0 ? new Set(rule.byYear) : null
  const passesDaily = (iso: string) => {
    const [year, month] = partsOf(iso)
    return (
      (dailyDays === null || dailyDays.has(weekdayOf(iso))) &&
      weekPicked(dailyWeeks, iso) &&
      (dailyMonths === null || dailyMonths.has(month)) &&
      (dailyYears === null || dailyYears.has(year))
    )
  }
  const anchorDay = dayNumber(rule.anchorDate)
  const anchorWeek = weekIndex(rule.anchorDate)
  const lastDay = dayNumber(endIso)

  for (let day = dayNumber(startIso); day <= lastDay; day += 1) {
    const iso = isoFromDayNumber(day)
    const fires =
      rule.freq === 'daily'
        ? (day - anchorDay) % step === 0 && passesDaily(iso)
        : weekdays!.has(weekdayOf(iso)) && (weekIndex(iso) - anchorWeek) % step === 0 && weekPicked(weeks, iso)
    if (fires && !push(iso)) break
  }
  return out
}

/**
 * The instant a given occurrence date starts and ends.
 *
 * Built from the LOCAL WALL CLOCK, which is the whole reason the rule stores
 * `startMinutes` + `timeZone` rather than a stored instant: a 09:00 standup
 * is 09:00 on both sides of a DST boundary, which means its UTC instant has
 * to move. Storing the instant instead would keep UTC fixed and drift the
 * meeting an hour into someone's morning.
 *
 * The two-pass offset resolution is `zonedDayStartMs`'s, generalised from
 * midnight to any wall clock: guess at UTC, measure the zone's offset at that
 * guess, correct, then re-measure in case the correction crossed a
 * transition. Adding `startMinutes` to that day's midnight would be simpler
 * and wrong — on a spring-forward day, midnight and 09:00 sit on opposite
 * sides of the jump, so the sum lands an hour late.
 */
export function occurrenceInstant(
  rule: RecurrenceRule,
  dateIso: string,
): { startsAt: Date; endsAt: Date } {
  const [year, month, day] = partsOf(dateIso)
  const guess = Date.UTC(year, month - 1, day) + rule.startMinutes * 60_000
  const firstPass = guess - zoneOffsetMs(guess, rule.timeZone)
  const startMs = guess - zoneOffsetMs(firstPass, rule.timeZone)
  return {
    startsAt: new Date(startMs),
    endsAt: new Date(startMs + rule.durationMinutes * 60_000),
  }
}

/**
 * The rule as an RFC 5545 RRULE value, for the .ics export.
 *
 * UNTIL is written as a UTC instant at the end of the day, never as a bare
 * date: a floating date is read in the recipient's own zone, which can drop
 * or add a final occurrence for anyone east or west of the team.
 */
export function rruleFor(rule: RecurrenceRule): string {
  const step = stride(rule.interval)
  const parts: string[] = [`FREQ=${rule.freq.toUpperCase()}`]
  if (step !== 1) parts.push(`INTERVAL=${step}`)

  const weeks = rule.freq === 'weekly' ? filterOf(rule.byWeekOfMonth, 5) : null
  const months = rule.freq === 'monthly' ? filterOf(rule.byMonth, 12) : null
  if (weeks) {
    // "1st and 3rd Tuesday" is a MONTHLY rule in RFC 5545; -1 = the last one.
    const code = RRULE_DAYS[weekdayOf(rule.anchorDate)]
    const ordinals = [...weeks].sort((a, b) => a - b).map((n) => `${n >= 5 ? -1 : n}${code}`)
    parts[0] = 'FREQ=MONTHLY'
    parts.push(`BYDAY=${ordinals.join(',')}`)
  } else if (rule.freq === 'weekly') {
    const days = rule.byWeekday.length > 0 ? rule.byWeekday : [weekdayOf(rule.anchorDate)]
    const codes = [...new Set(days)].sort((a, b) => a - b).map((d) => RRULE_DAYS[d])
    parts.push(`BYDAY=${codes.join(',')}`)
  } else if (rule.freq === 'daily') {
    const days = filterOf(rule.byWeekday, 7)
    const dayList = days ? [...days].sort((a, b) => a - b) : [0, 1, 2, 3, 4, 5, 6]
    const dWeeks = filterOf(rule.byWeekOfMonth, 5)
    const dMonths = filterOf(rule.byMonth, 12)
    if (dWeeks) {
      // "Nth weekday" only exists in a MONTHLY rule: every picked weekday in
      // every picked week, e.g. 1MO,1TU,3MO,3TU; -1 = the last one.
      parts[0] = 'FREQ=MONTHLY'
      const weekList = [...dWeeks].sort((a, b) => a - b)
      parts.push(`BYDAY=${weekList.flatMap((n) => dayList.map((d) => `${n >= 5 ? -1 : n}${RRULE_DAYS[d]}`)).join(',')}`)
    } else if (days) {
      parts.push(`BYDAY=${dayList.map((d) => RRULE_DAYS[d]).join(',')}`)
    }
    if (dMonths) parts.push(`BYMONTH=${[...dMonths].sort((a, b) => a - b).join(',')}`)
  } else if (rule.freq === 'yearly') {
    const [, month, day] = partsOf(rule.anchorDate)
    parts.push(`BYMONTH=${month}`, `BYMONTHDAY=${day}`)
  } else if (rule.freq === 'monthly') {
    if ((rule.monthlyMode ?? 'day-of-month') === 'day-of-month') {
      parts.push(`BYMONTHDAY=${partsOf(rule.anchorDate)[2]}`)
      if (months) parts.push(`BYMONTH=${[...months].sort((a, b) => a - b).join(',')}`)
    } else {
      const nth = nthOfMonth(rule.anchorDate)
      // -1 is RFC 5545 for "the last one in the month", which is what a fifth
      // ordinal means here — same reading as `expand`, or the .ics and the app
      // would disagree about the same series.
      const ordinal = nth >= 5 ? -1 : nth
      parts.push(`BYDAY=${ordinal}${RRULE_DAYS[weekdayOf(rule.anchorDate)]}`)
    }
  }

  if (rule.untilDate) parts.push(`UNTIL=${rule.untilDate.replace(/-/g, '')}T235959Z`)
  return parts.join(';')
}

/**
 * Dates the RRULE above would fire on that the rule itself does not — only the
 * "these years" pick (yearly or daily), which RFC 5545 cannot say. They go out as EXDATEs
 * so Google shows the same meetings LogPup makes.
 */
export function rruleGaps(rule: RecurrenceRule): string[] {
  if ((rule.freq !== 'yearly' && rule.freq !== 'daily') || !rule.byYear || rule.byYear.length === 0 || !rule.untilDate) return []
  const picked = new Set(expand(rule, rule.anchorDate, rule.untilDate))
  return expand({ ...rule, byYear: undefined }, rule.anchorDate, rule.untilDate).filter((d) => !picked.has(d))
}

/**
 * The last date of a rule that ends "after N times", or null when it never
 * reaches N inside the search window (ten years — a count past that is not a
 * meeting anyone will attend). `skip` drops dates that will not become
 * meetings (studio holidays), so "after 10 times" means ten real meetings.
 */
export function untilForCount(
  rule: RecurrenceRule,
  count: number,
  skip: (iso: string) => boolean = () => false,
): string | null {
  if (!Number.isFinite(count) || count < 1) return null
  const [year, month, day] = partsOf(rule.anchorDate)
  const horizon = isoOf(year + 10, month, Math.min(day, 28))
  const dates = expand({ ...rule, untilDate: null }, rule.anchorDate, horizon).filter((d) => !skip(d))
  return dates.length >= count ? dates[Math.floor(count) - 1] : null
}

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const ORDINALS = ['1st', '2nd', '3rd', '4th', 'last']

/** "a, b and c". */
function joinAnd(items: readonly string[]): string {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

function ordinal(n: number): string {
  const rem100 = n % 100
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
}

function listDays(days: readonly number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
  if (sorted.length === 7) return 'every day'
  if (sorted.length === 5 && [1, 2, 3, 4, 5].every((d) => sorted.includes(d))) return 'Mon–Fri'
  const names = sorted.map((d) => WEEKDAY_NAMES[d])
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/** "9:30 am". */
function clock(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`
}

function shortDate(iso: string): string {
  const [year, month, day] = partsOf(iso)
  return `${day} ${MONTH_NAMES[month - 1]} ${year}`
}

/**
 * The rule in one plain sentence, for the picker preview and the meeting page:
 * "Every Mon, Wed and Fri at 9:30 am, until 30 Jun 2027".
 */
export function describeRule(rule: RecurrenceRule): string {
  const step = stride(rule.interval)
  const [, anchorMonth, anchorDay] = partsOf(rule.anchorDate)
  let what: string
  if (rule.freq === 'daily') {
    const days = filterOf(rule.byWeekday, 7)
    const dWeeks = filterOf(rule.byWeekOfMonth, 5)
    const dMonths = filterOf(rule.byMonth, 12)
    const dYears = rule.byYear && rule.byYear.length > 0 ? [...new Set(rule.byYear)].sort((a, b) => a - b) : null
    what = step === 1 ? (days ? `Every ${listDays([...days])}` : 'Every day') : `Every ${step} days`
    if (step !== 1 && days) what += `, ${listDays([...days])}`
    if (dWeeks) {
      const weeks = [...dWeeks].sort((a, b) => a - b).map((n) => ORDINALS[Math.min(n, 5) - 1])
      what += ` in the ${joinAnd(weeks)} week of the month`
    }
    if (dMonths) {
      const picked = [...dMonths].sort((a, b) => a - b)
      const missing = Array.from({ length: 12 }, (_, i) => i + 1).filter((m) => !dMonths.has(m))
      // "except May" reads better than eleven month names.
      what +=
        picked.length >= 7
          ? `, except ${joinAnd(missing.map((m) => MONTH_NAMES[m - 1]))}`
          : `, in ${joinAnd(picked.map((m) => MONTH_NAMES[m - 1]))}`
    }
    if (dYears) {
      what += `, in ${joinAnd(dYears.map(String))}`
      // The years already say when it ends — no "until 31 Dec" after them.
      if (rule.untilDate === `${dYears.at(-1)}-12-31`) return `${what} at ${clock(rule.startMinutes)}`
    }
  } else if (rule.freq === 'weekly' && filterOf(rule.byWeekOfMonth, 5)) {
    const weeks = [...filterOf(rule.byWeekOfMonth, 5)!].sort((a, b) => a - b)
    what = `Every ${joinAnd(weeks.map((n) => ORDINALS[Math.min(n, 5) - 1]))} ${WEEKDAY_NAMES[weekdayOf(rule.anchorDate)]} of the month`
  } else if (rule.freq === 'weekly') {
    const days = rule.byWeekday.length > 0 ? rule.byWeekday : [weekdayOf(rule.anchorDate)]
    const on = listDays(days)
    what = step === 1 ? `Every week on ${on}` : `Every ${step} weeks on ${on}`
  } else if (rule.freq === 'monthly') {
    const unit = step === 1 ? 'Every month' : `Every ${step} months`
    const months = filterOf(rule.byMonth, 12)
    what =
      (rule.monthlyMode ?? 'day-of-month') === 'day-of-month'
        ? months
          ? `On the ${ordinal(anchorDay)} of ${joinAnd([...months].sort((a, b) => a - b).map((m) => MONTH_NAMES[m - 1]))}`
          : `${unit} on the ${ordinal(anchorDay)}`
        : `${unit} on the ${ORDINALS[Math.min(nthOfMonth(rule.anchorDate), 5) - 1]} ${WEEKDAY_NAMES[weekdayOf(rule.anchorDate)]}`
  } else {
    const unit = step === 1 ? 'Every year' : `Every ${step} years`
    const years = rule.byYear && rule.byYear.length > 0 ? [...new Set(rule.byYear)].sort((a, b) => a - b) : null
    // The picked years already say when it ends, so no "until".
    if (years) return `On ${anchorDay} ${MONTH_NAMES[anchorMonth - 1]} in ${joinAnd(years.map(String))} at ${clock(rule.startMinutes)}`
    what = `${unit} on ${anchorDay} ${MONTH_NAMES[anchorMonth - 1]}`
  }
  const until = rule.untilDate ? `, until ${shortDate(rule.untilDate)}` : ''
  return `${what} at ${clock(rule.startMinutes)}${until}`
}
