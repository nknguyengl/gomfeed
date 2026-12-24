CREATE TABLE "agent_rests" (
	"agent_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rest_until" timestamp with time zone NOT NULL,
	"accounts" integer NOT NULL,
	"cleared_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "agent_rests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_health" ADD COLUMN "locked_on_agent_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_rests" ADD CONSTRAINT "agent_rests_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_rests_workspace_idx" ON "agent_rests" USING btree ("workspace_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "agent_rests" AS PERMISSIVE FOR ALL TO "hub_app" USING ("agent_rests"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid)) WITH CHECK ("agent_rests"."workspace_id" = (select nullif(current_setting('app.workspace_id', true), '')::uuid));--> statement-breakpoint
-- drizzle-kit cannot express FORCE: the owner obeys the policy too.
ALTER TABLE "agent_rests" FORCE ROW LEVEL SECURITY;
