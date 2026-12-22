CREATE TABLE `mention_index_state` (
	`id` integer PRIMARY KEY NOT NULL,
	`max_task_rowid` integer,
	`max_comment_rowid` integer,
	`task_cursor` text DEFAULT '' NOT NULL,
	`comment_cursor` text DEFAULT '' NOT NULL,
	`done` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `task_mentions` (
	`id` text PRIMARY KEY NOT NULL,
	`source_task_id` text NOT NULL,
	`source_comment_id` text,
	`target_task_id` text NOT NULL,
	`text` text NOT NULL,
	`actor` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`source_task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_comment_id`) REFERENCES `task_comments`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `task_mentions_description_target_unique` ON `task_mentions` (`source_task_id`,`target_task_id`) WHERE "task_mentions"."source_comment_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `task_mentions_comment_target_unique` ON `task_mentions` (`source_comment_id`,`target_task_id`) WHERE "task_mentions"."source_comment_id" is not null;--> statement-breakpoint
CREATE INDEX `task_mentions_source_idx` ON `task_mentions` (`source_task_id`,`source_comment_id`);--> statement-breakpoint
CREATE INDEX `task_mentions_target_idx` ON `task_mentions` (`target_task_id`);--> statement-breakpoint
CREATE INDEX `task_activity_action_task_idx` ON `task_activity` (`action`,`task_id`);