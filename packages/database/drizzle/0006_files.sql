CREATE TABLE "file_refs" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "file_refs_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"file_id" text NOT NULL,
	"task_id" text NOT NULL,
	"comment_id" text,
	"place" text NOT NULL,
	"created_by" text,
	"created_by_user_id" text,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	"deleted_at" timestamptz(3),
	"deleted_by" text,
	"deleted_by_user_id" text,
	"delete_batch_id" text,
	CONSTRAINT "file_refs_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "file_refs_place_check" CHECK ("file_refs"."place" in ('task', 'notes', 'comment')),
	CONSTRAINT "file_refs_comment_check" CHECK (("file_refs"."place" = 'comment') = ("file_refs"."comment_id" is not null)),
	CONSTRAINT "file_refs_trash_check" CHECK ("file_refs"."place" = 'task' or "file_refs"."deleted_at" is null)
);
--> statement-breakpoint
CREATE TABLE "files" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"storage" text NOT NULL,
	"name" text NOT NULL,
	"content_type" text DEFAULT 'application/octet-stream' NOT NULL,
	"size" bigint NOT NULL,
	"sha256" text,
	"width" integer,
	"height" integer,
	"preview_size" integer,
	"delete_after" timestamptz(3),
	"created_by" text,
	"created_by_user_id" text,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	CONSTRAINT "files_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "files_status_check" CHECK ("files"."status" in ('pending', 'ready', 'deleting')),
	CONSTRAINT "files_storage_check" CHECK ("files"."storage" in ('local', 's3')),
	CONSTRAINT "files_size_check" CHECK ("files"."size" >= 0)
);
--> statement-breakpoint
ALTER TABLE "file_refs" ADD CONSTRAINT "file_refs_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_refs" ADD CONSTRAINT "file_refs_deleted_by_user_id_users_id_fk" FOREIGN KEY ("deleted_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_refs" ADD CONSTRAINT "file_refs_file_fk" FOREIGN KEY ("workspace_id","file_id") REFERENCES "public"."files"("workspace_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "file_refs" ADD CONSTRAINT "file_refs_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_refs" ADD CONSTRAINT "file_refs_comment_fk" FOREIGN KEY ("workspace_id","comment_id") REFERENCES "public"."task_comments"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "file_refs_task_unique" ON "file_refs" USING btree ("workspace_id","task_id","file_id") WHERE "file_refs"."place" = 'task' and "file_refs"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "file_refs_notes_unique" ON "file_refs" USING btree ("workspace_id","task_id","file_id") WHERE "file_refs"."place" = 'notes';--> statement-breakpoint
CREATE UNIQUE INDEX "file_refs_comment_unique" ON "file_refs" USING btree ("workspace_id","comment_id","file_id") WHERE "file_refs"."comment_id" is not null;--> statement-breakpoint
CREATE INDEX "file_refs_task_idx" ON "file_refs" USING btree ("workspace_id","task_id");--> statement-breakpoint
CREATE INDEX "file_refs_file_idx" ON "file_refs" USING btree ("workspace_id","file_id");--> statement-breakpoint
CREATE INDEX "file_refs_batch_idx" ON "file_refs" USING btree ("workspace_id","delete_batch_id") WHERE "file_refs"."delete_batch_id" is not null;--> statement-breakpoint
CREATE INDEX "files_delete_after_idx" ON "files" USING btree ("workspace_id","delete_after") WHERE "files"."delete_after" is not null;