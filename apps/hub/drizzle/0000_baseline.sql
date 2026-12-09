-- Diacritic-insensitive search ("viet nam" finds "Việt Nam"). unaccent is a trusted extension, so
-- hub_owner may create it. It lives in its own schema: its functions are executable by PUBLIC,
-- which schema `public` must never hold (see the catalog test).
CREATE SCHEMA IF NOT EXISTS extensions;
--> statement-breakpoint
REVOKE ALL ON SCHEMA extensions FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA extensions TO hub_app, hub_system;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS unaccent SCHEMA extensions;
--> statement-breakpoint
-- Trigram similarity for the near-identical comment check; also a trusted extension.
CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA extensions;
--> statement-breakpoint
-- unaccent() is only STABLE (it reads its dictionary by name through search_path); naming the
-- dictionary explicitly makes the result fixed, so a generated column and its index may use it.
CREATE OR REPLACE FUNCTION public.immutable_unaccent(text)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
AS $$ SELECT extensions.unaccent('extensions.unaccent'::regdictionary, $1) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.immutable_unaccent(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.immutable_unaccent(text) TO hub_app, hub_system;
--> statement-breakpoint
CREATE SEQUENCE "public"."items_rev_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE SEQUENCE "public"."pool_rev_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"target" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "secrets" (
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"ciphertext" text NOT NULL,
	"iv" text NOT NULL,
	"tag" text NOT NULL,
	"key_version" integer NOT NULL,
	"last4" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "secrets_workspace_id_name_pk" PRIMARY KEY("workspace_id","name")
);
--> statement-breakpoint
ALTER TABLE "secrets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "signal_alerts" (
	"key" text PRIMARY KEY NOT NULL,
	"severity" text NOT NULL,
	"facts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "signal_alerts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "signal_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "signal_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"severity" text NOT NULL,
	"workspace_id" uuid,
	"industry_id" uuid,
	"channel" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "signal_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "workspace_keys" (
	"workspace_id" uuid NOT NULL,
	"key_version" integer NOT NULL,
	"wrapped_dek" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_keys_workspace_id_key_version_pk" PRIMARY KEY("workspace_id","key_version")
);
--> statement-breakpoint
ALTER TABLE "workspace_keys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "account_health" (
	"social_account_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"locked_until" timestamp with time zone,
	"locked_at" timestamp with time zone,
	"strikes" integer DEFAULT 0 NOT NULL,
	"last_error_code" text,
	"last_error_at" timestamp with time zone,
	"runs_today" integer DEFAULT 0 NOT NULL,
	"runs_day" date
);
--> statement-breakpoint
ALTER TABLE "account_health" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "social_account_grants" (
	"workspace_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_account_grants_account_id_member_id_pk" PRIMARY KEY("account_id","member_id")
);
--> statement-breakpoint
ALTER TABLE "social_account_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "social_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"handle" text NOT NULL,
	"label" text,
	"agent_id" uuid,
	"profile" text,
	"daily_run_cap" integer DEFAULT 30 NOT NULL,
	"active_hours_start" smallint,
	"active_hours_end" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_accounts_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "social_accounts_daily_run_cap_check" CHECK ("social_accounts"."daily_run_cap" between 1 and 500),
	CONSTRAINT "social_accounts_active_hours_check" CHECK (("social_accounts"."active_hours_start" is null and "social_accounts"."active_hours_end" is null) or ("social_accounts"."active_hours_start" between 0 and 23 and "social_accounts"."active_hours_end" between 0 and 23 and "social_accounts"."active_hours_start" <> "social_accounts"."active_hours_end")),
	CONSTRAINT "social_accounts_platform_check" CHECK ("social_accounts"."platform" in ('facebook', 'threads', 'reddit', 'x', 'instagram')),
	CONSTRAINT "social_accounts_assignment_check" CHECK (("social_accounts"."agent_id" is null) = ("social_accounts"."profile" is null))
);
--> statement-breakpoint
ALTER TABLE "social_accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "agent_cli_authorizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"challenge" text NOT NULL,
	"hostname" text NOT NULL,
	"os" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_cli_authorizations_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
ALTER TABLE "agent_cli_authorizations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "agent_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"input" jsonb NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"agent_id" uuid NOT NULL,
	"profile" text NOT NULL,
	"social_account_id" uuid,
	"attempt" integer DEFAULT 0 NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"cancel_requested" boolean DEFAULT false NOT NULL,
	"not_before" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"last_heartbeat_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"output" jsonb,
	"error" jsonb,
	"observed_url" text,
	"trace_id" text,
	"parent_job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_jobs_state_check" CHECK ("agent_jobs"."state" in ('queued', 'leased', 'started', 'succeeded', 'failed', 'unknown', 'cancelled')),
	CONSTRAINT "agent_jobs_kind_check" CHECK ("agent_jobs"."kind" in ('read.feed', 'write.comment', 'verify.comment', 'read.replies'))
);
--> statement-breakpoint
ALTER TABLE "agent_jobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "agent_profiles" (
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "agent_profiles_workspace_id_agent_id_name_pk" PRIMARY KEY("workspace_id","agent_id","name")
);
--> statement-breakpoint
ALTER TABLE "agent_profiles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"hostname" text NOT NULL,
	"os" text NOT NULL,
	"version" text NOT NULL,
	"secret_hash" text NOT NULL,
	"pending_secret_hash" text,
	"secret_rotated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rotate_requested" boolean DEFAULT false NOT NULL,
	"online" boolean DEFAULT false NOT NULL,
	"last_seen_at" timestamp with time zone,
	"writes" boolean DEFAULT false NOT NULL,
	"kinds" text[],
	"offline_alerted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agents_workspace_id_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
