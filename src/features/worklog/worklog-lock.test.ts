import { describe, expect, it } from 'vitest'
import { isDayLocked, lockMomentFor, lockTimeLabel } from './worklog-lock'

describe('work log lock', () => {
  it('locks at 9:00 am Colombo two days later (03:30 UTC)', () => {
    expect(lockMomentFor('2026-12-24').toISOString()).toBe('2026-12-26T03:30:00.000Z')
  })

  it('is open the day itself, the whole next day and until 8:59 the morning after', () => {
    expect(isDayLocked('2026-12-24', new Date('2026-12-24T18:29:00Z'))).toBe(false) // 23:59 same day
    expect(isDayLocked('2026-12-24', new Date('2026-12-25T18:29:00Z'))).toBe(false) // 23:59 next day
    expect(isDayLocked('2026-12-24', new Date('2026-12-26T03:29:59Z'))).toBe(false) // 08:59 two days later
  })

  it('is locked from 9:00 two days later on', () => {
    expect(isDayLocked('2026-12-24', new Date('2026-12-26T03:30:00Z'))).toBe(true)
    expect(isDayLocked('2026-12-24', new Date('2027-03-01T00:00:00Z'))).toBe(true)
  })

  it('crosses month and year ends', () => {
    expect(lockMomentFor('2026-12-31').toISOString()).toBe('2027-01-02T03:30:00.000Z')
    expect(lockMomentFor('2026-02-27').toISOString()).toBe('2026-03-01T03:30:00.000Z')
  })

  it('names the lock time in words', () => {
    expect(lockTimeLabel('2026-12-24')).toBe('9:00 am on Sat 26 Dec')
  })
})
