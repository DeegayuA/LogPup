import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/server', () => ({ after: () => undefined }))
vi.mock('@/features/gemini/price-store', () => ({ dbPriceStore: {}, recordSeenModels: vi.fn() }))

import { PRICE_READ_TTL_MS, createPriceFeed } from '@/features/gemini/price-feed'
import type { LiteLlmModelInfo } from '@/features/gemini/estimated-prices'
import type { PriceSource, PriceStore, StoredPrice } from '@/features/gemini/price-store'
import type { ModelPrice } from '@/features/gemini/pricing'

const LITELLM = {
  'gemini/gemini-4-argon': {
    input_cost_per_token: 0.000004,
    output_cost_per_token: 0.00002,
    mode: 'chat',
    deprecation_date: '2026-12-15',
    successor_model: 'gemini-4-carbon',
  },
}
const OPENROUTER = {
  data: [{ id: 'google/gemini-helium', pricing: { prompt: '0.0000015', completion: '0.0000075' } }],
}

function response(status: number, body?: unknown, etag?: string): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(etag ? { etag } : {}),
    json: () => Promise.resolve(body),
  } as Response
}

/** An in-memory PriceStore with the same rules as the database one. */
function fakeStore() {
  const prices: Record<string, StoredPrice> = {}
  const info: Record<string, LiteLlmModelInfo> = {}
  const sources: Record<PriceSource, { etag: string | null; due: boolean; error: string | null }> = {
    litellm: { etag: null, due: true, error: null },
    openrouter: { etag: null, due: true, error: null },
  }
  const store: PriceStore = {
    readModels: vi.fn(async () => ({
      prices: { ...prices },
      statuses: Object.fromEntries(
        Object.entries(info).map(([id, i]) => [id, { available: true, ...i }]),
      ),
    })),
    hasModelInfo: vi.fn(async () => Object.keys(info).length > 0),
    saveModelInfo: vi.fn(async (next: Record<string, LiteLlmModelInfo>) => {
      Object.assign(info, next)
    }),
    recomputeAvailability: vi.fn(async () => undefined),
    claim: vi.fn(async (source: PriceSource) => {
      if (!sources[source].due) return null
      sources[source].due = false
      return { etag: sources[source].etag }
    }),
    hasPricesFrom: vi.fn(async (source: PriceSource) => Object.values(prices).some((p) => p.source === source)),
    savePrices: vi.fn(async (source: PriceSource, next: Record<string, ModelPrice>) => {
      for (const [model, price] of Object.entries(next)) {
        const current = prices[model]?.source
        if (current === 'manual') continue
        if (source === 'openrouter' && current === 'litellm') continue
        prices[model] = { ...price, source }
      }
    }),
    finish: vi.fn(async (source: PriceSource, outcome) => {
      if (outcome.kind === 'changed') sources[source].etag = outcome.etag
      sources[source].error = outcome.kind === 'failed' ? outcome.error : null
    }),
  }
  return { store, prices, info, sources }
}

