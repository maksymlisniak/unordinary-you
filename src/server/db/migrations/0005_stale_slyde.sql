CREATE TABLE `credit_periods` (
	`user_id` text NOT NULL,
	`month` text NOT NULL,
	`allowance` integer NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `month`)
);
--> statement-breakpoint
CREATE TABLE `credit_reservations` (
	`generation_id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`month` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `credit_reservations_period_idx` ON `credit_reservations` (`user_id`,`month`,`status`);