ALTER TABLE "agents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "artifacts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"key" text NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"uploaded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artifacts_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "artifacts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "enrollment_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"hash" text NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"agent_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "enrollment_tokens_hash_unique" UNIQUE("hash")
);
--> statement-breakpoint
ALTER TABLE "enrollment_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "approval_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"chat_id" text NOT NULL,
	"member_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"message_id" text,
	"rendered_version" integer NOT NULL,
	"revoked_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_cards_channel_check" CHECK ("approval_cards"."channel" in ('telegram', 'discord', 'zalo')),
	CONSTRAINT "approval_cards_kind_check" CHECK ("approval_cards"."kind" in ('card', 'edit_prompt'))
);
--> statement-breakpoint
ALTER TABLE "approval_cards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "discord_bots" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"bot_user_id" text NOT NULL,
	"username" text NOT NULL,
	"guild_id" text NOT NULL,
	"guild_name" text,
	"status" text DEFAULT 'ok' NOT NULL,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discord_bots_application_id_unique" UNIQUE("application_id"),
	CONSTRAINT "discord_bots_application_id_check" CHECK ("discord_bots"."application_id" ~ '^[0-9]{17,20}$'),
	CONSTRAINT "discord_bots_bot_user_id_check" CHECK ("discord_bots"."bot_user_id" ~ '^[0-9]{17,20}$'),
	CONSTRAINT "discord_bots_guild_id_check" CHECK ("discord_bots"."guild_id" ~ '^[0-9]{17,20}$'),
	CONSTRAINT "discord_bots_status_check" CHECK ("discord_bots"."status" in ('ok', 'unauthorized', 'no_guild'))
);
--> statement-breakpoint
ALTER TABLE "discord_bots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "telegram_bots" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"bot_id" bigint NOT NULL,
	"username" text NOT NULL,
	"status" text DEFAULT 'ok' NOT NULL,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telegram_bots_bot_id_unique" UNIQUE("bot_id"),
	CONSTRAINT "telegram_bots_status_check" CHECK ("telegram_bots"."status" in ('ok', 'unauthorized', 'conflict'))
);
--> statement-breakpoint
ALTER TABLE "telegram_bots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "zalo_bots" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"bot_id" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'ok' NOT NULL,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "zalo_bots_bot_id_unique" UNIQUE("bot_id"),
	CONSTRAINT "zalo_bots_bot_id_check" CHECK ("zalo_bots"."bot_id" ~ '^[0-9]{5,25}$'),
	CONSTRAINT "zalo_bots_status_check" CHECK ("zalo_bots"."status" in ('ok', 'unauthorized', 'quota'))
);
--> statement-breakpoint
ALTER TABLE "zalo_bots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "group_candidate_scores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"industry_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"sample_size" integer NOT NULL,
	"buyer_posts" integer NOT NULL,
	"new_posts" integer,
	"leads" integer,
	"verdict" text NOT NULL,
	"reason" text NOT NULL,
	"prompt_version" text,
	"model" text,
	"scored_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_candidate_scores_kind_check" CHECK ("group_candidate_scores"."kind" in ('probe', 'review')),
	CONSTRAINT "group_candidate_scores_verdict_check" CHECK ("group_candidate_scores"."verdict" in ('admitted', 'rejected', 'kept', 'retired', 'over_capacity')),
	CONSTRAINT "group_candidate_scores_sample_check" CHECK ("group_candidate_scores"."buyer_posts" between 0 and "group_candidate_scores"."sample_size")
);
--> statement-breakpoint
ALTER TABLE "group_candidate_scores" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "group_candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel" text NOT NULL,
	"group_key" text NOT NULL,
	"title" text,
	"found_by" text NOT NULL,
	"found_industry_id" uuid,
	"state" text DEFAULT 'new' NOT NULL,
	"probe_count" integer DEFAULT 0 NOT NULL,
	"last_probed_at" timestamp with time zone,
	"next_probe_at" timestamp with time zone DEFAULT now(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_candidates_found_by_check" CHECK ("group_candidates"."found_by" in ('search', 'feed')),
	CONSTRAINT "group_candidates_state_check" CHECK ("group_candidates"."state" in ('new', 'probed', 'unreadable', 'name_filtered', 'too_few_posts', 'duplicate'))
);
--> statement-breakpoint
ALTER TABLE "group_candidates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "group_discovery_industries" (
	"industry_id" uuid PRIMARY KEY NOT NULL,
	"last_searched_at" timestamp with time zone,
	"requested_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "group_discovery_industries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "group_searches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"industry_id" uuid NOT NULL,
	"query" text NOT NULL,
	"engine" text NOT NULL,
	"result_count" integer DEFAULT 0 NOT NULL,
	"ok" boolean NOT NULL,
	"error_code" text,
	"searched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "group_searches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "industry_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"industry_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"action" text NOT NULL,
	"params" jsonb NOT NULL,
	"note" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "industry_sources" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "item_classify_failures" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"rev" bigint NOT NULL,
	"attempts" integer NOT NULL,
	"last_failed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "item_classify_failures" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "item_pool_feeds" (
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"pool_feed_id" uuid NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_pool_feeds_item_id_pool_feed_id_pk" PRIMARY KEY("item_id","pool_feed_id")
);
--> statement-breakpoint
ALTER TABLE "item_pool_feeds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "item_sources" (
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_sources_item_id_source_id_pk" PRIMARY KEY("item_id","source_id")
);
--> statement-breakpoint
ALTER TABLE "item_sources" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "item_topics" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"topics" jsonb NOT NULL,
	"rev" bigint NOT NULL,
	"model" text NOT NULL,
	"industry_match" boolean,
	"industry_id" uuid,
	"classified_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "item_topics" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "item_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"text" text NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "item_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"native_id" text NOT NULL,
	"url" text NOT NULL,
	"author" text,
	"text" text NOT NULL,
	"posted_at" timestamp with time zone,
	"raw" jsonb,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rev" bigint DEFAULT nextval('items_rev_seq') NOT NULL,
	"text_rev" bigint DEFAULT nextval('items_rev_seq') NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, public.immutable_unaccent(coalesce(text, '') || ' ' || coalesce(author, '')))) STORED,
	CONSTRAINT "items_workspace_id_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
