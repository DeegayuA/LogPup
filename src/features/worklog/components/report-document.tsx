import {
  buildEntryRows,
  buildHoursSummary,
  buildLeaveRows,
  buildMissingRows,
  buildProgressReport,
  formatDate,
  formatDayRange,
  formatDayShort,
  formatDays,
  formatHours,
  formatPeriod,
  type HoursRow,
  type ReportDataset,
} from '@/features/worklog/report-build'
import {
  REPORT_GROUP_LABEL,
  REPORT_TYPE_LABEL,
  type ReportParams,
} from '@/features/worklog/report-params'

/**
 * The report itself, as a document: one sheet of paper with a title block,
 * plain ruled tables and nothing decorative. Rendered by /reports and by
 * /print/reports, so what is printed is exactly what was on screen.
 *
 * A FIXED LIGHT PALETTE, not the app's theme tokens. This is paper; under a
 * dark theme theme tokens would print white text on a white page. Greys only,
 * chosen to stay legible on a black-and-white printer.
 *
 * Server component, no state: every input is the dataset and the params.
 */

const sheet =
  'report-sheet mx-auto w-full max-w-[210mm] bg-white px-10 py-9 text-[13px] leading-relaxed text-neutral-900 shadow-sm ring-1 ring-neutral-200 print:max-w-none print:px-0 print:py-0 print:shadow-none print:ring-0'
const th =
  'border-b border-neutral-400 px-2 py-1.5 text-left text-[11px] font-semibold uppercase tracking-wide text-neutral-600'
const thNum = `${th} text-right`
const td = 'border-b border-neutral-200 px-2 py-1.5 align-top'
const tdNum = `${td} text-right tabular-nums`
const HOURS_NOTE =
  'Hours are decimal (1.50 = 1 h 30 min). Expected hours use an 8-hour day and a half day on Saturday, less approved leave and holidays, up to yesterday.'
const FOOTNOTE: Record<ReportParams['type'], string> = {
  progress: `${HOURS_NOTE} "No entry" marks a working day with no work log and no approved leave.`,
  hours: `${HOURS_NOTE} Leave days taken counts approved leave on working days up to yesterday; the Leave report also lists leave still to come.`,
  entries: 'Hours are decimal (1.50 = 1 h 30 min). Every work-log entry in the period is listed.',
  leave:
    'Only approved leave is listed. Days in period count working days only; Saturday is a half day and holidays are excluded.',
  missing:
    'A missing day is a working day before today with no work log and no approved leave. Holidays and days before a person started are excluded.',
}
const totalRow = 'font-semibold [&>td]:border-b-0 [&>td]:border-t [&>td]:border-neutral-400'

export function ReportDocument({
  params,
  data,
  filterSummary,
  generatedOn,
}: {
  params: ReportParams
  data: ReportDataset
  /** e.g. "All people · All projects". */
  filterSummary: string
  /** ISO day the report was produced. */
  generatedOn: string
}) {
  const title =
    params.type === 'hours'
      ? `${REPORT_TYPE_LABEL.hours} by ${REPORT_GROUP_LABEL[params.group].toLowerCase()}`
      : REPORT_TYPE_LABEL[params.type]

  return (
    <article className={sheet} aria-label={title}>
      <header className="mb-6 border-b-2 border-neutral-900 pb-3">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-500">
          Work-log report
        </p>
        <h2 className="mt-1 text-xl font-bold tracking-tight">{title}</h2>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-[12px] text-neutral-700">
          <dt className="text-neutral-500">Period</dt>
          <dd>{formatPeriod(data.from, data.to)}</dd>
          <dt className="text-neutral-500">Covers</dt>
          <dd>{filterSummary}</dd>
          <dt className="text-neutral-500">Generated</dt>
          <dd>{formatDate(generatedOn)}</dd>
        </dl>
      </header>

      {data.people.length === 0 ? (
        <p className="py-8 text-center text-neutral-500">No people match this report.</p>
      ) : params.type === 'progress' ? (
        <ProgressBody data={data} />
      ) : params.type === 'hours' ? (
        <HoursBody data={data} params={params} />
      ) : params.type === 'entries' ? (
        <EntriesBody data={data} />
      ) : params.type === 'leave' ? (
        <LeaveBody data={data} />
      ) : (
        <MissingBody data={data} />
      )}

      <footer className="mt-8 border-t border-neutral-300 pt-2 text-[11px] text-neutral-500">
        {FOOTNOTE[params.type]}
      </footer>
    </article>
  )
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="py-6 text-center text-neutral-500">{children}</p>
}

