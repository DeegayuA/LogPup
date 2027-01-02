import { describe, expect, it } from 'vitest'

import { parseLiteLlmPrices, parseOpenRouterPrices } from '@/features/gemini/estimated-prices'
import { estimateCostUsd, priceForModel } from '@/features/gemini/pricing'

describe('parseLiteLlmPrices', () => {
  it('reads gemini/ entries as per-1M rates', () => {
    const prices = parseLiteLlmPrices({
      'gemini/gemini-4-argon': { input_cost_per_token: 0.000004, output_cost_per_token: 0.00002 },
      'gemini/gemini-3.5-flash-lite': { input_cost_per_token: 3e-7, output_cost_per_token: 0.0000025 },
    })
    expect(prices['gemini-4-argon']).toEqual({ inputPer1M: 4, outputPer1M: 20 })
    expect(prices['gemini-3.5-flash-lite']).toEqual({ inputPer1M: 0.3, outputPer1M: 2.5 })
  })

  it('skips other providers, half prices, zero placeholders and nonsense', () => {
    const prices = parseLiteLlmPrices({
      'gpt-5': { input_cost_per_token: 0.000001, output_cost_per_token: 0.000002 },
      'vertex_ai/gemini-4-neon': { input_cost_per_token: 0.000003, output_cost_per_token: 0.000015 },
      'gemini/gemini-4-helium': {},
      'gemini/gemini-4-live-translate': { input_cost_per_audio_token: 0.0000035 },
      'gemini/lyria-3.5': { input_cost_per_token: 0, output_cost_per_token: 0 },
      'gemini/gemini-bad': { input_cost_per_token: 5, output_cost_per_token: 5 },
      'gemini/gemini-neg': { input_cost_per_token: -1, output_cost_per_token: 0.000001 },
      sample_spec: { input_cost_per_token: 0.000001, output_cost_per_token: 0.000001 },
    })
    expect(prices).toEqual({})
  })

  it('returns nothing for a response that is not an object', () => {
    expect(parseLiteLlmPrices(null)).toEqual({})
    expect(parseLiteLlmPrices([1, 2])).toEqual({})
    expect(parseLiteLlmPrices('oops')).toEqual({})
  })
})

describe('parseOpenRouterPrices', () => {
  it('reads google/gemini ids and string rates, ignoring :batch variants', () => {
    const prices = parseOpenRouterPrices({
      data: [
        { id: 'google/gemini-4-neon', pricing: { prompt: '0.000003', completion: '0.000015' } },
        { id: 'google/gemini-4-neon:batch', pricing: { prompt: '0.0000015', completion: '0.0000075' } },
        { id: 'anthropic/some-model', pricing: { prompt: '0.000003', completion: '0.000015' } },
        { id: 'google/gemini-helium', pricing: { prompt: '0', completion: '0' } },
        { id: 42 },
      ],
    })
    expect(prices).toEqual({ 'gemini-4-neon': { inputPer1M: 3, outputPer1M: 15 } })
  })

  it('returns nothing when data is missing', () => {
    expect(parseOpenRouterPrices({})).toEqual({})
    expect(parseOpenRouterPrices(undefined)).toEqual({})
  })
})

describe('priceForModel with estimates', () => {
  const at = new Date('2027-01-02T00:00:00Z')
  const estimates = {
    'gemini-4-argon': { inputPer1M: 4, outputPer1M: 20, source: 'litellm' as const },
    'gemini-3.5-flash-lite': { inputPer1M: 99, outputPer1M: 99, source: 'openrouter' as const },
    'gemini-3.1-pro-preview': { inputPer1M: 2, outputPer1M: 12, source: 'manual' as const },
  }

  it('uses an estimate for a model the checked table lacks, marked estimated', () => {
    expect(priceForModel('gemini-4-argon', at, estimates)).toEqual({
      inputPer1M: 4,
      outputPer1M: 20,
      estimated: true,
    })
  })

  it('never lets an estimate override a checked rate', () => {
    expect(priceForModel('gemini-3.5-flash-lite', at, estimates)).toEqual({
      inputPer1M: 0.3,
      outputPer1M: 2.5,
    })
  })

  it('lets a manual stored price win over the checked table, not marked estimated', () => {
    expect(priceForModel('gemini-3.1-pro-preview', at, estimates)).toEqual({ inputPer1M: 2, outputPer1M: 12 })
  })

  it('stays unknown without estimates, as before', () => {
    expect(priceForModel('gemini-4-argon', at)).toBeNull()
    expect(priceForModel('gemini-unheard-of', at, estimates)).toBeNull()
  })

  it('prices a cost from an estimate', () => {
    expect(
      estimateCostUsd({ model: 'gemini-4-argon', inputTokens: 1_000_000, outputTokens: 100_000, at, estimates }),
    ).toBeCloseTo(6)
  })
})
