CREATE TABLE "prd" (
	"project_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"records" integer NOT NULL,
	"corrections" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"signed_off_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prd_project_id_version_pk" PRIMARY KEY("project_id","version")
);
--> statement-breakpoint
CREATE TABLE "prd_part" (
	"project_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"key" text NOT NULL,
	"lines" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"checked_at" timestamp with time zone,
	CONSTRAINT "prd_part_project_id_version_key_pk" PRIMARY KEY("project_id","version","key")
);
--> statement-breakpoint
ALTER TABLE "interview" ADD COLUMN "round" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "interview" ADD COLUMN "reopened_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "prd" ADD CONSTRAINT "prd_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prd_part" ADD CONSTRAINT "prd_part_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;