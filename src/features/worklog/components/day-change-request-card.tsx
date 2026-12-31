'use client'

import { useState, useTransition } from 'react'
import { LockIcon, PlusIcon, Trash2Icon, Undo2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  ENTRY_CATEGORIES,
  formatHours,
  OTHER_PROJECT,
  OTHER_PROJECT_LABEL,
  validateEntry,
  type EntryCategory,
} from '@/features/worklog/entries'
import { parseDuration } from '@/features/worklog/entry-language'
import { CATEGORY_LABEL } from '@/features/worklog/components/entry-grammar-help'
import type { WorklogEntryRow } from '@/features/worklog/entry-queries'
import type { ProposedEntry } from '@/features/worklog/day-change-request'
import { requestDayChange } from '@/features/worklog/day-change-request-actions'
import { withdrawChangeRequest } from '@/features/admin/change-request-actions'
import { lockTimeLabel } from '@/features/worklog/worklog-lock'
import { cn } from '@/lib/utils'

/**
 * A LOCKED day's only door (worklog-lock.ts): propose the day as it should be,
 * say why, and an admin approves or rejects it. Nothing changes until then.
 *
 * The editor starts from the day as recorded. Every row can be changed or
 * removed and new rows added; the server re-checks everything with the same
 * rules as a direct save (day-change-request-actions.ts).
 *
 * A NEW ROW CANNOT BE A TASK ENTRY — picking a task needs the task list and
 * its rules, which live in the hours card. An existing task row keeps its
 * task. Time on a task can be added as Review/Support/Other on the project.
 */

const NO_APP = '__none__'

type Row = {
  key: string
  id: string | null
  hours: string
  category: EntryCategory
  appId: string | null
  appName: string | null
  taskId: string | null
  taskTitle: string | null
  billable: boolean
  note: string
  removed: boolean
}

let nextKey = 0
function rowFrom(entry: WorklogEntryRow): Row {
  return {
    key: `r${(nextKey += 1)}`,
    id: entry.id,
    // Minutes always survive the round trip; hours text might not (see
    // editableDuration in day-hours-card.tsx).
    hours: parseDuration(formatHours(entry.minutes)) === entry.minutes ? formatHours(entry.minutes) : `${entry.minutes}m`,
    category: entry.category,
    appId: entry.appId,
    appName: entry.appName,
    taskId: entry.taskId,
    taskTitle: entry.taskTitle,
    billable: entry.billable,
    note: entry.note ?? '',
    removed: false,
  }
}

function blankRow(): Row {
  return {
    key: `r${(nextKey += 1)}`,
    id: null,
    hours: '',
    category: 'other',
    appId: null,
    appName: null,
    taskId: null,
    taskTitle: null,
    billable: false,
    note: '',
    removed: false,
  }
}

