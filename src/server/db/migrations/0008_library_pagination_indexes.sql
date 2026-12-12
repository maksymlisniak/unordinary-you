DROP INDEX `story_jobs_owner_idx`;--> statement-breakpoint
CREATE INDEX `story_jobs_owner_created_idx` ON `story_jobs` (`user_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `portrait_generations_owner_created_idx` ON `portrait_generations` (`user_id`,`created_at`,`id`);