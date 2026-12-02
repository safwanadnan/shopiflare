import { sql, relations } from "drizzle-orm";
import {
  pgTable,
  text,
  integer,
  bigint,
  boolean,
  doublePrecision,
  jsonb,
  timestamp,
  index,
  uniqueIndex,
  primaryKey,
  check,
  uuid,
} from "drizzle-orm/pg-core";

const dateTime = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
// Epoch milliseconds overflow a 32-bit integer.
const epochMs = (name: string) => bigint(name, { mode: "number" });

// 1. Session Table (Shopify App Authentication Sessions)
export const sessions = pgTable(
  "Session",
  {
    id: text("id").primaryKey(),
    shop: text("shop").notNull(),
    state: text("state").notNull(),
    isOnline: boolean("isOnline").notNull().default(false),
    scope: text("scope"),
    expires: dateTime("expires"),
    accessToken: text("accessToken").notNull(),
    userId: bigint("userId", { mode: "number" }),
    firstName: text("firstName"),
    lastName: text("lastName"),
    email: text("email"),
    accountOwner: boolean("accountOwner").notNull().default(false),
    locale: text("locale"),
    collaborator: boolean("collaborator").default(false),
    emailVerified: boolean("emailVerified").default(false),
    refreshToken: text("refreshToken"),
    refreshTokenExpires: dateTime("refreshTokenExpires"),
  },
  (table) => [
    index("Session_shop_idx").on(table.shop),
    // Offline credentials must expire; online sessions and empty SDK invalidation rows are allowed.
    check("Session_offline_expiry", sql`"isOnline" OR "accessToken" = '' OR "expires" IS NOT NULL`),
  ],
);

// Per-shop authorization state and short-lived lease. Tokens stay in Session.
export const shopifyAuthStates = pgTable("ShopifyAuthState", {
  shop: text("shop").primaryKey().notNull(),
  generation: integer("generation").notNull().default(0),
  authorizedAt: epochMs("authorizedAt").notNull().default(0),
  uninstalledAt: text("uninstalledAt"),
  leaseToken: text("leaseToken"),
  leaseExpiresAt: epochMs("leaseExpiresAt").notNull().default(0),
});

// 2. Shop Table (Core Merchant Store State & Metadata)
export const shops = pgTable(
  "Shop",
  {
    id: text("id").primaryKey(),
    shopifyDomain: text("shopifyDomain").notNull(),
    domain: text("domain"),
    name: text("name"),
    email: text("email"),
    contactEmail: text("contactEmail"),
    shopOwner: text("shopOwner"),
    currency: text("currency"),
    planName: text("planName"),
    planDisplayName: text("planDisplayName"),
    isPlus: boolean("isPlus").default(false),
    isPartnerDevelopment: boolean("isPartnerDevelopment").default(false),
    ianaTimezone: text("ianaTimezone"),
    timezone: text("timezone"),
    timezoneOffset: text("timezoneOffset"),
    unitSystem: text("unitSystem"),
    weightUnit: text("weightUnit"),
    primaryLocale: text("primaryLocale"),

    // Address & Phone
    address1: text("address1"),
    address2: text("address2"),
    city: text("city"),
    province: text("province"),
    provinceCode: text("provinceCode"),
    country: text("country"),
    countryCode: text("countryCode"),
    countryName: text("countryName"),
    zip: text("zip"),
    phone: text("phone"),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),

    // Settings & Capabilities
    customerAccounts: text("customerAccounts"),
    checkoutApiSupported: boolean("checkoutApiSupported").default(false),
    taxesIncluded: boolean("taxesIncluded").default(false),
    taxShipping: boolean("taxShipping").default(false),
    setupRequired: boolean("setupRequired").default(false),
    marketingSmsConsentEnabledAtCheckout: boolean("marketingSmsConsentEnabledAtCheckout").default(false),
    transactionalSmsDisabled: boolean("transactionalSmsDisabled").default(false),
    enabledPresentmentCurrencies: jsonb("enabledPresentmentCurrencies"),
    currencyFormats: jsonb("currencyFormats"),

    // App credentials & lifecycle
    accessToken: text("accessToken"),
    scope: text("scope"),
    installedAt: dateTime("installedAt").notNull().default(sql`now()`),
    uninstalledAt: dateTime("uninstalledAt"),
    featureFlags: jsonb("featureFlags"),

    // Complete raw payload snapshot for forward-compatibility
    rawShopData: jsonb("rawShopData"),

    shopifyCreatedAt: dateTime("shopifyCreatedAt"),
    shopifyUpdatedAt: dateTime("shopifyUpdatedAt"),

    createdAt: dateTime("createdAt").notNull().default(sql`now()`),
    updatedAt: dateTime("updatedAt").notNull().default(sql`now()`),
  },
  (table) => [
    uniqueIndex("Shop_shopifyDomain_key").on(table.shopifyDomain),
    index("Shop_shopifyDomain_idx").on(table.shopifyDomain),
  ],
);

