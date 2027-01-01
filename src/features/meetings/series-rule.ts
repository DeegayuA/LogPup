import { z } from 'zod'
import { zoneOffsetMs } from './calendar-grid'
import { expand, rruleGaps, untilForCount, type RecurrenceRule } from './recurrence'

/**
 * From the Repeat picker's choices to a stored rule.
 *
 * The picker talks in what a person taps — Day / Week / Month / Year, circles,
 * "ends after 10 times". The series table talks in a rule anchored on a local
 * date. This file is the one translation between them, pure so the awkward
 * cases (a month day the start date has already passed, a count that has to
 * skip holidays) are pinned by tests.
 *
 * REPEAT ON = EVERY DAY, from the meeting's date. Day / Week / Month / Year
 * are filters that combine; each starts fully ticked (no filter) and unticking
 * removes those days. The first meeting is the first day from the meeting's
 * date that passes every filter and is not a holiday.
 *
 * ONE STORED LIST. The series table has a single `by_weekday` integer array;
 * all four filters fit in it in separate number bands (see `picksOf` /
 * `withPicks`), so the picker needed no new column.
 */

export const SERIES_TIME_ZONE = 'Asia/Colombo'
export const MAX_COUNT = 500

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]
const ALL_WEEKS = [1, 2, 3, 4, 5]
const ALL_MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
/** Most Google can be told to skip for unticked years in the middle. */
const MAX_YEAR_GAP_DATES = 400

/**
 * The Repeat picker: EVERY DAY, narrowed by four filters that combine.
 * Each list is the ticked circles; all ticked = no filter. A day is a meeting
 * only when it passes all four (Mon–Fri AND not May AND …).
 */
export const repeatInput = z.object({
  /** Weekdays, 0 = Sunday. */
  days: z.array(z.number().int().min(0).max(6)).min(1, 'Tick at least one day').max(7),
  /** Weeks of the month: 1–4, 5 = the last one. */
  weeks: z.array(z.number().int().min(1).max(5)).min(1, 'Tick at least one week').max(5),
  months: z.array(z.number().int().min(1).max(12)).min(1, 'Tick at least one month').max(12),
  /** null = any year; a list = only those years. */
  years: z.array(z.number().int().min(2000).max(2200)).min(1, 'Tick at least one year').max(10).nullable(),
  ends: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('never') }),
    z.object({ kind: z.literal('on'), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick an end date') }),
    z.object({ kind: z.literal('after'), count: z.number().int().min(1).max(MAX_COUNT) }),
  ]),
})

/** Repeat switched on: every day, nothing filtered. */
export function everyDay(): RepeatInput {
  return { days: [...ALL_DAYS], weeks: [...ALL_WEEKS], months: [...ALL_MONTHS], years: null, ends: { kind: 'never' } }
}

export type RepeatInput = z.infer<typeof repeatInput>

const pad = (n: number) => String(n).padStart(2, '0')

/** The local date and minutes-past-midnight of an instant in `timeZone`. */
export function localParts(instant: Date, timeZone: string = SERIES_TIME_ZONE): { date: string; minutes: number } {
  const local = new Date(instant.getTime() + zoneOffsetMs(instant.getTime(), timeZone))
  return {
    date: `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`,
    minutes: local.getUTCHours() * 60 + local.getUTCMinutes(),
  }
}

function addYears(iso: string, years: number): string {
  return `${Number(iso.slice(0, 4)) + years}${iso.slice(4)}`
}

export type BuiltRule =
  | { ok: true; rule: RecurrenceRule; firstDate: string }
  | { ok: false; message: string }

/**
 * The rule the picker describes, starting from the meeting's start date.
 * `skip` is the studio-holiday test, so "after 10 times" means ten meetings.
 */
