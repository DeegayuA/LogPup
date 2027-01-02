import { eq } from 'drizzle-orm'
import { db } from '@/db'
import { userAiPrefs } from '@/db/schema'
import { AI_FEATURES, type AiFeatureId } from '@/features/gemini/ai-features'
import { isUsableFor, todayIso, type ModelStatuses } from '@/features/gemini/model-status'
import { getModelStatuses } from '@/features/gemini/price-feed'

/** One feature's resolved prefs: whether it may run, and which model (if
 *  any) the user chose for it. `model: null` means "use the feature's
 *  default chain" — the same absent-means-default convention `enabled`
 *  already follows. */
export type AiPrefValue = { enabled: boolean; model: string | null }

/**
 * Pure resolution: absent row = enabled with no model chosen (the product
 * default is fully AI-enabled, on the default chain), stored rows win, ids
 * no feature claims anymore are ignored (a retired feature's row must not
 * break the map).
 */
export function resolvePrefs(
  rows: { feature: string; enabled: boolean; model: string | null }[],
): Record<AiFeatureId, AiPrefValue> {
  const prefs = Object.fromEntries(
    AI_FEATURES.map((f) => [f.id, { enabled: true, model: null }]),
  ) as Record<AiFeatureId, AiPrefValue>
  const known = new Set<string>(AI_FEATURES.map((f) => f.id))
  for (const row of rows) {
    if (known.has(row.feature)) {
      prefs[row.feature as AiFeatureId] = { enabled: row.enabled, model: row.model }
    }
  }
  return prefs
}

/**
 * A chosen model that is no longer usable (retired, gone from Google's list,
 * or the wrong type — model-status.ts) reads as "no choice", so the feature
 * runs on its default chain instead of failing. The stored row is left alone:
 * nothing is written, and if the model ever comes back the choice does too.
 */
export function dropUnusableModels(
  prefs: Record<AiFeatureId, AiPrefValue>,
  statuses: ModelStatuses,
  today: string,
): Record<AiFeatureId, AiPrefValue> {
  const out = { ...prefs }
  for (const feature of AI_FEATURES) {
    const pref = out[feature.id]
    if (pref?.model && !isUsableFor(statuses, pref.model, feature.kind, today)) {
      out[feature.id] = { ...pref, model: null }
    }
  }
  return out
}

export async function getAiPrefs(userId: string): Promise<Record<AiFeatureId, AiPrefValue>> {
  const [rows, statuses] = await Promise.all([
    db
      .select({
        feature: userAiPrefs.feature,
        enabled: userAiPrefs.enabled,
        model: userAiPrefs.model,
      })
      .from(userAiPrefs)
      .where(eq(userAiPrefs.userId, userId)),
    // Never throws: an unreadable ai_models answers {} (everything usable).
    getModelStatuses(),
  ])
  return dropUnusableModels(resolvePrefs(rows), statuses, todayIso())
}

export async function isAiFeatureEnabled(userId: string, id: AiFeatureId): Promise<boolean> {
  // `?? true` is the runtime half of the compile-time guarantee: AiFeatureId is
  // derived from AI_FEATURES, so a missing key cannot happen through the type
  // system — but a caller reaching this with a stale id (a JS caller, a value
  // off the wire) must fail toward the documented "absent = enabled" contract.
  // Falling back to undefined would report an ENABLED feature as switched off.
  return (await getAiPrefs(userId))[id]?.enabled ?? true
}

/**
 * Server-action gate: the user-facing refusal message when the caller has
 * switched this feature off, null when the call may proceed. This is the
 * "off" analog of the NO_KEYS error, and exactly as visible.
 */
export async function aiFeatureDisabledMessage(
  userId: string,
  id: AiFeatureId,
): Promise<string | null> {
  return (await isAiFeatureEnabled(userId, id)) ? null : 'This AI feature is off in your Settings.'
}
