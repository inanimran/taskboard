ALTER TABLE "tasks" ADD COLUMN "assignee_id" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "assigned_at" timestamptz(3);--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "assigned_by" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "assignment_seen_at" timestamptz(3);--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tasks_assignee_open_idx" ON "tasks" USING btree ("assignee_id","created_at") WHERE "tasks"."deleted_at" is null and "tasks"."status" = 'open';--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assignment_check" CHECK (("tasks"."assignee_id" is not null) or ("tasks"."assigned_at" is null and "tasks"."assigned_by" is null and "tasks"."assignment_seen_at" is null));