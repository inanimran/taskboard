CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS btree_gin;--> statement-breakpoint
CREATE TABLE "workspace_members" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"default_board_id" text,
	"agent_seen_at" timestamptz(3),
	"agent_seen_seq" bigint,
	"joined_at" timestamptz(3) DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_members_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id"),
	CONSTRAINT "workspace_members_role_check" CHECK ("workspace_members"."role" in ('owner', 'admin', 'member'))
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"timezone" text,
	"default_stages" jsonb,
	"archived_at" timestamptz(3),
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	"updated_at" timestamptz(3) DEFAULT now() NOT NULL,
	CONSTRAINT "workspaces_slug_check" CHECK ("workspaces"."slug" ~ '^[a-z0-9]([a-z0-9-]{0,48}[a-z0-9])?$')
);
--> statement-breakpoint
DROP TABLE "settings" CASCADE;--> statement-breakpoint
DROP TABLE "user_workspace_state" CASCADE;--> statement-breakpoint
ALTER TABLE "board_properties" DROP CONSTRAINT "board_properties_board_id_boards_id_fk";--> statement-breakpoint
ALTER TABLE "board_stages" DROP CONSTRAINT "board_stages_board_id_boards_id_fk";--> statement-breakpoint
ALTER TABLE "labels" DROP CONSTRAINT "labels_board_id_boards_id_fk";--> statement-breakpoint
ALTER TABLE "task_comments" DROP CONSTRAINT "task_comments_task_id_tasks_id_fk";--> statement-breakpoint
ALTER TABLE "task_dependencies" DROP CONSTRAINT "task_dependencies_task_id_tasks_id_fk";--> statement-breakpoint
ALTER TABLE "task_dependencies" DROP CONSTRAINT "task_dependencies_depends_on_id_tasks_id_fk";--> statement-breakpoint
ALTER TABLE "task_labels" DROP CONSTRAINT "task_labels_task_id_tasks_id_fk";--> statement-breakpoint
ALTER TABLE "task_labels" DROP CONSTRAINT "task_labels_label_id_labels_id_fk";--> statement-breakpoint
ALTER TABLE "task_mentions" DROP CONSTRAINT "task_mentions_source_task_id_tasks_id_fk";--> statement-breakpoint
ALTER TABLE "task_mentions" DROP CONSTRAINT "task_mentions_source_comment_id_task_comments_id_fk";--> statement-breakpoint
ALTER TABLE "task_mentions" DROP CONSTRAINT "task_mentions_target_task_id_tasks_id_fk";--> statement-breakpoint
ALTER TABLE "task_old_identifiers" DROP CONSTRAINT "task_old_identifiers_task_id_tasks_id_fk";--> statement-breakpoint
ALTER TABLE "task_property_values" DROP CONSTRAINT "task_property_values_task_id_tasks_id_fk";--> statement-breakpoint
ALTER TABLE "task_property_values" DROP CONSTRAINT "task_property_values_property_id_board_properties_id_fk";--> statement-breakpoint
ALTER TABLE "tasks" DROP CONSTRAINT "tasks_board_id_boards_id_fk";--> statement-breakpoint
ALTER TABLE "tasks" DROP CONSTRAINT "tasks_stage_id_board_stages_id_fk";--> statement-breakpoint
ALTER TABLE "tasks" DROP CONSTRAINT "tasks_parent_task_id_tasks_id_fk";--> statement-breakpoint
ALTER TABLE "user_board_stars" DROP CONSTRAINT "user_board_stars_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "user_board_stars" DROP CONSTRAINT "user_board_stars_board_id_boards_id_fk";--> statement-breakpoint
DROP INDEX "idempotency_keys_actor_key_unique";--> statement-breakpoint
DROP INDEX "tasks_due_idx";--> statement-breakpoint
DROP INDEX "tasks_due_live_idx";--> statement-breakpoint
DROP INDEX "tasks_due_date_live_idx";--> statement-breakpoint
DROP INDEX "tasks_status_completed_idx";--> statement-breakpoint
DROP INDEX "api_tokens_user_idx";--> statement-breakpoint
DROP INDEX "api_tokens_active_name_unique";--> statement-breakpoint
DROP INDEX "board_properties_board_idx";--> statement-breakpoint
DROP INDEX "board_properties_board_name_unique";--> statement-breakpoint
DROP INDEX "board_stages_board_idx";--> statement-breakpoint
DROP INDEX "board_stages_deleted_at_idx";--> statement-breakpoint
DROP INDEX "board_stages_delete_batch_idx";--> statement-breakpoint
DROP INDEX "boards_position_idx";--> statement-breakpoint
DROP INDEX "boards_key_unique";--> statement-breakpoint
DROP INDEX "boards_deleted_at_idx";--> statement-breakpoint
DROP INDEX "boards_delete_batch_idx";--> statement-breakpoint
DROP INDEX "labels_board_idx";--> statement-breakpoint
DROP INDEX "labels_board_name_unique";--> statement-breakpoint
DROP INDEX "retired_board_keys_board_idx";--> statement-breakpoint
DROP INDEX "task_activity_task_idx";--> statement-breakpoint
DROP INDEX "task_activity_board_idx";--> statement-breakpoint
DROP INDEX "task_activity_at_idx";--> statement-breakpoint
DROP INDEX "task_activity_batch_idx";--> statement-breakpoint
DROP INDEX "task_activity_agent_idx";--> statement-breakpoint
DROP INDEX "task_activity_action_task_idx";--> statement-breakpoint
DROP INDEX "task_comments_task_idx";--> statement-breakpoint
DROP INDEX "task_comments_open_question_idx";--> statement-breakpoint
DROP INDEX "task_comments_deleted_at_idx";--> statement-breakpoint
DROP INDEX "task_comments_delete_batch_idx";--> statement-breakpoint
DROP INDEX "task_dependencies_depends_on_idx";--> statement-breakpoint
DROP INDEX "task_labels_label_idx";--> statement-breakpoint
DROP INDEX "task_mentions_description_target_unique";--> statement-breakpoint
DROP INDEX "task_mentions_comment_target_unique";--> statement-breakpoint
DROP INDEX "task_mentions_source_idx";--> statement-breakpoint
DROP INDEX "task_mentions_target_idx";--> statement-breakpoint
DROP INDEX "task_old_identifiers_task_idx";--> statement-breakpoint
DROP INDEX "task_property_values_property_idx";--> statement-breakpoint
DROP INDEX "tasks_board_idx";--> statement-breakpoint
DROP INDEX "tasks_assignee_open_idx";--> statement-breakpoint
DROP INDEX "tasks_board_number_unique";--> statement-breakpoint
DROP INDEX "tasks_parent_idx";--> statement-breakpoint
DROP INDEX "tasks_remind_idx";--> statement-breakpoint
DROP INDEX "tasks_unconfirmed_reminder_idx";--> statement-breakpoint
DROP INDEX "tasks_deleted_at_idx";--> statement-breakpoint
DROP INDEX "tasks_delete_batch_idx";--> statement-breakpoint
DROP INDEX "user_board_stars_board_idx";--> statement-breakpoint
ALTER TABLE "task_dependencies" DROP CONSTRAINT "task_dependencies_task_id_depends_on_id_pk";--> statement-breakpoint
ALTER TABLE "task_labels" DROP CONSTRAINT "task_labels_task_id_label_id_pk";--> statement-breakpoint
ALTER TABLE "task_old_identifiers" DROP CONSTRAINT "task_old_identifiers_board_id_number_pk";--> statement-breakpoint
ALTER TABLE "task_property_values" DROP CONSTRAINT "task_property_values_task_id_property_id_pk";--> statement-breakpoint
ALTER TABLE "user_board_stars" DROP CONSTRAINT "user_board_stars_user_id_board_id_pk";--> statement-breakpoint
ALTER TABLE "api_tokens" DROP CONSTRAINT "api_tokens_pkey";--> statement-breakpoint
ALTER TABLE "board_properties" DROP CONSTRAINT "board_properties_pkey";--> statement-breakpoint
ALTER TABLE "board_stages" DROP CONSTRAINT "board_stages_pkey";--> statement-breakpoint
ALTER TABLE "boards" DROP CONSTRAINT "boards_pkey";--> statement-breakpoint
ALTER TABLE "labels" DROP CONSTRAINT "labels_pkey";--> statement-breakpoint
ALTER TABLE "retired_board_keys" DROP CONSTRAINT "retired_board_keys_pkey";--> statement-breakpoint
ALTER TABLE "task_activity" DROP CONSTRAINT "task_activity_pkey";--> statement-breakpoint
ALTER TABLE "task_batches" DROP CONSTRAINT "task_batches_pkey";--> statement-breakpoint
ALTER TABLE "task_comments" DROP CONSTRAINT "task_comments_pkey";--> statement-breakpoint
ALTER TABLE "task_mentions" DROP CONSTRAINT "task_mentions_pkey";--> statement-breakpoint
ALTER TABLE "tasks" DROP CONSTRAINT "tasks_pkey";--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "board_properties" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "board_stages" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "boards" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "labels" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "retired_board_keys" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "task_activity" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "task_batches" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "task_comments" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "task_labels" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "task_mentions" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "task_old_identifiers" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "task_property_values" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "user_board_stars" ADD COLUMN "workspace_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_workspace_id_id_pk" PRIMARY KEY("workspace_id","id");--> statement-breakpoint
ALTER TABLE "board_properties" ADD CONSTRAINT "board_properties_workspace_id_id_pk" PRIMARY KEY("workspace_id","id");--> statement-breakpoint
ALTER TABLE "board_stages" ADD CONSTRAINT "board_stages_workspace_id_id_pk" PRIMARY KEY("workspace_id","id");--> statement-breakpoint
ALTER TABLE "boards" ADD CONSTRAINT "boards_workspace_id_id_pk" PRIMARY KEY("workspace_id","id");--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_workspace_id_actor_key_pk" PRIMARY KEY("workspace_id","actor","key");--> statement-breakpoint
ALTER TABLE "labels" ADD CONSTRAINT "labels_workspace_id_id_pk" PRIMARY KEY("workspace_id","id");--> statement-breakpoint
ALTER TABLE "retired_board_keys" ADD CONSTRAINT "retired_board_keys_workspace_id_key_pk" PRIMARY KEY("workspace_id","key");--> statement-breakpoint
ALTER TABLE "task_activity" ADD CONSTRAINT "task_activity_workspace_id_id_pk" PRIMARY KEY("workspace_id","id");--> statement-breakpoint
ALTER TABLE "task_batches" ADD CONSTRAINT "task_batches_workspace_id_id_pk" PRIMARY KEY("workspace_id","id");--> statement-breakpoint
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_workspace_id_id_pk" PRIMARY KEY("workspace_id","id");--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_workspace_id_task_id_depends_on_id_pk" PRIMARY KEY("workspace_id","task_id","depends_on_id");--> statement-breakpoint
ALTER TABLE "task_labels" ADD CONSTRAINT "task_labels_workspace_id_task_id_label_id_pk" PRIMARY KEY("workspace_id","task_id","label_id");--> statement-breakpoint
ALTER TABLE "task_mentions" ADD CONSTRAINT "task_mentions_workspace_id_id_pk" PRIMARY KEY("workspace_id","id");--> statement-breakpoint
ALTER TABLE "task_old_identifiers" ADD CONSTRAINT "task_old_identifiers_workspace_id_board_id_number_pk" PRIMARY KEY("workspace_id","board_id","number");--> statement-breakpoint
ALTER TABLE "task_property_values" ADD CONSTRAINT "task_property_values_workspace_id_task_id_property_id_pk" PRIMARY KEY("workspace_id","task_id","property_id");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_workspace_id_id_pk" PRIMARY KEY("workspace_id","id");--> statement-breakpoint
ALTER TABLE "user_board_stars" ADD CONSTRAINT "user_board_stars_workspace_id_user_id_board_id_pk" PRIMARY KEY("workspace_id","user_id","board_id");--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_default_board_fk" FOREIGN KEY ("workspace_id","default_board_id") REFERENCES "public"."boards"("workspace_id","id") ON DELETE set null ("default_board_id") ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_members_owner_unique" ON "workspace_members" USING btree ("workspace_id") WHERE "workspace_members"."role" = 'owner';--> statement-breakpoint
CREATE INDEX "workspace_members_user_idx" ON "workspace_members" USING btree ("user_id","joined_at");--> statement-breakpoint
CREATE UNIQUE INDEX "workspaces_slug_unique" ON "workspaces" USING btree (lower("slug"));--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_properties" ADD CONSTRAINT "board_properties_board_fk" FOREIGN KEY ("workspace_id","board_id") REFERENCES "public"."boards"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_stages" ADD CONSTRAINT "board_stages_board_fk" FOREIGN KEY ("workspace_id","board_id") REFERENCES "public"."boards"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boards" ADD CONSTRAINT "boards_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labels" ADD CONSTRAINT "labels_board_fk" FOREIGN KEY ("workspace_id","board_id") REFERENCES "public"."boards"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retired_board_keys" ADD CONSTRAINT "retired_board_keys_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_activity" ADD CONSTRAINT "task_activity_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_batches" ADD CONSTRAINT "task_batches_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_depends_on_fk" FOREIGN KEY ("workspace_id","depends_on_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_labels" ADD CONSTRAINT "task_labels_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_labels" ADD CONSTRAINT "task_labels_label_fk" FOREIGN KEY ("workspace_id","label_id") REFERENCES "public"."labels"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_mentions" ADD CONSTRAINT "task_mentions_source_task_fk" FOREIGN KEY ("workspace_id","source_task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_mentions" ADD CONSTRAINT "task_mentions_source_comment_fk" FOREIGN KEY ("workspace_id","source_comment_id") REFERENCES "public"."task_comments"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_mentions" ADD CONSTRAINT "task_mentions_target_task_fk" FOREIGN KEY ("workspace_id","target_task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_old_identifiers" ADD CONSTRAINT "task_old_identifiers_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_property_values" ADD CONSTRAINT "task_property_values_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_property_values" ADD CONSTRAINT "task_property_values_property_fk" FOREIGN KEY ("workspace_id","property_id") REFERENCES "public"."board_properties"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_board_fk" FOREIGN KEY ("workspace_id","board_id") REFERENCES "public"."boards"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_stage_fk" FOREIGN KEY ("workspace_id","stage_id") REFERENCES "public"."board_stages"("workspace_id","id") ON DELETE set null ("stage_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_parent_fk" FOREIGN KEY ("workspace_id","parent_task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_board_stars" ADD CONSTRAINT "user_board_stars_member_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_board_stars" ADD CONSTRAINT "user_board_stars_board_fk" FOREIGN KEY ("workspace_id","board_id") REFERENCES "public"."boards"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "boards_archived_idx" ON "boards" USING btree ("workspace_id","id") WHERE "boards"."archived_at" is not null;--> statement-breakpoint
CREATE INDEX "tasks_board_open_idx" ON "tasks" USING btree ("workspace_id","board_id") WHERE "tasks"."deleted_at" is null and "tasks"."parent_task_id" is null and "tasks"."status" = 'open';--> statement-breakpoint
CREATE INDEX "tasks_stage_idx" ON "tasks" USING btree ("workspace_id","stage_id","position") WHERE "tasks"."stage_id" is not null;--> statement-breakpoint
CREATE INDEX "tasks_open_due_date_idx" ON "tasks" USING btree ("workspace_id","due_date") WHERE "tasks"."deleted_at" is null and "tasks"."status" = 'open' and "tasks"."due_date" is not null;--> statement-breakpoint
CREATE INDEX "tasks_open_due_at_idx" ON "tasks" USING btree ("workspace_id","due_at") WHERE "tasks"."deleted_at" is null and "tasks"."status" = 'open' and "tasks"."due_at" is not null;--> statement-breakpoint
CREATE INDEX "tasks_live_due_date_idx" ON "tasks" USING btree ("workspace_id","due_date") WHERE "tasks"."deleted_at" is null and "tasks"."due_date" is not null;--> statement-breakpoint
CREATE INDEX "tasks_live_due_at_idx" ON "tasks" USING btree ("workspace_id","due_at") WHERE "tasks"."deleted_at" is null and "tasks"."due_at" is not null;--> statement-breakpoint
CREATE INDEX "tasks_open_no_date_idx" ON "tasks" USING btree ("workspace_id","created_at" DESC,"id" collate "C" desc) WHERE "tasks"."deleted_at" is null and "tasks"."status" = 'open' and "tasks"."due_date" is null and "tasks"."due_at" is null;--> statement-breakpoint
CREATE INDEX "tasks_done_idx" ON "tasks" USING btree ("workspace_id","completed_at" DESC,"id" collate "C" desc) WHERE "tasks"."deleted_at" is null and "tasks"."status" = 'done';--> statement-breakpoint
CREATE INDEX "tasks_search_idx" ON "tasks" USING gin ("workspace_id",(coalesce("title", '')) gin_trgm_ops,(coalesce("notes", '')) gin_trgm_ops) WHERE "tasks"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "api_tokens_user_idx" ON "api_tokens" USING btree ("workspace_id","user_id","created_at" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "api_tokens_active_name_unique" ON "api_tokens" USING btree ("workspace_id","user_id","name") WHERE "api_tokens"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "board_properties_board_idx" ON "board_properties" USING btree ("workspace_id","board_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "board_properties_board_name_unique" ON "board_properties" USING btree ("workspace_id","board_id",lower("name"));--> statement-breakpoint
CREATE INDEX "board_stages_board_idx" ON "board_stages" USING btree ("workspace_id","board_id","position");--> statement-breakpoint
CREATE INDEX "board_stages_deleted_at_idx" ON "board_stages" USING btree ("workspace_id","deleted_at") WHERE "board_stages"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "board_stages_delete_batch_idx" ON "board_stages" USING btree ("workspace_id","delete_batch_id") WHERE "board_stages"."delete_batch_id" is not null;--> statement-breakpoint
CREATE INDEX "boards_position_idx" ON "boards" USING btree ("workspace_id","position","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "boards_key_unique" ON "boards" USING btree ("workspace_id",lower("key"));--> statement-breakpoint
CREATE INDEX "boards_deleted_at_idx" ON "boards" USING btree ("workspace_id","deleted_at") WHERE "boards"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "boards_delete_batch_idx" ON "boards" USING btree ("workspace_id","delete_batch_id") WHERE "boards"."delete_batch_id" is not null;--> statement-breakpoint
CREATE INDEX "labels_board_idx" ON "labels" USING btree ("workspace_id","board_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "labels_board_name_unique" ON "labels" USING btree ("workspace_id","board_id",lower("name"));--> statement-breakpoint
CREATE INDEX "retired_board_keys_board_idx" ON "retired_board_keys" USING btree ("workspace_id","board_id");--> statement-breakpoint
CREATE INDEX "task_activity_task_idx" ON "task_activity" USING btree ("workspace_id","task_id","at","seq");--> statement-breakpoint
CREATE INDEX "task_activity_board_idx" ON "task_activity" USING btree ("workspace_id","board_id","at","seq");--> statement-breakpoint
CREATE INDEX "task_activity_at_idx" ON "task_activity" USING btree ("workspace_id","at","seq");--> statement-breakpoint
CREATE INDEX "task_activity_batch_idx" ON "task_activity" USING btree ("workspace_id","batch_id") WHERE "task_activity"."batch_id" is not null;--> statement-breakpoint
CREATE INDEX "task_activity_agent_idx" ON "task_activity" USING btree ("workspace_id","seq","task_id") WHERE left("task_activity"."actor", 6) = 'token:';--> statement-breakpoint
CREATE INDEX "task_activity_action_task_idx" ON "task_activity" USING btree ("workspace_id","action","task_id");--> statement-breakpoint
CREATE INDEX "task_comments_task_idx" ON "task_comments" USING btree ("workspace_id","task_id","created_at");--> statement-breakpoint
CREATE INDEX "task_comments_open_question_idx" ON "task_comments" USING btree ("workspace_id","task_id") WHERE "task_comments"."needs_answer" and "task_comments"."answered_at" is null and "task_comments"."dismissed_at" is null and "task_comments"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "task_comments_deleted_at_idx" ON "task_comments" USING btree ("workspace_id","deleted_at") WHERE "task_comments"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "task_comments_delete_batch_idx" ON "task_comments" USING btree ("workspace_id","delete_batch_id") WHERE "task_comments"."delete_batch_id" is not null;--> statement-breakpoint
CREATE INDEX "task_dependencies_depends_on_idx" ON "task_dependencies" USING btree ("workspace_id","depends_on_id");--> statement-breakpoint
CREATE INDEX "task_labels_label_idx" ON "task_labels" USING btree ("workspace_id","label_id");--> statement-breakpoint
CREATE UNIQUE INDEX "task_mentions_description_target_unique" ON "task_mentions" USING btree ("workspace_id","source_task_id","target_task_id") WHERE "task_mentions"."source_comment_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "task_mentions_comment_target_unique" ON "task_mentions" USING btree ("workspace_id","source_comment_id","target_task_id") WHERE "task_mentions"."source_comment_id" is not null;--> statement-breakpoint
CREATE INDEX "task_mentions_source_idx" ON "task_mentions" USING btree ("workspace_id","source_task_id","source_comment_id");--> statement-breakpoint
CREATE INDEX "task_mentions_target_idx" ON "task_mentions" USING btree ("workspace_id","target_task_id");--> statement-breakpoint
CREATE INDEX "task_old_identifiers_task_idx" ON "task_old_identifiers" USING btree ("workspace_id","task_id");--> statement-breakpoint
CREATE INDEX "task_property_values_property_idx" ON "task_property_values" USING btree ("workspace_id","property_id");--> statement-breakpoint
CREATE INDEX "tasks_board_idx" ON "tasks" USING btree ("workspace_id","board_id","position","created_at","id" collate "C") WHERE "tasks"."deleted_at" is null and "tasks"."parent_task_id" is null;--> statement-breakpoint
CREATE INDEX "tasks_assignee_open_idx" ON "tasks" USING btree ("workspace_id","assignee_id","created_at","board_id") WHERE "tasks"."deleted_at" is null and "tasks"."status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "tasks_board_number_unique" ON "tasks" USING btree ("workspace_id","board_id","number");--> statement-breakpoint
CREATE INDEX "tasks_parent_idx" ON "tasks" USING btree ("workspace_id","parent_task_id","position") WHERE "tasks"."parent_task_id" is not null;--> statement-breakpoint
CREATE INDEX "tasks_remind_idx" ON "tasks" USING btree ("workspace_id","remind_offset") WHERE "tasks"."remind_offset" IS NOT NULL AND "tasks"."reminded_at" IS NULL AND "tasks"."status" = 'open' AND "tasks"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "tasks_unconfirmed_reminder_idx" ON "tasks" USING btree ("workspace_id","reminded_at") WHERE "tasks"."reminded_at" is not null and "tasks"."reminder_seen_at" is null and "tasks"."status" = 'open' and "tasks"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "tasks_deleted_at_idx" ON "tasks" USING btree ("workspace_id","deleted_at") WHERE "tasks"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "tasks_delete_batch_idx" ON "tasks" USING btree ("workspace_id","delete_batch_id") WHERE "tasks"."delete_batch_id" is not null;--> statement-breakpoint
CREATE INDEX "user_board_stars_board_idx" ON "user_board_stars" USING btree ("workspace_id","board_id");--> statement-breakpoint
CREATE TABLE "password_reset_links" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"user_id" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	"expires_at" timestamptz(3) NOT NULL,
	"used_at" timestamptz(3),
	"revoked_at" timestamptz(3),
	CONSTRAINT "password_reset_links_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "password_reset_links_used_or_revoked_check" CHECK ("password_reset_links"."used_at" is null or "password_reset_links"."revoked_at" is null)
);
--> statement-breakpoint
CREATE TABLE "workspace_invites" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"token_hash" text NOT NULL,
	"role" text NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	"expires_at" timestamptz(3) NOT NULL,
	"used_at" timestamptz(3),
	"used_by_user_id" text,
	"revoked_at" timestamptz(3),
	CONSTRAINT "workspace_invites_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "workspace_invites_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "workspace_invites_role_check" CHECK ("workspace_invites"."role" in ('admin', 'member')),
	CONSTRAINT "workspace_invites_used_or_revoked_check" CHECK ("workspace_invites"."used_at" is null or "workspace_invites"."revoked_at" is null),
	CONSTRAINT "workspace_invites_used_by_check" CHECK (("workspace_invites"."used_at" is null) = ("workspace_invites"."used_by_user_id" is null))
);
--> statement-breakpoint
DROP TABLE "user_links" CASCADE;--> statement-breakpoint
ALTER TABLE "password_reset_links" ADD CONSTRAINT "password_reset_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "password_reset_links" ADD CONSTRAINT "password_reset_links_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_invites" ADD CONSTRAINT "workspace_invites_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_invites" ADD CONSTRAINT "workspace_invites_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_invites" ADD CONSTRAINT "workspace_invites_used_by_user_id_users_id_fk" FOREIGN KEY ("used_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "password_reset_links_user_open_idx" ON "password_reset_links" USING btree ("user_id") WHERE "password_reset_links"."used_at" is null and "password_reset_links"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "password_reset_links_created_by_open_idx" ON "password_reset_links" USING btree ("created_by_user_id") WHERE "password_reset_links"."used_at" is null and "password_reset_links"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "workspace_invites_created_by_open_idx" ON "workspace_invites" USING btree ("workspace_id","created_by_user_id") WHERE "workspace_invites"."used_at" is null and "workspace_invites"."revoked_at" is null;--> statement-breakpoint
CREATE TABLE "server_idempotency_keys" (
	"actor" text NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"row_id" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	CONSTRAINT "server_idempotency_keys_actor_key_pk" PRIMARY KEY("actor","key")
);
--> statement-breakpoint
CREATE INDEX "server_idempotency_keys_created_at_idx" ON "server_idempotency_keys" USING btree ("created_at");--> statement-breakpoint
CREATE TABLE "workspace_addresses" (
	"workspace_id" text NOT NULL,
	"slug" text NOT NULL,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_addresses_workspace_id_slug_pk" PRIMARY KEY("workspace_id","slug"),
	CONSTRAINT "workspace_addresses_slug_check" CHECK ("workspace_addresses"."slug" = lower("workspace_addresses"."slug"))
);
--> statement-breakpoint
CREATE TABLE "workspace_former_members" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"username" text NOT NULL,
	"left_at" timestamptz(3) DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_former_members_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "workspace_addresses" ADD CONSTRAINT "workspace_addresses_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_former_members" ADD CONSTRAINT "workspace_former_members_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_former_members" ADD CONSTRAINT "workspace_former_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_addresses_slug_unique" ON "workspace_addresses" USING btree ("slug");