// 3. AppSubscription Table (Shopify Billing & Subscriptions)
export const appSubscriptions = pgTable(
  "AppSubscription",
  {
    id: text("id").primaryKey(),
    shopifySubscriptionId: text("shopifySubscriptionId").notNull(),
    name: text("name"),
    status: text("status"),
    adminGraphqlApiId: text("adminGraphqlApiId"),
    test: boolean("test").default(false),
    trialDays: integer("trialDays"),
    currentPeriodEnd: dateTime("currentPeriodEnd"),
    price: doublePrecision("price"),
    currency: text("currency"),
    interval: text("interval"),
    cappedAmount: doublePrecision("cappedAmount"),
    terms: text("terms"),
    lineItems: jsonb("lineItems"),
    rawPayload: jsonb("rawPayload"),
    shopId: text("shopId").notNull().references(() => shops.id, { onDelete: "cascade" }),
    shopifyCreatedAt: dateTime("shopifyCreatedAt"),
    shopifyUpdatedAt: dateTime("shopifyUpdatedAt"),
    createdAt: dateTime("createdAt").notNull().default(sql`now()`),
    updatedAt: dateTime("updatedAt").notNull().default(sql`now()`),
  },
  (table) => [
    uniqueIndex("AppSubscription_shopifySubscriptionId_key").on(table.shopifySubscriptionId),
    index("AppSubscription_shopId_idx").on(table.shopId),
    index("AppSubscription_shopifySubscriptionId_idx").on(table.shopifySubscriptionId),
    index("AppSubscription_status_idx").on(table.status),
  ],
);

// 4. ShopifyGdprRequest Table (GDPR Compliance Audit Log)
export const shopifyGdprRequests = pgTable(
  "ShopifyGdprRequest",
  {
    id: text("id").primaryKey(),
    shopId: text("shopId").references(() => shops.id, { onDelete: "cascade" }),
    shopDomain: text("shopDomain"),
    topic: text("topic").notNull(),
    payload: jsonb("payload"),
    createdAt: dateTime("createdAt").notNull().default(sql`now()`),
    updatedAt: dateTime("updatedAt").notNull().default(sql`now()`),
  },
  (table) => [
    index("ShopifyGdprRequest_shopId_idx").on(table.shopId),
    index("ShopifyGdprRequest_shopDomain_idx").on(table.shopDomain),
    index("ShopifyGdprRequest_topic_idx").on(table.topic),
  ],
);

// 5. ChatMessage Table (storefront live chat, one row per message)
export const chatMessages = pgTable(
  "ChatMessage",
  {
    id: integer("id").primaryKey().generatedByDefaultAsIdentity(),
    shop: text("shop").notNull(),
    conversation: text("conversation").notNull(),
    sender: text("sender", { enum: ["visitor", "agent"] }).notNull(),
    body: text("body").notNull(),
    createdAt: epochMs("createdAt").notNull(),
    // Channel message ID (WhatsApp wamid). Unique per shop so webhook retries can't duplicate a message.
    externalId: text("externalId"),
    // Outbound delivery on external channels: sent, delivered, read or failed.
    status: text("status"),
    error: text("error"),
  },
  (table) => [
    index("ChatMessage_shop_conversation_id_idx").on(table.shop, table.conversation, table.id),
    uniqueIndex("ChatMessage_shop_externalId_key").on(table.shop, table.externalId).where(sql`"externalId" IS NOT NULL`),
  ],
);

// 5b. Conversations on external channels. Web chats have no row: their ID lives only in the shopper's browser.
export const chatContacts = pgTable(
  "ChatContact",
  {
    shop: text("shop").notNull(),
    conversation: text("conversation").notNull(),
    channel: text("channel", { enum: ["whatsapp"] }).notNull(),
    // The store's number the customer wrote to (WhatsApp phone number ID). Replies go out from it.
    accountId: text("accountId").notNull(),
    externalId: text("externalId").notNull(), // the customer's WhatsApp ID (their number)
    name: text("name"),
    lastInboundAt: epochMs("lastInboundAt"),
  },
  (table) => [
    primaryKey({ columns: [table.shop, table.conversation] }),
    uniqueIndex("ChatContact_shop_channel_account_externalId_key").on(table.shop, table.channel, table.accountId, table.externalId),
  ],
);

