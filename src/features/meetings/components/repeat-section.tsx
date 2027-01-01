'use client'

import { useEffect, useState, useTransition } from 'react'
import { RepeatIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { changeRepeat, getSeriesInfo, stopRepeating, type SeriesInfo } from '@/features/meetings/series-actions'
import { repeatFromRule, type RepeatInput } from '@/features/meetings/series-rule'
import { formatBusinessTime, formatBusinessWeekdayDayMonth } from '@/features/people/format-instant'
import { RepeatPicker } from '@/features/meetings/components/repeat-picker'

/**
 * The repeat line inside a meeting's detail panel: what the series does, when
 * it next meets, and — for people allowed to manage it — Change repeat.
 * Cancelling lives in the panel's Cancel meeting button (only this day, or
 * this and all later repeats). Past meetings never change.
 * Renders nothing for a one-off meeting, so the panel looks as it did before.
 */

export type SeriesState = { info: SeriesInfo | null; hasStarted: boolean }

/** The repeat info for a meeting — one read, shared by the panel's parts. */
export function useSeriesInfo(meetingId: string, startsAt: Date): SeriesState {
  const [state, setState] = useState<SeriesState>({ info: null, hasStarted: false })
  useEffect(() => {
    let live = true
    getSeriesInfo(meetingId).then((result) => {
      if (!live || !result.ok) return
      // Read when the info arrives, not during render (Date.now is impure).
      setState({ info: result.data, hasStarted: startsAt.getTime() <= Date.now() })
    })
    return () => {
      live = false
    }
  }, [meetingId, startsAt])
  return state
}

export function RepeatSection({
  meetingId,
  startsAt,
  endsAt,
  series,
  onChanged,
}: {
  meetingId: string
  startsAt: Date
  endsAt: Date
  series: SeriesState
  /** Called after a change, so the panel can close (this meeting may be gone). */
  onChanged?: () => void
}) {
  const { info, hasStarted } = series
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<RepeatInput | null>(null)
  const [pending, startTransition] = useTransition()

  if (!info) return null

  function openChange() {
    if (!info) return
    setDraft(repeatFromRule(info.rule))
    setEditing(true)
  }

  function saveChange() {
    if (!draft) return
    startTransition(async () => {
      const result = await changeRepeat({
        meetingId,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        repeat: draft,
      })
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      toast.success(result.data.calendarWarning ?? `Repeat changed — ${result.data.summary}`)
      setEditing(false)
      onChanged?.()
    })
  }

  function stop() {
    startTransition(async () => {
      const result = await stopRepeating(meetingId)
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      toast.success(
        result.data.calendarWarning ??
          `Stopped repeating — ${result.data.removed} upcoming meeting${result.data.removed === 1 ? '' : 's'} moved to Trash`,
      )
      onChanged?.()
    })
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
      <div className="flex items-start gap-2">
        <RepeatIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="flex flex-col gap-0.5 text-sm">
          <span>{info.summary}. Holidays are skipped.</span>
          {info.nextStartsAt ? (
            <span className="text-xs text-muted-foreground">
              Next: {formatBusinessWeekdayDayMonth(new Date(info.nextStartsAt))} at{' '}
              {formatBusinessTime(new Date(info.nextStartsAt))}
            </span>
          ) : null}
        </div>
      </div>

      {info.canChange && !hasStarted ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={openChange} disabled={pending}>
            Change repeat
          </Button>
        </div>
      ) : null}

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Change repeat</DialogTitle>
            <DialogDescription>Applies to this meeting and the ones after it. Past meetings stay as they are.</DialogDescription>
          </DialogHeader>
          <RepeatPicker value={draft} onChange={setDraft} start={startsAt} end={endsAt} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditing(false)} disabled={pending}>
              Cancel
            </Button>
            {draft ? (
              <Button type="button" onClick={saveChange} disabled={pending}>
                {pending ? 'Saving…' : 'Save repeat'}
              </Button>
            ) : (
              <Button
                type="button"
                onClick={() => {
                  setEditing(false)
                  stop()
                }}
                disabled={pending}
              >
                Stop repeating
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
