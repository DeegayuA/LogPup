import { z } from 'zod'
import {
  ENTRY_CATEGORIES,
  ENTRY_MINUTES_MAX,
  ENTRY_MINUTES_MIN,
  ENTRY_NOTE_MAX,
  formatHours,
} from '@/features/worklog/entries'

/**
 * A change request for one LOCKED day of somebody's work log.
 *
 * After 9:00 am two days later a day is locked (worklog-lock.ts). To change it
 * the person proposes the WHOLE day as it should be — every entry, added,
 * changed or removed — with a reason, and an admin approves or rejects it.
 * One request per day, not per entry, so an admin reads a day the way the
 * person lived it and decides once.
 *
 * It rides on the existing change_requests table (entity type 'worklog_day',
 * entity id = the person) so it needs no migration and lands in the same
 * Approvals inbox as every other request. The payload is jsonb, so it is
 * parsed with the schemas below every time it is read — never trusted.
 *
 * PURE. No database. The actions file reads and writes; this decides.
 */

export const DAY_CHANGE_ENTITY = 'worklog_day'

/** The fields an approval writes. Display-only names travel alongside. */
const entryCore = {
  minutes: z.number().int().min(ENTRY_MINUTES_MIN).max(ENTRY_MINUTES_MAX),
  category: z.enum(ENTRY_CATEGORIES),
  appId: z.string().uuid().nullable(),
  taskId: z.string().uuid().nullable(),
  billable: z.boolean(),
  note: z.string().trim().max(ENTRY_NOTE_MAX).nullable(),
  /** Display only — what the admin reads. Never written. */
  appName: z.string().max(200).nullable().optional(),
  taskTitle: z.string().max(300).nullable().optional(),
}

export const snapshotEntrySchema = z.object({ id: z.string().uuid(), ...entryCore })
/** `id` null = a new entry; otherwise the entry it replaces. */
export const proposedEntrySchema = z.object({ id: z.string().uuid().nullable(), ...entryCore })

export type SnapshotEntry = z.infer<typeof snapshotEntrySchema>
export type ProposedEntry = z.infer<typeof proposedEntrySchema>

export const dayChangePayloadSchema = z.object({
  before: z.object({
    userId: z.string().uuid(),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    entries: z.array(snapshotEntrySchema).max(60),
  }),
  after: z.object({
    userId: z.string().uuid(),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    entries: z.array(proposedEntrySchema).max(60),
  }),
})
export type DayChangePayload = z.infer<typeof dayChangePayloadSchema>

/** The written fields only, in a fixed order, for comparing two versions. */
function core(e: Omit<ProposedEntry, 'id'>): string {
  return JSON.stringify([
    e.minutes,
    e.category,
    e.appId ?? null,
    e.taskId ?? null,
    e.billable,
    e.note?.trim() ? e.note.trim() : null,
  ])
}

/**
 * Whether the day still looks the way it did when the request was filed.
 * Compared on the written fields only — a renamed project is not a conflict.
 */
export function sameEntries(a: readonly SnapshotEntry[], b: readonly SnapshotEntry[]): boolean {
  if (a.length !== b.length) return false
  const key = (list: readonly SnapshotEntry[]) =>
    [...list].map((e) => `${e.id}:${core(e)}`).sort().join('|')
  return key(a) === key(b)
}

export type DayChangePlan = {
  inserts: ProposedEntry[]
  updates: (ProposedEntry & { id: string })[]
  deletes: string[]
}

/**
 * What applying `after` to `current` takes. Unchanged entries are left alone.
 * Returns null when `after` names an entry that is not in the day — the
 * request would be editing something that is not there.
 */
export function planDayChange(
  current: readonly SnapshotEntry[],
  after: readonly ProposedEntry[],
): DayChangePlan | null {
  const byId = new Map(current.map((e) => [e.id, e]))
  const kept = new Set<string>()
  const plan: DayChangePlan = { inserts: [], updates: [], deletes: [] }
  for (const entry of after) {
    if (entry.id === null) {
      plan.inserts.push(entry)
      continue
    }
    const was = byId.get(entry.id)
    if (!was || kept.has(entry.id)) return null
    kept.add(entry.id)
    if (core(was) !== core(entry)) plan.updates.push({ ...entry, id: entry.id })
  }
  for (const entry of current) if (!kept.has(entry.id)) plan.deletes.push(entry.id)
  return plan
}

export function isEmptyPlan(plan: DayChangePlan): boolean {
  return plan.inserts.length === 0 && plan.updates.length === 0 && plan.deletes.length === 0
}

const CATEGORY_LABEL: Record<string, string> = {
  task: 'Task',
  meeting: 'Meeting',
  review: 'Review',
  support: 'Support',
  admin: 'Admin',
  learning: 'Learning',
  other: 'Other',
}

function describe(e: Omit<ProposedEntry, 'id'>): string {
  const parts = [`${formatHours(e.minutes)} h`, CATEGORY_LABEL[e.category] ?? e.category]
  if (e.taskTitle) parts.push(e.taskTitle)
  else if (e.appName) parts.push(e.appName)
  else if (e.appId === null) parts.push('No project')
  const text = parts.join(' · ')
  return e.note?.trim() ? `${text} — ${e.note.trim()}` : text
}

/**
 * What the admin reads in the inbox: one line per change, then the day total.
 * Built from the stored payload, so it shows what was asked for, as asked.
 */
export function describeDayChange(payload: DayChangePayload): string[] {
  const plan = planDayChange(payload.before.entries, payload.after.entries)
  if (!plan) return ['This request no longer matches the day.']
  const before = new Map(payload.before.entries.map((e) => [e.id, e]))
  const lines: string[] = [
    ...plan.inserts.map((e) => `Add: ${describe(e)}`),
    ...plan.updates.map((e) => {
      const was = before.get(e.id)
      return was ? `Change: ${describe(was)}  →  ${describe(e)}` : `Change: ${describe(e)}`
    }),
    ...plan.deletes.map((id) => {
      const was = before.get(id)
      return `Remove: ${was ? describe(was) : 'an entry'}`
    }),
  ]
  const sum = (list: readonly { minutes: number }[]) => list.reduce((s, e) => s + e.minutes, 0)
  lines.push(
    `Day total: ${formatHours(sum(payload.before.entries))} h → ${formatHours(sum(payload.after.entries))} h`,
  )
  return lines
}
