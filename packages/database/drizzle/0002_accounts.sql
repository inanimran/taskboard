CREATE TABLE "user_links" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"token_hash" text NOT NULL,
	"role" text,
	"user_id" text,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamptz(3) DEFAULT now() NOT NULL,
	"expires_at" timestamptz(3) NOT NULL,
	"used_at" timestamptz(3),
	"revoked_at" timestamptz(3),
	CONSTRAINT "user_links_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "user_links_kind_check" CHECK ("user_links"."kind" in ('invite', 'reset')),
	CONSTRAINT "user_links_role_check" CHECK ("user_links"."role" is null or "user_links"."role" in ('admin', 'member')),
	CONSTRAINT "user_links_shape_check" CHECK (("user_links"."kind" = 'invite' and "user_links"."role" is not null and "user_links"."user_id" is null) or ("user_links"."kind" = 'reset' and "user_links"."role" is null and "user_links"."user_id" is not null)),
	CONSTRAINT "user_links_used_or_revoked_check" CHECK ("user_links"."used_at" is null or "user_links"."revoked_at" is null)
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "email" text NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "role" text DEFAULT 'member' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "disabled_at" timestamptz(3);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_active_at" timestamptz(3);--> statement-breakpoint
ALTER TABLE "user_links" ADD CONSTRAINT "user_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_links" ADD CONSTRAINT "user_links_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_links_created_by_open_idx" ON "user_links" USING btree ("created_by_user_id") WHERE "user_links"."used_at" is null and "user_links"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "user_links_user_id_open_idx" ON "user_links" USING btree ("user_id") WHERE "user_links"."used_at" is null and "user_links"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "api_tokens_user_idx" ON "api_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_unique" ON "users" USING btree (lower("email"));--> statement-breakpoint
CREATE UNIQUE INDEX "users_owner_unique" ON "users" USING btree ("role") WHERE "users"."role" = 'owner';--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_check" CHECK ("users"."role" in ('owner', 'admin', 'member'));