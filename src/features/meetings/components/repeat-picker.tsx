'use client'

import * as React from 'react'
import { Repeat } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { describeRule } from '@/features/meetings/recurrence'
import { buildRule, everyDay, localParts, type RepeatInput } from '@/features/meetings/series-rule'

/**
 * The Repeat picker, built like a phone alarm.
 *
 * An on/off switch, OFF by default — a meeting is one-off unless someone turns
 * it on. ON = EVERY DAY from the meeting's date. Day / Week / Month / Year are
 * FILTERS that combine: each starts with every circle ticked (no filter), and
 * Custom clears its circles so only the ticked ones stay. Changing several
 * applies them all together (Mon–Fri AND not May…).
 *   Day   → weekdays
 *   Week  → 1st–4th and Last week of the month
 *   Month → months
 *   Year  → the meeting's year and the four after it
 * A dot on an option shows it is filtered. No saved patterns. The day the
 * meeting is scheduled on is always a meeting: if it is not a ticked day it is
 * made as a one-off, and only the ticked days repeat.
 * Studio holidays are always skipped — said in the sentence, not a switch.
 */

type Tab = 'days' | 'weeks' | 'months' | 'years'

const TABS: { value: Tab; label: string }[] = [
  { value: 'days', label: 'Day' },
  { value: 'weeks', label: 'Week' },
  { value: 'months', label: 'Month' },
  { value: 'years', label: 'Year' },
]
// Monday first, as a Sri Lankan week is read. Values are JS weekdays (0 = Sun).
const DAYS = [
  { value: 1, short: 'M', name: 'Monday' },
  { value: 2, short: 'T', name: 'Tuesday' },
  { value: 3, short: 'W', name: 'Wednesday' },
  { value: 4, short: 'T', name: 'Thursday' },
  { value: 5, short: 'F', name: 'Friday' },
  { value: 6, short: 'S', name: 'Saturday' },
  { value: 0, short: 'S', name: 'Sunday' },
]
const WEEKS = ['1st', '2nd', '3rd', '4th', 'Last'].map((short, i) => ({
  value: i + 1,
  short,
  name: `${short} week of the month`,
}))
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]
const MONTHS = MONTH_SHORT.map((short, i) => ({ value: i + 1, short, name: MONTH_NAMES[i] }))
const YEARS_SHOWN = 5

type Choice = { value: number; short: string; name: string }

function yearChoices(start: Date): Choice[] {
  const year = Number(localParts(start).date.slice(0, 4))
  return Array.from({ length: YEARS_SHOWN }, (_, i) => ({ value: year + i, short: String(year + i), name: String(year + i) }))
}

/** A round toggle: outlined when off, filled when on. */
function Circle({
  on,
  label,
  onClick,
  children,
}: {
  on: boolean
  label: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'flex h-8 min-w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border px-2 text-xs font-medium tabular-nums outline-none transition-colors',
        'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
        on
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-border bg-background text-foreground hover:border-primary/60 hover:bg-primary/10',
      )}
    >
      {children}
    </button>
  )
}

const pill = (active: boolean) =>
  cn(
    'relative cursor-pointer rounded-md border px-3 py-1 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
    active ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background hover:bg-muted',
  )

