CREATE TABLE `ChatContact` (
	`shop` text NOT NULL,
	`conversation` text NOT NULL,
	`channel` text NOT NULL,
	`accountId` text NOT NULL,
	`externalId` text NOT NULL,
	`name` text,
	`lastInboundAt` integer,
	PRIMARY KEY(`shop`, `conversation`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ChatContact_shop_channel_account_externalId_key` ON `ChatContact` (`shop`,`channel`,`accountId`,`externalId`);--> statement-breakpoint
CREATE TABLE `WhatsAppAccount` (
	`phoneNumberId` text PRIMARY KEY NOT NULL,
	`shop` text NOT NULL,
	`wabaId` text NOT NULL,
	`displayPhoneNumber` text,
	`verifiedName` text,
	`tokenCiphertext` text NOT NULL,
	`connectedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `WhatsAppAccount_shop_idx` ON `WhatsAppAccount` (`shop`);--> statement-breakpoint
ALTER TABLE `ChatMessage` ADD `externalId` text;--> statement-breakpoint
ALTER TABLE `ChatMessage` ADD `status` text;--> statement-breakpoint
ALTER TABLE `ChatMessage` ADD `error` text;--> statement-breakpoint
CREATE UNIQUE INDEX `ChatMessage_shop_externalId_key` ON `ChatMessage` (`shop`,`externalId`) WHERE "externalId" IS NOT NULL;