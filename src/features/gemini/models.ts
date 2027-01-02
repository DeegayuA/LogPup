// The model routing table: which Gemini model (chain) each kind of work in
// LogPup uses, in fallback order. One place to look, one place to bump.
//
// Every chain is ordered best-first; the caller walks it left to right when a
// model is overloaded/retired (see callGemini/callGeminiCore in client.ts and
// mintLiveToken in ../transcription/live-token.ts). Keys stay per-user
// (BYOK, free tier) whatever the chain says — chains change WHICH model is
// asked, never WHOSE quota pays for it.
//
// Server-only concern by convention: nothing here reads NEXT_PUBLIC_* vars.
// The one browser-facing model choice (the Live transcription model, which
// must be overridable per-build) lives in ../transcription/live-protocol.ts
// where Next's literal-substitution rule for NEXT_PUBLIC_* can be respected;
// its chain is re-exported here so this file still names every scenario.

import {
  DEFAULT_GEMINI_MODEL,
  FALLBACK_GEMINI_MODEL,
  GEMINI_MODEL_FALLBACK_ORDER,
} from '@/features/gemini/client'
import { LIVE_MODEL_FALLBACK_ORDER } from '@/features/transcription/live-protocol'

export { DEFAULT_GEMINI_MODEL, FALLBACK_GEMINI_MODEL, LIVE_MODEL_FALLBACK_ORDER }

/**
 * Understanding work — per-segment audio transcription, follow-up
 * resolution. The default chain callGemini already walks; named here so
 * call sites can say what they mean.
 */
export const ANALYSIS_MODELS: readonly string[] = GEMINI_MODEL_FALLBACK_ORDER

/**
 * The one pass over a whole meeting: reconciling speaker labels across every
 * segment, reading the captured screens, and writing minutes somebody will
 * act on.
 *
 * Helium first since Jan 2027: on the public Arena leaderboard it writes about
 * as well as 3.1 Pro (1,496 vs 1,487) and is far ahead on multi-step work
 * (1,284 vs 990), costs ~35% less per meeting, and is stable where Pro is
 * still a preview. Pro stays as the second rung — if real meetings show it
 * writing better minutes, swapping these two entries is the whole change.
 */
export const SYNTHESIS_MODELS: readonly string[] = [
  DEFAULT_GEMINI_MODEL,
  'gemini-3.1-pro-preview',
  ...GEMINI_MODEL_FALLBACK_ORDER.slice(1),
]

/**
 * Short mechanical text work with an obvious right answer — a repo README
 * turned into a one-line app description, a meeting title from its agenda.
 * Flash-Lite first: these are the highest-frequency, lowest-stakes calls in
 * the product, and spending the flagship model on them is what leaves a free
 * key with nothing left for the meeting write-up that matters.
 */
export const QUICK_MODELS: readonly string[] = [
  'gemini-3.5-flash-lite',
  ...GEMINI_MODEL_FALLBACK_ORDER,
]

/**
 * Short interactive answers (the meeting voice assistant): same models as
 * analysis today — flash-tier is both the fastest and the cheapest thing on
 * a free key — kept as its own name so the assistant can diverge (e.g. to a
 * lite model) without touching analysis.
 */
export const ASSISTANT_MODELS: readonly string[] = GEMINI_MODEL_FALLBACK_ORDER

/**
 * Text-to-speech ("AI talks back"), answered by generateContent with
 * responseModalities:['AUDIO'] as 24kHz mono 16-bit PCM.
 *
 * Both earlier models (3.1 Flash TTS preview, 2.5 Flash TTS preview) shut down
 * on 30 Jan 2027; Google names the 3.8 pair as their replacement. Flash-Lite
 * TTS first: the cheapest voice that is not retiring ($1 in / $12 audio out
 * per 1M) and it lists Sinhala. 3.8 Flash TTS, the richer voice at 1.5x the
 * audio price, is the fallback.
 */
export const TTS_MODEL_FALLBACK_ORDER: readonly string[] = [
  'gemini-3.8-flash-lite-tts',
  'gemini-3.8-flash-tts',
]

/**
 * Voice used for spoken output. One fixed prebuilt voice — a stable "LogPup
 * voice" beats a per-call roulette; change it here, everywhere follows.
 */
export const TTS_VOICE = 'Kore'
