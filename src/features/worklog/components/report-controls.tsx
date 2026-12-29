'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useMemo, useTransition } from 'react'
import { ChevronLeftIcon, ChevronRightIcon, FileDown, Printer, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'
import {
  CLEAR_REPORT_FILTERS,
  REPORT_GROUPS,
  REPORT_GROUP_LABEL,
  REPORT_PERIODS,
  REPORT_PERIOD_LABEL,
  REPORT_TYPES,
  REPORT_TYPE_HINT,
  REPORT_TYPE_LABEL,
  reportCsvHref,
  reportHref,
  activeFilterCount,
  reportPrintHref,
  type ReportParams,
  type ReportWindow,
} from '@/features/worklog/report-params'
import type { ReportFilterOption } from '@/features/worklog/report-queries'
import { COMPANIES } from '@/features/worklog/companies'
import { isYearSummary } from '@/features/worklog/report-year'

/**
 * The /reports control bar, kept to one row of plain choices: which report,
 * which period, which company, who and which project, then export. Every control writes the
 * URL, so the page stays a server component and a report is a link.
 *
 * FILTERS LEFT ON. Because the URL keeps them, a person or project picked for
 * one report used to ride along into the next. So: changing report resets
 * person and project (company stays — it is who you report on), a filter that
 * is on gets a coloured border, and "Clear filters" appears while any is on.
 */

/** Select needs a non-empty sentinel for "no filter". */
const ALL = 'all'

type Item = { value: string; label: string }

function ChoiceSelect({
  label,
  value,
  items,
  onChange,
  className,
  active = false,
}: {
  label: string
  value: string
  items: Item[]
  onChange: (value: string) => void
  className?: string
  /** A filter narrowing the report: drawn so it is hard to miss. */
  active?: boolean
}) {
  return (
    <Select
      value={value}
      items={items}
      onValueChange={(next) => {
        if (typeof next === 'string' && next !== value) onChange(next)
      }}
    >
      <SelectTrigger
        aria-label={label}
        data-active={active || undefined}
        className={cn(
          'pointer-coarse:min-h-11',
          active && 'border-primary bg-primary/5 font-medium',
          className,
        )}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function ReportControls({
  params,
  window,
  periodLabel,
  people,
  projects,
}: {
  params: ReportParams
  window: ReportWindow
  periodLabel: string
  people: ReportFilterOption[]
  projects: ReportFilterOption[]
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const go = (patch: Partial<ReportParams>) =>
    startTransition(() => router.push(reportHref(params, patch)))
  const filtersOn = activeFilterCount(params)

  const typeItems = useMemo(
    () => REPORT_TYPES.map((type) => ({ value: type, label: REPORT_TYPE_LABEL[type] })),
    [],
  )
  const groupItems = useMemo(
    () => REPORT_GROUPS.map((group) => ({ value: group, label: REPORT_GROUP_LABEL[group] })),
    [],
  )
  const companyItems = useMemo(
    () => [{ value: ALL, label: 'All companies' }, ...COMPANIES.map((c) => ({ value: c.id, label: c.name }))],
    [],
  )
  const personItems = useMemo(
    () => [{ value: ALL, label: 'All people' }, ...people.map((p) => ({ value: p.id, label: p.name }))],
    [people],
  )
  const projectItems = useMemo(
    () => [
      { value: ALL, label: 'All projects' },
      ...projects.map((p) => ({ value: p.id, label: p.name })),
    ],
    [projects],
  )

  return (
    <div className={cn('flex flex-col gap-3', pending && 'opacity-60')}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <ChoiceSelect
          label="Report"
          value={params.type}
          items={typeItems}
          // A new report starts on all people and all projects, so a pick
          // made for the last report is not silently carried over. Company
          // and period stay.
          onChange={(type) =>
            go({ type: type as ReportParams['type'], person: null, app: null })
          }
          className="min-w-52 font-medium"
        />

        {params.type === 'hours' ? (
          <ChoiceSelect
            label="Group by"
            value={params.group}
            items={groupItems.map((item) => ({ ...item, label: `By ${item.label.toLowerCase()}` }))}
            onChange={(group) => go({ group: group as ReportParams['group'] })}
            className="min-w-40"
          />
        ) : null}

        <nav aria-label="Period" className="flex items-center gap-1">
          {REPORT_PERIODS.map((period) => (
            <Button
              key={period}
              variant={params.period === period ? 'secondary' : 'outline'}
              size="sm"
              className="pointer-coarse:min-h-11"
              aria-current={params.period === period ? 'page' : undefined}
              render={<Link href={reportHref(params, { period })} />}
            >
              {REPORT_PERIOD_LABEL[period]}
            </Button>
          ))}
        </nav>

        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon-sm"
            className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            render={
              <Link
                href={reportHref(params, { date: window.prevDate })}
                aria-label={`Previous ${params.period}`}
              />
            }
          >
            <ChevronLeftIcon aria-hidden />
          </Button>
          <span className="min-w-40 text-center text-sm tabular-nums">{periodLabel}</span>
          <Button
            variant="outline"
            size="icon-sm"
            className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            disabled={!window.hasNext}
            aria-label={window.hasNext ? undefined : 'No later period yet'}
            render={
              window.hasNext ? (
                <Link
                  href={reportHref(params, { date: window.nextDate })}
                  aria-label={`Next ${params.period}`}
                />
              ) : undefined
            }
          >
            <ChevronRightIcon aria-hidden />
          </Button>
          {params.date ? (
            <Button
              variant="ghost"
              size="sm"
              className="pointer-coarse:min-h-11"
              render={<Link href={reportHref(params, { date: null })} />}
            >
              Current
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <ChoiceSelect
          label="Company"
          value={params.company ?? ALL}
          items={companyItems}
          // A new company resets the person: someone picked from the old
          // company's list is not in the new one.
          onChange={(value) =>
            go({ company: value === ALL ? null : (value as ReportParams['company']), person: null })
          }
          className="min-w-44"
          active={params.company != null}
        />
        {params.type === 'project' ? null : (
          <ChoiceSelect
            label="Person"
            value={params.person ?? ALL}
            items={personItems}
            onChange={(value) => go({ person: value === ALL ? null : value })}
            className="min-w-44"
            active={params.person != null}
          />
        )}
        <ChoiceSelect
          label="Project"
          value={params.app ?? ALL}
          items={projectItems}
          onChange={(value) => go({ app: value === ALL ? null : value })}
          className="min-w-44"
          active={params.app != null}
        />
        {filtersOn > 0 ? (
          <Button
            variant="ghost"
            size="sm"
            className="pointer-coarse:min-h-11"
            render={<Link href={reportHref(params, CLEAR_REPORT_FILTERS)} />}
          >
            <XIcon aria-hidden />
            Clear filters
          </Button>
        ) : null}

        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="pointer-coarse:min-h-11"
            render={<a href={reportCsvHref(params)} download />}
          >
            <FileDown aria-hidden />
            Excel (CSV)
          </Button>
          <Button
            size="sm"
            className="pointer-coarse:min-h-11"
            render={<Link href={reportPrintHref(params)} target="_blank" rel="noopener" />}
          >
            <Printer aria-hidden />
            Print / PDF
          </Button>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        {REPORT_TYPE_HINT[params.type]}
        {isYearSummary(params) ? ' For a year this shows totals by month — choose Month to see every day.' : null}
      </p>
    </div>
  )
}
