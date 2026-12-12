CREATE TABLE `story_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`format` text NOT NULL,
	`mood` text NOT NULL,
	`status` text NOT NULL,
	`stage` integer NOT NULL,
	`attempts` integer NOT NULL,
	`provider_id` text,
	`lease_id` text,
	`due_at` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `story_jobs_due_idx` ON `story_jobs` (`status`,`due_at`);--> statement-breakpoint
CREATE INDEX `story_jobs_owner_idx` ON `story_jobs` (`user_id`,`created_at`);