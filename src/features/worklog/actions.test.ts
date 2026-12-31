import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The day's score and note lock with its hours (worklog-lock.ts): from 10:00
 * am Colombo the next day, upsertDailyWorklog, setDayNote and
 * resetDayScoreToHours refuse and write nothing. Before the lock they still
 * write. The database is a recording mock.
 */

vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: { id: '00000000-0000-4000-8000-000000000001' } }) }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/features/activity/log', () => ({ logActivity: vi.fn() }))
vi.mock('@/features/worklog/auto-score-sync', () => ({ syncAutoScore: vi.fn(), }))

const writes: string[] = []
vi.mock('@/db', () => {
  const chain = (kind: string) => {
    const builder = {
      values: () => builder,
      set: () => builder,
      where: () => builder,
      onConflictDoUpdate: () => builder,
      returning: async () => [{ day: '2026-12-28' }],
      then(resolve: (value: unknown) => void) {
        resolve(undefined)
      },
    }
    writes.push(kind)
    return builder
  }
  return { db: { insert: () => chain('insert'), update: () => chain('update') } }
})

const { upsertDailyWorklog, setDayNote, resetDayScoreToHours } = await import('./actions')
const { DAY_LOCKED_MESSAGE } = await import('./worklog-lock')

const DAY = '2026-12-28'

beforeEach(() => {
  writes.length = 0
  vi.useFakeTimers({ toFake: ['Date'] })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('after 10:00 am the next day', () => {
  beforeEach(() => vi.setSystemTime(new Date('2026-12-29T04:30:00Z')))

  it('the score cannot be saved', async () => {
    expect(await upsertDailyWorklog(DAY, 80, null)).toEqual({ ok: false, error: DAY_LOCKED_MESSAGE })
    expect(writes).toEqual([])
  })

  it('the note cannot be changed', async () => {
    expect(await setDayNote(DAY, 'Late note')).toEqual({ ok: false, error: DAY_LOCKED_MESSAGE })
    expect(writes).toEqual([])
  })

  it('the score cannot be reset to the hours', async () => {
    expect(await resetDayScoreToHours(DAY)).toEqual({ ok: false, error: DAY_LOCKED_MESSAGE })
    expect(writes).toEqual([])
  })
})

describe('before the lock', () => {
  beforeEach(() => vi.setSystemTime(new Date('2026-12-29T04:29:00Z')))

  it('yesterday\'s score still saves at 9:59 am', async () => {
    expect(await upsertDailyWorklog(DAY, 80, 'Done')).toEqual({ ok: true, data: { day: DAY } })
    expect(writes).toContain('insert')
  })

  it('a future day is refused', async () => {
    const res = await upsertDailyWorklog('2027-01-02', 80, null)
    expect(res.ok).toBe(false)
    expect(writes).toEqual([])
  })
})
