CREATE TABLE `api_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`prefix` text NOT NULL,
	`last_used_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`revoked_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_tokens_token_hash_unique` ON `api_tokens` (`token_hash`);--> statement-breakpoint
CREATE TABLE `board_properties` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`options` text DEFAULT '[]' NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`show_in_list` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `board_properties_board_idx` ON `board_properties` (`board_id`,`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `board_properties_board_name_unique` ON `board_properties` (`board_id`,lower("name"));--> statement-breakpoint
CREATE TABLE `board_stages` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`name` text NOT NULL,
	`color` text,
	`position` integer DEFAULT 0 NOT NULL,
	`deleted_at` text,
	`deleted_by` text,
	`delete_batch_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `board_stages_board_idx` ON `board_stages` (`board_id`,`position`);--> statement-breakpoint
CREATE INDEX `board_stages_deleted_at_idx` ON `board_stages` (`deleted_at`) WHERE "board_stages"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX `board_stages_delete_batch_idx` ON `board_stages` (`delete_batch_id`) WHERE "board_stages"."delete_batch_id" is not null;--> statement-breakpoint
CREATE TABLE `boards` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`key` text NOT NULL,
	`next_task_number` integer DEFAULT 1 NOT NULL,
	`starred` integer DEFAULT false NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`archived_at` text,
	`deleted_at` text,
	`deleted_by` text,
	`delete_batch_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `boards_position_idx` ON `boards` (`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `boards_key_unique` ON `boards` (lower("key"));--> statement-breakpoint
CREATE UNIQUE INDEX `boards_live_default_unique` ON `boards` (`is_default`) WHERE "boards"."is_default" = 1 and "boards"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `boards_deleted_at_idx` ON `boards` (`deleted_at`) WHERE "boards"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX `boards_delete_batch_idx` ON `boards` (`delete_batch_id`) WHERE "boards"."delete_batch_id" is not null;--> statement-breakpoint
CREATE TABLE `labels` (
	`id` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`name` text NOT NULL,
	`color` text,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `labels_board_idx` ON `labels` (`board_id`,`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `labels_board_name_unique` ON `labels` (`board_id`,lower("name"));--> statement-breakpoint
CREATE TABLE `retired_board_keys` (
	`key` text PRIMARY KEY NOT NULL,
	`board_id` text NOT NULL,
	`retired_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `retired_board_keys_board_idx` ON `retired_board_keys` (`board_id`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`last_seen_at` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sessions_user_idx` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `sessions_expires_at_idx` ON `sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `task_activity` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text,
	`board_id` text,
	`action` text NOT NULL,
	`actor` text,
	`details` text,
	`batch_id` text,
	`at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `task_activity_task_idx` ON `task_activity` (`task_id`,`at`);--> statement-breakpoint
CREATE INDEX `task_activity_board_idx` ON `task_activity` (`board_id`,`at`);--> statement-breakpoint
CREATE INDEX `task_activity_at_idx` ON `task_activity` (`at`);--> statement-breakpoint
CREATE INDEX `task_activity_batch_idx` ON `task_activity` (`batch_id`);--> statement-breakpoint
CREATE INDEX `task_activity_agent_idx` ON `task_activity` (`at`,`task_id`) WHERE substr("task_activity"."actor", 1, 6) = 'token:';--> statement-breakpoint
CREATE TABLE `task_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`actor` text,
	`ops` text NOT NULL,
	`undone_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `task_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`body` text NOT NULL,
	`author_label` text,
	`needs_answer` integer DEFAULT false NOT NULL,
	`answered_at` text,
	`dismissed_at` text,
	`deleted_at` text,
	`deleted_by` text,
	`delete_batch_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `task_comments_task_idx` ON `task_comments` (`task_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `task_comments_open_question_idx` ON `task_comments` (`task_id`) WHERE "task_comments"."needs_answer" = 1 and "task_comments"."answered_at" is null and "task_comments"."dismissed_at" is null and "task_comments"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `task_comments_deleted_at_idx` ON `task_comments` (`deleted_at`) WHERE "task_comments"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX `task_comments_delete_batch_idx` ON `task_comments` (`delete_batch_id`) WHERE "task_comments"."delete_batch_id" is not null;--> statement-breakpoint
CREATE TABLE `task_dependencies` (
	`task_id` text NOT NULL,
	`depends_on_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	PRIMARY KEY(`task_id`, `depends_on_id`),
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`depends_on_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `task_dependencies_depends_on_idx` ON `task_dependencies` (`depends_on_id`);--> statement-breakpoint
CREATE TABLE `task_labels` (
	`task_id` text NOT NULL,
	`label_id` text NOT NULL,
	PRIMARY KEY(`task_id`, `label_id`),
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`label_id`) REFERENCES `labels`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `task_labels_label_idx` ON `task_labels` (`label_id`);--> statement-breakpoint
CREATE TABLE `task_property_values` (
	`task_id` text NOT NULL,
	`property_id` text NOT NULL,
	`value` text NOT NULL,
	PRIMARY KEY(`task_id`, `property_id`),
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`property_id`) REFERENCES `board_properties`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `task_property_values_property_idx` ON `task_property_values` (`property_id`);--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text,
	`notes` text,
	`number` integer NOT NULL,
	`board_id` text NOT NULL,
	`stage_id` text,
	`status` text DEFAULT 'open' NOT NULL,
	`priority` text DEFAULT 'none' NOT NULL,
	`due_at` text,
	`due_has_time` integer DEFAULT false NOT NULL,
	`remind_offset` integer,
	`reminded_at` text,
	`reminder_seen_at` text,
	`recurrence` text,
	`recurrence_day` integer,
	`recurrence_clock` text,
	`parent_task_id` text,
	`position` integer DEFAULT 0 NOT NULL,
	`completed_at` text,
	`created_by` text,
	`next_task_id` text,
	`deleted_at` text,
	`deleted_by` text,
	`delete_batch_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`board_id`) REFERENCES `boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`stage_id`) REFERENCES `board_stages`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`parent_task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "tasks_status_check" CHECK("tasks"."status" in ('open', 'done')),
	CONSTRAINT "tasks_priority_check" CHECK("tasks"."priority" in ('none', 'low', 'normal', 'high'))
);
--> statement-breakpoint
CREATE INDEX `tasks_board_idx` ON `tasks` (`board_id`,`stage_id`,`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_board_number_unique` ON `tasks` (`board_id`,`number`);--> statement-breakpoint
CREATE INDEX `tasks_parent_idx` ON `tasks` (`parent_task_id`,`position`);--> statement-breakpoint
CREATE INDEX `tasks_due_idx` ON `tasks` (`status`,`due_at`);--> statement-breakpoint
CREATE INDEX `tasks_due_live_idx` ON `tasks` (`due_at`) WHERE "tasks"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `tasks_status_completed_idx` ON `tasks` (`status`,`completed_at`);--> statement-breakpoint
CREATE INDEX `tasks_remind_idx` ON `tasks` (`remind_offset`) WHERE "tasks"."remind_offset" IS NOT NULL AND "tasks"."reminded_at" IS NULL;--> statement-breakpoint
CREATE INDEX `tasks_unconfirmed_reminder_idx` ON `tasks` (`reminded_at`) WHERE "tasks"."reminded_at" is not null and "tasks"."reminder_seen_at" is null;--> statement-breakpoint
CREATE INDEX `tasks_deleted_at_idx` ON `tasks` (`deleted_at`) WHERE "tasks"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX `tasks_delete_batch_idx` ON `tasks` (`delete_batch_id`) WHERE "tasks"."delete_batch_id" is not null;--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`password_hash` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (lower("username"));