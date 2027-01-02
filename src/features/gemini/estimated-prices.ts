import type { ModelPrice } from '@/features/gemini/pricing'

/**
 * Turning two free, public price lists into a per-model rate LogPup can show
 * when `pricing.ts` has no checked figure for a model.
 *
 * WHY. Model discovery (model-discovery.ts) offers every model Google ships,
 * the day it ships — but Google publishes no price API, so a new model sat in
 * every picker as "price unknown" until somebody edited pricing.ts. These two
 * lists are updated by other people within about a day of a release:
 *
 *  - LiteLLM's model_prices_and_context_window.json (community-kept, on
 *    GitHub). Keys are `gemini/<model id>`, rates are USD PER TOKEN. Tracks
 *    Google's own Standard paid-tier list closely, so it is the PRIMARY.
 *  - OpenRouter's /api/v1/models. Ids are `google/<model id>`, rates are USD
 *    per token as strings. Its rates can carry OpenRouter's own margin (seen:
 *    3.8 Flash at $1.65 where Google lists $1.50), so it only FILLS GAPS the
 *    primary leaves.
 *
 * Neither is Google. So a price from here is always marked estimated, and the
 * hand-checked PRICE_TABLE always wins over it (see priceForModel).
 *
 * PURE: no fetch, no clock. price-feed.ts does the network and price-store.ts
 * the database (table ai_models); every rule below is testable against a
 * fixture.
 */

/**
 * Stored prices by model id, as read from ai_models. `source` says who set
 * it: 'manual' is a person (checked, wins over pricing.ts's table); the two
 * list names are estimates (used only where pricing.ts has no row).
 */
export type EstimatedPrices = Readonly<
  Record<string, ModelPrice & { source?: 'litellm' | 'openrouter' | 'manual' }>
>

/**
 * Above this a figure is treated as a parse error, not a price. The dearest
 * Gemini rate anywhere today is ~$21/1M (live translate output); 1000 leaves
 * room for a real premium model while still rejecting a per-token figure that
 * was multiplied twice, or a per-image price landing in a per-token field.
 */
const MAX_PER_1M = 1000

/** Per-token USD (number or numeric string) -> per-1M USD, or null. */
function per1M(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null
  const scaled = Math.round(n * 1_000_000 * 10_000) / 10_000
  return scaled > 0 && scaled <= MAX_PER_1M ? scaled : null
}

/**
 * A price needs BOTH directions. A model with only an input rate (or a 0/0
 * placeholder, as LiteLLM lists for some music models) gets no entry:
 * half a price is more misleading than "price unknown" — the same rule
 * pricing.ts states for its own table.
 */
function pair(input: unknown, output: unknown): ModelPrice | null {
  const inputPer1M = per1M(input)
  const outputPer1M = per1M(output)
  if (inputPer1M === null || outputPer1M === null) return null
  return { inputPer1M, outputPer1M }
}

/** Only ids that look like a Gemini API model name — nothing else is offered. */
const GEMINI_ID = /^gemini-[a-z0-9][a-z0-9.-]*$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseLiteLlmPrices(json: unknown): Record<string, ModelPrice> {
  const out: Record<string, ModelPrice> = {}
  if (!isRecord(json)) return out
  for (const [key, entry] of Object.entries(json)) {
    if (!key.startsWith('gemini/') || !isRecord(entry)) continue
    const id = key.slice('gemini/'.length)
    if (!GEMINI_ID.test(id)) continue
    const price = pair(entry.input_cost_per_token, entry.output_cost_per_token)
    if (price) out[id] = price
  }
  return out
}

export function parseOpenRouterPrices(json: unknown): Record<string, ModelPrice> {
  const out: Record<string, ModelPrice> = {}
  if (!isRecord(json) || !Array.isArray(json.data)) return out
  for (const entry of json.data) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue
    // `google/gemini-4-neon:batch` and similar variants carry a different
    // (discounted) rate for a different way of calling — LogPup calls the
    // Standard endpoint, so only the plain id is a fair price.
    if (!entry.id.startsWith('google/') || entry.id.includes(':')) continue
    const id = entry.id.slice('google/'.length)
    if (!GEMINI_ID.test(id) || !isRecord(entry.pricing)) continue
    const price = pair(entry.pricing.prompt, entry.pricing.completion)
    if (price) out[id] = price
  }
  return out
}

/** What LiteLLM says about a model besides its price (migration 0087 columns). */
export type LiteLlmModelInfo = {
  /** Google's announced retirement date, YYYY-MM-DD, or null. */
  retiresOn: string | null
  /** The model Google names as its replacement, or null. */
  successor: string | null
  /** LiteLLM's `mode`: chat, image_generation, audio_transcription, ... */
  modelType: string | null
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/** Strips a `gemini/` provider prefix LiteLLM sometimes puts on successors. */
function bareId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const id = value.startsWith('gemini/') ? value.slice('gemini/'.length) : value
  return GEMINI_ID.test(id) ? id : null
}

/**
 * Retirement date, replacement and type for every Gemini model in the
 * LiteLLM file — including ones with no price, since "is it still
 * available?" does not depend on knowing what it costs.
 */
export function parseLiteLlmModelInfo(json: unknown): Record<string, LiteLlmModelInfo> {
  const out: Record<string, LiteLlmModelInfo> = {}
  if (!isRecord(json)) return out
  for (const [key, entry] of Object.entries(json)) {
    if (!key.startsWith('gemini/') || !isRecord(entry)) continue
    const id = key.slice('gemini/'.length)
    if (!GEMINI_ID.test(id)) continue
    const date = typeof entry.deprecation_date === 'string' ? entry.deprecation_date.slice(0, 10) : null
    out[id] = {
      retiresOn: date && ISO_DAY.test(date) ? date : null,
      successor: bareId(entry.successor_model),
      modelType: typeof entry.mode === 'string' && entry.mode.length <= 40 ? entry.mode : null,
    }
  }
  return out
}