// 5c. WhatsApp Business numbers connected by a shop (several per shop). Access tokens are AES-GCM encrypted.
export const whatsappAccounts = pgTable(
  "WhatsAppAccount",
  {
    phoneNumberId: text("phoneNumberId").primaryKey(), // a number belongs to one shop at a time
    shop: text("shop").notNull(),
    wabaId: text("wabaId").notNull(),
    displayPhoneNumber: text("displayPhoneNumber"),
    verifiedName: text("verifiedName"),
    tokenCiphertext: text("tokenCiphertext").notNull(),
    connectedAt: epochMs("connectedAt").notNull(),
  },
  (table) => [index("WhatsAppAccount_shop_idx").on(table.shop)],
);

// 6. Standalone inbox sign-in. Tokens and session IDs are stored only as SHA-256 hashes.
export const inboxAuthTokens = pgTable("InboxAuthToken", {
  tokenHash: text("tokenHash").primaryKey(),
  shop: text("shop").notNull(),
  userId: text("userId"),
  expiresAt: epochMs("expiresAt").notNull(),
  usedAt: epochMs("usedAt"),
});

export const inboxSessions = pgTable(
  "InboxSession",
  {
    idHash: text("idHash").primaryKey(),
    shop: text("shop").notNull(),
    userId: text("userId"),
    createdAt: epochMs("createdAt").notNull(),
    expiresAt: epochMs("expiresAt").notNull(),
  },
  (table) => [index("InboxSession_shop_idx").on(table.shop)],
);

// 7. Email marketing. Subscribers mirror Shopify customers; Shopify owns consent.
export const emailSettings = pgTable("EmailSettings", {
  shop: text("shop").primaryKey(),
  fromName: text("fromName"),
  replyTo: text("replyTo"),
  brand: jsonb("brand").notNull().default({}),
  smartSending: boolean("smartSending").notNull().default(true),
  smartSendingHours: integer("smartSendingHours").notNull().default(16),
  syncStatus: text("syncStatus", { enum: ["idle", "syncing", "failed"] }).notNull().default("idle"),
  syncedAt: dateTime("syncedAt"),
  // The store's PostShiba tenant and sending subdomain (see services/email/sending-domain.server.ts).
  tenantId: text("tenantId"),
  domainId: text("domainId"),
  // A tenant can only send on a cluster where it has a live SMTP credential, even over the REST API.
  credentialId: text("credentialId"),
  domainName: text("domainName"),
  domainStatus: text("domainStatus", { enum: ["provisioning", "ready", "failed"] }),
  domainError: text("domainError"),
  // What merchants can change: the part before @, and optionally their own verified domain instead of ours.
  fromLocal: text("fromLocal"),
  customDomainId: text("customDomainId"),
  customDomainName: text("customDomainName"),
  customDomainStatus: text("customDomainStatus", { enum: ["pending", "verified"] }),
  customDomainRecords: jsonb("customDomainRecords"),
  updatedAt: dateTime("updatedAt").notNull().defaultNow(),
});

export const emailSubscribers = pgTable(
  "EmailSubscriber",
  {
    shop: text("shop").notNull(),
    customerId: bigint("customerId", { mode: "number" }).notNull(),
    email: text("email").notNull(),
    firstName: text("firstName"),
    lastName: text("lastName"),
    // Shopify's CustomerEmailMarketingState, lowercased.
    consent: text("consent").notNull(),
    consentUpdatedAt: dateTime("consentUpdatedAt"),
    source: text("source", { enum: ["shopify", "import", "popup"] }).notNull().default("shopify"),
    ordersCount: integer("ordersCount").notNull().default(0),
    amountSpent: doublePrecision("amountSpent").notNull().default(0),
    signedUpAt: dateTime("signedUpAt"),
    updatedAt: dateTime("updatedAt").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.shop, table.customerId] }),
    index("EmailSubscriber_shop_email_idx").on(table.shop, table.email),
    index("EmailSubscriber_shop_consent_idx").on(table.shop, table.consent, table.customerId),
  ],
);

export const emailTemplates = pgTable(
  "EmailTemplate",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shop: text("shop").notNull(),
    name: text("name").notNull(),
    subject: text("subject").notNull().default(""),
    previewText: text("previewText").notNull().default(""),
    blocks: jsonb("blocks").notNull().default([]),
    createdAt: dateTime("createdAt").notNull().defaultNow(),
    updatedAt: dateTime("updatedAt").notNull().defaultNow(),
  },
  (table) => [index("EmailTemplate_shop_idx").on(table.shop, table.updatedAt)],
);

