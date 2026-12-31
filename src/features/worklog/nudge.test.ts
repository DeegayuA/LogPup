import { describe, expect, it } from 'vitest'
import { MAX_BACKFILL_DAYS } from '@/features/worklog/missing-days'
import {
  NUDGE_MIN_OWED,
  nudgeBody,
  nudgeTitle,
  planWorklogNudges,
  withoutPendingLeave,
  type NudgeInput,
} from '@/features/worklog/nudge'

const person = (owed: string[], userId = 'u1'): NudgeInput => ({
  userId,
  name: 'Prabuddha',
  owed,
})

describe('who gets a message', () => {
  it('notifies somebody who missed yesterday — one day is enough', () => {
    expect(NUDGE_MIN_OWED).toBe(1)
    const nudges = planWorklogNudges([person(['2026-09-02'])])
    expect(nudges).toHaveLength(1)
    expect(nudges[0].newestDay).toBe('2026-09-02')
  })

  it('notifies somebody with a longer backlog', () => {
    const nudges = planWorklogNudges([person(['2026-08-30', '2026-09-01', '2026-09-02'])])
    expect(nudges[0].owed).toBe(3)
    expect(nudges[0].oldestDay).toBe('2026-08-30')
    expect(nudges[0].newestDay).toBe('2026-09-02')
  })

  it('says nothing to somebody up to date', () => {
    expect(planWorklogNudges([person([])])).toEqual([])
  })

  it('takes a caller-supplied threshold', () => {
    expect(planWorklogNudges([person(['2026-09-02'])], { minOwed: 2 })).toEqual([])
  })

  it('keeps the roster order it was given', () => {
    const nudges = planWorklogNudges([person(['2026-09-02'], 'b'), person(['2026-09-02'], 'a')])
    expect(nudges.map((n) => n.userId)).toEqual(['b', 'a'])
  })
})

describe('the ladder rung — once per missed day', () => {
  it('arms on the newest unlogged day', () => {
    expect(planWorklogNudges([person(['2026-08-30', '2026-09-01'])])[0].armedOn).toBe('2026-09-01')
  })

  it('re-arms when a new day is missed, even behind an old locked gap', () => {
    const before = planWorklogNudges([person(['2026-08-10', '2026-09-01'])])[0]
    const after = planWorklogNudges([person(['2026-08-10', '2026-09-01', '2026-09-02'])])[0]
    expect(after.armedOn).not.toBe(before.armedOn)
  })

  it('stays on the same rung when nothing new was missed', () => {
    const a = planWorklogNudges([person(['2026-08-30', '2026-09-01'])])[0]
    const b = planWorklogNudges([person(['2026-08-30', '2026-09-01'])])[0]
    expect(b.armedOn).toBe(a.armedOn)
  })

  it('finds the newest day even from a caller that sorted the other way', () => {
    const nudge = planWorklogNudges([person(['2026-09-02', '2026-09-01', '2026-08-30'])])[0]
    expect(nudge.armedOn).toBe('2026-09-02')
    expect(nudge.oldestDay).toBe('2026-08-30')
  })
})

describe('the count it reports', () => {
  it('caps at what the catch-up ledger will actually show', () => {
    const many = Array.from({ length: 60 }, (_, i) => `2026-06-${String((i % 28) + 1).padStart(2, '0')}`)
    expect(planWorklogNudges([person(many)])[0].owed).toBe(MAX_BACKFILL_DAYS)
  })
})

describe('the message', () => {
  const label = (iso: string) => `label(${iso})`
  // 9:00 Colombo on 3 Sep: 2 Sep is still open (locks 10:00 on 3 Sep).
  const NOW = new Date('2026-09-03T03:30:00Z')

  it('one missed day: says it closes within the hour and names the day', () => {
    const nudge = planWorklogNudges([person(['2026-09-02'])])[0]
    expect(nudgeTitle(nudge, label)).toBe('Work log for label(2026-09-02) closes at 10:00 am')
    expect(nudgeBody(nudge, label, NOW, ['2026-09-02'])).toBe(
      'Your work log closes within an hour, at 10:00 am. Please complete your work log for label(2026-09-02).',
    )
  })

  it('still says "within an hour" when the cron fires early in its hour (8:30)', () => {
    const nudge = planWorklogNudges([person(['2026-09-02'])])[0]
    expect(nudgeBody(nudge, label, new Date('2026-09-03T03:00:00Z'), ['2026-09-02'])).toContain('within an hour')
  })

  it('names the lock time instead when it is not close (a manual run the evening before)', () => {
    const nudge = planWorklogNudges([person(['2026-09-02'])])[0]
    const body = nudgeBody(nudge, label, new Date('2026-09-02T14:00:00Z'), ['2026-09-02'])
    expect(body).not.toContain('within an hour')
    expect(body).toContain('locks at 10:00 am on Thu 3 Sep')
  })

  it('a backlog: leads with the closing day and points locked days at a request', () => {
    const owed = ['2026-08-20', '2026-08-21', '2026-09-02']
    const nudge = planWorklogNudges([person(owed)])[0]
    const body = nudgeBody(nudge, label, NOW, owed)
    expect(nudgeTitle(nudge, label)).toBe('3 days to log')
    expect(body).toContain('Please complete your work log for label(2026-09-02)')
    expect(body).toContain('2 older days are already locked')
    expect(body).toContain('change request')
  })

  it('when everything is already locked, says so', () => {
    const nudge = planWorklogNudges([person(['2026-08-20'])])[0]
    expect(nudgeBody(nudge, label, NOW, ['2026-08-20'])).toContain('locked now')
  })

  it('does not scold', () => {
    const owed = ['2026-08-20', '2026-09-02']
    const nudge = planWorklogNudges([person(owed)])[0]
    const body = nudgeBody(nudge, label, NOW, owed).toLowerCase()
    for (const word of ['fail', 'overdue', 'must', 'required', 'warning', 'behind schedule']) {
      expect(body).not.toContain(word)
    }
  })
})

describe('pending leave', () => {
  it('skips days covered by a leave request still waiting for approval', () => {
    const owed = ['2026-09-01', '2026-09-02', '2026-09-03']
    expect(withoutPendingLeave(owed, [{ startDate: '2026-09-02', endDate: '2026-09-03' }])).toEqual(['2026-09-01'])
  })

  it('leaves every day when nothing is pending', () => {
    expect(withoutPendingLeave(['2026-09-01'], [])).toEqual(['2026-09-01'])
  })

  it('so somebody whose only missed day is on pending leave gets no message', () => {
    const owed = withoutPendingLeave(['2026-09-02'], [{ startDate: '2026-09-02', endDate: '2026-09-02' }])
    expect(planWorklogNudges([person(owed)])).toEqual([])
  })
})