export function buildRule(
  repeat: RepeatInput,
  startsAt: Date,
  endsAt: Date,
  skip: (iso: string) => boolean = () => false,
): BuiltRule {
  const { date: from, minutes } = localParts(startsAt)
  const durationMinutes = Math.round((endsAt.getTime() - startsAt.getTime()) / 60_000)
  if (durationMinutes <= 0) return { ok: false, message: 'End time must be after the start time' }

  const sorted = (list: number[]) => [...new Set(list)].sort((x, y) => x - y)
  const narrowed = (list: number[], all: number[]) => (list.length >= all.length && all.every((v) => list.includes(v)) ? undefined : sorted(list))
  const years = repeat.years ? sorted(repeat.years) : null
  const yearCap = years ? `${years.at(-1)}-12-31` : null

  let rule: RecurrenceRule = {
    freq: 'daily',
    interval: 1,
    byWeekday: narrowed(repeat.days, ALL_DAYS) ?? [],
    byWeekOfMonth: narrowed(repeat.weeks, ALL_WEEKS),
    byMonth: narrowed(repeat.months, ALL_MONTHS),
    byYear: years ?? undefined,
    monthlyMode: null,
    timeZone: SERIES_TIME_ZONE,
    startMinutes: minutes,
    durationMinutes,
    anchorDate: from,
    untilDate: null,
  }

  // The first day that passes every filter, skipping holidays. That date
  // becomes the anchor, so the series, the first meeting and Google's event
  // all start on the same day.
  const horizon = yearCap && yearCap > addYears(from, 2) ? yearCap : addYears(from, 2)
  const upcoming = expand({ ...rule, untilDate: yearCap }, from, horizon).filter((d) => !skip(d))
  if (upcoming.length === 0) return { ok: false, message: 'That repeat never lands on a working day' }
  const firstDate = upcoming[0]
  rule = { ...rule, anchorDate: firstDate }

  const capped = (iso: string) => (yearCap && yearCap < iso ? yearCap : iso)
  if (repeat.ends.kind === 'on') {
    if (repeat.ends.date < firstDate) return { ok: false, message: 'The end date is before the first meeting' }
    rule = { ...rule, untilDate: capped(repeat.ends.date) }
  } else if (repeat.ends.kind === 'after') {
    const until = untilForCount({ ...rule, untilDate: yearCap }, repeat.ends.count, skip)
    rule = { ...rule, untilDate: until ? capped(until) : yearCap }
    if (!until && !yearCap) return { ok: false, message: 'That is too many repeats — pick an end date instead' }
  } else {
    rule = { ...rule, untilDate: yearCap }
  }

  // Google cannot skip whole years, only single dates; a long gap in the middle
  // would be hundreds of them.
  if (rruleGaps(rule).length > MAX_YEAR_GAP_DATES) {
    return { ok: false, message: 'Untick years only at the start or the end' }
  }
  return { ok: true, rule, firstDate }
}

/**
 * The rule's filters as the one integer list the series row stores in
 * `by_weekday`. Each filter has its own number band so they fit together:
 *   0–6 weekdays · 101–105 weeks of the month · 201–212 months · 2000+ years
 * An absent band = that filter is off. Old weekly/monthly/yearly rows (made
 * before the filters combined) keep their plain list — see `withPicks`.
 */
export function picksOf(rule: RecurrenceRule): number[] {
  if (rule.freq === 'weekly') return rule.byWeekOfMonth ?? []
  if (rule.freq === 'monthly') return rule.byMonth ?? []
  if (rule.freq === 'yearly') return rule.byYear ?? []
  return [
    ...rule.byWeekday,
    ...(rule.byWeekOfMonth ?? []).map((n) => 100 + n),
    ...(rule.byMonth ?? []).map((m) => 200 + m),
    ...(rule.byYear ?? []),
  ]
}

/** A rule read back from the row: the stored list put where this frequency uses it. */
export function withPicks(rule: RecurrenceRule, stored: number[]): RecurrenceRule {
  const picks = [...stored]
  if (rule.freq === 'weekly') return { ...rule, byWeekday: [], byWeekOfMonth: picks }
  if (rule.freq === 'monthly') return { ...rule, byWeekday: [], byMonth: picks }
  if (rule.freq === 'yearly') return { ...rule, byWeekday: [], byYear: picks }
  const band = (lo: number, hi: number, shift: number) => picks.filter((v) => v >= lo && v <= hi).map((v) => v - shift)
  const weeks = band(101, 105, 100)
  const months = band(201, 212, 200)
  const years = band(1000, 9999, 0)
  return {
    ...rule,
    byWeekday: band(0, 6, 0),
    byWeekOfMonth: weeks.length > 0 ? weeks : undefined,
    byMonth: months.length > 0 ? months : undefined,
    byYear: years.length > 0 ? years : undefined,
  }
}

/** The picker's value for a saved rule (Change repeat). */
export function repeatFromRule(rule: RecurrenceRule): RepeatInput {
  const full = everyDay()
  const yearCap = rule.byYear && rule.byYear.length > 0 ? `${Math.max(...rule.byYear)}-12-31` : null
  return {
    days: rule.byWeekday.length > 0 ? [...rule.byWeekday] : full.days,
    weeks: rule.byWeekOfMonth && rule.byWeekOfMonth.length > 0 ? [...rule.byWeekOfMonth] : full.weeks,
    months: rule.byMonth && rule.byMonth.length > 0 ? [...rule.byMonth] : full.months,
    years: rule.byYear && rule.byYear.length > 0 ? [...rule.byYear] : null,
    ends: rule.untilDate && rule.untilDate !== yearCap ? { kind: 'on', date: rule.untilDate } : { kind: 'never' },
  }
}
