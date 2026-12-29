import { describe, expect, it } from 'vitest'
import { isDayLocked, lockMomentFor, lockTimeLabel } from './worklog-lock'

describe('work log lock', () => {
  it('locks at 9:00 am Colombo the next day (03:30 UTC)', () => {
    expect(lockMomentFor('2026-12-24').toISOString()).toBe('2026-12-25T03:30:00.000Z')
  })

  it('is open the whole day and until 8:59 the next morning', () => {
    // 23:59 Colombo on the day itself
    expect(isDayLocked('2026-12-24', new Date('2026-12-24T18:29:00Z'))).toBe(false)
    // 08:59 Colombo next day
    expect(isDayLocked('2026-12-24', new Date('2026-12-25T03:29:59Z'))).toBe(false)
  })

  it('is locked from 9:00 the next morning on', () => {
    expect(isDayLocked('2026-12-24', new Date('2026-12-25T03:30:00Z'))).toBe(true)
    expect(isDayLocked('2026-12-24', new Date('2027-03-01T00:00:00Z'))).toBe(true)
  })

  it('crosses month and year ends', () => {
    expect(lockMomentFor('2026-12-31').toISOString()).toBe('2027-01-01T03:30:00.000Z')
    expect(lockMomentFor('2026-02-28').toISOString()).toBe('2026-03-01T03:30:00.000Z')
  })

  it('names the lock time in words', () => {
    expect(lockTimeLabel('2026-12-24')).toBe('9:00 am on Fri 25 Dec')
  })
})
