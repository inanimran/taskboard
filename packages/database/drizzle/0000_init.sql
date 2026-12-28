CREATE TABLE "api_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"prefix" text NOT NULL,
	"last_used_at" timestamptz(3),
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	"revoked_at" timestamptz(3),
	CONSTRAINT "api_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "board_properties" (
	"id" text PRIMARY KEY NOT NULL,
	"board_id" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"show_in_list" boolean DEFAULT true NOT NULL,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	"updated_at" timestamptz(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "board_stages" (
	"id" text PRIMARY KEY NOT NULL,
	"board_id" text NOT NULL,
	"name" text NOT NULL,
	"color" text,
	"position" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamptz(3),
	"deleted_by" text,
	"delete_batch_id" text,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	"updated_at" timestamptz(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "boards" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"key" text NOT NULL,
	"next_task_number" integer DEFAULT 1 NOT NULL,
	"starred" boolean DEFAULT false NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamptz(3),
	"deleted_at" timestamptz(3),
	"deleted_by" text,
	"delete_batch_id" text,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	"updated_at" timestamptz(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"actor" text NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"row_id" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "labels" (
	"id" text PRIMARY KEY NOT NULL,
	"board_id" text NOT NULL,
	"name" text NOT NULL,
	"color" text,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	"updated_at" timestamptz(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "retired_board_keys" (
	"key" text PRIMARY KEY NOT NULL,
	"board_id" text NOT NULL,
	"retired_at" timestamptz(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" timestamptz(3) NOT NULL,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	"last_seen_at" timestamptz(3)
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamptz(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_activity" (
	"id" text PRIMARY KEY NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "task_activity_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"task_id" text,
	"board_id" text,
	"action" text NOT NULL,
	"actor" text,
	"details" json,
	"batch_id" text,
	"at" timestamptz(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"actor" text,
	"ops" jsonb NOT NULL,
	"undone_at" timestamptz(3),
	"created_at" timestamptz(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_comments" (
	"id" text PRIMARY KEY NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "task_comments_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"task_id" text NOT NULL,
	"body" text NOT NULL,
	"author_label" text,
	"needs_answer" boolean DEFAULT false NOT NULL,
	"suggested_answers" jsonb,
	"answered_at" timestamptz(3),
	"dismissed_at" timestamptz(3),
	"deleted_at" timestamptz(3),
	"deleted_by" text,
	"delete_batch_id" text,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	"updated_at" timestamptz(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_dependencies" (
	"task_id" text NOT NULL,
	"depends_on_id" text NOT NULL,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	CONSTRAINT "task_dependencies_task_id_depends_on_id_pk" PRIMARY KEY("task_id","depends_on_id")
);
--> statement-breakpoint
CREATE TABLE "task_labels" (
	"task_id" text NOT NULL,
	"label_id" text NOT NULL,
	CONSTRAINT "task_labels_task_id_label_id_pk" PRIMARY KEY("task_id","label_id")
);
--> statement-breakpoint
CREATE TABLE "task_mentions" (
	"id" text PRIMARY KEY NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "task_mentions_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"source_task_id" text NOT NULL,
	"source_comment_id" text,
	"target_task_id" text NOT NULL,
	"text" text NOT NULL,
	"actor" text,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_old_identifiers" (
	"board_id" text NOT NULL,
	"number" integer NOT NULL,
	"task_id" text NOT NULL,
	"moved_at" timestamptz(3) DEFAULT now() NOT NULL,
	CONSTRAINT "task_old_identifiers_board_id_number_pk" PRIMARY KEY("board_id","number")
);
--> statement-breakpoint
CREATE TABLE "task_property_values" (
	"task_id" text NOT NULL,
	"property_id" text NOT NULL,
	"value" jsonb NOT NULL,
	CONSTRAINT "task_property_values_task_id_property_id_pk" PRIMARY KEY("task_id","property_id")
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text,
	"notes" text,
	"number" integer NOT NULL,
	"board_id" text NOT NULL,
	"stage_id" text,
	"status" text DEFAULT 'open' NOT NULL,
	"priority" text DEFAULT 'none' NOT NULL,
	"due_date" date,
	"due_at" timestamptz(3),
	"remind_offset" integer,
	"reminded_at" timestamptz(3),
	"reminder_seen_at" timestamptz(3),
	"recurrence" text,
	"recurrence_day" integer,
	"recurrence_clock" text,
	"parent_task_id" text,
	"position" integer DEFAULT 0 NOT NULL,
	"completed_at" timestamptz(3),
	"created_by" text,
	"next_task_id" text,
	"deleted_at" timestamptz(3),
	"deleted_by" text,
	"delete_batch_id" text,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	"updated_at" timestamptz(3) DEFAULT now() NOT NULL,
	CONSTRAINT "tasks_status_check" CHECK ("tasks"."status" in ('open', 'done')),
	CONSTRAINT "tasks_priority_check" CHECK ("tasks"."priority" in ('none', 'low', 'normal', 'high')),
	CONSTRAINT "tasks_due_check" CHECK (not ("tasks"."due_date" is not null and "tasks"."due_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"username" text NOT NULL,
	"password_hash" text NOT NULL,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "board_properties" ADD CONSTRAINT "board_properties_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_stages" ADD CONSTRAINT "board_stages_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labels" ADD CONSTRAINT "labels_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_depends_on_id_tasks_id_fk" FOREIGN KEY ("depends_on_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_labels" ADD CONSTRAINT "task_labels_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_labels" ADD CONSTRAINT "task_labels_label_id_labels_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."labels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_mentions" ADD CONSTRAINT "task_mentions_source_task_id_tasks_id_fk" FOREIGN KEY ("source_task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_mentions" ADD CONSTRAINT "task_mentions_source_comment_id_task_comments_id_fk" FOREIGN KEY ("source_comment_id") REFERENCES "public"."task_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_mentions" ADD CONSTRAINT "task_mentions_target_task_id_tasks_id_fk" FOREIGN KEY ("target_task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_old_identifiers" ADD CONSTRAINT "task_old_identifiers_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_property_values" ADD CONSTRAINT "task_property_values_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_property_values" ADD CONSTRAINT "task_property_values_property_id_board_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."board_properties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_stage_id_board_stages_id_fk" FOREIGN KEY ("stage_id") REFERENCES "public"."board_stages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_parent_task_id_tasks_id_fk" FOREIGN KEY ("parent_task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "api_tokens_active_name_unique" ON "api_tokens" USING btree ("name") WHERE "api_tokens"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "board_properties_board_idx" ON "board_properties" USING btree ("board_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "board_properties_board_name_unique" ON "board_properties" USING btree ("board_id",lower("name"));--> statement-breakpoint
CREATE INDEX "board_stages_board_idx" ON "board_stages" USING btree ("board_id","position");--> statement-breakpoint
CREATE INDEX "board_stages_deleted_at_idx" ON "board_stages" USING btree ("deleted_at") WHERE "board_stages"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "board_stages_delete_batch_idx" ON "board_stages" USING btree ("delete_batch_id") WHERE "board_stages"."delete_batch_id" is not null;--> statement-breakpoint
CREATE INDEX "boards_position_idx" ON "boards" USING btree ("position");--> statement-breakpoint
CREATE UNIQUE INDEX "boards_key_unique" ON "boards" USING btree (lower("key"));--> statement-breakpoint
CREATE UNIQUE INDEX "boards_live_default_unique" ON "boards" USING btree ("is_default") WHERE "boards"."is_default" and "boards"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "boards_deleted_at_idx" ON "boards" USING btree ("deleted_at") WHERE "boards"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "boards_delete_batch_idx" ON "boards" USING btree ("delete_batch_id") WHERE "boards"."delete_batch_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "idempotency_keys_actor_key_unique" ON "idempotency_keys" USING btree ("actor","key");--> statement-breakpoint
CREATE INDEX "idempotency_keys_created_at_idx" ON "idempotency_keys" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "labels_board_idx" ON "labels" USING btree ("board_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "labels_board_name_unique" ON "labels" USING btree ("board_id",lower("name"));--> statement-breakpoint
CREATE INDEX "retired_board_keys_board_idx" ON "retired_board_keys" USING btree ("board_id");--> statement-breakpoint
CREATE INDEX "sessions_user_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_expires_at_idx" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "task_activity_task_idx" ON "task_activity" USING btree ("task_id","at","seq");--> statement-breakpoint
CREATE INDEX "task_activity_board_idx" ON "task_activity" USING btree ("board_id","at","seq");--> statement-breakpoint
CREATE INDEX "task_activity_at_idx" ON "task_activity" USING btree ("at","seq");--> statement-breakpoint
CREATE INDEX "task_activity_batch_idx" ON "task_activity" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "task_activity_agent_idx" ON "task_activity" USING btree ("at","seq","task_id") WHERE left("task_activity"."actor", 6) = 'token:';--> statement-breakpoint
CREATE INDEX "task_activity_action_task_idx" ON "task_activity" USING btree ("action","task_id");--> statement-breakpoint
CREATE INDEX "task_comments_task_idx" ON "task_comments" USING btree ("task_id","created_at");--> statement-breakpoint
CREATE INDEX "task_comments_open_question_idx" ON "task_comments" USING btree ("task_id") WHERE "task_comments"."needs_answer" and "task_comments"."answered_at" is null and "task_comments"."dismissed_at" is null and "task_comments"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "task_comments_deleted_at_idx" ON "task_comments" USING btree ("deleted_at") WHERE "task_comments"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "task_comments_delete_batch_idx" ON "task_comments" USING btree ("delete_batch_id") WHERE "task_comments"."delete_batch_id" is not null;--> statement-breakpoint
CREATE INDEX "task_dependencies_depends_on_idx" ON "task_dependencies" USING btree ("depends_on_id");--> statement-breakpoint
CREATE INDEX "task_labels_label_idx" ON "task_labels" USING btree ("label_id");--> statement-breakpoint
CREATE UNIQUE INDEX "task_mentions_description_target_unique" ON "task_mentions" USING btree ("source_task_id","target_task_id") WHERE "task_mentions"."source_comment_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "task_mentions_comment_target_unique" ON "task_mentions" USING btree ("source_comment_id","target_task_id") WHERE "task_mentions"."source_comment_id" is not null;--> statement-breakpoint
CREATE INDEX "task_mentions_source_idx" ON "task_mentions" USING btree ("source_task_id","source_comment_id");--> statement-breakpoint
CREATE INDEX "task_mentions_target_idx" ON "task_mentions" USING btree ("target_task_id");--> statement-breakpoint
CREATE INDEX "task_old_identifiers_task_idx" ON "task_old_identifiers" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "task_property_values_property_idx" ON "task_property_values" USING btree ("property_id");--> statement-breakpoint
CREATE INDEX "tasks_board_idx" ON "tasks" USING btree ("board_id","stage_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "tasks_board_number_unique" ON "tasks" USING btree ("board_id","number");--> statement-breakpoint
CREATE INDEX "tasks_parent_idx" ON "tasks" USING btree ("parent_task_id","position");--> statement-breakpoint
CREATE INDEX "tasks_due_idx" ON "tasks" USING btree ("status","due_at");--> statement-breakpoint
CREATE INDEX "tasks_due_live_idx" ON "tasks" USING btree ("due_at") WHERE "tasks"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "tasks_due_date_live_idx" ON "tasks" USING btree ("due_date") WHERE "tasks"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "tasks_status_completed_idx" ON "tasks" USING btree ("status","completed_at");--> statement-breakpoint
CREATE INDEX "tasks_remind_idx" ON "tasks" USING btree ("remind_offset") WHERE "tasks"."remind_offset" IS NOT NULL AND "tasks"."reminded_at" IS NULL AND "tasks"."status" = 'open' AND "tasks"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "tasks_unconfirmed_reminder_idx" ON "tasks" USING btree ("reminded_at") WHERE "tasks"."reminded_at" is not null and "tasks"."reminder_seen_at" is null and "tasks"."status" = 'open' and "tasks"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "tasks_deleted_at_idx" ON "tasks" USING btree ("deleted_at") WHERE "tasks"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "tasks_delete_batch_idx" ON "tasks" USING btree ("delete_batch_id") WHERE "tasks"."delete_batch_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "users_username_unique" ON "users" USING btree (lower("username"));