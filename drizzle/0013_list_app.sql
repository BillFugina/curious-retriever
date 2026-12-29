ALTER TABLE "prd" ADD COLUMN "app" jsonb;--> statement-breakpoint
-- A summary confirmed before `checked` existed is already what the owner said is right.
UPDATE "existing_app" SET "checked" = (
	SELECT coalesce(jsonb_agg(jsonb_build_object('section', l->'section', 'text', l->'text') ORDER BY n), '[]'::jsonb)
	FROM jsonb_array_elements("summary"->'lines') WITH ORDINALITY AS t(l, n)
) WHERE "checked" IS NULL AND "checked_at" IS NOT NULL AND "summary" IS NOT NULL;
