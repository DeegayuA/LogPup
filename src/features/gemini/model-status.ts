import type { FeatureKind, ModelChoice } from '@/features/gemini/ai-features'

/**
 * Is a Gemini model still usable — the rule behind hiding models from the
 * pickers and sending a user whose chosen model went away back to the
 * feature's default (prefs.ts).
 *
 * The facts come from ai_models (migration 0087), filled daily from the same
 * LiteLLM file the prices come from (price-feed.ts). PURE: the statuses and
 * today's date are passed in.
 *
 * UNKNOWN MEANS USABLE. A model the table has never heard of (brand new, or
 * the table is not migrated on this database) stays offered and stays
 * chosen. Hiding everything we cannot vouch for would empty the pickers the
 * first time the table is missing, and silently move every user to a default.
 */

export type ModelStatus = {
  /** Recomputed daily in the database: retired, or gone from Google's list. */
  available: boolean
  /** Google's announced retirement date, YYYY-MM-DD, or null. */
  retiresOn: string | null
  /** The model Google names as its replacement, or null. */
  successor: string | null
  /** LiteLLM's `mode`: chat, image_generation, audio_transcription, ... */
  modelType: string | null
}

export type ModelStatuses = Readonly<Record<string, ModelStatus>>

/**
 * Model types that can never serve a TEXT feature (work-log drafts, notes,
 * Ask, ...). Google's list marks image and transcription models as able to
 * "generateContent", so model-catalog.ts's own classification lets some
 * through — Nano Banana makes images, Transcribe only transcribes audio.
 */
const NOT_FOR_TEXT = new Set([
  'image_generation',
  'video_generation',
  'embedding',
  'audio_transcription',
  'audio_speech',
  'moderation',
  'rerank',
])

/** Today as YYYY-MM-DD in UTC — the same calendar the database's current_date uses. */
export function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

/**
 * Whether `model` may be offered for, and used by, a feature of `kind`.
 * Checks the retirement date too, not only the stored flag, so a model
 * retiring today stops being offered today rather than at the next daily
 * recompute.
 */
export function isUsableFor(
  statuses: ModelStatuses,
  model: string,
  kind: FeatureKind,
  today: string,
): boolean {
  const status = statuses[model]
  if (!status) return true
  if (!status.available) return false
  if (status.retiresOn !== null && status.retiresOn <= today) return false
  if (kind === 'text' && status.modelType !== null && NOT_FOR_TEXT.has(status.modelType)) return false
  return true
}

/** A picker's choices, minus the ones that are not usable for its kind. */
export function usableChoices(
  choices: readonly ModelChoice[],
  statuses: ModelStatuses,
  kind: FeatureKind,
  today: string,
): ModelChoice[] {
  return choices.filter((choice) => isUsableFor(statuses, choice.id, kind, today))
}
