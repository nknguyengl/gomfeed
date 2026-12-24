ALTER TABLE "items" ADD COLUMN "comment_counts" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "pool_items" ADD COLUMN "comment_counts" jsonb DEFAULT '[]'::jsonb NOT NULL;