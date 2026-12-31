import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * applyApprovedDayChange — what an admin's Approve actually writes.
 *
 * Pinned here: a request whose person or day does not agree with itself is
 * refused; a day that changed since the request was filed is refused (the
 * admin would be approving over something they never saw); the request is
 * CLAIMED before anything is written, so two admins pressing Approve together
 * cannot both apply it; and a failed write hands the claim back. The database
 * is a recording mock — this is about order and refusals, not SQL.
 */

const listDayEntriesForDisplay = vi.fn()
vi.mock('@/features/worklog/entry-queries', () => ({
  listDayEntriesForDisplay: (...args: unknown[]) => listDayEntriesForDisplay(...args),
}))
const syncAutoScore = vi.fn()
vi.mock('@/features/worklog/auto-score-sync', () => ({
  syncAutoScore: (...args: unknown[]) => syncAutoScore(...args),
}))

type Update = { values: Record<string, unknown>; awaited: boolean }
const updates: Update[] = []
let claimRows: { id: string }[] = []
const batch = vi.fn()

vi.mock('@/db', () => {
  function updateBuilder() {
    const record: Update = { values: {}, awaited: false }
    updates.push(record)
    const builder = {
      set(values: Record<string, unknown>) {
        record.values = values
        return builder
      },
      where() {
        return builder
      },
      returning: async () => claimRows,
      // The claim-revert is awaited without .returning(); entry edits are
      // handed to db.batch un-awaited.
      then(resolve: (value: unknown) => void) {
        record.awaited = true
        resolve(undefined)
      },
    }
    return builder
  }
  return {
    db: {
      select: () => ({
        from: () => ({
          where: async () => [{ id: '00000000-0000-4000-8000-00000000aaaa', name: 'Solar Sim' }],
        }),
      }),
      update: () => updateBuilder(),
      insert: () => ({ values: (values: unknown) => ({ kind: 'insert', values }) }),
      batch: (...args: unknown[]) => batch(...args),
    },
  }
})

const { applyApprovedDayChange } = await import('./day-change-server')

const OWNER = '00000000-0000-4000-8000-000000000001'
const ADMIN = '00000000-0000-4000-8000-0000000000ad'
const APP = '00000000-0000-4000-8000-00000000aaaa'
const ENTRY = '00000000-0000-4000-8000-0000000000e1'
const DAY = '2026-12-28'

const existing = {
  id: ENTRY, minutes: 60, category: 'meeting' as const, appId: APP, taskId: null,
  billable: true, note: 'Standup', appName: 'Solar Sim', taskTitle: null,
}
const added = { ...existing, id: null, minutes: 120, category: 'support' as const, note: 'Client call' }

function request(overrides: Partial<{ before: unknown; after: unknown; requesterId: string }> = {}) {
  return {
    id: 'request-1',
    requesterId: overrides.requesterId ?? OWNER,
    entityLabel: 'work log for 28 Dec 2026',
    appId: null,
    operation: 'edit',
    payload: {
      before: overrides.before ?? { userId: OWNER, day: DAY, entries: [existing] },
      after: overrides.after ?? { userId: OWNER, day: DAY, entries: [existing, added] },
    },
  }
}

const claimUpdate = () => updates.find((u) => u.values.status === 'approved')
const revertUpdate = () => updates.find((u) => u.values.status === 'pending')

beforeEach(() => {
  updates.length = 0
  claimRows = [{ id: 'request-1' }]
  batch.mockReset().mockResolvedValue([])
  syncAutoScore.mockReset().mockResolvedValue(undefined)
  listDayEntriesForDisplay.mockReset().mockResolvedValue([existing])
})

describe('refusals, with nothing written', () => {
  it('a request for somebody else\'s day', async () => {
    const res = await applyApprovedDayChange(request({ requesterId: ADMIN }), ADMIN, null)
    expect(res).toEqual({ ok: false, message: 'This request cannot be applied' })
    expect(claimUpdate()).toBeUndefined()
    expect(batch).not.toHaveBeenCalled()
  })

  it('a request whose before and after name different days', async () => {
    const res = await applyApprovedDayChange(
      request({ after: { userId: OWNER, day: '2026-12-27', entries: [existing, added] } }),
      ADMIN,
      null,
    )
    expect(res.ok).toBe(false)
    expect(batch).not.toHaveBeenCalled()
  })

  it('a payload that cannot be read', async () => {
    const res = await applyApprovedDayChange({ ...request(), payload: { nonsense: true } }, ADMIN, null)
    expect(res).toEqual({ ok: false, message: 'This request cannot be read' })
  })

  it('a day that changed since the request was filed', async () => {
    listDayEntriesForDisplay.mockResolvedValue([{ ...existing, minutes: 90 }])
    const res = await applyApprovedDayChange(request(), ADMIN, null)
    expect(res).toEqual({ ok: false, message: 'Cannot approve — that day changed since this was requested' })
    expect(claimUpdate()).toBeUndefined()
    expect(batch).not.toHaveBeenCalled()
  })

  it('a request that changes nothing', async () => {
    const res = await applyApprovedDayChange(
      request({ after: { userId: OWNER, day: DAY, entries: [existing] } }),
      ADMIN,
      null,
    )
    expect(res).toEqual({ ok: false, message: 'This request changes nothing' })
    expect(batch).not.toHaveBeenCalled()
  })
})

describe('two admins, one request', () => {
  it('the second Approve loses the claim and writes nothing', async () => {
    claimRows = []
    const res = await applyApprovedDayChange(request(), ADMIN, null)
    expect(res).toEqual({ ok: false, message: 'Somebody already decided that one' })
    expect(batch).not.toHaveBeenCalled()
    expect(syncAutoScore).not.toHaveBeenCalled()
  })
})

describe('approving', () => {
  it('claims first, then writes the entry and the audit row in one batch, then re-scores the day', async () => {
    const res = await applyApprovedDayChange(request(), ADMIN, 'Looks right')
    expect(res).toEqual({ ok: true })
    expect(claimUpdate()?.values).toMatchObject({ status: 'approved', reviewerId: ADMIN, reviewNote: 'Looks right' })
    expect(batch).toHaveBeenCalledTimes(1)
    const statements = batch.mock.calls[0][0] as { kind?: string; values?: Record<string, unknown> }[]
    // One new entry + the activity row; the unchanged entry is not touched.
    expect(statements).toHaveLength(2)
    expect(statements[0].values).toMatchObject({ userId: OWNER, day: DAY, minutes: 120, category: 'support' })
    expect(syncAutoScore).toHaveBeenCalledWith(OWNER, DAY)
  })

  it('a removed entry is soft-deleted, never hard-deleted', async () => {
    await applyApprovedDayChange(request({ after: { userId: OWNER, day: DAY, entries: [] } }), ADMIN, null)
    const softDelete = updates.find((u) => 'deletedAt' in u.values)
    expect(softDelete?.values.deletedAt).toBeInstanceOf(Date)
  })

  it('a failed write hands the claim back and reports the failure', async () => {
    batch.mockRejectedValue(new Error('connection lost'))
    await expect(applyApprovedDayChange(request(), ADMIN, null)).rejects.toThrow('connection lost')
    expect(revertUpdate()?.values).toMatchObject({ status: 'pending', reviewerId: null })
    expect(revertUpdate()?.awaited).toBe(true)
    expect(syncAutoScore).not.toHaveBeenCalled()
  })
})
