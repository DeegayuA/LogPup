import { and, eq, isNull, lt, or, sql } from 'drizzle-orm'

import { db } from '@/db'
import { aiModels, aiPriceSources } from '@/db/schema'
import type { LiteLlmModelInfo } from '@/features/gemini/estimated-prices'
import type { ModelStatus } from '@/features/gemini/model-status'
import type { ModelPrice } from '@/features/gemini/pricing'

/**
 * The database side of model prices (tables from migration 0086): read the
 * stored prices, and the few writes the daily refresh makes. Kept behind the
 * PriceStore shape so price-feed.ts's refresh rules are testable with a fake.
 *
 * Neon over HTTP has no transactions, so every write here is ONE statement
 * that is safe on its own: the lock is a conditional UPDATE, and saving prices
 * is a single multi-row upsert.
 */

export type PriceSource = 'litellm' | 'openrouter'
export type StoredPriceSource = PriceSource | 'manual'

export type StoredPrice = ModelPrice & { source: StoredPriceSource }

/** Everything the app reads from ai_models, in one query. */
export type StoredModels = {
  /** Every model with a stored price. */
  prices: Record<string, StoredPrice>
  /** Every model the table knows, with its availability (migration 0087). */
  statuses: Record<string, ModelStatus>
}

export type PriceStore = {
  /** Prices and availability for every model in ai_models. */
  readModels(): Promise<StoredModels>
  /**
   * Take the refresh for `source` if it is due (not checked for a day) and
   * nobody else holds it. Returns the stored ETag, or null when not due or
   * already taken — one server refreshes, the rest carry on.
   */
  claim(source: PriceSource): Promise<{ etag: string | null } | null>
  /** Whether any price from `source` is stored — an ETag with no rows behind it is useless. */
  hasPricesFrom(source: PriceSource): Promise<boolean>
  /** Upsert prices; never overwrites a 'manual' price, and OpenRouter never overwrites LiteLLM. */
  savePrices(source: PriceSource, prices: Record<string, ModelPrice>): Promise<void>
  /** Whether any model's type is stored yet — false right after migration 0087. */
  hasModelInfo(): Promise<boolean>
  /** Save retirement date, replacement and type from the LiteLLM file. */
  saveModelInfo(info: Record<string, LiteLlmModelInfo>): Promise<void>
  /**
   * Recompute `available` for every model: false once its retirement date
   * has passed, or once Google's list has stopped showing it while still
   * showing others (see the SQL for why "while still showing others").
   */
  recomputeAvailability(): Promise<void>
  /** Release the claim, recording the outcome. */
  finish(
    source: PriceSource,
    outcome: { kind: 'unchanged' } | { kind: 'changed'; etag: string | null } | { kind: 'failed'; error: string },
  ): Promise<void>
}

/** One model as Google's model list describes it (model-discovery.ts). */
export type SeenModel = { model: string; label: string; kind: string; stability: string }

/**
 * Record the models Google lists right now: label, kind, stability, and
 * last_seen_at. A model whose last_seen_at stops moving has been shut down.
 * Never touches the price columns.
 */
export async function recordSeenModels(models: readonly SeenModel[]): Promise<void> {
  if (models.length === 0) return
  await db
    .insert(aiModels)
    .values(models.map((m) => ({ ...m, lastSeenAt: sql`now()` })))
    .onConflictDoUpdate({
      target: aiModels.model,
      set: {
        label: sql`excluded.label`,
        kind: sql`excluded.kind`,
        stability: sql`excluded.stability`,
        lastSeenAt: sql`now()`,
        updatedAt: sql`now()`,
      },
    })
}

const REFRESH_EVERY = sql`interval '1 day'`
/** A failed refresh is retried after an hour, not on the next page view. */
const RETRY_FAILED_AS_IF_CHECKED = sql`now() - interval '23 hours'`

