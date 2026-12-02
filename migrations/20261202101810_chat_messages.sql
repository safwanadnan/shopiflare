CREATE TABLE `ChatMessage` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`shop` text NOT NULL,
	`conversation` text NOT NULL,
	`sender` text NOT NULL,
	`body` text NOT NULL,
	`createdAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ChatMessage_shop_conversation_id_idx` ON `ChatMessage` (`shop`,`conversation`,`id`);