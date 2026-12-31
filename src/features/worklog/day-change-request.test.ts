import { describe, expect, it } from 'vitest'
import {
  dayChangePayloadSchema,
  describeDayChange,
  isEmptyPlan,
  planDayChange,
  sameEntries,
  type ProposedEntry,
  type SnapshotEntry,
} from './day-change-request'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const ME = '33333333-3333-4333-8333-333333333333'
const APP = '44444444-4444-4444-8444-444444444444'

function entry(id: string, over: Partial<SnapshotEntry> = {}): SnapshotEntry {
  return { id, minutes: 60, category: 'admin', appId: null, taskId: null, billable: false, note: 'Mail', ...over }
}
const proposed = (e: SnapshotEntry | Omit<SnapshotEntry, 'id'>, id: string | null = 'id' in e ? e.id : null): ProposedEntry => ({ ...e, id })

describe('planning a day change', () => {
  const day = [entry(A), entry(B, { minutes: 120, category: 'meeting', note: 'Standup' })]

  it('finds adds, changes and removals, and leaves the rest alone', () => {
    const plan = planDayChange(day, [
      proposed(entry(A)), // unchanged
      proposed(entry('x', { minutes: 90, category: 'support', appId: APP, note: 'Fix' }), null), // new
    ])!
    expect(plan.updates).toEqual([])
    expect(plan.inserts).toHaveLength(1)
    expect(plan.deletes).toEqual([B])
  })

  it('treats a changed field as an update', () => {
    const plan = planDayChange(day, [proposed(entry(A, { minutes: 30 })), proposed(day[1])])!
    expect(plan.updates.map((u) => u.id)).toEqual([A])
    expect(plan.deletes).toEqual([])
  })

  it('ignores a display name changing — only written fields count', () => {
    const plan = planDayChange(day, [proposed({ ...entry(A), appName: 'Renamed' }), proposed(day[1])])!
    expect(isEmptyPlan(plan)).toBe(true)
  })

  it('refuses an entry that is not in the day, or named twice', () => {
    expect(planDayChange(day, [proposed(entry('99999999-9999-4999-8999-999999999999'))])).toBeNull()
    expect(planDayChange(day, [proposed(entry(A)), proposed(entry(A))])).toBeNull()
  })
})

describe('has the day changed since the request?', () => {
  it('matches the same entries in any order', () => {
    expect(sameEntries([entry(A), entry(B)], [entry(B), entry(A)])).toBe(true)
  })
  it('spots a moved minute or a missing entry', () => {
    expect(sameEntries([entry(A)], [entry(A, { minutes: 61 })])).toBe(false)
    expect(sameEntries([entry(A), entry(B)], [entry(A)])).toBe(false)
  })
})

describe('what the admin reads', () => {
  it('lists each change and the day total', () => {
    const payload = dayChangePayloadSchema.parse({
      before: { userId: ME, day: '2026-12-24', entries: [entry(A)] },
      after: {
        userId: ME,
        day: '2026-12-24',
        entries: [proposed(entry('n', { minutes: 120, category: 'support', appId: APP, appName: 'Solar App', note: 'Inverter' }), null)],
      },
    })
    expect(describeDayChange(payload)).toEqual([
      'Add: 2 h · Support · Solar App — Inverter',
      'Remove: 1 h · Admin · No project — Mail',
      'Day total: 1 h → 2 h',
    ])
  })

  it('refuses a payload that is not a day change', () => {
    expect(dayChangePayloadSchema.safeParse({ before: {}, after: {} }).success).toBe(false)
  })
})