export function DayChangeRequestCard({
  day,
  entries,
  apps,
  pending,
}: {
  day: string
  entries: WorklogEntryRow[]
  apps: { id: string; name: string }[]
  /** The request already waiting for this day, if any. */
  pending: { id: string; sentOn: string; reason: string } | null
}) {
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<Row[]>([])
  const [reason, setReason] = useState('')
  const [busy, startTransition] = useTransition()

  const start = () => {
    setRows(entries.length > 0 ? entries.map(rowFrom) : [blankRow()])
    setReason('')
    setOpen(true)
  }
  const patch = (key: string, change: Partial<Row>) =>
    setRows((list) => list.map((r) => (r.key === key ? { ...r, ...change } : r)))

  /** The rows as the server will read them, or the first problem. */
  function build(): { entries: ProposedEntry[] } | { problem: string } {
    const out: ProposedEntry[] = []
    for (const [i, row] of rows.entries()) {
      if (row.removed) continue
      const minutes = parseDuration(row.hours)
      if (minutes === null || minutes <= 0) return { problem: `Row ${i + 1}: enter the time, like 2h or 30m` }
      const entry: ProposedEntry = {
        id: row.id,
        minutes,
        category: row.category,
        appId: row.appId,
        taskId: row.category === 'task' ? row.taskId : null,
        billable: row.billable,
        note: row.note.trim() || null,
        appName: row.appId ? (apps.find((a) => a.id === row.appId)?.name ?? row.appName) : null,
        taskTitle: row.category === 'task' ? row.taskTitle : null,
      }
      const valid = validateEntry(entry, { requireAppForTask: false, requireAppForWork: true })
      if (!valid.ok) return { problem: `Row ${i + 1}: ${valid.message}` }
      out.push(entry)
    }
    if (reason.trim().length < 3) return { problem: 'Say why the day needs changing' }
    return { entries: out }
  }

  function submit() {
    const built = build()
    if ('problem' in built) {
      toast.error(built.problem)
      return
    }
    startTransition(async () => {
      try {
        const res = await requestDayChange({ day, entries: built.entries, reason: reason.trim() })
        if (!res.ok) {
          toast.error(res.error)
          return
        }
        toast.success('Request sent — an admin will approve or reject it')
        setOpen(false)
      } catch {
        toast.error('Something went wrong. Please try again.')
      }
    })
  }

  function withdraw(id: string) {
    startTransition(async () => {
      try {
        const res = await withdrawChangeRequest({ id })
        if (!res.ok) toast.error(res.error)
        else toast.success('Request withdrawn')
      } catch {
        toast.error('Something went wrong. Please try again.')
      }
    })
  }

  return (
    <section
      aria-label="Locked day"
      className="flex flex-col gap-3 rounded-xl border border-warning/40 bg-warning/5 p-3 text-sm"
    >
      <div className="flex items-start gap-2">
        <LockIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
        <p>
          <span className="font-medium">This day is locked</span>
          <span className="text-muted-foreground">
            {' '}
            — work logs close at {lockTimeLabel(day)}. To change it, send a request; an admin
            approves it before anything changes.
          </span>
        </p>
      </div>

      {pending ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/60 px-3 py-2">
          <p className="text-xs">
            <span className="font-medium">Your request is waiting for an admin</span>
            <span className="text-muted-foreground"> (sent {pending.sentOn}): {pending.reason}</span>
          </p>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => withdraw(pending.id)}>
            Withdraw
          </Button>
        </div>
      ) : !open ? (
        <div>
          <Button size="sm" onClick={start}>
            Request a change
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <ul className="flex flex-col gap-2">
            {rows.map((row, i) => {
              const label = `row ${i + 1}`
              return (
                <li
                  key={row.key}
                  className={cn(
                    'flex flex-wrap items-center gap-1.5 rounded-lg border border-border/60 bg-background/70 p-2',
                    row.removed && 'opacity-50',
                  )}
                >
                  <Input
                    value={row.hours}
                    onChange={(e) => patch(row.key, { hours: e.target.value })}
                    placeholder="2h"
                    aria-label={`Time for ${label}`}
                    className="h-7 w-16 text-xs"
                    disabled={row.removed}
                  />
                  {row.category === 'task' ? (
                    <span className="rounded bg-muted px-2 py-1 text-xs">
                      Task{row.taskTitle ? `: ${row.taskTitle}` : ''}
                    </span>
                  ) : (
                    <>
                      <Select
                        value={row.category}
                        onValueChange={(value) => patch(row.key, { category: value as EntryCategory })}
                        disabled={row.removed}
                      >
                        <SelectTrigger size="sm" aria-label={`Kind for ${label}`} className="h-7 w-28 text-xs">
                          <SelectValue>
                            {(value: string) => CATEGORY_LABEL[value as EntryCategory] ?? 'Kind'}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {ENTRY_CATEGORIES.filter((c) => c !== 'task').map((c) => (
                            <SelectItem key={c} value={c}>
                              {CATEGORY_LABEL[c]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Select
                        value={row.appId ?? NO_APP}
                        onValueChange={(value) =>
                          patch(row.key, { appId: value === NO_APP ? null : (value as string) })
                        }
                        disabled={row.removed}
                      >
                        <SelectTrigger size="sm" aria-label={`Project for ${label}`} className="h-7 w-36 text-xs">
                          <SelectValue>
                            {(value: string) =>
                              value === NO_APP
                                ? 'No project'
                                : value === OTHER_PROJECT
                                  ? OTHER_PROJECT_LABEL
                                  : (apps.find((a) => a.id === value)?.name ?? row.appName ?? 'Project')
                            }
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NO_APP}>No project</SelectItem>
                          {apps.map((a) => (
                            <SelectItem key={a.id} value={a.id}>
                              {a.name}
                            </SelectItem>
                          ))}
                          <SelectItem value={OTHER_PROJECT}>{OTHER_PROJECT_LABEL}</SelectItem>
                        </SelectContent>
                      </Select>
                    </>
                  )}
                  <Input
                    value={row.note}
                    onChange={(e) => patch(row.key, { note: e.target.value })}
                    placeholder="What it was"
                    aria-label={`Note for ${label}`}
                    className="h-7 min-w-40 flex-1 text-xs"
                    disabled={row.removed}
                  />
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={row.removed ? `Keep ${label}` : `Remove ${label}`}
                    onClick={() =>
                      row.id === null
                        ? setRows((list) => list.filter((r) => r.key !== row.key))
                        : patch(row.key, { removed: !row.removed })
                    }
                  >
                    {row.removed ? <Undo2Icon aria-hidden /> : <Trash2Icon aria-hidden />}
                  </Button>
                </li>
              )
            })}
          </ul>
          <div>
            <Button size="sm" variant="outline" onClick={() => setRows((list) => [...list, blankRow()])}>
              <PlusIcon aria-hidden />
              Add entry
            </Button>
          </div>
          <label className="flex flex-col gap-1 text-xs">
            <span className="font-medium">Why does this day need changing?</span>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="For example: forgot to log the afternoon support call"
              maxLength={500}
              rows={2}
            />
          </label>
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} onClick={submit}>
              {busy ? 'Sending…' : 'Send request'}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}
