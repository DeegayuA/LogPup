import { after } from 'next/server'

import {
  parseLiteLlmModelInfo,
  parseLiteLlmPrices,
  parseOpenRouterPrices,
  type EstimatedPrices,
} from '@/features/gemini/estimated-prices'
import type { ModelStatuses } from '@/features/gemini/model-status'
import { dbPriceStore, type PriceSource, type PriceStore } from '@/features/gemini/price-store'

/**
 * Model prices for every Gemini model, kept in the `ai_models` table
 * (migration 0086) and refreshed automatically — no one edits a price file.
 *
 * READ: pages call getEstimatedPrices(). It answers from memory for 10
 * minutes, else with ONE small query on ai_models. Never waits on the
 * internet, never throws: a database error answers with the last prices held,
 * or none — unpriced models then say "price unknown", as before.
 *
 * REFRESH, in the background (Next's `after`, so no page waits on it), at
 * most once a day per source, by whichever server claims it first:
 *  - LiteLLM's price file (~7 MB) is asked for WITH the ETag saved last time.
 *    Unchanged -> GitHub answers 304 with no body, and only `checked_at`
 *    moves. So after the first fetch, the file is downloaded again only when
 *    a price in it actually changed.
 *  - OpenRouter's list (~1 MB, no ETag support) only fills models LiteLLM
 *    does not have.
 * A 'manual' price in ai_models is never overwritten (price-store.ts).
 *
 * COSTS NOTHING: two public files, no key, no Gemini call.
 */

const LITELLM_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json'
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/models'

/** How long a read of ai_models is reused before querying again. */
export const PRICE_READ_TTL_MS = 10 * 60 * 1000
const FETCH_TIMEOUT_MS = 20_000

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>
type Schedule = (task: () => Promise<void>) => void

/** Run after the response is sent; outside a request (tests, scripts) just run. */
const scheduleAfterResponse: Schedule = (task) => {
  const run = () => task().catch(() => undefined)
  try {
    after(run)
  } catch {
    void run()
  }
}

async function refreshSource(
  store: PriceStore,
  fetchImpl: FetchLike,
  source: PriceSource,
): Promise<'skipped' | 'unchanged' | 'changed' | 'failed'> {
  const claim = await store.claim(source)
  if (!claim) return 'skipped'
  try {
    // An ETag is only worth sending if what it vouches for is stored: the
    // prices, and for LiteLLM also the availability facts (absent on a
    // database that had prices before migration 0087 added them).
    const stored =
      (await store.hasPricesFrom(source)) && (source !== 'litellm' || (await store.hasModelInfo()))
    const etag = claim.etag && stored ? claim.etag : null
    const res = await fetchImpl(source === 'litellm' ? LITELLM_URL : OPENROUTER_URL, {
      headers: etag ? { 'If-None-Match': etag } : {},
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: 'no-store',
    })
    if (res.status === 304) {
      await store.finish(source, { kind: 'unchanged' })
      return 'unchanged'
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const body: unknown = await res.json()
    const prices = source === 'litellm' ? parseLiteLlmPrices(body) : parseOpenRouterPrices(body)
    if (Object.keys(prices).length === 0) throw new Error('No Gemini prices found in the list')
    await store.savePrices(source, prices)
    if (source === 'litellm') await store.saveModelInfo(parseLiteLlmModelInfo(body))
    await store.finish(source, { kind: 'changed', etag: res.headers.get('etag') })
    return 'changed'
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await store.finish(source, { kind: 'failed', error: message }).catch(() => undefined)
    return 'failed'
  }
}

export function createPriceFeed(deps: {
  store: PriceStore
  fetchImpl: FetchLike
  schedule: Schedule
}) {
  type Held = { prices: EstimatedPrices; statuses: ModelStatuses }
  let memo: ({ at: number } & Held) | null = null

  /**
   * LiteLLM first so OpenRouter only fills what is left. Availability is
   * recomputed on every run that was due (not only when a list changed): a
   * retirement date passes whether or not anybody edited the file.
   */
  async function refresh(): Promise<void> {
    const results = [
      await refreshSource(deps.store, deps.fetchImpl, 'litellm'),
      await refreshSource(deps.store, deps.fetchImpl, 'openrouter'),
    ]
    if (results.some((r) => r !== 'skipped')) {
      await deps.store.recomputeAvailability().catch(() => undefined)
      memo = null
    }
  }

  /** One read of ai_models serves both prices and availability. */
  async function load(now: number): Promise<Held> {
    if (memo !== null && now - memo.at < PRICE_READ_TTL_MS) return memo
    try {
      const { prices, statuses } = await deps.store.readModels()
      memo = { at: now, prices, statuses }
    } catch {
      // Table missing (migration not applied here) or DB unreachable: keep
      // whatever was held, try again after the TTL, and skip the refresh.
      memo = { at: now, prices: memo?.prices ?? {}, statuses: memo?.statuses ?? {} }
      return memo
    }
    deps.schedule(refresh)
    return memo
  }

  async function getEstimatedPrices(now: number = Date.now()): Promise<EstimatedPrices> {
    return (await load(now)).prices
  }

  /** Availability per model (model-status.ts). Unknown models are absent, i.e. usable. */
  async function getModelStatuses(now: number = Date.now()): Promise<ModelStatuses> {
    return (await load(now)).statuses
  }

  return {
    getEstimatedPrices,
    getModelStatuses,
    refresh,
    /** Test seam. */
    reset() {
      memo = null
    },
  }
}

const feed = createPriceFeed({
  store: dbPriceStore,
  fetchImpl: (url, init) => fetch(url, init),
  schedule: scheduleAfterResponse,
})

/**
 * Stored prices for every model that has one. Pass the result to
 * priceForModel / estimateCostUsd as `estimates`.
 */
export const getEstimatedPrices = feed.getEstimatedPrices

/**
 * Whether each known model is still usable (retired, gone from Google, or the
 * wrong type). Read with isUsableFor / usableChoices in model-status.ts.
 */
export const getModelStatuses = feed.getModelStatuses
