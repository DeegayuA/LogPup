import { describe, expect, it } from 'vitest'
import { describeRule, expand, rruleFor, rruleGaps } from './recurrence'
import {
  buildRule,
  everyDay,
  localParts,
  picksOf,
  repeatFromRule,
  repeatInput,
  withPicks,
  type RepeatInput,
} from './series-rule'

// 9:30–10:00 am Colombo (04:00Z) on Friday 1 January 2027.
const START = new Date('2027-01-01T04:00:00Z')
const END = new Date('2027-01-01T04:30:00Z')

const repeat = (over: Partial<RepeatInput> = {}): RepeatInput => repeatInput.parse({ ...everyDay(), ...over })

function built(over: Partial<RepeatInput> = {}, skip?: (d: string) => boolean) {
  const result = buildRule(repeat(over), START, END, skip)
  if (!result.ok) throw new Error(result.message)
  return result
}

describe('localParts', () => {
  it('reads the Colombo date and clock', () => {
    expect(localParts(START)).toEqual({ date: '2027-01-01', minutes: 9 * 60 + 30 })
    // 20:00Z on 1 Jan is already 1:30 am on 2 Jan in Colombo.
    expect(localParts(new Date('2027-01-01T20:00:00Z'))).toEqual({ date: '2027-01-02', minutes: 90 })
  })
})

describe('Repeat on = every day', () => {
  it('nothing unticked: every day from the meeting date, no end', () => {
    const { rule, firstDate } = built()
    expect(firstDate).toBe('2027-01-01')
    expect(rule.untilDate).toBeNull()
    expect(expand(rule, '2027-01-01', '2027-01-05')).toEqual([
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
      '2027-01-04',
      '2027-01-05',
    ])
    expect(describeRule(rule)).toBe('Every day at 9:30 am')
    expect(rruleFor(rule)).toBe('FREQ=DAILY')
  })

  it('keeps the time and length', () => {
    const { rule } = built()
    expect(rule.startMinutes).toBe(570)
    expect(rule.durationMinutes).toBe(30)
    expect(rule.timeZone).toBe('Asia/Colombo')
  })

  it('skips a holiday for the first meeting', () => {
    expect(built({}, (d) => d === '2027-01-01').firstDate).toBe('2027-01-02')
  })
})

describe('filters', () => {
  it('Day: weekends unticked = Mon–Fri', () => {
    const { rule } = built({ days: [1, 2, 3, 4, 5] })
    expect(expand(rule, '2027-01-01', '2027-01-06')).toEqual(['2027-01-01', '2027-01-04', '2027-01-05', '2027-01-06'])
    expect(describeRule(rule)).toBe('Every Mon–Fri at 9:30 am')
    expect(rruleFor(rule)).toBe('FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR')
  })

  it('Month: May unticked = every day except May', () => {
    const { rule } = built({ months: [1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12] })
    const inMayJun = expand(rule, '2027-05-30', '2027-06-02')
    expect(inMayJun).toEqual(['2027-06-01', '2027-06-02'])
    expect(describeRule(rule)).toBe('Every day, except May at 9:30 am')
    expect(rruleFor(rule)).toBe('FREQ=DAILY;BYMONTH=1,2,3,4,6,7,8,9,10,11,12')
  })

  it('combined: Mondays, 1st and 3rd week, in March only', () => {
    const { rule, firstDate } = built({ days: [1], weeks: [1, 3], months: [3] })
    expect(firstDate).toBe('2027-03-01')
    expect(expand(rule, '2027-01-01', '2028-03-31')).toEqual(['2027-03-01', '2027-03-15', '2028-03-06', '2028-03-20'])
    expect(describeRule(rule)).toBe('Every Mon in the 1st and 3rd week of the month, in Mar at 9:30 am')
    expect(rruleFor(rule)).toBe('FREQ=MONTHLY;BYDAY=1MO,3MO;BYMONTH=3')
  })

  it('Week: Last = the last one of that weekday in the month', () => {
    const { rule } = built({ days: [5], weeks: [5] })
    expect(expand(rule, '2027-01-01', '2027-02-28')).toEqual(['2027-01-29', '2027-02-26'])
    expect(rruleFor(rule)).toBe('FREQ=MONTHLY;BYDAY=-1FR')
  })

  it('Year: only 2027 ends at the end of 2027', () => {
    const { rule } = built({ days: [5], years: [2027] })
    expect(rule.untilDate).toBe('2027-12-31')
    expect(describeRule(rule)).toBe('Every Fri, in 2027 at 9:30 am')
  })

  it('Year: a gap in the middle is sent to Google as skipped dates', () => {
    const { rule } = built({ months: [1], days: [5], weeks: [1], years: [2027, 2029] })
    expect(expand(rule, '2027-01-01', '2029-12-31')).toEqual(['2027-01-01', '2029-01-05'])
    expect(rruleGaps(rule)).toEqual(['2028-01-07'])
  })

  it('refuses a year gap Google could not hold', () => {
    const result = buildRule(repeat({ years: [2027, 2030] }), START, END)
    expect(result.ok).toBe(false)
  })
})

