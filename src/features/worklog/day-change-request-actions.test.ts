import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * requestDayChange — asking to change a LOCKED day.
 *
 * Pinned here: only your own day, only once it is locked (10:00 am Colombo
 * the next day), never a future day, every entry under the same rules as a
 * direct save, one pending request per day, and the stored request names the
 * person themselves on both sides — so an approval can only ever write what
 * that person proposed for their own day. The database is mocked.
 */

const loadActorMock = vi.fn()
vi.mock('@/features/auth/actor', () => ({ loadActor: () => loadActorMock() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const pendingDayRequest = vi.fn()
const readDaySnapshot = vi.fn()
const resolveTaskProjects = vi.fn()
vi.mock('@/features/worklog/day-change-server', () => ({
  pendingDayRequest: (...args: unknown[]) => pendingDayRequest(...args),
  readDaySnapshot: (...args: unknown[]) => readDaySnapshot(...args),
  resolveTaskProjects: (...args: unknown[]) => resolveTaskProjects(...args),
}))

const inserted: unknown[] = []
vi.mock('@/db', () => ({
  db: {
    insert: () => ({
      values: (values: unknown) => {
        inserted.push(values)
        return { returning: async () => [{ id: 'request-1' }] }
      },
    }),
  },
}))

const { requestDayChange } = await import('./day-change-request-actions')

const ME = '00000000-0000-4000-8000-000000000001'
const APP = '00000000-0000-4000-8000-00000000aaaa'
const DAY = '2026-12-28'
// 10:00 am Colombo on 29 Dec is 04:30 UTC — 28 Dec is locked from then on.
const AFTER_LOCK = new Date('2026-12-29T04:30:00Z')
const BEFORE_LOCK = new Date('2026-12-29T04:29:00Z')

const ENTRY = '00000000-0000-4000-8000-0000000000e1'
const meeting = { id: null, minutes: 60, category: 'meeting' as const, appId: APP, taskId: null, billable: true, note: 'Standup' }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(AFTER_LOCK)
  inserted.length = 0
  loadActorMock.mockReset().mockResolvedValue({
    id: ME, role: 'member', employmentType: 'permanent', scopeAppIds: new Set<string>(),
  })
  pendingDayRequest.mockReset().mockResolvedValue(null)
  readDaySnapshot.mockReset().mockResolvedValue([])
  resolveTaskProjects.mockReset().mockImplementation(async (entries: unknown[]) => ({
    ok: true,
    entries: entries.map((e) => ({ ...(e as object), appName: 'Solar Sim', taskTitle: null })),
  }))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('who and when', () => {
  it('refuses without a seat', async () => {
    loadActorMock.mockResolvedValue(null)
    const res = await requestDayChange({ day: DAY, entries: [meeting], reason: 'Forgot the standup' })
    expect(res).toEqual({ ok: false, error: 'Not allowed' })
    expect(inserted).toHaveLength(0)
  })

  it('refuses a day that is still open — it can be changed directly', async () => {
    vi.setSystemTime(BEFORE_LOCK)
    const res = await requestDayChange({ day: DAY, entries: [meeting], reason: 'Forgot the standup' })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toMatch(/still open/)
    expect(inserted).toHaveLength(0)
  })

  it('refuses a future day', async () => {
    const res = await requestDayChange({ day: '2027-01-05', entries: [meeting], reason: 'Planning ahead' })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toMatch(/not happened yet/)
  })

  it('an intern may still ask — interns are only kept from approving', async () => {
    loadActorMock.mockResolvedValue({ id: ME, role: 'member', employmentType: 'intern', scopeAppIds: new Set() })
    const res = await requestDayChange({ day: DAY, entries: [meeting], reason: 'Forgot the standup' })
    expect(res.ok).toBe(true)
  })
})

describe('the request itself', () => {
  it('needs a reason', async () => {
    const res = await requestDayChange({ day: DAY, entries: [meeting], reason: ' ' })
    expect(res.ok).toBe(false)
  })

  it('holds every entry to the direct-save rules — review time needs a project', async () => {
    const review = { ...meeting, category: 'review' as const, appId: null }
    const res = await requestDayChange({ day: DAY, entries: [review], reason: 'Missed a review' })
    expect(res.ok).toBe(false)
    expect(inserted).toHaveLength(0)
  })

  it('allows only one waiting request per day', async () => {
    pendingDayRequest.mockResolvedValue({ id: 'old', createdAt: new Date(), reason: 'x' })
    const res = await requestDayChange({ day: DAY, entries: [meeting], reason: 'Second try' })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toMatch(/already have a request/)
    expect(inserted).toHaveLength(0)
  })

  it('refuses a request that changes nothing', async () => {
    readDaySnapshot.mockResolvedValue([
      { ...meeting, id: ENTRY, appName: 'Solar Sim', taskTitle: null },
    ])
    const res = await requestDayChange({
      day: DAY,
      entries: [{ ...meeting, id: ENTRY }],
      reason: 'No change really',
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toMatch(/Nothing has changed/)
  })

  it('stores the day for the person themselves, before and after', async () => {
    const res = await requestDayChange({ day: DAY, entries: [meeting], reason: 'Forgot the standup' })
    expect(res).toEqual({ ok: true, data: { id: 'request-1' } })
    expect(inserted).toHaveLength(1)
    const row = inserted[0] as {
      requesterId: string
      entityType: string
      entityId: string
      operation: string
      payload: { before: { userId: string; day: string }; after: { userId: string; day: string } }
    }
    expect(row.requesterId).toBe(ME)
    expect(row.entityType).toBe('worklog_day')
    expect(row.entityId).toBe(ME)
    expect(row.operation).toBe('edit')
    expect(row.payload.before).toMatchObject({ userId: ME, day: DAY })
    expect(row.payload.after).toMatchObject({ userId: ME, day: DAY })
  })
})