ALTER TABLE "items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "legacy_id_map" (
	"workspace_id" uuid NOT NULL,
	"table_name" text NOT NULL,
	"legacy_id" text NOT NULL,
	"new_id" uuid NOT NULL,
	CONSTRAINT "legacy_id_map_workspace_id_table_name_legacy_id_pk" PRIMARY KEY("workspace_id","table_name","legacy_id")
);
--> statement-breakpoint
ALTER TABLE "legacy_id_map" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pool_feed_optouts" (
	"workspace_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"action" text NOT NULL,
	"params" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pool_feed_optouts_workspace_id_channel_action_params_pk" PRIMARY KEY("workspace_id","channel","action","params")
);
--> statement-breakpoint
ALTER TABLE "pool_feed_optouts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pool_feeds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel" text NOT NULL,
	"action" text NOT NULL,
	"params" jsonb NOT NULL,
	"next_run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fail_count" integer DEFAULT 0 NOT NULL,
	"empty_count" integer DEFAULT 0 NOT NULL,
	"last_run_at" timestamp with time zone,
	"last_fetched" integer,
	"last_error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pool_feeds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pool_item_feeds" (
	"pool_item_id" uuid NOT NULL,
	"feed_id" uuid NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pool_item_feeds_pool_item_id_feed_id_pk" PRIMARY KEY("pool_item_id","feed_id")
);
--> statement-breakpoint
ALTER TABLE "pool_item_feeds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pool_item_labels" (
	"pool_item_id" uuid NOT NULL,
	"industry_id" uuid NOT NULL,
	"text_rev" bigint NOT NULL,
	"topics" jsonb,
	"industry_match" boolean,
	"model" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"rev" bigint,
	"classified_at" timestamp with time zone,
	CONSTRAINT "pool_item_labels_pool_item_id_industry_id_pk" PRIMARY KEY("pool_item_id","industry_id"),
	CONSTRAINT "pool_item_labels_rev_key" UNIQUE("rev"),
	CONSTRAINT "pool_item_labels_saved_check" CHECK (("pool_item_labels"."rev" is null) = ("pool_item_labels"."topics" is null))
);
--> statement-breakpoint
ALTER TABLE "pool_item_labels" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pool_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel" text NOT NULL,
	"native_id" text NOT NULL,
	"url" text NOT NULL,
	"author" text,
	"text" text NOT NULL,
	"posted_at" timestamp with time zone,
	"raw" jsonb,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"text_rev" bigint DEFAULT nextval('pool_rev_seq') NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pool_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pool_llm_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"industry_id" uuid,
	"task" text NOT NULL,
	"provider_id" uuid,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"input_sha256" text NOT NULL,
	"output" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"latency_ms" integer NOT NULL,
	"ok" boolean NOT NULL,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pool_llm_calls_output_length_check" CHECK (char_length("pool_llm_calls"."output") <= 4000)
);
--> statement-breakpoint
ALTER TABLE "pool_llm_calls" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pool_subscriptions" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"rev" bigint NOT NULL,
	"next_run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pool_subscriptions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"job_id" uuid,
	"fetched" integer DEFAULT 0 NOT NULL,
	"new" integer DEFAULT 0 NOT NULL,
	"updated" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"error_message" text,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"action" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"backend" text NOT NULL,
	"social_account_id" uuid,
	"every_minutes" integer NOT NULL,
	"max_items" integer DEFAULT 20 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"label" text,
	"next_run_at" timestamp with time zone DEFAULT now(),
	"fail_count" integer DEFAULT 0 NOT NULL,
	"empty_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sources_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "sources_backend_check" CHECK ("sources"."backend" in ('public', 'account')),
	CONSTRAINT "sources_account_check" CHECK ("sources"."backend" = 'account' or "sources"."social_account_id" is null),
	CONSTRAINT "sources_every_minutes_check" CHECK ("sources"."every_minutes" between 5 and 10080),
	CONSTRAINT "sources_max_items_check" CHECK ("sources"."max_items" between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "sources" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tiktok_search_days" (
	"day" date PRIMARY KEY NOT NULL,
	"searches" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tiktok_search_days" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "youtube_search_days" (
	"day" date PRIMARY KEY NOT NULL,
	"searches" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "youtube_search_days" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "member_link_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_link_codes_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "member_link_codes_channel_check" CHECK ("member_link_codes"."channel" in ('telegram', 'discord', 'zalo'))
);
--> statement-breakpoint
ALTER TABLE "member_link_codes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "member_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"chat_id" text NOT NULL,
	"display" text,
	"blocked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_links_member_key" UNIQUE("workspace_id","channel","member_id"),
	CONSTRAINT "member_links_chat_key" UNIQUE("workspace_id","channel","chat_id"),
	CONSTRAINT "member_links_channel_check" CHECK ("member_links"."channel" in ('telegram', 'discord', 'zalo'))
);
--> statement-breakpoint
ALTER TABLE "member_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "workspace_settings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"timezone" text DEFAULT 'Asia/Ho_Chi_Minh' NOT NULL,
	"cutover_done" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workspace_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "account" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"password" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invitation" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"inviter_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "member" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo" text,
	"created_at" timestamp NOT NULL,
	"metadata" text,
	"deleted_at" timestamp,
	"deleted_by" text,
	CONSTRAINT "organization_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"expires_at" timestamp NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" uuid NOT NULL,
	"active_organization_id" text,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "industries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name_vi" text NOT NULL,
	"name_en" text NOT NULL,
	"lead_definition" text NOT NULL,
	"score_criteria" jsonb NOT NULL,
	"default_keywords" text[] NOT NULL,
	"default_exclude_keywords" text[] DEFAULT '{}'::text[] NOT NULL,
	"default_service_profile" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_by_workspace_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_at" timestamp with time zone,
	"reviewed_by" text,
	"priority" boolean DEFAULT false NOT NULL,
	CONSTRAINT "industries_status_check" CHECK ("industries"."status" in ('pending', 'approved', 'rejected', 'retired'))
);
--> statement-breakpoint
ALTER TABLE "industries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lead_assignment_rules" (
	"workspace_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	CONSTRAINT "lead_assignment_rules_workspace_id_source_id_pk" PRIMARY KEY("workspace_id","source_id")
);
--> statement-breakpoint
ALTER TABLE "lead_assignment_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lead_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"actor_member_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_events_kind_check" CHECK ("lead_events"."kind" in ('detected', 'scored', 'drafted', 'claimed', 'released', 'assigned', 'stale', 'draft_edited', 'approved', 'skipped', 'approval_revoked', 'dispatch_cancelled', 'dispatched', 'posted', 'verified', 'post_failed', 'post_unknown', 'unknown_resolved', 'posted_manually'))
);
--> statement-breakpoint
ALTER TABLE "lead_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lead_screenings" (
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"text_rev" bigint NOT NULL,
	"verdict" boolean,
	"reason" text,
	"prompt_version" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_error_code" text,
	"last_error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_screenings_workspace_id_item_id_pk" PRIMARY KEY("workspace_id","item_id")
);
--> statement-breakpoint
ALTER TABLE "lead_screenings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lead_settings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"industry_id" uuid,
	"keywords" text[] NOT NULL,
	"exclude_keywords" text[] DEFAULT '{}'::text[] NOT NULL,
	"min_score" real NOT NULL,
	"stale_after_hours" integer NOT NULL,
	"service_profile" jsonb NOT NULL,
	"site_url" text,
	"language" text DEFAULT 'vi' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_settings_min_score_check" CHECK ("lead_settings"."min_score" between 0 and 1),
	CONSTRAINT "lead_settings_stale_after_hours_check" CHECK ("lead_settings"."stale_after_hours" between 1 and 720),
	CONSTRAINT "lead_settings_language_check" CHECK ("lead_settings"."language" in ('vi', 'en'))
);
--> statement-breakpoint
ALTER TABLE "lead_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"status" text NOT NULL,
	"score" real,
	"score_breakdown" jsonb,
	"score_reason" text,
	"score_prompt_version" text,
	"score_model" text,
	"score_failures" integer DEFAULT 0 NOT NULL,
	"author_key" text,
	"author_recently_contacted" boolean DEFAULT false NOT NULL,
	"assignee_member_id" uuid,
	"claimed_at" timestamp with time zone,
	"draft_text" text,
	"draft_model" text,
	"draft_prompt_version" text,
	"drafted_at" timestamp with time zone,
	"draft_edited_by" uuid,
	"draft_edited_at" timestamp with time zone,
	"draft_failures" integer DEFAULT 0 NOT NULL,
	"last_error_code" text,
	"last_error" text,
	"approved_account_id" uuid,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"post_attempt" integer DEFAULT 0 NOT NULL,
	"post_job_id" uuid,
	"manual_posted_by" uuid,
	"manual_posted_at" timestamp with time zone,
	"skip_kind" text,
	"skip_reason" text,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leads_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "leads_one_per_item" UNIQUE("workspace_id","item_id"),
	CONSTRAINT "leads_status_check" CHECK ("leads"."status" in ('detected', 'drafted', 'pending_approval', 'approved', 'dispatched', 'posted', 'verified', 'skipped', 'failed', 'unknown', 'stale')),
	CONSTRAINT "leads_score_check" CHECK ("leads"."score" is null or "leads"."score" between 0 and 1),
	CONSTRAINT "leads_claim_check" CHECK ("leads"."claimed_at" is null or "leads"."assignee_member_id" is not null),
	CONSTRAINT "leads_approval_check" CHECK ("leads"."approved_by" is null or "leads"."approved_at" is not null),
	CONSTRAINT "leads_draft_edit_check" CHECK (("leads"."draft_edited_by" is null) = ("leads"."draft_edited_at" is null)),
	CONSTRAINT "leads_skip_kind_check" CHECK ("leads"."skip_kind" is null or "leads"."skip_kind" in ('not_a_lead')),
	CONSTRAINT "leads_manual_post_check" CHECK (("leads"."manual_posted_by" is null) = ("leads"."manual_posted_at" is null)),
	CONSTRAINT "leads_approved_account_check" CHECK ("leads"."status" <> 'approved' or "leads"."approved_account_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "leads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "llm_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"task" text NOT NULL,
	"provider_id" uuid,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"input_sha256" text NOT NULL,
	"output" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"latency_ms" integer NOT NULL,
	"ok" boolean NOT NULL,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_calls_output_length_check" CHECK (char_length("llm_calls"."output") <= 4000)
);
--> statement-breakpoint
ALTER TABLE "llm_calls" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "llm_providers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"base_url" text,
	"model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_providers_workspace_id_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "llm_providers_kind_check" CHECK ("llm_providers"."kind" in ('ollama', 'anthropic', 'openai_compatible')),
	CONSTRAINT "llm_providers_base_url_check" CHECK (("llm_providers"."kind" = 'anthropic') = ("llm_providers"."base_url" is null))
);
--> statement-breakpoint
ALTER TABLE "llm_providers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "llm_task_routing" (
	"workspace_id" uuid NOT NULL,
	"task" text NOT NULL,
	"provider_id" uuid NOT NULL,
	CONSTRAINT "llm_task_routing_workspace_id_task_pk" PRIMARY KEY("workspace_id","task"),
	CONSTRAINT "llm_task_routing_task_check" CHECK ("llm_task_routing"."task" in ('classify', 'detect', 'score', 'draft', 'suggest_industry'))
);
--> statement-breakpoint
ALTER TABLE "llm_task_routing" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "auto_post_skips" (
	"lead_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"lead_version" integer NOT NULL,
	"reason" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "auto_post_skips" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "budget_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"approved_by" uuid,
	"group_key" text,
	"author_key" text,
	"post_url" text NOT NULL,
	"text" text NOT NULL,
	"slot_at" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'held' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	CONSTRAINT "budget_reservations_job_key" UNIQUE("job_id"),
	CONSTRAINT "budget_reservations_state_check" CHECK ("budget_reservations"."state" in ('held', 'used', 'released', 'extra')),
	CONSTRAINT "budget_reservations_released_check" CHECK (("budget_reservations"."state" = 'released') = ("budget_reservations"."released_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "budget_reservations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "outreach_auto_accounts" (
	"workspace_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"account_id" uuid NOT NULL,
	CONSTRAINT "outreach_auto_accounts_workspace_id_platform_pk" PRIMARY KEY("workspace_id","platform")
);
--> statement-breakpoint
ALTER TABLE "outreach_auto_accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "outreach_settings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"active_hours_start" smallint NOT NULL,
	"active_hours_end" smallint NOT NULL,
	"auto_post_enabled" boolean DEFAULT false NOT NULL,
	"auto_post_threshold" real NOT NULL,
	"tos_accepted_by" uuid,
	"tos_accepted_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outreach_settings_hours_check" CHECK ("outreach_settings"."active_hours_start" between 0 and 23 and "outreach_settings"."active_hours_end" between 0 and 23 and "outreach_settings"."active_hours_start" <> "outreach_settings"."active_hours_end"),
	CONSTRAINT "outreach_settings_threshold_check" CHECK ("outreach_settings"."auto_post_threshold" between 0 and 1),
	CONSTRAINT "outreach_settings_tos_check" CHECK (("outreach_settings"."tos_accepted_by" is null) = ("outreach_settings"."tos_accepted_at" is null)),
	CONSTRAINT "outreach_settings_auto_post_check" CHECK (not "outreach_settings"."auto_post_enabled" or "outreach_settings"."tos_accepted_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "outreach_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "posted_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"job_id" uuid,
	"account_id" uuid,
	"author_key" text,
	"comment_url" text,
	"manual" boolean DEFAULT false NOT NULL,
	"text" text,
	"posted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"verified_at" timestamp with time zone,
	CONSTRAINT "posted_comments_lead_key" UNIQUE("lead_id"),
	CONSTRAINT "posted_comments_item_key" UNIQUE("workspace_id","item_id"),
	CONSTRAINT "posted_comments_manual_check" CHECK ("posted_comments"."manual" = ("posted_comments"."job_id" is null))
);
--> statement-breakpoint
ALTER TABLE "posted_comments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "write_limits" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"per_hour" integer,
	"per_day" integer,
	"min_gap_minutes" integer,
	"jitter_minutes" integer,
	"ramp_up" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "write_limits_bounds_check" CHECK (("write_limits"."per_hour" is null and "write_limits"."per_day" is null and "write_limits"."min_gap_minutes" is null and "write_limits"."jitter_minutes" is null)
          or ("write_limits"."per_hour" is not null and "write_limits"."per_day" is not null and "write_limits"."min_gap_minutes" is not null and "write_limits"."jitter_minutes" is not null
              and "write_limits"."per_hour" between 1 and 50 and "write_limits"."per_day" between 1 and 200 and "write_limits"."min_gap_minutes" between 1 and 1440 and "write_limits"."jitter_minutes" between 0 and 720))
);
--> statement-breakpoint
ALTER TABLE "write_limits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "comment_replies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"posted_comment_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"account_id" uuid,
	"platform" text NOT NULL,
	"native_id" text,
	"dedupe_key" text NOT NULL,
	"author" text NOT NULL,
	"author_url" text,
	"text" text NOT NULL,
	"url" text,
	"published_at" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone,
	"seen_by" uuid,
	CONSTRAINT "comment_replies_dedupe_key" UNIQUE("workspace_id","posted_comment_id","dedupe_key"),
	CONSTRAINT "comment_replies_platform_check" CHECK ("comment_replies"."platform" in ('facebook', 'threads'))
);
--> statement-breakpoint
ALTER TABLE "comment_replies" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "reply_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"reply_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reply_notifications_reply_channel_key" UNIQUE("reply_id","channel"),
	CONSTRAINT "reply_notifications_channel_check" CHECK ("reply_notifications"."channel" in ('telegram', 'discord', 'zalo'))
);
--> statement-breakpoint
ALTER TABLE "reply_notifications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "reply_watches" (
	"posted_comment_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"account_id" uuid,
	"platform" text NOT NULL,
	"step" smallint DEFAULT 0 NOT NULL,
	"next_check_at" timestamp with time zone,
	"job_id" uuid,
	"missing_seen" smallint DEFAULT 0 NOT NULL,
	"failures" smallint DEFAULT 0 NOT NULL,
	"stopped_reason" text,
	"comment_deleted_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reply_watches_platform_check" CHECK ("reply_watches"."platform" in ('facebook', 'threads')),
	CONSTRAINT "reply_watches_step_check" CHECK ("reply_watches"."step" between 0 and 4),
	CONSTRAINT "reply_watches_stopped_reason_check" CHECK ("reply_watches"."stopped_reason" in ('done', 'comment_deleted', 'post_missing', 'account_gone', 'failed')),
	CONSTRAINT "reply_watches_stopped_check" CHECK (("reply_watches"."next_check_at" is null) = ("reply_watches"."stopped_reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "reply_watches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_keys" ADD CONSTRAINT "workspace_keys_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_health" ADD CONSTRAINT "account_health_workspace_id_social_account_id_social_accounts_workspace_id_id_fk" FOREIGN KEY ("workspace_id","social_account_id") REFERENCES "public"."social_accounts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_account_grants" ADD CONSTRAINT "social_account_grants_member_id_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."member"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_account_grants" ADD CONSTRAINT "social_account_grants_workspace_id_account_id_social_accounts_workspace_id_id_fk" FOREIGN KEY ("workspace_id","account_id") REFERENCES "public"."social_accounts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_cli_authorizations" ADD CONSTRAINT "agent_cli_authorizations_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_workspace_id_agent_id_agents_workspace_id_id_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_profiles" ADD CONSTRAINT "agent_profiles_workspace_id_agent_id_agents_workspace_id_id_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_job_id_agent_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."agent_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollment_tokens" ADD CONSTRAINT "enrollment_tokens_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_cards" ADD CONSTRAINT "approval_cards_workspace_id_lead_id_leads_workspace_id_id_fk" FOREIGN KEY ("workspace_id","lead_id") REFERENCES "public"."leads"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discord_bots" ADD CONSTRAINT "discord_bots_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telegram_bots" ADD CONSTRAINT "telegram_bots_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zalo_bots" ADD CONSTRAINT "zalo_bots_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_candidate_scores" ADD CONSTRAINT "group_candidate_scores_candidate_id_group_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."group_candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_candidate_scores" ADD CONSTRAINT "group_candidate_scores_industry_id_industries_id_fk" FOREIGN KEY ("industry_id") REFERENCES "public"."industries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_candidates" ADD CONSTRAINT "group_candidates_found_industry_id_industries_id_fk" FOREIGN KEY ("found_industry_id") REFERENCES "public"."industries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_discovery_industries" ADD CONSTRAINT "group_discovery_industries_industry_id_industries_id_fk" FOREIGN KEY ("industry_id") REFERENCES "public"."industries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_searches" ADD CONSTRAINT "group_searches_industry_id_industries_id_fk" FOREIGN KEY ("industry_id") REFERENCES "public"."industries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "industry_sources" ADD CONSTRAINT "industry_sources_industry_id_industries_id_fk" FOREIGN KEY ("industry_id") REFERENCES "public"."industries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_classify_failures" ADD CONSTRAINT "item_classify_failures_workspace_id_item_id_items_workspace_id_id_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_pool_feeds" ADD CONSTRAINT "item_pool_feeds_pool_feed_id_pool_feeds_id_fk" FOREIGN KEY ("pool_feed_id") REFERENCES "public"."pool_feeds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_pool_feeds" ADD CONSTRAINT "item_pool_feeds_workspace_id_item_id_items_workspace_id_id_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_sources" ADD CONSTRAINT "item_sources_workspace_id_item_id_items_workspace_id_id_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_sources" ADD CONSTRAINT "item_sources_workspace_id_source_id_sources_workspace_id_id_fk" FOREIGN KEY ("workspace_id","source_id") REFERENCES "public"."sources"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_topics" ADD CONSTRAINT "item_topics_workspace_id_item_id_items_workspace_id_id_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_versions" ADD CONSTRAINT "item_versions_workspace_id_item_id_items_workspace_id_id_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_id_map" ADD CONSTRAINT "legacy_id_map_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pool_feed_optouts" ADD CONSTRAINT "pool_feed_optouts_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pool_item_feeds" ADD CONSTRAINT "pool_item_feeds_pool_item_id_pool_items_id_fk" FOREIGN KEY ("pool_item_id") REFERENCES "public"."pool_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pool_item_feeds" ADD CONSTRAINT "pool_item_feeds_feed_id_pool_feeds_id_fk" FOREIGN KEY ("feed_id") REFERENCES "public"."pool_feeds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pool_item_labels" ADD CONSTRAINT "pool_item_labels_pool_item_id_pool_items_id_fk" FOREIGN KEY ("pool_item_id") REFERENCES "public"."pool_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pool_item_labels" ADD CONSTRAINT "pool_item_labels_industry_id_industries_id_fk" FOREIGN KEY ("industry_id") REFERENCES "public"."industries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pool_subscriptions" ADD CONSTRAINT "pool_subscriptions_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_workspace_id_source_id_sources_workspace_id_id_fk" FOREIGN KEY ("workspace_id","source_id") REFERENCES "public"."sources"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sources" ADD CONSTRAINT "sources_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_link_codes" ADD CONSTRAINT "member_link_codes_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_link_codes" ADD CONSTRAINT "member_link_codes_member_id_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."member"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_links" ADD CONSTRAINT "member_links_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_links" ADD CONSTRAINT "member_links_member_id_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."member"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD CONSTRAINT "workspace_settings_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_inviter_id_user_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "industries" ADD CONSTRAINT "industries_created_by_workspace_id_organization_id_fk" FOREIGN KEY ("created_by_workspace_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_assignment_rules" ADD CONSTRAINT "lead_assignment_rules_member_id_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."member"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_assignment_rules" ADD CONSTRAINT "lead_assignment_rules_workspace_id_source_id_sources_workspace_id_id_fk" FOREIGN KEY ("workspace_id","source_id") REFERENCES "public"."sources"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_events" ADD CONSTRAINT "lead_events_workspace_id_lead_id_leads_workspace_id_id_fk" FOREIGN KEY ("workspace_id","lead_id") REFERENCES "public"."leads"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_screenings" ADD CONSTRAINT "lead_screenings_workspace_id_item_id_items_workspace_id_id_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_settings" ADD CONSTRAINT "lead_settings_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_settings" ADD CONSTRAINT "lead_settings_industry_id_industries_id_fk" FOREIGN KEY ("industry_id") REFERENCES "public"."industries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_assignee_member_id_member_id_fk" FOREIGN KEY ("assignee_member_id") REFERENCES "public"."member"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_workspace_id_item_id_items_workspace_id_id_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_calls" ADD CONSTRAINT "llm_calls_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_providers" ADD CONSTRAINT "llm_providers_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_task_routing" ADD CONSTRAINT "llm_task_routing_workspace_id_provider_id_llm_providers_workspace_id_id_fk" FOREIGN KEY ("workspace_id","provider_id") REFERENCES "public"."llm_providers"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_post_skips" ADD CONSTRAINT "auto_post_skips_workspace_id_lead_id_leads_workspace_id_id_fk" FOREIGN KEY ("workspace_id","lead_id") REFERENCES "public"."leads"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_workspace_id_lead_id_leads_workspace_id_id_fk" FOREIGN KEY ("workspace_id","lead_id") REFERENCES "public"."leads"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outreach_auto_accounts" ADD CONSTRAINT "outreach_auto_accounts_workspace_id_account_id_social_accounts_workspace_id_id_fk" FOREIGN KEY ("workspace_id","account_id") REFERENCES "public"."social_accounts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outreach_settings" ADD CONSTRAINT "outreach_settings_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posted_comments" ADD CONSTRAINT "posted_comments_workspace_id_lead_id_leads_workspace_id_id_fk" FOREIGN KEY ("workspace_id","lead_id") REFERENCES "public"."leads"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "write_limits" ADD CONSTRAINT "write_limits_workspace_id_account_id_social_accounts_workspace_id_id_fk" FOREIGN KEY ("workspace_id","account_id") REFERENCES "public"."social_accounts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_replies" ADD CONSTRAINT "comment_replies_posted_comment_id_posted_comments_id_fk" FOREIGN KEY ("posted_comment_id") REFERENCES "public"."posted_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_replies" ADD CONSTRAINT "comment_replies_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_replies" ADD CONSTRAINT "comment_replies_seen_by_member_id_fk" FOREIGN KEY ("seen_by") REFERENCES "public"."member"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_replies" ADD CONSTRAINT "comment_replies_workspace_id_lead_id_leads_workspace_id_id_fk" FOREIGN KEY ("workspace_id","lead_id") REFERENCES "public"."leads"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_notifications" ADD CONSTRAINT "reply_notifications_reply_id_comment_replies_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."comment_replies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_notifications" ADD CONSTRAINT "reply_notifications_member_id_member_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."member"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_watches" ADD CONSTRAINT "reply_watches_posted_comment_id_posted_comments_id_fk" FOREIGN KEY ("posted_comment_id") REFERENCES "public"."posted_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_watches" ADD CONSTRAINT "reply_watches_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_watches" ADD CONSTRAINT "reply_watches_workspace_id_lead_id_leads_workspace_id_id_fk" FOREIGN KEY ("workspace_id","lead_id") REFERENCES "public"."leads"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_workspace_id_at_idx" ON "audit_log" USING btree ("workspace_id","at");--> statement-breakpoint
CREATE INDEX "audit_log_at_idx" ON "audit_log" USING btree ("at");--> statement-breakpoint
CREATE INDEX "signal_events_at_idx" ON "signal_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "social_account_grants_member_idx" ON "social_account_grants" USING btree ("member_id");--> statement-breakpoint
CREATE UNIQUE INDEX "social_accounts_handle_key" ON "social_accounts" USING btree ("workspace_id","platform",lower("handle"));--> statement-breakpoint
CREATE UNIQUE INDEX "social_accounts_one_per_profile" ON "social_accounts" USING btree ("agent_id","profile","platform") WHERE "social_accounts"."agent_id" is not null;--> statement-breakpoint
CREATE INDEX "agent_jobs_claim_idx" ON "agent_jobs" USING btree ("agent_id","not_before") WHERE "agent_jobs"."state" = 'queued';--> statement-breakpoint
CREATE INDEX "agent_jobs_lease_idx" ON "agent_jobs" USING btree ("lease_until") WHERE "agent_jobs"."state" in ('leased', 'started');--> statement-breakpoint
CREATE INDEX "agent_jobs_workspace_created_idx" ON "agent_jobs" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_jobs_workspace_finished_idx" ON "agent_jobs" USING btree ("workspace_id","finished_at");--> statement-breakpoint
CREATE INDEX "agent_jobs_account_open_idx" ON "agent_jobs" USING btree ("social_account_id") WHERE "agent_jobs"."state" in ('queued', 'leased', 'started') and "agent_jobs"."social_account_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_jobs_one_running_per_account" ON "agent_jobs" USING btree ("social_account_id") WHERE "agent_jobs"."state" in ('leased', 'started') and "agent_jobs"."social_account_id" is not null;--> statement-breakpoint
CREATE INDEX "agents_owner_idx" ON "agents" USING btree ("workspace_id","owner_user_id");--> statement-breakpoint
CREATE INDEX "artifacts_job_idx" ON "artifacts" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "approval_cards_card_key" ON "approval_cards" USING btree ("workspace_id","channel","chat_id","lead_id") WHERE "approval_cards"."kind" = 'card';--> statement-breakpoint
CREATE INDEX "approval_cards_message_idx" ON "approval_cards" USING btree ("workspace_id","channel","chat_id","message_id");--> statement-breakpoint
CREATE INDEX "approval_cards_open_idx" ON "approval_cards" USING btree ("workspace_id","created_at") WHERE "approval_cards"."kind" = 'card' and ("approval_cards"."message_id" is null or "approval_cards"."revoked_at" is not null);--> statement-breakpoint
CREATE INDEX "group_candidate_scores_pair_idx" ON "group_candidate_scores" USING btree ("candidate_id","industry_id","scored_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "group_candidate_scores_scored_idx" ON "group_candidate_scores" USING btree ("scored_at");--> statement-breakpoint
CREATE UNIQUE INDEX "group_candidates_key" ON "group_candidates" USING btree ("channel","group_key");--> statement-breakpoint
CREATE INDEX "group_candidates_due_idx" ON "group_candidates" USING btree ("next_probe_at");--> statement-breakpoint
CREATE INDEX "group_searches_searched_idx" ON "group_searches" USING btree ("searched_at");--> statement-breakpoint
CREATE INDEX "group_searches_query_idx" ON "group_searches" USING btree ("industry_id","query");--> statement-breakpoint
CREATE UNIQUE INDEX "industry_sources_read_key" ON "industry_sources" USING btree ("industry_id","channel","action","params");--> statement-breakpoint
CREATE INDEX "item_pool_feeds_workspace_idx" ON "item_pool_feeds" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "item_sources_source_idx" ON "item_sources" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "item_topics_industry_match_idx" ON "item_topics" USING btree ("workspace_id","industry_id") WHERE "item_topics"."industry_match" is true;--> statement-breakpoint
CREATE INDEX "item_versions_item_idx" ON "item_versions" USING btree ("item_id","seen_at");--> statement-breakpoint
CREATE UNIQUE INDEX "items_native_key" ON "items" USING btree ("workspace_id","channel","native_id");--> statement-breakpoint
CREATE INDEX "items_rev_idx" ON "items" USING btree ("workspace_id","rev");--> statement-breakpoint
CREATE INDEX "items_newest_idx" ON "items" USING btree ("workspace_id","first_seen_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "items_search_idx" ON "items" USING gin ("search");--> statement-breakpoint
CREATE INDEX "items_posted_or_seen_idx" ON "items" USING btree ("workspace_id",coalesce("posted_at", "first_seen_at"));--> statement-breakpoint
CREATE UNIQUE INDEX "pool_feeds_read_key" ON "pool_feeds" USING btree ("channel","action","params");--> statement-breakpoint
CREATE INDEX "pool_feeds_due_idx" ON "pool_feeds" USING btree ("next_run_at");--> statement-breakpoint
CREATE INDEX "pool_item_feeds_feed_idx" ON "pool_item_feeds" USING btree ("feed_id");--> statement-breakpoint
CREATE INDEX "pool_item_labels_industry_rev_idx" ON "pool_item_labels" USING btree ("industry_id","rev") WHERE "pool_item_labels"."rev" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "pool_items_native_key" ON "pool_items" USING btree ("channel","native_id");--> statement-breakpoint
CREATE INDEX "pool_items_newest_idx" ON "pool_items" USING btree ("first_seen_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "pool_llm_calls_created_idx" ON "pool_llm_calls" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "pool_subscriptions_due_idx" ON "pool_subscriptions" USING btree ("next_run_at");--> statement-breakpoint
CREATE UNIQUE INDEX "runs_one_open_per_source" ON "runs" USING btree ("source_id") WHERE "runs"."finished_at" is null;--> statement-breakpoint
CREATE INDEX "runs_source_started_idx" ON "runs" USING btree ("source_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "runs_job_idx" ON "runs" USING btree ("job_id") WHERE "runs"."job_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "sources_read_key" ON "sources" USING btree ("workspace_id","channel","action","params","backend");--> statement-breakpoint
CREATE INDEX "sources_due_idx" ON "sources" USING btree ("workspace_id","next_run_at") WHERE "sources"."enabled";--> statement-breakpoint
CREATE INDEX "sources_social_account_idx" ON "sources" USING btree ("social_account_id");--> statement-breakpoint
CREATE INDEX "member_link_codes_member_idx" ON "member_link_codes" USING btree ("workspace_id","member_id","channel");--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "invitation_organizationId_idx" ON "invitation" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "invitation_email_idx" ON "invitation" USING btree ("email");--> statement-breakpoint
CREATE INDEX "member_organizationId_idx" ON "member" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "member_userId_idx" ON "member" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "session_userId_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");--> statement-breakpoint
CREATE INDEX "industries_created_by_idx" ON "industries" USING btree ("created_by_workspace_id");--> statement-breakpoint
CREATE INDEX "lead_assignment_rules_member_idx" ON "lead_assignment_rules" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "lead_events_lead_idx" ON "lead_events" USING btree ("lead_id","at");--> statement-breakpoint
CREATE INDEX "leads_status_idx" ON "leads" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX "leads_author_idx" ON "leads" USING btree ("workspace_id","author_key","detected_at");--> statement-breakpoint
CREATE INDEX "leads_assignee_idx" ON "leads" USING btree ("assignee_member_id");--> statement-breakpoint
CREATE INDEX "leads_approved_account_idx" ON "leads" USING btree ("approved_account_id");--> statement-breakpoint
CREATE INDEX "leads_post_job_idx" ON "leads" USING btree ("post_job_id");--> statement-breakpoint
CREATE INDEX "llm_calls_workspace_created_idx" ON "llm_calls" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "llm_task_routing_provider_idx" ON "llm_task_routing" USING btree ("provider_id");--> statement-breakpoint
CREATE UNIQUE INDEX "budget_reservations_one_live_per_item" ON "budget_reservations" USING btree ("workspace_id","item_id") WHERE "budget_reservations"."state" in ('held', 'used');--> statement-breakpoint
CREATE INDEX "budget_reservations_account_slot_idx" ON "budget_reservations" USING btree ("account_id","slot_at") WHERE "budget_reservations"."state" in ('held', 'used', 'extra');--> statement-breakpoint
CREATE INDEX "budget_reservations_workspace_slot_idx" ON "budget_reservations" USING btree ("workspace_id","slot_at");--> statement-breakpoint
CREATE INDEX "budget_reservations_lead_idx" ON "budget_reservations" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "budget_reservations_post_url_idx" ON "budget_reservations" USING btree ("workspace_id","post_url");--> statement-breakpoint
CREATE INDEX "budget_reservations_author_idx" ON "budget_reservations" USING btree ("workspace_id","author_key","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "outreach_auto_accounts_account_key" ON "outreach_auto_accounts" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "posted_comments_job_idx" ON "posted_comments" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "comment_replies_list_idx" ON "comment_replies" USING btree ("workspace_id","first_seen_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "comment_replies_unseen_idx" ON "comment_replies" USING btree ("workspace_id","first_seen_at" DESC NULLS LAST) WHERE "comment_replies"."seen_at" is null;--> statement-breakpoint
CREATE INDEX "reply_notifications_open_idx" ON "reply_notifications" USING btree ("workspace_id","channel","created_at") WHERE "reply_notifications"."sent_at" is null and "reply_notifications"."failed_at" is null;--> statement-breakpoint
CREATE INDEX "reply_notifications_sent_idx" ON "reply_notifications" USING btree ("workspace_id","channel","member_id","sent_at") WHERE "reply_notifications"."sent_at" is not null;--> statement-breakpoint
CREATE INDEX "reply_watches_due_idx" ON "reply_watches" USING btree ("workspace_id","next_check_at") WHERE "reply_watches"."next_check_at" is not null and "reply_watches"."job_id" is null;--> statement-breakpoint
CREATE INDEX "reply_watches_job_idx" ON "reply_watches" USING btree ("job_id") WHERE "reply_watches"."job_id" is not null;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "audit_log" AS PERMISSIVE FOR ALL TO "hub_app" USING ("audit_log"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("audit_log"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "secrets" AS PERMISSIVE FOR ALL TO "hub_app" USING ("secrets"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("secrets"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "workspace_keys" AS PERMISSIVE FOR ALL TO "hub_app" USING ("workspace_keys"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("workspace_keys"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "account_health" AS PERMISSIVE FOR ALL TO "hub_app" USING ("account_health"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("account_health"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "social_account_grants" AS PERMISSIVE FOR ALL TO "hub_app" USING ("social_account_grants"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("social_account_grants"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "social_accounts" AS PERMISSIVE FOR ALL TO "hub_app" USING ("social_accounts"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("social_accounts"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "agent_cli_authorizations" AS PERMISSIVE FOR ALL TO "hub_app" USING ("agent_cli_authorizations"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("agent_cli_authorizations"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "agent_jobs" AS PERMISSIVE FOR ALL TO "hub_app" USING ("agent_jobs"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("agent_jobs"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "agent_profiles" AS PERMISSIVE FOR ALL TO "hub_app" USING ("agent_profiles"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("agent_profiles"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "agents" AS PERMISSIVE FOR ALL TO "hub_app" USING ("agents"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("agents"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "artifacts" AS PERMISSIVE FOR ALL TO "hub_app" USING ("artifacts"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("artifacts"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "enrollment_tokens" AS PERMISSIVE FOR ALL TO "hub_app" USING ("enrollment_tokens"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("enrollment_tokens"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "approval_cards" AS PERMISSIVE FOR ALL TO "hub_app" USING ("approval_cards"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("approval_cards"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "discord_bots" AS PERMISSIVE FOR ALL TO "hub_app" USING ("discord_bots"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("discord_bots"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "telegram_bots" AS PERMISSIVE FOR ALL TO "hub_app" USING ("telegram_bots"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("telegram_bots"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "zalo_bots" AS PERMISSIVE FOR ALL TO "hub_app" USING ("zalo_bots"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("zalo_bots"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "pool_frame" ON "group_candidate_scores" AS PERMISSIVE FOR ALL TO "hub_app" USING ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null)) WITH CHECK ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null));--> statement-breakpoint
CREATE POLICY "pool_frame" ON "group_candidates" AS PERMISSIVE FOR ALL TO "hub_app" USING ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null)) WITH CHECK ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null));--> statement-breakpoint
CREATE POLICY "pool_frame" ON "group_discovery_industries" AS PERMISSIVE FOR ALL TO "hub_app" USING ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null)) WITH CHECK ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null));--> statement-breakpoint
CREATE POLICY "pool_frame" ON "group_searches" AS PERMISSIVE FOR ALL TO "hub_app" USING ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null)) WITH CHECK ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_classify_failures" AS PERMISSIVE FOR ALL TO "hub_app" USING ("item_classify_failures"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("item_classify_failures"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_pool_feeds" AS PERMISSIVE FOR ALL TO "hub_app" USING ("item_pool_feeds"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("item_pool_feeds"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_sources" AS PERMISSIVE FOR ALL TO "hub_app" USING ("item_sources"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("item_sources"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_topics" AS PERMISSIVE FOR ALL TO "hub_app" USING ("item_topics"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("item_topics"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_versions" AS PERMISSIVE FOR ALL TO "hub_app" USING ("item_versions"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("item_versions"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "items" AS PERMISSIVE FOR ALL TO "hub_app" USING ("items"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("items"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "legacy_id_map" AS PERMISSIVE FOR ALL TO "hub_app" USING ("legacy_id_map"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("legacy_id_map"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "pool_feed_optouts" AS PERMISSIVE FOR ALL TO "hub_app" USING ("pool_feed_optouts"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("pool_feed_optouts"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "pool_frame" ON "pool_feeds" AS PERMISSIVE FOR ALL TO "hub_app" USING ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null)) WITH CHECK ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null));--> statement-breakpoint
CREATE POLICY "pool_frame" ON "pool_item_feeds" AS PERMISSIVE FOR ALL TO "hub_app" USING ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null)) WITH CHECK ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null));--> statement-breakpoint
CREATE POLICY "pool_frame" ON "pool_item_labels" AS PERMISSIVE FOR ALL TO "hub_app" USING ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null)) WITH CHECK ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null));--> statement-breakpoint
CREATE POLICY "pool_frame" ON "pool_items" AS PERMISSIVE FOR ALL TO "hub_app" USING ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null)) WITH CHECK ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null));--> statement-breakpoint
CREATE POLICY "pool_frame" ON "pool_llm_calls" AS PERMISSIVE FOR ALL TO "hub_app" USING ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null)) WITH CHECK ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "pool_subscriptions" AS PERMISSIVE FOR ALL TO "hub_app" USING ("pool_subscriptions"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("pool_subscriptions"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "runs" AS PERMISSIVE FOR ALL TO "hub_app" USING ("runs"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("runs"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "sources" AS PERMISSIVE FOR ALL TO "hub_app" USING ("sources"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("sources"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "pool_frame" ON "tiktok_search_days" AS PERMISSIVE FOR ALL TO "hub_app" USING ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null)) WITH CHECK ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null));--> statement-breakpoint
CREATE POLICY "pool_frame" ON "youtube_search_days" AS PERMISSIVE FOR ALL TO "hub_app" USING ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null)) WITH CHECK ((select current_setting('app.pool', true) = 'on' and nullif(current_setting('app.workspace_id', true), '') is null));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "member_link_codes" AS PERMISSIVE FOR ALL TO "hub_app" USING ("member_link_codes"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("member_link_codes"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "member_links" AS PERMISSIVE FOR ALL TO "hub_app" USING ("member_links"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("member_links"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "workspace_settings" AS PERMISSIVE FOR ALL TO "hub_app" USING ("workspace_settings"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("workspace_settings"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "industries_visible" ON "industries" AS PERMISSIVE FOR SELECT TO "hub_app" USING ("industries"."status" = 'approved' or "industries"."created_by_workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid) or ("industries"."status" = 'retired' and "industries"."id" in (select ls.industry_id from lead_settings ls where ls.workspace_id = (select nullif(current_setting('app.workspace_id', true), '')::uuid))));--> statement-breakpoint
CREATE POLICY "industries_propose" ON "industries" AS PERMISSIVE FOR INSERT TO "hub_app" WITH CHECK ("industries"."status" = 'approved' and "industries"."reviewed_by" = 'auto' and "industries"."created_by_workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid) and not "industries"."priority");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "lead_assignment_rules" AS PERMISSIVE FOR ALL TO "hub_app" USING ("lead_assignment_rules"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("lead_assignment_rules"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "lead_events" AS PERMISSIVE FOR ALL TO "hub_app" USING ("lead_events"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("lead_events"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "lead_screenings" AS PERMISSIVE FOR ALL TO "hub_app" USING ("lead_screenings"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("lead_screenings"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "lead_settings" AS PERMISSIVE FOR ALL TO "hub_app" USING ("lead_settings"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("lead_settings"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "leads" AS PERMISSIVE FOR ALL TO "hub_app" USING ("leads"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("leads"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "llm_calls" AS PERMISSIVE FOR ALL TO "hub_app" USING ("llm_calls"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("llm_calls"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "llm_providers" AS PERMISSIVE FOR ALL TO "hub_app" USING ("llm_providers"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("llm_providers"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "llm_task_routing" AS PERMISSIVE FOR ALL TO "hub_app" USING ("llm_task_routing"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("llm_task_routing"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "auto_post_skips" AS PERMISSIVE FOR ALL TO "hub_app" USING ("auto_post_skips"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("auto_post_skips"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "budget_reservations" AS PERMISSIVE FOR ALL TO "hub_app" USING ("budget_reservations"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("budget_reservations"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "outreach_auto_accounts" AS PERMISSIVE FOR ALL TO "hub_app" USING ("outreach_auto_accounts"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("outreach_auto_accounts"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "outreach_settings" AS PERMISSIVE FOR ALL TO "hub_app" USING ("outreach_settings"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("outreach_settings"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "posted_comments" AS PERMISSIVE FOR ALL TO "hub_app" USING ("posted_comments"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("posted_comments"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "write_limits" AS PERMISSIVE FOR ALL TO "hub_app" USING ("write_limits"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("write_limits"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "comment_replies" AS PERMISSIVE FOR ALL TO "hub_app" USING ("comment_replies"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("comment_replies"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "reply_notifications" AS PERMISSIVE FOR ALL TO "hub_app" USING ("reply_notifications"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("reply_notifications"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "reply_watches" AS PERMISSIVE FOR ALL TO "hub_app" USING ("reply_watches"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("reply_watches"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
-- Row-level security binds the table owner too: hub_owner sees no tenant row through a policy it
-- does not satisfy. Every table with a policy is forced.
ALTER TABLE "account_health" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agent_cli_authorizations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agent_jobs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agent_profiles" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agents" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "approval_cards" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "artifacts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "auto_post_skips" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "budget_reservations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "comment_replies" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "discord_bots" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "enrollment_tokens" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "group_candidate_scores" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "group_candidates" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "group_discovery_industries" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "group_searches" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "industries" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "industry_sources" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "item_classify_failures" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "item_pool_feeds" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "item_sources" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "item_topics" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "item_versions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "items" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "lead_assignment_rules" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "lead_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "lead_screenings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "lead_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "leads" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "legacy_id_map" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "llm_calls" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "llm_providers" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "llm_task_routing" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "member_link_codes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "member_links" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "outreach_auto_accounts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "outreach_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "pool_feed_optouts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "pool_feeds" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "pool_item_feeds" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "pool_item_labels" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "pool_items" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "pool_llm_calls" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "pool_subscriptions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "posted_comments" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "reply_notifications" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "reply_watches" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "runs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "secrets" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "signal_alerts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "signal_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "social_account_grants" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "social_accounts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "sources" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "telegram_bots" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tiktok_search_days" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "workspace_keys" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "workspace_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "write_limits" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "youtube_search_days" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zalo_bots" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Append-only tables: no runtime role may change or remove a row.
REVOKE UPDATE, DELETE, TRUNCATE ON "audit_log" FROM hub_app, hub_system;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "llm_calls" FROM hub_app, hub_system;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "lead_events" FROM hub_app, hub_system;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "pool_llm_calls" FROM hub_app, hub_system;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "group_candidate_scores" FROM hub_app, hub_system;
--> statement-breakpoint
-- The industry catalog is written by hub_system only; hub_app reads it.
REVOKE UPDATE, DELETE, TRUNCATE ON "industries" FROM hub_app;
--> statement-breakpoint
-- Tables hub_app never touches: system-only rows, read or written by hub_system or through lookup.
REVOKE ALL ON "industry_sources" FROM hub_app;
--> statement-breakpoint
REVOKE ALL ON "signal_alerts" FROM hub_app;
--> statement-breakpoint
-- Signal events are written only through signals.emit (drizzle/custom/signal-functions.sql);
-- hub_system reads and prunes them.
REVOKE ALL ON "signal_events" FROM hub_app;
--> statement-breakpoint
REVOKE INSERT, UPDATE, TRUNCATE ON "signal_events" FROM hub_system;
--> statement-breakpoint
-- Owned by hub_lookup, like schema lookup (a new schema grants nothing to PUBLIC); its owner grants
-- USAGE in drizzle/custom/signal-functions.sql.
CREATE SCHEMA IF NOT EXISTS signals AUTHORIZATION hub_lookup;
--> statement-breakpoint
-- Unassigning a lead clears its claim, whoever writes the row.
CREATE OR REPLACE FUNCTION public.leads_claim_follows_assignee()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.assignee_member_id IS NULL THEN
    NEW.claimed_at := NULL;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- Trigger functions are not checked for EXECUTE when they fire; nobody needs to call it directly.
REVOKE ALL ON FUNCTION public.leads_claim_follows_assignee() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER leads_claim_follows_assignee
BEFORE UPDATE OF assignee_member_id ON "leads"
FOR EACH ROW EXECUTE FUNCTION public.leads_claim_follows_assignee();
--> statement-breakpoint
-- Composite keys that clear only some columns on delete: drizzle-kit cannot express the column
-- list of SET NULL, so they live here.
-- An account is assigned to a profile the agent enrolled, in the same workspace. Losing the
-- profile (its agent deleted with the workspace) clears only the assignment, never workspace_id.
ALTER TABLE "social_accounts"
  ADD CONSTRAINT "social_accounts_assignment_fk"
  FOREIGN KEY ("workspace_id", "agent_id", "profile")
  REFERENCES "agent_profiles" ("workspace_id", "agent_id", "name")
  ON DELETE SET NULL ("agent_id", "profile");
--> statement-breakpoint
-- A source that reads with an account uses one of the same workspace. Deleting the account clears
-- only the reference: the source stays, and the scheduler skips it until another account is chosen.
ALTER TABLE "sources"
  ADD CONSTRAINT "sources_social_account_fk"
  FOREIGN KEY ("workspace_id", "social_account_id")
  REFERENCES "social_accounts" ("workspace_id", "id")
  ON DELETE SET NULL ("social_account_id");
--> statement-breakpoint
-- The account an approved lead is to be posted with must belong to the lead's workspace. Deleting
-- the account keeps the lead and its approval history and only clears the account.
ALTER TABLE "leads" ADD CONSTRAINT "leads_approved_account_fk"
  FOREIGN KEY ("workspace_id", "approved_account_id")
  REFERENCES "social_accounts" ("workspace_id", "id")
  ON DELETE SET NULL ("approved_account_id");
--> statement-breakpoint
-- The daily purge looks for workspaces marked deleted; almost none are, so the index stays tiny.
CREATE INDEX "organization_deleted_at_idx" ON "organization" USING btree ("deleted_at") WHERE "organization"."deleted_at" IS NOT NULL;