describe('ends', () => {
  it('on a date, or after N times not counting holidays', () => {
    expect(built({ ends: { kind: 'on', date: '2027-03-31' } }).rule.untilDate).toBe('2027-03-31')
    expect(built({ ends: { kind: 'after', count: 3 } }).rule.untilDate).toBe('2027-01-03')
    expect(built({ ends: { kind: 'after', count: 3 } }, (d) => d === '2027-01-02').rule.untilDate).toBe('2027-01-04')
  })

  it('refuses an end date before the first meeting', () => {
    const result = buildRule(repeat({ days: [1], ends: { kind: 'on', date: '2027-01-02' } }), START, END)
    expect(result.ok).toBe(false)
  })

  it('an end date after the last picked year stops at that year', () => {
    expect(built({ years: [2027], ends: { kind: 'on', date: '2030-01-01' } }).rule.untilDate).toBe('2027-12-31')
  })
})

describe('repeatInput', () => {
  it('needs at least one ticked circle in each filter', () => {
    expect(repeatInput.safeParse({ ...everyDay(), days: [] }).success).toBe(false)
    expect(repeatInput.safeParse({ ...everyDay(), weeks: [] }).success).toBe(false)
    expect(repeatInput.safeParse({ ...everyDay(), months: [] }).success).toBe(false)
    expect(repeatInput.safeParse({ ...everyDay(), years: [] }).success).toBe(false)
  })

  it('refuses circles that do not exist', () => {
    expect(repeatInput.safeParse({ ...everyDay(), days: [7] }).success).toBe(false)
    expect(repeatInput.safeParse({ ...everyDay(), weeks: [6] }).success).toBe(false)
    expect(repeatInput.safeParse({ ...everyDay(), months: [13] }).success).toBe(false)
  })

  it('caps the count', () => {
    expect(repeatInput.safeParse({ ...everyDay(), ends: { kind: 'after', count: 501 } }).success).toBe(false)
  })
})

describe('stored list', () => {
  it('round-trips all four filters through the one integer list', () => {
    const { rule } = built({ days: [1, 3], weeks: [2, 5], months: [4, 9], years: [2027, 2028] })
    const stored = picksOf(rule)
    expect(stored).toEqual([1, 3, 102, 105, 204, 209, 2027, 2028])
    const back = withPicks({ ...rule, byWeekday: [], byWeekOfMonth: undefined, byMonth: undefined, byYear: undefined }, stored)
    expect(back).toEqual(rule)
  })

  it('no filter stores nothing and reads back as every day', () => {
    const { rule } = built()
    expect(picksOf(rule)).toEqual([])
    expect(repeatFromRule(rule)).toEqual(everyDay())
  })

  it('Change repeat starts from what was saved', () => {
    const input = { days: [1, 2, 3, 4, 5], weeks: [1, 2, 3, 4, 5], months: [1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12], years: null, ends: { kind: 'on' as const, date: '2027-06-30' } }
    expect(repeatFromRule(built(input).rule)).toEqual(input)
  })

  it('reads an older monthly row as before', () => {
    const rule = withPicks(
      { freq: 'monthly', interval: 1, byWeekday: [], monthlyMode: 'day-of-month', timeZone: 'Asia/Colombo', startMinutes: 540, durationMinutes: 30, anchorDate: '2027-01-02', untilDate: null },
      [1, 2],
    )
    expect(expand(rule, '2027-01-01', '2027-03-31')).toEqual(['2027-01-02', '2027-02-02'])
  })
})
