import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/db'
import { liveApps, liveTasks } from '@/db/live'
import { activityLog, changeRequests, worklogEntries } from '@/db/schema'
import { listDayEntriesForDisplay } from '@/features/worklog/entry-queries'
import {
  DAY_CHANGE_ENTITY,
  dayChangePayloadSchema,
  isEmptyPlan,
  planDayChange,
  sameEntries,
  type ProposedEntry,
  type SnapshotEntry,
} from '@/features/worklog/day-change-request'
import { syncAutoScore } from '@/features/worklog/auto-score-sync'

/**
 * The database half of a work-log day change request: reading a day as a
 * snapshot, and applying an approved request. The approve/reject actions in
 * admin/change-request-actions.ts call `applyApprovedDayChange` for requests
 * of entity type 'worklog_day'; everything else there is unchanged.
 *
 * THE WORDS STAY THE PERSON'S. Work-log writes are self-only (entry-actions.ts)
 * — no seat writes somebody else's log. An approval does not break that: every
 * entry it writes is exactly what the person themselves proposed, and the
 * admin only decides whether it goes in.
 */

/** A day's live entries in the shape a request stores and compares. */
export async function readDaySnapshot(userId: string, day: string): Promise<SnapshotEntry[]> {
  const rows = await listDayEntriesForDisplay(userId, day)
  return rows.map((r) => ({
    id: r.id,
    minutes: r.minutes,
    category: r.category,
    appId: r.appId,
    taskId: r.taskId,
    billable: r.billable,
    note: r.note,
    appName: r.appName,
    taskTitle: r.taskTitle,
  }))
}

/**
 * Task entries take their project from the task, as on a direct save — never
 * from the request. Returns the entries with appId set, or the reason one
 * cannot be applied.
 */
export async function resolveTaskProjects(
  entries: ProposedEntry[],
): Promise<{ ok: true; entries: ProposedEntry[] } | { ok: false; message: string }> {
  const taskIds = [...new Set(entries.filter((e) => e.category === 'task').map((e) => e.taskId))]
  if (taskIds.some((id) => !id)) return { ok: false, message: 'A task entry has no task' }
  const tasks = taskIds.length
    ? await db
        .select({ id: liveTasks.id, appId: liveTasks.appId, title: liveTasks.title })
        .from(liveTasks)
        .where(inArray(liveTasks.id, taskIds as string[]))
    : []
  const taskOf = new Map(tasks.map((t) => [t.id, t]))
  const out: ProposedEntry[] = []
  for (const entry of entries) {
    if (entry.category !== 'task') {
      out.push({ ...entry, taskId: null, taskTitle: null })
      continue
    }
    const task = taskOf.get(entry.taskId as string)
    if (!task) return { ok: false, message: 'A task in this request no longer exists' }
    if (task.appId === null) return { ok: false, message: 'A task in this request is not linked to a project' }
    out.push({ ...entry, appId: task.appId, taskTitle: task.title })
  }

  /* NAMES FROM THE DATABASE, never from the browser. The admin decides on
     what the inbox says, so a project or task name the client typed could
     dress an entry up as something it is not. */
  const appIds = [...new Set(out.map((e) => e.appId).filter((id): id is string => id !== null))]
  const apps = appIds.length
    ? await db.select({ id: liveApps.id, name: liveApps.name }).from(liveApps).where(inArray(liveApps.id, appIds))
    : []
  const nameOf = new Map(apps.map((a) => [a.id, a.name]))
  return {
    ok: true,
    entries: out.map((e) => ({ ...e, appName: e.appId ? (nameOf.get(e.appId) ?? 'Removed project') : null })),
  }
}

/** The person's pending request for this day, if any. */
export async function pendingDayRequest(
  userId: string,
  day: string,
): Promise<{ id: string; createdAt: Date; reason: string } | null> {
  const [row] = await db
    .select({ id: changeRequests.id, createdAt: changeRequests.createdAt, reason: changeRequests.reason })
    .from(changeRequests)
    .where(
      and(
        eq(changeRequests.entityType, DAY_CHANGE_ENTITY),
        eq(changeRequests.requesterId, userId),
        eq(changeRequests.status, 'pending'),
        sql`${changeRequests.payload}->'before'->>'day' = ${day}`,
      ),
    )
    .limit(1)
  return row ?? null
}

type StoredRequest = {
  id: string
  requesterId: string
  entityLabel: string
  appId: string | null
  operation: string
  payload: unknown
}