export const emailCampaigns = pgTable(
  "EmailCampaign",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shop: text("shop").notNull(),
    name: text("name").notNull(),
    subject: text("subject").notNull().default(""),
    previewText: text("previewText").notNull().default(""),
    blocks: jsonb("blocks").notNull().default([]),
    status: text("status", { enum: ["draft", "scheduled", "sending", "sent", "failed"] }).notNull().default("draft"),
    scheduledAt: dateTime("scheduledAt"),
    sentAt: dateTime("sentAt"),
    // Rendered once when sending starts so every batch sends identical content.
    html: text("html"),
    text: text("text"),
    links: jsonb("links"),
    // Last customerId handed to PostShiba; batches resume after it.
    cursor: bigint("cursor", { mode: "number" }).notNull().default(0),
    recipients: integer("recipients").notNull().default(0),
    error: text("error"),
    createdAt: dateTime("createdAt").notNull().defaultNow(),
    updatedAt: dateTime("updatedAt").notNull().defaultNow(),
  },
  (table) => [
    index("EmailCampaign_shop_idx").on(table.shop, table.createdAt),
    index("EmailCampaign_status_idx").on(table.status, table.scheduledAt),
  ],
);

// One row per recipient per campaign. Its id is the token in tracking and unsubscribe links.
export const emailSends = pgTable(
  "EmailSend",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shop: text("shop").notNull(),
    campaignId: uuid("campaignId").notNull().references(() => emailCampaigns.id, { onDelete: "cascade" }),
    customerId: bigint("customerId", { mode: "number" }).notNull(),
    email: text("email").notNull(),
    messageId: text("messageId"),
    status: text("status", { enum: ["queued", "delivered", "deferred", "bounced", "dropped"] }).notNull().default("queued"),
    sentAt: dateTime("sentAt").notNull().defaultNow(),
    deliveredAt: dateTime("deliveredAt"),
    openedAt: dateTime("openedAt"),
    clickedAt: dateTime("clickedAt"),
    clicks: integer("clicks").notNull().default(0),
    bouncedAt: dateTime("bouncedAt"),
    complainedAt: dateTime("complainedAt"),
    unsubscribedAt: dateTime("unsubscribedAt"),
    orderId: bigint("orderId", { mode: "number" }),
    revenue: doublePrecision("revenue"),
    error: text("error"),
  },
  (table) => [
    uniqueIndex("EmailSend_campaign_customer_key").on(table.campaignId, table.customerId),
    index("EmailSend_shop_sentAt_idx").on(table.shop, table.sentAt),
    index("EmailSend_shop_email_idx").on(table.shop, table.email, table.clickedAt),
  ],
);

export type EmailSubscriberRecord = typeof emailSubscribers.$inferSelect;
export type EmailCampaignRecord = typeof emailCampaigns.$inferSelect;
export type EmailTemplateRecord = typeof emailTemplates.$inferSelect;

// ==========================================
// Relations
// ==========================================
export const shopsRelations = relations(shops, ({ many }) => ({
  appSubscriptions: many(appSubscriptions),
  shopifyGdprRequests: many(shopifyGdprRequests),
}));

export const appSubscriptionsRelations = relations(appSubscriptions, ({ one }) => ({
  shop: one(shops, {
    fields: [appSubscriptions.shopId],
    references: [shops.id],
  }),
}));

export const shopifyGdprRequestsRelations = relations(shopifyGdprRequests, ({ one }) => ({
  shop: one(shops, {
    fields: [shopifyGdprRequests.shopId],
    references: [shops.id],
  }),
}));

// ==========================================
// Inferred TypeScript Model Types
// ==========================================
export type SessionRecord = typeof sessions.$inferSelect;
export type InsertSessionRecord = typeof sessions.$inferInsert;

export type ShopRecord = typeof shops.$inferSelect;
export type InsertShopRecord = typeof shops.$inferInsert;

export type AppSubscriptionRecord = typeof appSubscriptions.$inferSelect;
export type InsertAppSubscriptionRecord = typeof appSubscriptions.$inferInsert;

export type ChatMessageRecord = typeof chatMessages.$inferSelect;
export type ChatContactRecord = typeof chatContacts.$inferSelect;

export type ShopifyGdprRequestRecord = typeof shopifyGdprRequests.$inferSelect;
export type InsertShopifyGdprRequestRecord = typeof shopifyGdprRequests.$inferInsert;
