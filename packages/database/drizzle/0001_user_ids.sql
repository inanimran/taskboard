ALTER TABLE "api_tokens" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "board_stages" ADD COLUMN "deleted_by_user_id" text;--> statement-breakpoint
ALTER TABLE "boards" ADD COLUMN "deleted_by_user_id" text;--> statement-breakpoint
ALTER TABLE "task_activity" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "task_batches" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "task_comments" ADD COLUMN "author_user_id" text;--> statement-breakpoint
ALTER TABLE "task_comments" ADD COLUMN "deleted_by_user_id" text;--> statement-breakpoint
ALTER TABLE "task_mentions" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "created_by_user_id" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "deleted_by_user_id" text;--> statement-breakpoint
UPDATE "api_tokens"
SET "user_id" = (SELECT "id" FROM "users" ORDER BY "created_at" ASC, "id" ASC LIMIT 1)
WHERE "user_id" IS NULL;--> statement-breakpoint
UPDATE "task_comments"
SET "author_user_id" = (SELECT "id" FROM "users" ORDER BY "created_at" ASC, "id" ASC LIMIT 1)
WHERE "author_user_id" IS NULL;--> statement-breakpoint
UPDATE "task_activity"
SET "user_id" = (SELECT "id" FROM "users" ORDER BY "created_at" ASC, "id" ASC LIMIT 1)
WHERE "user_id" IS NULL AND "actor" IS NOT NULL AND "actor" <> 'system';--> statement-breakpoint
UPDATE "task_batches"
SET "user_id" = (SELECT "id" FROM "users" ORDER BY "created_at" ASC, "id" ASC LIMIT 1)
WHERE "user_id" IS NULL AND "actor" IS NOT NULL AND "actor" <> 'system';--> statement-breakpoint
UPDATE "task_mentions"
SET "user_id" = (SELECT "id" FROM "users" ORDER BY "created_at" ASC, "id" ASC LIMIT 1)
WHERE "user_id" IS NULL AND "actor" IS NOT NULL AND "actor" <> 'system';--> statement-breakpoint
UPDATE "tasks"
SET "created_by_user_id" = (SELECT "id" FROM "users" ORDER BY "created_at" ASC, "id" ASC LIMIT 1)
WHERE "created_by_user_id" IS NULL AND "created_by" IS NOT NULL AND "created_by" <> 'system';--> statement-breakpoint
UPDATE "tasks"
SET "deleted_by_user_id" = (SELECT "id" FROM "users" ORDER BY "created_at" ASC, "id" ASC LIMIT 1)
WHERE "deleted_by_user_id" IS NULL AND "deleted_by" IS NOT NULL AND "deleted_by" <> 'system';--> statement-breakpoint
UPDATE "boards"
SET "deleted_by_user_id" = (SELECT "id" FROM "users" ORDER BY "created_at" ASC, "id" ASC LIMIT 1)
WHERE "deleted_by_user_id" IS NULL AND "deleted_by" IS NOT NULL AND "deleted_by" <> 'system';--> statement-breakpoint
UPDATE "board_stages"
SET "deleted_by_user_id" = (SELECT "id" FROM "users" ORDER BY "created_at" ASC, "id" ASC LIMIT 1)
WHERE "deleted_by_user_id" IS NULL AND "deleted_by" IS NOT NULL AND "deleted_by" <> 'system';--> statement-breakpoint
UPDATE "task_comments"
SET "deleted_by_user_id" = (SELECT "id" FROM "users" ORDER BY "created_at" ASC, "id" ASC LIMIT 1)
WHERE "deleted_by_user_id" IS NULL AND "deleted_by" IS NOT NULL AND "deleted_by" <> 'system';--> statement-breakpoint
ALTER TABLE "api_tokens" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_stages" ADD CONSTRAINT "board_stages_deleted_by_user_id_users_id_fk" FOREIGN KEY ("deleted_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boards" ADD CONSTRAINT "boards_deleted_by_user_id_users_id_fk" FOREIGN KEY ("deleted_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_activity" ADD CONSTRAINT "task_activity_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_batches" ADD CONSTRAINT "task_batches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_deleted_by_user_id_users_id_fk" FOREIGN KEY ("deleted_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_mentions" ADD CONSTRAINT "task_mentions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_deleted_by_user_id_users_id_fk" FOREIGN KEY ("deleted_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
DROP INDEX "api_tokens_active_name_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "api_tokens_active_name_unique" ON "api_tokens" USING btree ("user_id","name") WHERE "api_tokens"."revoked_at" is null;
