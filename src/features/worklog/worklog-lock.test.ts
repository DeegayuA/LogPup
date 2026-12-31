import { describe, expect, it } from 'vitest'
import { DAY_LOCKED_MESSAGE, isDayLocked, lockMomentFor, lockTimeLabel } from './worklog-lock'

describe('work log lock', () => {
  it('locks at 10:00 am Colombo the next day (04:30 UTC)', () => {
    expect(lockMomentFor('2026-12-24').toISOString()).toBe('2026-12-25T04:30:00.000Z')
  })

  it('is open the day itself and the next morning until 9:59', () => {
    expect(isDayLocked('2026-12-24', new Date('2026-12-24T18:29:00Z'))).toBe(false) // 23:59 same day
    expect(isDayLocked('2026-12-24', new Date('2026-12-25T03:30:00Z'))).toBe(false) // 09:00 next day (reminder)
    expect(isDayLocked('2026-12-24', new Date('2026-12-25T04:29:59Z'))).toBe(false) // 09:59 next day
  })

  it('is locked from 10:00 the next day on', () => {
    expect(isDayLocked('2026-12-24', new Date('2026-12-25T04:30:00Z'))).toBe(true)
    expect(isDayLocked('2026-12-24', new Date('2027-03-01T00:00:00Z'))).toBe(true)
  })

  it('crosses month and year ends', () => {
    expect(lockMomentFor('2026-12-31').toISOString()).toBe('2027-01-01T04:30:00.000Z')
    expect(lockMomentFor('2026-02-28').toISOString()).toBe('2026-03-01T04:30:00.000Z')
  })

  it('names the lock time in words', () => {
    expect(lockTimeLabel('2026-12-24')).toBe('10:00 am on Fri 25 Dec')
    expect(DAY_LOCKED_MESSAGE).toContain('10:00 am the next day')
  })
})
