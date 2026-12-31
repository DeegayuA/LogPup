import { describe, expect, it } from 'vitest'
import {
  CLEAR_REPORT_FILTERS,
  DEFAULT_REPORT_PARAMS,
  activeFilterCount,
  parseReportParams,
  reportCsvHref,
  reportHref,
  reportPrintHref,
  resolveReportWindow,
} from './report-params'

const ID = '0b6f6a9e-2f0e-4d43-9a1c-6c1f5b8f2a11'

describe('parseReportParams', () => {
  it('falls back to the defaults for anything malformed', () => {
    expect(
      parseReportParams({ type: 'nope', period: 'decade', date: '2026-02-31', group: 'x', person: 'abc', app: "1' or 1=1", company: 'Acme' }),
    ).toEqual(DEFAULT_REPORT_PARAMS)
  })

  it('keeps valid values, taking the first of repeated params', () => {
    expect(
      parseReportParams({ type: ['hours', 'leave'], period: 'month', date: '2026-12-14', group: 'team', person: ID.toUpperCase(), app: ID, company: 'syntax-genie' }),
    ).toEqual({ type: 'hours', period: 'month', date: '2026-12-14', group: 'team', person: ID, app: ID, company: 'syntax-genie' })
  })
})

describe('resolveReportWindow', () => {
  const today = '2026-12-24'

  it('a week runs Monday to Sunday', () => {
    const w = resolveReportWindow({ ...DEFAULT_REPORT_PARAMS, date: '2026-12-17' }, today)
    expect(w).toMatchObject({ from: '2026-12-14', to: '2026-12-20', prevDate: '2026-12-07', nextDate: '2026-12-21', hasNext: true })
  })

  it('the current week has no next', () => {
    expect(resolveReportWindow(DEFAULT_REPORT_PARAMS, today).hasNext).toBe(false)
  })

  it('a month covers the whole month, across a year end', () => {
    const w = resolveReportWindow({ ...DEFAULT_REPORT_PARAMS, period: 'month', date: '2026-12-05' }, '2027-01-10')
    expect(w).toMatchObject({ from: '2026-12-01', to: '2026-12-31', prevDate: '2026-11-01', nextDate: '2027-01-01', hasNext: true })
  })

  it('a day is one day', () => {
    const w = resolveReportWindow({ ...DEFAULT_REPORT_PARAMS, period: 'day', date: '2026-12-23' }, today)
    expect(w).toMatchObject({ from: '2026-12-23', to: '2026-12-23', nextDate: '2026-12-24', hasNext: true })
  })
})

describe('hrefs', () => {
  it('omits defaults and keeps the group only for the hours report', () => {
    expect(reportHref(DEFAULT_REPORT_PARAMS)).toBe('/reports')
    expect(reportHref(DEFAULT_REPORT_PARAMS, { group: 'team' })).toBe('/reports')
    expect(reportHref(DEFAULT_REPORT_PARAMS, { type: 'hours', group: 'team' })).toBe('/reports?type=hours&group=team')
  })

  it('print and CSV links carry the same filters', () => {
    const params = { ...DEFAULT_REPORT_PARAMS, type: 'leave' as const, person: ID }
    expect(reportPrintHref(params)).toBe(`/print/reports?type=leave&person=${ID}`)
    expect(reportCsvHref(params)).toBe(`/reports/export?type=leave&person=${ID}`)
  })

  it('carries the company to the page, print and CSV links', () => {
    const params = { ...DEFAULT_REPORT_PARAMS, company: 'pearl-wave' as const }
    expect(reportHref(params)).toBe('/reports?company=pearl-wave')
    expect(reportPrintHref(params)).toBe('/print/reports?company=pearl-wave')
    expect(reportCsvHref(params)).toBe('/reports/export?company=pearl-wave')
  })
})

describe('filters', () => {
  it('counts company, person and project only', () => {
    expect(activeFilterCount(DEFAULT_REPORT_PARAMS)).toBe(0)
    expect(activeFilterCount({ ...DEFAULT_REPORT_PARAMS, period: 'month', type: 'hours' })).toBe(0)
    expect(
      activeFilterCount({ ...DEFAULT_REPORT_PARAMS, company: 'pearl-wave', person: ID, app: ID }),
    ).toBe(3)
  })

  it('clearing drops the filters and keeps the report and period', () => {
    const params = {
      ...DEFAULT_REPORT_PARAMS,
      type: 'hours' as const,
      period: 'month' as const,
      date: '2026-12-01',
      company: 'pearl-wave' as const,
      person: ID,
      app: ID,
    }
    const href = reportHref(params, CLEAR_REPORT_FILTERS)
    expect(href).not.toMatch(/company=|person=|app=/)
    expect(href).toMatch(/type=hours/)
    expect(href).toMatch(/period=month/)
    expect(href).toMatch(/date=2026-12-01/)
  })
})

describe('year period', () => {
  it('covers January to December of the chosen day', () => {
    const w = resolveReportWindow({ ...DEFAULT_REPORT_PARAMS, period: 'year', date: '2025-06-15' }, '2026-12-29')
    expect(w).toEqual({
      from: '2025-01-01',
      to: '2025-12-31',
      prevDate: '2024-01-01',
      nextDate: '2026-01-01',
      hasNext: true,
    })
  })

  it('has no next year while the current one is running', () => {
    const w = resolveReportWindow({ ...DEFAULT_REPORT_PARAMS, period: 'year' }, '2026-12-29')
    expect(w.from).toBe('2026-01-01')
    expect(w.to).toBe('2026-12-31')
    expect(w.hasNext).toBe(false)
  })

  it('reads year from the URL', () => {
    expect(parseReportParams({ period: 'year' }).period).toBe('year')
  })
})
