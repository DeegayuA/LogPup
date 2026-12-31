import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * loadReport is the ONE gate for /reports, /print/reports and /reports/export,
 * so who may read other people's work logs is decided here. These pin the
 * gate (worklog.view, by seat and scope) and the narrowing that follows it:
 * a person, project or company the viewer cannot see never reaches a query.
 * The reads themselves are mocked — this is about who gets what, not SQL.
 */

const loadActorMock = vi.fn()
vi.mock('@/features/auth/actor', () => ({ loadActor: () => loadActorMock() }))

const listReportPeople = vi.fn()
const listReportProjects = vi.fn()
const getReportDataset = vi.fn()
const getProjectFacts = vi.fn()
vi.mock('@/features/worklog/report-queries', () => ({
  listReportPeople: (...args: unknown[]) => listReportPeople(...args),
  listReportProjects: (...args: unknown[]) => listReportProjects(...args),
  getReportDataset: (...args: unknown[]) => getReportDataset(...args),
  getProjectFacts: (...args: unknown[]) => getProjectFacts(...args),
}))

const { loadReport } = await import('./report-load')

const ME = '00000000-0000-4000-8000-000000000001'
const ALICE = '00000000-0000-4000-8000-0000000000a1'
const BOB = '00000000-0000-4000-8000-0000000000b0'
const APP_A = '00000000-0000-4000-8000-00000000aaaa'
const APP_B = '00000000-0000-4000-8000-00000000bbbb'

function actor(role: string, scope: string[] = [], employmentType: string = 'permanent') {
  return { id: ME, role, employmentType, scopeAppIds: new Set(scope) }
}

beforeEach(() => {
  loadActorMock.mockReset()
  listReportPeople.mockReset().mockResolvedValue([
    { id: ALICE, name: 'Alice', companies: ['alta-vision'] },
    { id: BOB, name: 'Bob', companies: ['syntax-genie'] },
  ])
  listReportProjects.mockReset().mockResolvedValue([{ id: APP_A, name: 'Solar Sim' }])
  getReportDataset.mockReset().mockResolvedValue({ people: [] })
  getProjectFacts.mockReset().mockResolvedValue({ projects: [] })
})

describe('who may open a report', () => {
  it('a deactivated or signed-out account gets nothing', async () => {
    loadActorMock.mockResolvedValue(null)
    expect(await loadReport({})).toEqual({ ok: false, reason: 'deactivated' })
    expect(listReportPeople).not.toHaveBeenCalled()
  })

  it.each(['member', 'stakeholder'])('a %s is refused and nothing is read', async (role) => {
    loadActorMock.mockResolvedValue(actor(role, [APP_A]))
    expect(await loadReport({})).toEqual({ ok: false, reason: 'forbidden' })
    expect(listReportPeople).not.toHaveBeenCalled()
    expect(getReportDataset).not.toHaveBeenCalled()
  })

  it('a scoped seat with no projects is told so, and nothing is read', async () => {
    loadActorMock.mockResolvedValue(actor('manager', []))
    expect(await loadReport({})).toEqual({ ok: false, reason: 'no-scope' })
    expect(listReportPeople).not.toHaveBeenCalled()
  })

  it.each(['superadmin', 'admin', 'auditor'])('a %s reads the whole studio', async (role) => {
    loadActorMock.mockResolvedValue(actor(role))
    const load = await loadReport({})
    expect(load.ok).toBe(true)
    expect(listReportPeople).toHaveBeenCalledWith('all', ME)
    expect(listReportProjects).toHaveBeenCalledWith('all')
  })

  it('a manager reads only their projects', async () => {
    loadActorMock.mockResolvedValue(actor('manager', [APP_A]))
    expect((await loadReport({})).ok).toBe(true)
    expect(listReportPeople).toHaveBeenCalledWith(new Set([APP_A]), ME)
    expect(listReportProjects).toHaveBeenCalledWith(new Set([APP_A]))
  })

  it('an intern admin still reads reports — the stage only withholds approvals', async () => {
    loadActorMock.mockResolvedValue(actor('admin', [], 'intern'))
    expect((await loadReport({})).ok).toBe(true)
  })
})

describe('what the URL may not widen', () => {
  beforeEach(() => loadActorMock.mockResolvedValue(actor('manager', [APP_A])))

  it('drops a person the viewer cannot see', async () => {
    const load = await loadReport({ person: '00000000-0000-4000-8000-00000000dead' })
    expect(load.ok && load.params.person).toBe(null)
    expect(getReportDataset).toHaveBeenCalledWith(expect.objectContaining({ personId: null }))
  })

  it('keeps a person the viewer can see', async () => {
    const load = await loadReport({ person: ALICE })
    expect(load.ok && load.params.person).toBe(ALICE)
  })

  it('drops a project outside the scope', async () => {
    const load = await loadReport({ app: APP_B })
    expect(load.ok && load.params.app).toBe(null)
    expect(getReportDataset).toHaveBeenCalledWith(expect.objectContaining({ appId: null }))
  })

  it('a company narrows the roster, and a person from another company is dropped', async () => {
    const load = await loadReport({ company: 'alta-vision', person: BOB })
    expect(load.ok).toBe(true)
    if (!load.ok) return
    expect(load.people).toEqual([{ id: ALICE, name: 'Alice' }])
    expect(load.params.person).toBe(null)
    expect(load.filterSummary).toContain('Alta Vision')
  })

  it('the project summary reads facts only for projects in scope', async () => {
    await loadReport({ type: 'project' })
    expect(getProjectFacts).toHaveBeenCalledWith(expect.objectContaining({ appIds: [APP_A] }))
  })

  it('other report types never read project facts', async () => {
    await loadReport({ type: 'hours' })
    expect(getProjectFacts).not.toHaveBeenCalled()
  })
})
