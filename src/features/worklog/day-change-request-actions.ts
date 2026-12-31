'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { db } from '@/db'
import { changeRequests } from '@/db/schema'
import { ok, err, type ActionResult } from '@/lib/action-result'
import { loadActor } from '@/features/auth/actor'
import { can } from '@/features/auth/capabilities'
import { OTHER_PROJECT, storedAppId, validateEntry } from '@/features/worklog/entries'
import { WORK_DAY_PATTERN, isFutureWorkDay } from '@/features/worklog/worklog-day'
import { isDayLocked } from '@/features/worklog/worklog-lock'
import { formatDate } from '@/features/worklog/report-build'
import {
  DAY_CHANGE_ENTITY,
  isEmptyPlan,
  planDayChange,
  proposedEntrySchema,
  type DayChangePayload,
} from '@/features/worklog/day-change-request'
import {
  pendingDayRequest,
  readDaySnapshot,
  resolveTaskProjects,
} from '@/features/worklog/day-change-server'

/**
 * Asking to change a LOCKED day (see day-change-request.ts for the shape and
 * worklog-lock.ts for when a day locks).
 *
 * Only for your own day, only once it is locked (an open day is changed
 * directly), one pending request per day, and every proposed entry passes the
 * same rules a direct save does — so an admin is never asked to approve an
 * entry the form itself would have refused.
 */

// A proposed row may pick "Other project" (entries.ts); it is validated as a
// pick and stored as no project, so the saved request holds only real ids.
const proposedInput = proposedEntrySchema.extend({
  appId: z.union([z.string().uuid(), z.literal(OTHER_PROJECT)]).nullable(),
})

const input = z.object({
  day: z.string().regex(WORK_DAY_PATTERN, 'That is not a day'),
  entries: z.array(proposedInput).max(60, 'That is too many entries for one day'),
  reason: z
    .string()
    .trim()
    .min(3, 'Say why the day needs changing')
    .max(500, 'Keep the reason under 500 characters'),
})

function unexpected(context: string, error: unknown): ActionResult<never> {
  console.error(`[day-change-request] ${context}`, error)
  return err('Something went wrong — try again')
}

export async function requestDayChange(
  raw: z.input<typeof input>,
): Promise<ActionResult<{ id: string }>> {
  const actor = await loadActor()
  if (
    !actor ||
    !can(actor, 'worklog.write.own', { ownerId: actor.id }) ||
    !can(actor, 'request.create', { ownerId: actor.id })
  ) {
    return err('Not allowed')
  }

  const parsed = input.safeParse(raw)
  if (!parsed.success) return err(parsed.error.issues[0].message)
  const { day, reason } = parsed.data

  const now = new Date()
  if (isFutureWorkDay(day, now)) return err('That day has not happened yet')
  if (!isDayLocked(day, now)) return err('This day is still open — change it directly')

  // The same rules as a direct save, entry by entry.
  for (const entry of parsed.data.entries) {
    const valid = validateEntry(entry, { requireAppForTask: false, requireAppForWork: true })
    if (!valid.ok) return err(valid.message)
  }

  try {
    if (await pendingDayRequest(actor.id, day)) {
      return err('You already have a request waiting for this day — withdraw it first to send a new one')
    }

    const resolved = await resolveTaskProjects(
      parsed.data.entries.map((e) => ({ ...e, appId: storedAppId(e.appId) })),
    )
    if (!resolved.ok) return err(resolved.message)

    const before = await readDaySnapshot(actor.id, day)
    const plan = planDayChange(before, resolved.entries)
    if (!plan) return err('That day has changed — reload the page and try again')
    if (isEmptyPlan(plan)) return err('Nothing has changed yet')

    const payload: DayChangePayload = {
      before: { userId: actor.id, day, entries: before },
      after: { userId: actor.id, day, entries: resolved.entries },
    }

    const [row] = await db
      .insert(changeRequests)
      .values({
        requesterId: actor.id,
        entityType: DAY_CHANGE_ENTITY,
        // The person whose day it is — the request's subject.
        entityId: actor.id,
        entityLabel: `work log for ${formatDate(day)}`,
        operation: 'edit',
        payload,
        reason,
        appId: null,
      })
      .returning({ id: changeRequests.id })

    revalidatePath('/worklog')
    revalidatePath('/admin', 'layout')
    return ok({ id: row.id })
  } catch (error) {
    return unexpected('requestDayChange', error)
  }
}