export function RepeatPicker({
  value,
  onChange,
  start,
  end,
}: {
  /** null = does not repeat. */
  value: RepeatInput | null
  onChange: (next: RepeatInput | null) => void
  start: Date
  end: Date
}) {
  const [tab, setTab] = React.useState<Tab>('days')
  const startDate = localParts(start).date
  const years = yearChoices(start)

  const choices: Record<Tab, Choice[]> = { days: DAYS, weeks: WEEKS, months: MONTHS, years }
  /** The ticked values of a filter; years = null means all of them. */
  const ticked = (t: Tab): number[] =>
    !value ? [] : t === 'years' ? (value.years ?? years.map((y) => y.value)) : value[t]
  /** A filter is custom when not every circle is ticked. */
  const isCustom = (t: Tab) => choices[t].some((c) => !ticked(t).includes(c.value))

  function setTicked(t: Tab, next: number[]) {
    if (!value) return
    if (t === 'years') {
      // Every shown year ticked = any year, so it never quietly ends.
      const all = years.every((y) => next.includes(y.value))
      onChange({ ...value, years: all ? null : next })
    } else onChange({ ...value, [t]: next })
  }

  function toggleCustom() {
    // On: clear the circles so the person ticks only what they want. Off: all.
    setTicked(tab, isCustom(tab) ? choices[tab].map((c) => c.value) : [])
  }

  function toggle(v: number) {
    const now = ticked(tab)
    setTicked(tab, now.includes(v) ? now.filter((x) => x !== v) : [...now, v])
  }

  const preview = React.useMemo(() => {
    if (!value) return null
    if (value.days.length === 0) return { ok: false as const, message: 'Tick at least one day' }
    if (value.weeks.length === 0) return { ok: false as const, message: 'Tick at least one week' }
    if (value.months.length === 0) return { ok: false as const, message: 'Tick at least one month' }
    if (value.years && value.years.length === 0) return { ok: false as const, message: 'Tick at least one year' }
    const built = buildRule(value, start, end)
    if (!built.ok) return built
    // The scheduled day is always a meeting; say so when it is not a ticked one.
    const extra = built.firstDate !== localParts(start).date ? ' The day you picked is kept as a one-off meeting.' : ''
    return { ok: true as const, text: describeRule(built.rule), extra }
  }, [value, start, end])

  return (
    <fieldset className="flex flex-col gap-3 rounded-lg border border-border p-3">
      <legend className="sr-only">Repeat</legend>
      <label className="flex cursor-pointer items-center justify-between gap-2 text-sm font-medium">
        <span className="flex items-center gap-1.5">
          <Repeat className="size-3.5" aria-hidden />
          Repeat
        </span>
        <Switch
          checked={value !== null}
          onCheckedChange={(on) => {
            setTab('days')
            onChange(on ? everyDay() : null)
          }}
          aria-label="Repeat this meeting"
        />
      </label>

      {value ? (
        <>
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Repeat filters">
            {TABS.map((t) => (
              <button
                key={t.value}
                type="button"
                role="tab"
                aria-selected={tab === t.value}
                onClick={() => setTab(t.value)}
                className={pill(tab === t.value)}
              >
                {t.label}
                {isCustom(t.value) ? (
                  <>
                    <span
                      className="absolute -top-1 -right-1 size-2 rounded-full bg-amber-500 ring-2 ring-background"
                      aria-hidden
                    />
                    <span className="sr-only"> (custom)</span>
                  </>
                ) : null}
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-1.5" role="tabpanel">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                {isCustom(tab) ? 'Only the ticked ones' : 'All ticked — no limit'}
              </span>
              <button type="button" aria-pressed={isCustom(tab)} onClick={toggleCustom} className={pill(isCustom(tab))}>
                Custom
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {choices[tab].map((c) => (
                <Circle key={c.value} on={ticked(tab).includes(c.value)} label={c.name} onClick={() => toggle(c.value)}>
                  {c.short}
                </Circle>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs text-muted-foreground">Ends</span>
            <div className="flex flex-wrap items-center gap-2 text-sm" aria-label="Ends">
              {(['never', 'on', 'after'] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={value.ends.kind === kind}
                  onClick={() =>
                    onChange({
                      ...value,
                      ends: kind === 'never' ? { kind } : kind === 'on' ? { kind, date: startDate } : { kind, count: 10 },
                    })
                  }
                  className={pill(value.ends.kind === kind)}
                >
                  {kind === 'never' ? 'Never' : kind === 'on' ? 'On date' : 'After'}
                </button>
              ))}
              {value.ends.kind === 'on' ? (
                <Input
                  type="date"
                  aria-label="Last date"
                  value={value.ends.date}
                  min={startDate}
                  onChange={(e) => onChange({ ...value, ends: { kind: 'on', date: e.target.value } })}
                  className="h-8 w-40"
                />
              ) : null}
              {value.ends.kind === 'after' ? (
                <span className="flex items-center gap-1.5">
                  <Input
                    type="number"
                    inputMode="numeric"
                    aria-label="Number of meetings"
                    min={1}
                    max={500}
                    value={value.ends.count}
                    onChange={(e) =>
                      onChange({ ...value, ends: { kind: 'after', count: Math.max(1, Math.min(500, Number(e.target.value) || 1)) } })
                    }
                    className="h-8 w-20"
                  />
                  <span>times</span>
                </span>
              ) : null}
            </div>
          </div>

          <p aria-live="polite" className={cn('text-xs', preview && !preview.ok ? 'text-destructive' : 'text-muted-foreground')}>
            {preview ? (preview.ok ? `${preview.text}. Holidays are skipped.${preview.extra}` : preview.message) : null}
          </p>
        </>
      ) : null}
    </fieldset>
  )
}
