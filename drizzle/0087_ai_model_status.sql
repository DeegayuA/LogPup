-- Availability for each Gemini model in ai_models (table from 0086).
-- Filled by the daily refresh in src/features/gemini/price-feed.ts from the
-- same LiteLLM file the prices come from (only downloaded when it changed):
--   retires_on  - Google's announced retirement date (deprecation_date)
--   successor   - the model Google says replaces it (successor_model)
--   model_type  - chat / image_generation / audio_transcription / ... (mode)
-- `available` is recomputed once a day: false once the retirement date has
-- passed, or when Google's own model list has not shown the model for 7
-- days. A user whose chosen model becomes unavailable is sent to the
-- feature's default model (src/features/gemini/prefs.ts).
ALTER TABLE "ai_models" ADD COLUMN IF NOT EXISTS "retires_on" date;
--> statement-breakpoint
ALTER TABLE "ai_models" ADD COLUMN IF NOT EXISTS "successor" text;
--> statement-breakpoint
ALTER TABLE "ai_models" ADD COLUMN IF NOT EXISTS "model_type" text;
--> statement-breakpoint
ALTER TABLE "ai_models" ADD COLUMN IF NOT EXISTS "available" boolean DEFAULT true NOT NULL;
