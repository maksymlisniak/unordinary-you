CREATE TABLE `portrait_generations` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`style_id` integer NOT NULL,
	`model_id` text NOT NULL,
	`status` text NOT NULL,
	`input_key` text NOT NULL,
	`input_type` text NOT NULL,
	`output_key` text,
	`provider_request_id` text,
	`lease_until` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`expires_at` integer,
	`error_code` text,
	FOREIGN KEY (`style_id`) REFERENCES `portrait_styles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `portrait_generations_idempotency_key_unique` ON `portrait_generations` (`idempotency_key`);