describe('price feed', () => {
  let fake: ReturnType<typeof fakeStore>
  const fetchImpl = vi.fn()
  const scheduled: Array<() => Promise<void>> = []

  function feed() {
    return createPriceFeed({ store: fake.store, fetchImpl, schedule: (task) => scheduled.push(task) })
  }

  beforeEach(() => {
    fake = fakeStore()
    fetchImpl.mockReset()
    scheduled.length = 0
  })

  it('first refresh downloads both lists and stores their prices with the ETag', async () => {
    fetchImpl.mockImplementation(async (url: string) =>
      url.includes('litellm') ? response(200, LITELLM, '"v1"') : response(200, OPENROUTER),
    )
    await feed().refresh()

    expect(fake.prices['gemini-4-argon']).toEqual({ inputPer1M: 4, outputPer1M: 20, source: 'litellm' })
    expect(fake.prices['gemini-helium']).toEqual({ inputPer1M: 1.5, outputPer1M: 7.5, source: 'openrouter' })
    expect(fake.sources.litellm.etag).toBe('"v1"')
    expect(fake.info['gemini-4-argon']).toEqual({
      retiresOn: '2026-12-15',
      successor: 'gemini-4-carbon',
      modelType: 'chat',
    })
    expect(fake.store.recomputeAvailability).toHaveBeenCalledTimes(1)
    // First time: nothing to compare against, so no If-None-Match.
    expect(fetchImpl.mock.calls[0][1].headers).toEqual({})
  })

  it('after the first fetch, asks "changed since?" and downloads nothing when unchanged', async () => {
    fake.prices['gemini-4-argon'] = { inputPer1M: 4, outputPer1M: 20, source: 'litellm' }
    fake.info['gemini-4-argon'] = { retiresOn: null, successor: null, modelType: 'chat' }
    fake.sources.litellm.etag = '"v1"'
    fake.sources.openrouter.due = false
    fetchImpl.mockResolvedValue(response(304))

    await feed().refresh()

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0][1].headers).toEqual({ 'If-None-Match': '"v1"' })
    expect(fake.store.savePrices).not.toHaveBeenCalled()
    // A retirement date passes without the file changing, so availability
    // is still recomputed.
    expect(fake.store.recomputeAvailability).toHaveBeenCalledTimes(1)
  })

  it('downloads again (no ETag) when prices exist but availability was never saved', async () => {
    fake.prices['gemini-4-argon'] = { inputPer1M: 4, outputPer1M: 20, source: 'litellm' }
    fake.sources.litellm.etag = '"v1"'
    fake.sources.openrouter.due = false
    fetchImpl.mockResolvedValue(response(200, LITELLM, '"v2"'))

    await feed().refresh()

    expect(fetchImpl.mock.calls[0][1].headers).toEqual({})
    expect(fake.info['gemini-4-argon']?.retiresOn).toBe('2026-12-15')
  })

  it('does not send an ETag when no prices from that list are stored', async () => {
    fake.sources.litellm.etag = '"v1"'
    fake.sources.openrouter.due = false
    fetchImpl.mockResolvedValue(response(200, LITELLM, '"v2"'))

    await feed().refresh()

    expect(fetchImpl.mock.calls[0][1].headers).toEqual({})
    expect(fake.sources.litellm.etag).toBe('"v2"')
  })

  it('does nothing when the refresh is not due or another server holds it', async () => {
    fake.sources.litellm.due = false
    fake.sources.openrouter.due = false
    await feed().refresh()
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(fake.store.recomputeAvailability).not.toHaveBeenCalled()
  })

  it('records a failure instead of throwing, and keeps stored prices', async () => {
    fake.prices['gemini-4-argon'] = { inputPer1M: 4, outputPer1M: 20, source: 'litellm' }
    fetchImpl.mockRejectedValue(new Error('offline'))

    await expect(feed().refresh()).resolves.toBeUndefined()
    expect(fake.sources.litellm.error).toBe('offline')
    expect(fake.prices['gemini-4-argon'].inputPer1M).toBe(4)
  })

  it('never lets OpenRouter or LiteLLM replace a manual price', async () => {
    fake.prices['gemini-4-argon'] = { inputPer1M: 3.5, outputPer1M: 18, source: 'manual' }
    fetchImpl.mockImplementation(async (url: string) =>
      url.includes('litellm') ? response(200, LITELLM, '"v1"') : response(200, OPENROUTER),
    )
    await feed().refresh()
    expect(fake.prices['gemini-4-argon']).toEqual({ inputPer1M: 3.5, outputPer1M: 18, source: 'manual' })
  })

  it('reads from the database, reuses it for the TTL, and schedules a background refresh', async () => {
    fake.prices['gemini-4-argon'] = { inputPer1M: 4, outputPer1M: 20, source: 'litellm' }
    fake.info['gemini-4-argon'] = { retiresOn: '2026-12-15', successor: null, modelType: 'chat' }
    const f = feed()

    const first = await f.getEstimatedPrices(1_000)
    expect(first['gemini-4-argon'].inputPer1M).toBe(4)
    expect(scheduled).toHaveLength(1)

    // Availability comes from the same read, not a second query.
    const statuses = await f.getModelStatuses(1_000 + PRICE_READ_TTL_MS - 1)
    expect(statuses['gemini-4-argon'].retiresOn).toBe('2026-12-15')
    expect(fake.store.readModels).toHaveBeenCalledTimes(1)

    await f.getEstimatedPrices(1_000 + PRICE_READ_TTL_MS + 1)
    expect(fake.store.readModels).toHaveBeenCalledTimes(2)
  })

  it('never throws when the table cannot be read, and skips the refresh', async () => {
    vi.mocked(fake.store.readModels).mockRejectedValue(new Error('relation "ai_models" does not exist'))
    await expect(feed().getEstimatedPrices(1_000)).resolves.toEqual({})
    expect(scheduled).toHaveLength(0)
  })
})
