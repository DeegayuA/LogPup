import { describe, expect, it, vi } from 'vitest'

vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/features/gemini/price-feed', () => ({ getModelStatuses: async () => ({}) }))

import { parseLiteLlmModelInfo } from '@/features/gemini/estimated-prices'
import { isUsableFor, todayIso, usableChoices, type ModelStatuses } from '@/features/gemini/model-status'
import { dropUnusableModels, resolvePrefs } from '@/features/gemini/prefs'

const TODAY = '2027-01-02'

const statuses: ModelStatuses = {
  'gemini-4-argon': { available: true, retiresOn: '2026-12-15', successor: 'gemini-4-carbon', modelType: 'chat' },
  'gemini-3.1-flash-tts-preview': { available: true, retiresOn: '2027-01-30', successor: null, modelType: 'audio_speech' },
  'gemini-nano-banana-3': { available: true, retiresOn: null, successor: null, modelType: 'image_generation' },
  'gemini-transcribe-live-1': { available: true, retiresOn: null, successor: null, modelType: 'audio_transcription' },
  'gemini-old-gone': { available: false, retiresOn: null, successor: null, modelType: 'chat' },
  'gemini-3.8-flash': { available: true, retiresOn: null, successor: null, modelType: 'chat' },
}

describe('isUsableFor', () => {
  it('hides a model whose retirement date has passed, even before the daily recompute', () => {
    expect(isUsableFor(statuses, 'gemini-4-argon', 'text', TODAY)).toBe(false)
  })

  it('keeps a model that retires later', () => {
    expect(isUsableFor(statuses, 'gemini-3.1-flash-tts-preview', 'tts', TODAY)).toBe(true)
    expect(isUsableFor(statuses, 'gemini-3.1-flash-tts-preview', 'tts', '2027-01-30')).toBe(false)
  })

  it('hides a model the database marked unavailable', () => {
    expect(isUsableFor(statuses, 'gemini-old-gone', 'text', TODAY)).toBe(false)
  })

  it('hides image and transcription models from text features only', () => {
    expect(isUsableFor(statuses, 'gemini-nano-banana-3', 'text', TODAY)).toBe(false)
    expect(isUsableFor(statuses, 'gemini-transcribe-live-1', 'text', TODAY)).toBe(false)
    expect(isUsableFor(statuses, 'gemini-transcribe-live-1', 'live', TODAY)).toBe(true)
  })

  it('treats a model the table has never heard of as usable', () => {
    expect(isUsableFor(statuses, 'gemini-9-brand-new', 'text', TODAY)).toBe(true)
    expect(isUsableFor({}, 'gemini-4-argon', 'text', TODAY)).toBe(true)
  })
})

describe('usableChoices', () => {
  it('filters a picker list', () => {
    const choices = [
      { id: 'gemini-4-argon', label: 'Gemini 4 Argon', stability: 'stable' as const, freeTier: true },
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', stability: 'stable' as const, freeTier: true },
      { id: 'gemini-nano-banana-3', label: 'Nano Banana 3', stability: 'stable' as const, freeTier: true },
    ]
    expect(usableChoices(choices, statuses, 'text', TODAY).map((c) => c.id)).toEqual(['gemini-3.8-flash'])
  })
})

describe('dropUnusableModels', () => {
  it('sends a user whose chosen model is retired to the default, keeping other choices', () => {
    const prefs = resolvePrefs([
      { feature: 'worklog-draft', enabled: true, model: 'gemini-4-argon' },
      { feature: 'sprint-draft', enabled: false, model: 'gemini-3.8-flash' },
    ])
    const out = dropUnusableModels(prefs, statuses, TODAY)
    expect(out['worklog-draft']).toEqual({ enabled: true, model: null })
    expect(out['sprint-draft']).toEqual({ enabled: false, model: 'gemini-3.8-flash' })
  })

  it('changes nothing when availability is unknown', () => {
    const prefs = resolvePrefs([{ feature: 'worklog-draft', enabled: true, model: 'gemini-4-argon' }])
    expect(dropUnusableModels(prefs, {}, TODAY)['worklog-draft'].model).toBe('gemini-4-argon')
  })
})

describe('parseLiteLlmModelInfo', () => {
  it('reads retirement date, successor and type, with or without a price', () => {
    const info = parseLiteLlmModelInfo({
      'gemini/gemini-4-argon': { mode: 'chat', deprecation_date: '2026-12-15', successor_model: 'gemini/gemini-4-carbon' },
      'gemini/gemini-4-helium': { mode: 'chat' },
      'gemini/gemini-bad-date': { mode: 'chat', deprecation_date: 'soon' },
      'openai/gpt-x': { mode: 'chat' },
    })
    expect(info['gemini-4-argon']).toEqual({ retiresOn: '2026-12-15', successor: 'gemini-4-carbon', modelType: 'chat' })
    expect(info['gemini-4-helium']).toEqual({ retiresOn: null, successor: null, modelType: 'chat' })
    expect(info['gemini-bad-date'].retiresOn).toBeNull()
    expect(Object.keys(info)).not.toContain('gpt-x')
  })
})

describe('todayIso', () => {
  it('is the UTC calendar day', () => {
    expect(todayIso(new Date('2027-01-02T23:30:00Z'))).toBe('2027-01-02')
  })
})