function ProgressBody({ data }: { data: ReportDataset }) {
  const report = buildProgressReport(data)
  return (
    <div className="space-y-7">
      {report.teams.map((team) => (
        <section key={team.team} className="break-inside-avoid-page">
          <h3 className="mb-3 border-b border-neutral-400 pb-1 text-[15px] font-bold">
            {team.team}
          </h3>
          <div className="space-y-4">
            {team.people.map(({ person, blocks, totalMinutes }) => (
              <div key={person.id} className="break-inside-avoid">
                <div className="flex items-baseline justify-between gap-4">
                  <p className="font-semibold">
                    {person.name}
                    {person.title ? (
                      <span className="font-normal text-neutral-600"> ({person.title})</span>
                    ) : null}
                  </p>
                  <p className="shrink-0 text-[12px] tabular-nums text-neutral-600">
                    {formatHours(totalMinutes)} h
                  </p>
                </div>
                {blocks.length === 0 ? (
                  <p className="mt-1 pl-4 text-neutral-500">Nothing to report in this period.</p>
                ) : (
                  <table className="mt-1 w-full border-collapse">
                    <tbody>
                      {blocks.map((block) => (
                        <tr key={`${block.from}-${block.kind}`}>
                          <td className="w-[150px] py-1 pr-3 align-top whitespace-nowrap text-neutral-600">
                            {formatDayRange(block.from, block.to)}
                          </td>
                          <td className="py-1 align-top">
                            <ul className="space-y-0.5">
                              {block.lines.map((line, i) => (
                                <li
                                  key={i}
                                  className={
                                    block.kind === 'missing' && i === 0
                                      ? 'font-medium text-neutral-900 italic'
                                      : block.kind === 'leave'
                                        ? 'text-neutral-700 italic'
                                        : undefined
                                  }
                                >
                                  {line}
                                </li>
                              ))}
                            </ul>
                          </td>
                          <td className="w-[60px] py-1 pl-3 text-right align-top tabular-nums text-neutral-600">
                            {block.minutes > 0 ? formatHours(block.minutes) : ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </div>
        </section>
      ))}

      <section className="break-inside-avoid-page">
        <h3 className="mb-2 border-b border-neutral-400 pb-1 text-[15px] font-bold">
          Project roll-up
        </h3>
        {report.rollup.length === 0 ? (
          <Empty>No time was logged against a project in this period.</Empty>
        ) : (
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className={th}>Project</th>
                <th className={th}>People (days, hours)</th>
                <th className={thNum}>Hours</th>
              </tr>
            </thead>
            <tbody>
              {report.rollup.map((row) => (
                <tr key={row.key}>
                  <td className={`${td} font-medium`}>{row.project}</td>
                  <td className={td}>
                    {row.people
                      .map(
                        (p) =>
                          `${p.name} (${p.days} ${p.days === 1 ? 'day' : 'days'}, ${formatHours(p.minutes)} h)`,
                      )
                      .join(', ')}
                  </td>
                  <td className={tdNum}>{formatHours(row.minutes)}</td>
                </tr>
              ))}
              <tr className={totalRow}>
                <td className={td}>Total</td>
                <td className={td} />
                <td className={tdNum}>{formatHours(report.totalMinutes)}</td>
              </tr>
            </tbody>
          </table>
        )}
      </section>
    </div>
  )
}

function HoursBody({ data, params }: { data: ReportDataset; params: ReportParams }) {
  const summary = buildHoursSummary(data, params.group)
  const capacity = summary.shape === 'capacity'
  // One row per person already — a "People" column would read 1 all the way down.
  const showPeople = params.group !== 'person'
  if (summary.rows.length === 0) return <Empty>No hours were logged in this period.</Empty>

  const cells = (row: HoursRow) => (
    <>
      {showPeople ? <td className={tdNum}>{row.people}</td> : null}
      <td className={tdNum}>{row.entries}</td>
      <td className={tdNum}>{formatHours(row.loggedMinutes)}</td>
      {capacity ? (
        <>
          <td className={tdNum}>{formatHours(row.expectedMinutes ?? 0)}</td>
          <td className={tdNum}>{row.daysLogged}</td>
          <td className={tdNum}>{row.daysMissed}</td>
          <td className={tdNum}>{formatDays(row.leaveDays ?? 0)}</td>
        </>
      ) : null}
    </>
  )

  return (
    <table className="w-full border-collapse">
      <thead>
        <tr>
          <th className={th}>{REPORT_GROUP_LABEL[params.group]}</th>
          {showPeople ? <th className={thNum}>People</th> : null}
          <th className={thNum}>Entries</th>
          <th className={thNum}>Hours logged</th>
          {capacity ? (
            <>
              <th className={thNum}>Hours expected</th>
              <th className={thNum}>Days logged</th>
              <th className={thNum}>Days missed</th>
              <th className={thNum}>Leave days taken</th>
            </>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {summary.rows.map((row) => (
          <tr key={row.key}>
            <td className={`${td} min-w-[9rem]`}>{row.label}</td>
            {cells(row)}
          </tr>
        ))}
        <tr className={totalRow}>
          <td className={td}>Total</td>
          {cells(summary.total)}
        </tr>
      </tbody>
    </table>
  )
}

function EntriesBody({ data }: { data: ReportDataset }) {
  const rows = buildEntryRows(data)
  if (rows.length === 0) return <Empty>No work-log entries in this period.</Empty>
  const total = rows.reduce((sum, r) => sum + r.minutes, 0)
  return (
    <table className="w-full border-collapse text-[12px]">
      <thead>
        <tr>
          <th className={th}>Date</th>
          <th className={th}>Person</th>
          <th className={th}>Project</th>
          <th className={th}>Category</th>
          <th className={th}>Task / note</th>
          <th className={thNum}>Hours</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="break-inside-avoid">
            <td className={`${td} whitespace-nowrap`}>{formatDayShort(r.day)}</td>
            <td className={td}>{r.person}</td>
            <td className={td}>{r.project}</td>
            <td className={td}>{r.category}</td>
            <td className={td}>
              {r.task ? <span className="font-medium">{r.task}</span> : null}
              {r.task && r.note ? ' — ' : null}
              {r.note}
              {!r.task && !r.note ? <span className="text-neutral-500">No note</span> : null}
            </td>
            <td className={tdNum}>{formatHours(r.minutes)}</td>
          </tr>
        ))}
        <tr className={totalRow}>
          <td className={td} colSpan={5}>
            Total ({rows.length} {rows.length === 1 ? 'entry' : 'entries'})
          </td>
          <td className={tdNum}>{formatHours(total)}</td>
        </tr>
      </tbody>
    </table>
  )
}

function LeaveBody({ data }: { data: ReportDataset }) {
  const rows = buildLeaveRows(data)
  if (rows.length === 0) return <Empty>No approved leave in this period.</Empty>
  return (
    <table className="w-full border-collapse">
      <thead>
        <tr>
          <th className={th}>Person</th>
          <th className={th}>Team</th>
          <th className={th}>Leave type</th>
          <th className={th}>Dates</th>
          <th className={thNum}>Days in period</th>
          <th className={th}>Reason</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td className={td}>{r.person}</td>
            <td className={td}>{r.team}</td>
            <td className={td}>{r.kind}</td>
            <td className={`${td} whitespace-nowrap`}>{formatPeriod(r.startDate, r.endDate)}</td>
            <td className={tdNum}>{formatDays(r.days)}</td>
            <td className={td}>{r.reason}</td>
          </tr>
        ))}
        <tr className={totalRow}>
          <td className={td} colSpan={4}>
            Total
          </td>
          <td className={tdNum}>{formatDays(rows.reduce((s, r) => s + r.days, 0))}</td>
          <td className={td} />
        </tr>
      </tbody>
    </table>
  )
}

function MissingBody({ data }: { data: ReportDataset }) {
  const rows = buildMissingRows(data)
  if (rows.length === 0) return <Empty>Everybody logged every working day in this period.</Empty>
  return (
    <table className="w-full border-collapse">
      <thead>
        <tr>
          <th className={th}>Person</th>
          <th className={th}>Team</th>
          <th className={thNum}>Days missed</th>
          <th className={th}>Dates</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td className={td}>
              {r.person}
              {r.title ? <span className="text-neutral-600"> ({r.title})</span> : null}
            </td>
            <td className={td}>{r.team}</td>
            <td className={tdNum}>{r.days.length}</td>
            <td className={td}>{r.days.map(formatDayShort).join(', ')}</td>
          </tr>
        ))}
        <tr className={totalRow}>
          <td className={td} colSpan={2}>
            Total
          </td>
          <td className={tdNum}>{rows.reduce((s, r) => s + r.days.length, 0)}</td>
          <td className={td} />
        </tr>
      </tbody>
    </table>
  )
}
