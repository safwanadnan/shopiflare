ALTER TABLE "EmailSettings" ADD COLUMN "fromLocal" text;--> statement-breakpoint
ALTER TABLE "EmailSettings" ADD COLUMN "customDomainId" text;--> statement-breakpoint
ALTER TABLE "EmailSettings" ADD COLUMN "customDomainName" text;--> statement-breakpoint
ALTER TABLE "EmailSettings" ADD COLUMN "customDomainStatus" text;--> statement-breakpoint
ALTER TABLE "EmailSettings" ADD COLUMN "customDomainRecords" jsonb;