/**
 * Applies an approved day change: the request is claimed (compare-and-set),
 * then the entry inserts, edits and soft-deletes and the audit row go in ONE
 * db.batch (neon-http has no transaction). Refused, with nothing written, if the day changed since the
 * request was filed — approving it would overwrite something nobody reviewed.
 */
export async function applyApprovedDayChange(
  request: StoredRequest,
  reviewerId: string,
  reviewNote: string | null,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const parsed = dayChangePayloadSchema.safeParse(request.payload)
  if (!parsed.success) return { ok: false, message: 'This request cannot be read' }
  const { before, after } = parsed.data
  // The day and the person are the request's own, and must agree with it.
  if (before.userId !== request.requesterId || after.userId !== request.requesterId || before.day !== after.day) {
    return { ok: false, message: 'This request cannot be applied' }
  }
  const owner = request.requesterId
  const day = before.day

  const current = await readDaySnapshot(owner, day)
  if (!sameEntries(before.entries, current)) {
    return { ok: false, message: 'Cannot approve — that day changed since this was requested' }
  }

  const resolved = await resolveTaskProjects(after.entries)
  if (!resolved.ok) return resolved
  const plan = planDayChange(current, resolved.entries)
  if (!plan) return { ok: false, message: 'Cannot approve — that day changed since this was requested' }
  if (isEmptyPlan(plan)) return { ok: false, message: 'This request changes nothing' }

  const now = new Date()
  const clean = (note: string | null) => (note?.trim() ? note.trim() : null)

  /* CLAIM FIRST, THEN WRITE. The status flip is compare-and-set on 'pending'
     and its result is read: two admins pressing Approve together both pass
     the checks above, and without this the second batch would insert the new
     entries a second time. Only the one whose claim landed applies anything.
     If the write then fails, the claim is handed back so the request is not
     left "approved" with nothing changed. */
  const claimed = await db
    .update(changeRequests)
    .set({ status: 'approved', reviewerId, reviewedAt: now, reviewNote, updatedAt: now })
    .where(and(eq(changeRequests.id, request.id), eq(changeRequests.status, 'pending')))
    .returning({ id: changeRequests.id })
  if (claimed.length === 0) return { ok: false, message: 'Somebody already decided that one' }

  const statements = [
    ...plan.inserts.map((e) =>
      db.insert(worklogEntries).values({
        userId: owner,
        day,
        minutes: e.minutes,
        category: e.category,
        appId: e.appId,
        taskId: e.taskId,
        billable: e.billable,
        note: clean(e.note),
        source: 'manual',
      }),
    ),
    ...plan.updates.map((e) =>
      db
        .update(worklogEntries)
        .set({
          minutes: e.minutes,
          category: e.category,
          appId: e.appId,
          taskId: e.taskId,
          billable: e.billable,
          note: clean(e.note),
          updatedAt: now,
        })
        .where(and(eq(worklogEntries.id, e.id), eq(worklogEntries.userId, owner))),
    ),
    ...plan.deletes.map((id) =>
      db
        .update(worklogEntries)
        .set({ deletedAt: now, updatedAt: now })
        .where(and(eq(worklogEntries.id, id), eq(worklogEntries.userId, owner))),
    ),
    db.insert(activityLog).values({
      actorId: reviewerId,
      verb: 'approved',
      entityType: 'change_request',
      entityId: request.id,
      entityLabel: request.entityLabel,
      appId: request.appId,
      // Counts and the day only — never an entry's note, which is what the
      // person wrote about their own day.
      metadata: {
        requesterId: owner,
        operation: request.operation,
        targetType: DAY_CHANGE_ENTITY,
        day,
        added: plan.inserts.length,
        changed: plan.updates.length,
        removed: plan.deletes.length,
        selfApproved: reviewerId === owner,
      },
    }),
  ]

  try {
    await db.batch(statements as unknown as Parameters<typeof db.batch>[0])
  } catch (error) {
    await db
      .update(changeRequests)
      .set({ status: 'pending', reviewerId: null, reviewedAt: null, reviewNote: null, updatedAt: new Date() })
      .where(and(eq(changeRequests.id, request.id), eq(changeRequests.reviewerId, reviewerId)))
    throw error
  }

  // The day's derived score follows its hours, as on any direct save. It never
  // overwrites a score the person picked themselves (auto-score-sync.ts).
  await syncAutoScore(owner, day)
  return { ok: true }
}
