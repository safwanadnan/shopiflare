CREATE TABLE `InboxAuthToken` (
	`tokenHash` text PRIMARY KEY NOT NULL,
	`shop` text NOT NULL,
	`userId` text,
	`expiresAt` integer NOT NULL,
	`usedAt` integer
);
--> statement-breakpoint
CREATE TABLE `InboxSession` (
	`idHash` text PRIMARY KEY NOT NULL,
	`shop` text NOT NULL,
	`userId` text,
	`createdAt` integer NOT NULL,
	`expiresAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `InboxSession_shop_idx` ON `InboxSession` (`shop`);