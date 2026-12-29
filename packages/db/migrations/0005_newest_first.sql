DROP INDEX "activity_ws_ix";--> statement-breakpoint
DROP INDEX "activity_subject_ix";--> statement-breakpoint
DROP INDEX "activity_project_ix";--> statement-breakpoint
DROP INDEX "activity_actor_ix";--> statement-breakpoint
DROP INDEX "audit_log_ws_ix";--> statement-breakpoint
DROP INDEX "automation_runs_ix";--> statement-breakpoint
DROP INDEX "diagnostics_group_ix";--> statement-breakpoint
DROP INDEX "error_groups_seen_ix";--> statement-breakpoint
DROP INDEX "executions_ws_created_ix";--> statement-breakpoint
DROP INDEX "feedback_ws_created_ix";--> statement-breakpoint
DROP INDEX "issues_ws_updated_ix";--> statement-breakpoint
DROP INDEX "notifications_user_ix";--> statement-breakpoint
DROP INDEX "webhook_deliveries_hook_ix";--> statement-breakpoint
CREATE INDEX "activity_ws_ix" ON "activity" USING btree ("workspace_id","id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "activity_subject_ix" ON "activity" USING btree ("workspace_id","subject_type","subject_id","id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "activity_project_ix" ON "activity" USING btree ("workspace_id","project_id","id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "activity_actor_ix" ON "activity" USING btree ("workspace_id","verb",lower(coalesce("actor"->>'id', "actor"->>'name')),"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "audit_log_ws_ix" ON "audit_log" USING btree ("workspace_id","id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "automation_runs_ix" ON "automation_runs" USING btree ("automation_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "diagnostics_group_ix" ON "diagnostics" USING btree ("workspace_id","error_group_id","at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "error_groups_seen_ix" ON "error_groups" USING btree ("workspace_id","last_seen_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "executions_ws_created_ix" ON "executions" USING btree ("workspace_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "feedback_ws_created_ix" ON "feedback" USING btree ("workspace_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "issues_ws_updated_ix" ON "issues" USING btree ("workspace_id","updated_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "notifications_user_ix" ON "notifications" USING btree ("workspace_id","user_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "webhook_deliveries_hook_ix" ON "webhook_deliveries" USING btree ("webhook_id","created_at" DESC NULLS FIRST);