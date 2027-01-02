-- One row per Gemini model: what Google lists, and what it costs.
-- Google publishes no price API, so prices come from two free public lists
-- (LiteLLM's price file on GitHub, then OpenRouter) refreshed at most once a
-- day by src/features/gemini/price-feed.ts. A 'manual' price is set by a
-- person and is never overwritten by the daily refresh.
-- Both price columns are NULL together or set together: half a price is
-- never stored.
CREATE TABLE IF NOT EXISTS "ai_models" (
	"model" text PRIMARY KEY NOT NULL,
	"label" text,
	"kind" text,
	"stability" text,
	"input_per_1m" numeric(12, 4),
	"output_per_1m" numeric(12, 4),
	"price_source" text,
	"price_changed_at" timestamp with time zone,
	"price_checked_at" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_models_price_pair" CHECK (("input_per_1m" IS NULL) = ("output_per_1m" IS NULL)),
	CONSTRAINT "ai_models_price_positive" CHECK ("input_per_1m" IS NULL OR ("input_per_1m" > 0 AND "output_per_1m" > 0)),
	CONSTRAINT "ai_models_price_source" CHECK ("price_source" IS NULL OR "price_source" IN ('litellm', 'openrouter', 'manual'))
);
--> statement-breakpoint
-- One row per price list: the ETag fingerprint that lets the daily refresh
-- ask "changed since?" and download nothing when it has not, plus a short
-- lock so two servers never refresh at the same moment.
CREATE TABLE IF NOT EXISTS "ai_price_sources" (
	"source" text PRIMARY KEY NOT NULL,
	"etag" text,
	"checked_at" timestamp with time zone,
	"changed_at" timestamp with time zone,
	"last_error" text,
	"locked_until" timestamp with time zone
);
--> statement-breakpoint
INSERT INTO "ai_price_sources" ("source") VALUES ('litellm'), ('openrouter') ON CONFLICT ("source") DO NOTHING;