export const dbPriceStore: PriceStore = {
  async readModels() {
    const rows = await db
      .select({
        model: aiModels.model,
        inputPer1M: aiModels.inputPer1M,
        outputPer1M: aiModels.outputPer1M,
        source: aiModels.priceSource,
        available: aiModels.available,
        retiresOn: aiModels.retiresOn,
        successor: aiModels.successor,
        modelType: aiModels.modelType,
      })
      .from(aiModels)
    const prices: Record<string, StoredPrice> = {}
    const statuses: Record<string, ModelStatus> = {}
    for (const row of rows) {
      statuses[row.model] = {
        available: row.available,
        retiresOn: row.retiresOn,
        successor: row.successor,
        modelType: row.modelType,
      }
      if (row.inputPer1M === null || row.outputPer1M === null) continue
      const source = row.source
      if (source !== 'litellm' && source !== 'openrouter' && source !== 'manual') continue
      prices[row.model] = { inputPer1M: row.inputPer1M, outputPer1M: row.outputPer1M, source }
    }
    return { prices, statuses }
  },

  async claim(source) {
    const rows = await db
      .update(aiPriceSources)
      .set({ lockedUntil: sql`now() + interval '5 minutes'` })
      .where(
        and(
          eq(aiPriceSources.source, source),
          or(isNull(aiPriceSources.lockedUntil), lt(aiPriceSources.lockedUntil, sql`now()`)),
          or(isNull(aiPriceSources.checkedAt), lt(aiPriceSources.checkedAt, sql`now() - ${REFRESH_EVERY}`)),
        ),
      )
      .returning({ etag: aiPriceSources.etag })
    return rows[0] ?? null
  },

  async hasPricesFrom(source) {
    const rows = await db
      .select({ model: aiModels.model })
      .from(aiModels)
      .where(eq(aiModels.priceSource, source))
      .limit(1)
    return rows.length > 0
  },

  async savePrices(source, prices) {
    const values = Object.entries(prices).map(([model, price]) => ({
      model,
      inputPer1M: price.inputPer1M,
      outputPer1M: price.outputPer1M,
      priceSource: source,
      priceChangedAt: sql`now()`,
      priceCheckedAt: sql`now()`,
    }))
    if (values.length === 0) return
    await db
      .insert(aiModels)
      .values(values)
      .onConflictDoUpdate({
        target: aiModels.model,
        set: {
          inputPer1M: sql`excluded.input_per_1m`,
          outputPer1M: sql`excluded.output_per_1m`,
          priceSource: sql`excluded.price_source`,
          // Only a real change moves this; a re-confirmed price keeps its date.
          priceChangedAt: sql`case when ${aiModels.inputPer1M} is distinct from excluded.input_per_1m
            or ${aiModels.outputPer1M} is distinct from excluded.output_per_1m
            then now() else ${aiModels.priceChangedAt} end`,
          priceCheckedAt: sql`now()`,
          updatedAt: sql`now()`,
        },
        // Priority: manual > litellm > openrouter. A lower source may fill a
        // gap but never replaces a higher one's price.
        setWhere:
          source === 'litellm'
            ? sql`${aiModels.priceSource} is distinct from 'manual'`
            : sql`${aiModels.priceSource} is null or ${aiModels.priceSource} = 'openrouter'`,
      })
  },

  async hasModelInfo() {
    const rows = await db
      .select({ model: aiModels.model })
      .from(aiModels)
      .where(sql`${aiModels.modelType} is not null`)
      .limit(1)
    return rows.length > 0
  },

  async saveModelInfo(info) {
    const values = Object.entries(info).map(([model, i]) => ({
      model,
      retiresOn: i.retiresOn,
      successor: i.successor,
      modelType: i.modelType,
    }))
    if (values.length === 0) return
    await db
      .insert(aiModels)
      .values(values)
      .onConflictDoUpdate({
        target: aiModels.model,
        set: {
          retiresOn: sql`excluded.retires_on`,
          successor: sql`excluded.successor`,
          modelType: sql`excluded.model_type`,
          updatedAt: sql`now()`,
        },
      })
  },

  async recomputeAvailability() {
    // "Gone from Google" is RELATIVE to the newest sighting, not to now():
    // last_seen_at only moves when somebody opens a model picker, so a quiet
    // week must not make every model look gone (which would move every user
    // to the default). A model counts as gone only when Google's list has
    // been read at least two days after the last time it was on it.
    await db.execute(sql`
      update ${aiModels} set
        available = next.available,
        updated_at = now()
      from (
        select m.model,
          (m.retires_on is null or m.retires_on > current_date)
          and (m.last_seen_at is null
               or m.last_seen_at > (select max(last_seen_at) from ${aiModels}) - interval '2 days')
          as available
        from ${aiModels} m
      ) as next
      where ${aiModels.model} = next.model
        and ${aiModels.available} is distinct from next.available
    `)
  },

  async finish(source, outcome) {
    const base = { lockedUntil: null }
    const set =
      outcome.kind === 'failed'
        ? { ...base, lastError: outcome.error.slice(0, 500), checkedAt: RETRY_FAILED_AS_IF_CHECKED }
        : outcome.kind === 'unchanged'
          ? { ...base, lastError: null, checkedAt: sql`now()` }
          : { ...base, lastError: null, checkedAt: sql`now()`, changedAt: sql`now()`, etag: outcome.etag }
    await db.update(aiPriceSources).set(set).where(eq(aiPriceSources.source, source))
  },
}
