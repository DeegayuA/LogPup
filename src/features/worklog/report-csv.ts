import {
  buildEntryRows,
  buildHoursSummary,
  buildLeaveRows,
  buildMissingRows,
  buildProgressReport,
  formatDays,
  formatHours,
  type HoursRow,
  type ReportDataset,
} from '@/features/worklog/report-build'
import { REPORT_GROUP_LABEL, type ReportParams } from '@/features/worklog/report-params'
import { buildProjectSummaries, type ProjectFacts } from '@/features/worklog/project-summary'

/**
 * CSV for every report type — the "Excel" export.
 *
 * Dates are YYYY-MM-DD and hours are plain decimals so Excel sorts and sums
 * them as numbers. A leading byte-order mark makes Excel read the file as
 * UTF-8, which Sinhala and Tamil names and notes need.
 *
 * Cells starting with = + - @ are prefixed with a quote: a work-log note is
 * typed by any member, and Excel would otherwise run it as a formula.
 */

const FORMULA_START = /^[=+\-@\t\r]/

export function csvCell(value: string | number | null): string {
  if (value === null) return ''
  let text = String(value)
  if (typeof value === 'string' && FORMULA_START.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function toCsv(rows: (string | number | null)[][]): string {
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`
}

function hoursCells(row: HoursRow, capacity: boolean): (string | number | null)[] {
  const base: (string | number | null)[] = [row.label, row.people, row.entries, formatHours(row.loggedMinutes)]
  if (!capacity) return base
  return [
    ...base,
    formatHours(row.expectedMinutes ?? 0),
    row.daysLogged,
    row.daysMissed,
    formatDays(row.leaveDays ?? 0),
  ]
}

export function buildReportCsv(
  params: ReportParams,
  data: ReportDataset,
  projectFacts: ProjectFacts | null = null,
): string {
  if (params.type === 'project') {
    // One row per project, every number the page shows; a single project is
    // simply the one-row case, so a spreadsheet of several weeks lines up.
    const summaries = projectFacts ? buildProjectSummaries(data, projectFacts) : []
    return toCsv([
      [
        'Project', 'Status', 'PM', 'Lead', 'Team size', 'Hours', 'People',
        'Tasks done in period', 'Open tasks', 'Overdue tasks',
        'Sprint', 'Sprint tasks done', 'Sprint tasks', 'Sprint points done', 'Sprint points',
        'Open bugs', 'Bugs opened in period', 'Bugs resolved in period', 'Meetings in period',
      ],
      ...summaries.map((s) => [
        s.project.name, s.project.status, s.project.pm, s.project.lead, s.project.teamSize,
        formatHours(s.minutes), s.people,
        s.doneInPeriod.length, s.openTasks, s.overdue.length,
        s.sprint?.name ?? null, s.sprint?.tasksDone ?? null, s.sprint?.tasks ?? null,
        s.sprint?.pointsDone ?? null, s.sprint?.points ?? null,
        s.bugsOpen, s.bugsOpened, s.bugsResolved, s.meetings,
      ]),
    ])
  }

  if (params.type === 'hours') {
    const summary = buildHoursSummary(data, params.group)
    const capacity = summary.shape === 'capacity'
    const header = [REPORT_GROUP_LABEL[params.group], 'People', 'Entries', 'Hours logged']
    if (capacity) header.push('Hours expected', 'Days logged', 'Days missed', 'Leave days taken')
    return toCsv([
      header,
      ...summary.rows.map((row) => hoursCells(row, capacity)),
      hoursCells(summary.total, capacity),
    ])
  }

  if (params.type === 'leave') {
    return toCsv([
      ['Person', 'Team', 'Leave type', 'From', 'To', 'Working days in period', 'Reason'],
      ...buildLeaveRows(data).map((r) => [
        r.person,
        r.team,
        r.kind,
        r.startDate,
        r.endDate,
        formatDays(r.days),
        r.reason,
      ]),
    ])
  }

  if (params.type === 'missing') {
    return toCsv([
      ['Person', 'Team', 'Title', 'Days missed', 'Dates'],
      ...buildMissingRows(data).map((r) => [r.person, r.team, r.title, r.days.length, r.days.join(' ')]),
    ])
  }

  if (params.type === 'progress') {
    const report = buildProgressReport(data)
    const rows: (string | number | null)[][] = [
      ['Team', 'Person', 'Title', 'From', 'To', 'Status', 'Work', 'Hours'],
    ]
    for (const team of report.teams) {
      for (const section of team.people) {
        for (const block of section.blocks) {
          rows.push([
            team.team,
            section.person.name,
            section.person.title ?? '',
            block.from,
            block.to,
            block.kind === 'work' ? 'Worked' : block.kind === 'leave' ? 'Leave' : 'No entry',
            block.lines.join('; '),
            formatHours(block.minutes),
          ])
        }
      }
    }
    return toCsv(rows)
  }

  return toCsv([
    ['Date', 'Person', 'Team', 'Project', 'Task', 'Category', 'Hours', 'Note'],
    ...buildEntryRows(data).map((r) => [
      r.day,
      r.person,
      r.team,
      r.project,
      r.task,
      r.category,
      formatHours(r.minutes),
      r.note,
    ]),
  ])
}
