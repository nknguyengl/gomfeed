DROP POLICY "pool_frame" ON "tiktok_search_days" CASCADE;--> statement-breakpoint
DROP TABLE "tiktok_search_days" CASCADE;--> statement-breakpoint
ALTER TABLE "social_accounts" DROP CONSTRAINT "social_accounts_platform_check";--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_platform_check" CHECK ("social_accounts"."platform" in ('facebook', 'threads', 'reddit', 'x', 'instagram', 'tiktok'));