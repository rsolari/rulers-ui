CREATE TABLE `auth_sessions` (
	`token_digest` text PRIMARY KEY NOT NULL,
	`game_id` text NOT NULL,
	`role` text NOT NULL,
	`slot_id` text,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`slot_id`) REFERENCES `player_slots`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "auth_sessions_role_slot_check" CHECK(("auth_sessions"."role" = 'gm' AND "auth_sessions"."slot_id" IS NULL) OR ("auth_sessions"."role" = 'player' AND "auth_sessions"."slot_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `auth_sessions_game_idx` ON `auth_sessions` (`game_id`);--> statement-breakpoint
CREATE INDEX `auth_sessions_slot_idx` ON `auth_sessions` (`slot_id`);--> statement-breakpoint
CREATE INDEX `auth_sessions_expiry_idx` ON `auth_sessions` (`expires_at`);--> statement-breakpoint
DROP INDEX `games_player_code_unique`;--> statement-breakpoint
ALTER TABLE `games` DROP COLUMN `player_code`;