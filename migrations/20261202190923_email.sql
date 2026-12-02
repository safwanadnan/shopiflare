CREATE TABLE "EmailCampaign" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop" text NOT NULL,
	"name" text NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"previewText" text DEFAULT '' NOT NULL,
	"blocks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"scheduledAt" timestamp with time zone,
	"sentAt" timestamp with time zone,
	"html" text,
	"text" text,
	"links" jsonb,
	"cursor" bigint DEFAULT 0 NOT NULL,
	"recipients" integer DEFAULT 0 NOT NULL,
	"error" text,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "EmailSend" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop" text NOT NULL,
	"campaignId" uuid NOT NULL,
	"customerId" bigint NOT NULL,
	"email" text NOT NULL,
	"messageId" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"sentAt" timestamp with time zone DEFAULT now() NOT NULL,
	"deliveredAt" timestamp with time zone,
	"openedAt" timestamp with time zone,
	"clickedAt" timestamp with time zone,
	"clicks" integer DEFAULT 0 NOT NULL,
	"bouncedAt" timestamp with time zone,
	"complainedAt" timestamp with time zone,
	"unsubscribedAt" timestamp with time zone,
	"orderId" bigint,
	"revenue" double precision,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "EmailSettings" (
	"shop" text PRIMARY KEY NOT NULL,
	"fromName" text,
	"replyTo" text,
	"brand" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"smartSending" boolean DEFAULT true NOT NULL,
	"smartSendingHours" integer DEFAULT 16 NOT NULL,
	"syncStatus" text DEFAULT 'idle' NOT NULL,
	"syncedAt" timestamp with time zone,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "EmailSubscriber" (
	"shop" text NOT NULL,
	"customerId" bigint NOT NULL,
	"email" text NOT NULL,
	"firstName" text,
	"lastName" text,
	"consent" text NOT NULL,
	"consentUpdatedAt" timestamp with time zone,
	"source" text DEFAULT 'shopify' NOT NULL,
	"ordersCount" integer DEFAULT 0 NOT NULL,
	"amountSpent" double precision DEFAULT 0 NOT NULL,
	"signedUpAt" timestamp with time zone,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "EmailSubscriber_shop_customerId_pk" PRIMARY KEY("shop","customerId")
);
--> statement-breakpoint
CREATE TABLE "EmailTemplate" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop" text NOT NULL,
	"name" text NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"previewText" text DEFAULT '' NOT NULL,
	"blocks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "EmailSend" ADD CONSTRAINT "EmailSend_campaignId_EmailCampaign_id_fk" FOREIGN KEY ("campaignId") REFERENCES "public"."EmailCampaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "EmailCampaign_shop_idx" ON "EmailCampaign" USING btree ("shop","createdAt");--> statement-breakpoint
CREATE INDEX "EmailCampaign_status_idx" ON "EmailCampaign" USING btree ("status","scheduledAt");--> statement-breakpoint
CREATE UNIQUE INDEX "EmailSend_campaign_customer_key" ON "EmailSend" USING btree ("campaignId","customerId");--> statement-breakpoint
CREATE INDEX "EmailSend_shop_sentAt_idx" ON "EmailSend" USING btree ("shop","sentAt");--> statement-breakpoint
CREATE INDEX "EmailSend_shop_email_idx" ON "EmailSend" USING btree ("shop","email","clickedAt");--> statement-breakpoint
CREATE INDEX "EmailSubscriber_shop_email_idx" ON "EmailSubscriber" USING btree ("shop","email");--> statement-breakpoint
CREATE INDEX "EmailSubscriber_shop_consent_idx" ON "EmailSubscriber" USING btree ("shop","consent","customerId");--> statement-breakpoint
CREATE INDEX "EmailTemplate_shop_idx" ON "EmailTemplate" USING btree ("shop","updatedAt");