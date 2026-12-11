ALTER TABLE "discord_bots" ADD COLUMN "last_error_code" text;--> statement-breakpoint
ALTER TABLE "telegram_bots" ADD COLUMN "last_error_code" text;--> statement-breakpoint
ALTER TABLE "zalo_bots" ADD COLUMN "last_error_code" text;--> statement-breakpoint
-- Warnings stored as sentences become codes: "EMPTY_STREAK: N empty runs…" → {"code":"EMPTY_STREAK","n":N},
-- every "skipped item without id: …" of a run → one {"code":"SKIPPED_ITEMS","n":count}. Other sentences
-- stay strings (read as an unknown warning). FORCE row-level security is lifted for the owner only inside
-- this migration's transaction, so the owner sees every workspace's runs, and is set again below.
ALTER TABLE "runs" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "runs" AS r SET "warnings" = coalesce((
  SELECT jsonb_agg(c.w ORDER BY c.ord)
  FROM (
    SELECT 0 AS ord, jsonb_build_object('code', 'SKIPPED_ITEMS', 'n', count(*)) AS w
    FROM jsonb_array_elements(r."warnings") AS e(v)
    WHERE jsonb_typeof(e.v) = 'string' AND e.v #>> '{}' LIKE 'skipped item without id%'
    HAVING count(*) > 0
    UNION ALL
    SELECT e.i, CASE
      WHEN jsonb_typeof(e.v) <> 'string' THEN e.v
      WHEN e.v #>> '{}' ~ '^EMPTY_STREAK($|:)' THEN jsonb_strip_nulls(jsonb_build_object(
        'code', 'EMPTY_STREAK', 'n', substring(e.v #>> '{}' FROM '^EMPTY_STREAK:\s*(\d{1,9})')::int))
      ELSE e.v
    END
    FROM jsonb_array_elements(r."warnings") WITH ORDINALITY AS e(v, i)
    WHERE NOT (jsonb_typeof(e.v) = 'string' AND e.v #>> '{}' LIKE 'skipped item without id%')
  ) AS c
), '[]'::jsonb)
WHERE jsonb_typeof(r."warnings") = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(r."warnings") AS e(v) WHERE jsonb_typeof(e.v) = 'string');--> statement-breakpoint
ALTER TABLE "runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Group search failures take the shared error codes: BLOCKED → RATE_LIMITED (the engine refuses for a day),
-- OFF_TARGET → NOT_FOUND (no Facebook result), FAILED → UPSTREAM_BROKEN.
ALTER TABLE "group_searches" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "group_searches" SET "error_code" = CASE "error_code"
  WHEN 'BLOCKED' THEN 'RATE_LIMITED'
  WHEN 'OFF_TARGET' THEN 'NOT_FOUND'
  ELSE 'UPSTREAM_BROKEN'
END
WHERE "error_code" IN ('BLOCKED', 'OFF_TARGET', 'FAILED');--> statement-breakpoint
ALTER TABLE "group_searches" FORCE ROW LEVEL SECURITY;
