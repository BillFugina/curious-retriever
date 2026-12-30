ALTER TABLE "prd" ADD COLUMN "drafts" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "prd" ADD COLUMN "fixing" jsonb;