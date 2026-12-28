CREATE TABLE "user_board_stars" (
	"user_id" text NOT NULL,
	"board_id" text NOT NULL,
	"starred_at" timestamptz(3) DEFAULT now() NOT NULL,
	CONSTRAINT "user_board_stars_user_id_board_id_pk" PRIMARY KEY("user_id","board_id")
);
--> statement-breakpoint
CREATE TABLE "user_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"timezone" text NOT NULL,
	"time_format" text DEFAULT 'auto' NOT NULL,
	"updated_at" timestamptz(3) DEFAULT now() NOT NULL,
	CONSTRAINT "user_settings_time_format_check" CHECK ("user_settings"."time_format" in ('auto', '12h', '24h'))
);
--> statement-breakpoint
CREATE TABLE "user_workspace_state" (
	"user_id" text PRIMARY KEY NOT NULL,
	"default_board_id" text,
	"agent_seen_at" timestamptz(3),
	"agent_seen_seq" bigint,
	"updated_at" timestamptz(3) DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "boards_live_default_unique";--> statement-breakpoint
ALTER TABLE "user_board_stars" ADD CONSTRAINT "user_board_stars_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_board_stars" ADD CONSTRAINT "user_board_stars_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_workspace_state" ADD CONSTRAINT "user_workspace_state_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_workspace_state" ADD CONSTRAINT "user_workspace_state_default_board_id_boards_id_fk" FOREIGN KEY ("default_board_id") REFERENCES "public"."boards"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_board_stars_board_idx" ON "user_board_stars" USING btree ("board_id");--> statement-breakpoint
ALTER TABLE "boards" DROP COLUMN "starred";--> statement-breakpoint
ALTER TABLE "boards" DROP COLUMN "is_default";