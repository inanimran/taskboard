CREATE TABLE `task_old_identifiers` (
	`board_id` text NOT NULL,
	`number` integer NOT NULL,
	`task_id` text NOT NULL,
	`moved_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	PRIMARY KEY(`board_id`, `number`),
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `task_old_identifiers_task_idx` ON `task_old_identifiers` (`task_id`);
