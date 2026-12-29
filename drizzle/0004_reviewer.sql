ALTER TABLE "interview" ADD COLUMN "review_passes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "interview" ADD COLUMN "reviewed_answers" integer DEFAULT 0 NOT NULL;