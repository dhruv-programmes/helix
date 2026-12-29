CREATE TABLE "error_counts" (
	"workspace_id" text NOT NULL,
	"error_group_id" text NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "error_counts_error_group_id_hour_pk" PRIMARY KEY("error_group_id","hour")
);
--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "merge_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "error_counts" ADD CONSTRAINT "error_counts_workspace_id_error_group_id_error_groups_workspace_id_id_fk" FOREIGN KEY ("workspace_id","error_group_id") REFERENCES "public"."error_groups"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "error_counts_hour_ix" ON "error_counts" USING btree ("workspace_id","hour");--> statement-breakpoint
INSERT INTO "error_counts" ("workspace_id", "error_group_id", "hour", "count")
SELECT d."workspace_id", g."id", d."at", (d."data"->>'count')::int
FROM "diagnostics" d
JOIN "error_groups" g ON g."workspace_id" = d."workspace_id" AND g."id" = split_part(d."id", ':', 1)
WHERE d."kind" = 'error_count'
ON CONFLICT DO NOTHING;--> statement-breakpoint
DELETE FROM "diagnostics" WHERE "kind" = 'error_count';
