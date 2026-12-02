import { and, asc, desc, eq, gt, gte, inArray, isNull, or, sql } from "drizzle-orm";
import type { AppDb } from "../../db.server";
import { getDb } from "../../db.server";
import { emailCampaigns, emailSends, emailSettings, emailSubscribers, emailTemplates, shops } from "../../db/schema";
import { getShopify } from "../../shopify.server";
import { logger } from "../logger.server";
import { queueAppEvents, sendAppEvent, type AppEvent } from "./app-events.server";
import { emailConfigured, findBulk, FROM_LOCAL, fromAddress, sendBulk, sendOne, PostShibaError, type DeliveryEvent, type EmailEnv } from "./postshiba.server";
import { domainStatusOf, provisionSending, type DnsRecord } from "./sending-domain.server";
import { DEFAULT_BRAND, parseBlocks, parseBrand, renderEmail, renderSubject, type Brand } from "./render";
import { STARTERS } from "./starters";

const BATCH = 1000; // PostShiba bulk limit
const SYNC_PAGE = 250;
const ATTRIBUTION_WINDOW_MS = 5 * 24 * 3600_000;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type EmailJob =
  | { type: "sync"; shop: string; cursor: string | null }
  | { type: "provision"; shop: string }
  | { type: "campaign"; campaignId: string }
  | { type: "consent"; shop: string; customerId: number; state: "SUBSCRIBED" | "UNSUBSCRIBED" }
  | { type: "import"; shop: string; rows: ImportRow[] }
  | { type: "appEvents"; events: AppEvent[] };
export type ImportRow = { email: string; firstName: string; lastName: string; subscribed: boolean };
type QueueEnv = EmailEnv & { EMAIL_QUEUE: Queue<EmailJob> };

// ---------- shop and settings ----------

async function shopProfile(db: AppDb, shop: string) {
  const row = await db.query.shops.findFirst({ where: eq(shops.shopifyDomain, shop) });
  const address = row ? [row.address1, row.city, row.province, row.zip, row.countryName ?? row.country].filter(Boolean).join(", ") : "";
  return { id: row?.id ?? null, name: row?.name || shop.replace(/\.myshopify\.com$/, ""), email: row?.contactEmail ?? row?.email ?? "", address };
}

export type EmailSettings = { fromName: string; replyTo: string; brand: Brand; smartSending: boolean; smartSendingHours: number; syncStatus: string; syncedAt: Date | null };
type SendingIdentity = {
  tenantId: string | null; domainName: string | null; domainStatus: string | null; domainError: string | null;
  fromLocal: string | null; customDomainName: string | null; customDomainStatus: string | null; customDomainRecords: DnsRecord[];
  /** The domain mail goes out from: the merchant's own once verified, otherwise their ChatFlow subdomain. */
  sendingDomain: string | null;
};

export async function loadEmailSettings(db: AppDb, shop: string): Promise<EmailSettings & SendingIdentity & { shopName: string; shopAddress: string }> {
  const [row, profile] = await Promise.all([db.query.emailSettings.findFirst({ where: eq(emailSettings.shop, shop) }), shopProfile(db, shop)]);
  return {
    fromName: row?.fromName || profile.name,
    replyTo: row?.replyTo || profile.email,
    brand: row ? parseBrand(row.brand) : DEFAULT_BRAND,
    smartSending: row?.smartSending ?? true,
    smartSendingHours: row?.smartSendingHours ?? 16,
    syncStatus: row?.syncStatus ?? "idle",
    syncedAt: row?.syncedAt ?? null,
    tenantId: row?.tenantId ?? null,
    domainName: row?.domainName ?? null,
    domainStatus: domainStatusOf(row),
    domainError: row?.domainError ?? null,
    fromLocal: row?.fromLocal ?? null,
    customDomainName: row?.customDomainName ?? null,
    customDomainStatus: row?.customDomainStatus ?? null,
    customDomainRecords: (row?.customDomainRecords ?? []) as DnsRecord[],
    sendingDomain: row?.customDomainStatus === "verified" ? row.customDomainName : row?.domainName ?? null,
    shopName: profile.name,
    shopAddress: profile.address,
  };
}

export function parseSettingsForm(form: FormData): { error: string } | (Omit<EmailSettings, "syncStatus" | "syncedAt"> & { fromLocal: string }) {
  const fromName = String(form.get("fromName") ?? "").trim().slice(0, 80);
  const fromLocal = String(form.get("fromLocal") ?? "hello").trim().toLowerCase();
  if (!FROM_LOCAL.test(fromLocal)) return { error: "The sending address can use letters, numbers, dots, dashes and underscores." };
  const replyTo = String(form.get("replyTo") ?? "").trim().slice(0, 200);
  if (!fromName) return { error: "Enter a sender name." };
  if (replyTo && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(replyTo)) return { error: "Enter a valid reply-to email address." };
  const hours = Math.round(Number(form.get("smartSendingHours")));
  if (!Number.isFinite(hours) || hours < 1 || hours > 168) return { error: "Smart Sending window must be between 1 and 168 hours." };
  let brand: unknown = {};
  try { brand = JSON.parse(String(form.get("brand") ?? "{}")); } catch { /* falls back to defaults */ }
  return { fromName, fromLocal, replyTo, brand: parseBrand(brand), smartSending: form.get("smartSending") === "on", smartSendingHours: hours };
}

export async function saveEmailSettings(db: AppDb, shop: string, values: Partial<typeof emailSettings.$inferInsert>) {
  const row = { ...values, shop, updatedAt: new Date() };
  await db.insert(emailSettings).values(row).onConflictDoUpdate({ target: emailSettings.shop, set: row });
}

/** Starts setting up the store's tenant and sending domain the first time an email page loads, or after a failure when retry is set. */
export async function ensureSendingDomain(env: QueueEnv, db: AppDb, shop: string, status: string | null, retry = false) {
  if (!emailConfigured(env) || status === "ready" || status === "provisioning" || (status === "failed" && !retry)) return;
  await saveEmailSettings(db, shop, { domainStatus: "provisioning", domainError: null });
  await env.EMAIL_QUEUE.send({ type: "provision", shop });
}

/** Why this store can't send right now, in words for the merchant; null when it can. */
function sendingBlocked(env: EmailEnv, settings: SendingIdentity) {
  if (!emailConfigured(env)) return "Email sending isn't set up yet.";
  if (settings.domainStatus !== "ready" || !settings.tenantId || !settings.domainName) return "Your sending domain is still being set up. Try again in a few minutes.";
  return null;
}

// ---------- subscribers (mirrors of Shopify customers) ----------

const CUSTOMERS_QUERY = `#graphql
  query EmailSubscribers($after: String) {
    customers(first: ${SYNC_PAGE}, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        firstName
        lastName
        defaultEmailAddress { emailAddress marketingState marketingUpdatedAt }
        numberOfOrders
        amountSpent { amount currencyCode }
        createdAt
      }
    }
  }`;

const CONSENT_MUTATION = `#graphql
  mutation EmailConsent($input: CustomerEmailMarketingConsentUpdateInput!) {
    customerEmailMarketingConsentUpdate(input: $input) {
      customer { id }
      userErrors { field message }
    }
  }`;

const UPSERT_MUTATION = `#graphql
  mutation ImportSubscriber($identifier: CustomerSetIdentifiers, $input: CustomerSetInput!) {
    customerSet(identifier: $identifier, input: $input) {
      customer { id firstName lastName defaultEmailAddress { emailAddress marketingState marketingUpdatedAt } numberOfOrders createdAt }
      userErrors { field message code }
    }
  }`;

const numericId = (gid: unknown) => Number(String(gid ?? "").replace(/\D/g, "")) || 0;
type SubscriberRow = typeof emailSubscribers.$inferInsert;

async function upsertSubscribers(db: AppDb, rows: SubscriberRow[]) {
  if (!rows.length) return;
  await db.insert(emailSubscribers).values(rows).onConflictDoUpdate({
    target: [emailSubscribers.shop, emailSubscribers.customerId],
    set: {
      email: sql`excluded.email`, firstName: sql`excluded."firstName"`, lastName: sql`excluded."lastName"`,
      consent: sql`excluded.consent`, consentUpdatedAt: sql`excluded."consentUpdatedAt"`,
      ordersCount: sql`excluded."ordersCount"`, amountSpent: sql`excluded."amountSpent"`, updatedAt: new Date(),
    },
  });
}

type GraphCustomer = {
  id: string; firstName: string | null; lastName: string | null; numberOfOrders?: string | number; createdAt?: string;
  amountSpent?: { amount: string } | null;
  defaultEmailAddress: { emailAddress: string; marketingState: string; marketingUpdatedAt: string | null } | null;
};
const fromGraph = (shop: string, c: GraphCustomer, source: SubscriberRow["source"] = "shopify"): SubscriberRow | null =>
  c.defaultEmailAddress?.emailAddress ? {
    shop, customerId: numericId(c.id), email: c.defaultEmailAddress.emailAddress.toLowerCase(),
    firstName: c.firstName, lastName: c.lastName, consent: c.defaultEmailAddress.marketingState.toLowerCase(),
    consentUpdatedAt: c.defaultEmailAddress.marketingUpdatedAt ? new Date(c.defaultEmailAddress.marketingUpdatedAt) : null,
    ordersCount: Number(c.numberOfOrders ?? 0), amountSpent: Number(c.amountSpent?.amount ?? 0),
    signedUpAt: c.createdAt ? new Date(c.createdAt) : null, source,
  } : null;

async function adminGraphql<T>(env: Env, shop: string, query: string, variables: Record<string, unknown>): Promise<T> {
  const { admin } = await getShopify(env).unauthenticated.admin(shop);
  const response = await admin.graphql(query, { variables });
  const body = (await response.json()) as { data?: T; errors?: unknown };
  if (!body.data) throw new Error(`Shopify GraphQL failed: ${JSON.stringify(body.errors).slice(0, 300)}`);
  return body.data;
}

export async function startSync(env: QueueEnv, db: AppDb, shop: string) {
  await saveEmailSettings(db, shop, { syncStatus: "syncing" });
  await env.EMAIL_QUEUE.send({ type: "sync", shop, cursor: null });
}

async function syncPage(env: QueueEnv, db: AppDb, shop: string, cursor: string | null) {
  const data = await adminGraphql<{ customers: { pageInfo: { hasNextPage: boolean; endCursor: string }; nodes: GraphCustomer[] } }>(
    env, shop, CUSTOMERS_QUERY, { after: cursor },
  );
  await upsertSubscribers(db, data.customers.nodes.map(c => fromGraph(shop, c)).filter(r => r !== null));
  if (data.customers.pageInfo.hasNextPage) await env.EMAIL_QUEUE.send({ type: "sync", shop, cursor: data.customers.pageInfo.endCursor });
  else await saveEmailSettings(db, shop, { syncStatus: "idle", syncedAt: new Date() });
}

/** customers/create and customers/update webhooks (REST payload shape). */
export async function applyCustomerWebhook(db: AppDb, shop: string, topic: string, payload: Record<string, any>) {
  const customerId = Number(payload.id);
  if (!Number.isSafeInteger(customerId)) return;
  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
  if (topic === "customers/delete" || !email) {
    await db.delete(emailSubscribers).where(and(eq(emailSubscribers.shop, shop), eq(emailSubscribers.customerId, customerId)));
    return;
  }
  const consent = payload.email_marketing_consent ?? {};
  await upsertSubscribers(db, [{
    shop, customerId, email, firstName: payload.first_name ?? null, lastName: payload.last_name ?? null,
    consent: String(consent.state ?? "not_subscribed").toLowerCase(),
    consentUpdatedAt: consent.consent_updated_at ? new Date(consent.consent_updated_at) : null,
    ordersCount: Number(payload.orders_count ?? 0) || 0, amountSpent: Number(payload.total_spent ?? 0) || 0,
    signedUpAt: payload.created_at ? new Date(payload.created_at) : null,
  }]);
}

/** Updates our copy now; Shopify (the source of truth) is updated by the queue. */
export async function setConsent(env: QueueEnv, db: AppDb, shop: string, customerId: number, subscribed: boolean) {
  await db.update(emailSubscribers)
    .set({ consent: subscribed ? "subscribed" : "unsubscribed", consentUpdatedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(emailSubscribers.shop, shop), eq(emailSubscribers.customerId, customerId)));
  await env.EMAIL_QUEUE.send({ type: "consent", shop, customerId, state: subscribed ? "SUBSCRIBED" : "UNSUBSCRIBED" });
}

async function pushConsent(env: Env, shop: string, customerId: number, state: "SUBSCRIBED" | "UNSUBSCRIBED") {
  const data = await adminGraphql<{ customerEmailMarketingConsentUpdate: { userErrors: { message: string }[] } }>(env, shop, CONSENT_MUTATION, {
    input: {
      customerId: `gid://shopify/Customer/${customerId}`,
      emailMarketingConsent: { marketingState: state, marketingOptInLevel: "SINGLE_OPT_IN", consentUpdatedAt: new Date().toISOString() },
    },
  });
  const errors = data.customerEmailMarketingConsentUpdate.userErrors;
  if (errors.length) logger.warn("email.consent_update_rejected", { shopDomain: shop, errors });
}

const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

/** Parses an import CSV with an email column and optional first_name, last_name and status columns. */
export function parseImportCsv(csv: string): { rows: ImportRow[]; skipped: number } | { error: string } {
  const lines = csv.replace(/^﻿/, "").split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) return { error: "The file needs a header row and at least one subscriber." };
  // shortcut: simple CSV (no quoted commas); fine for exported email lists, upgrade to a real parser if merchants hit it.
  const cells = (line: string) => line.split(",").map(c => c.trim().replace(/^"|"$/g, ""));
  const header = cells(lines[0]).map(h => h.toLowerCase().replace(/[\s-]+/g, "_"));
  const col = (...names: string[]) => header.findIndex(h => names.includes(h));
  const email = col("email", "email_address", "e_mail");
  if (email < 0) return { error: "Add a column named email." };
  const first = col("first_name", "firstname", "first"), last = col("last_name", "lastname", "last"), status = col("status", "consent", "subscribed");
  const rows: ImportRow[] = [];
  let skipped = 0;
  for (const line of lines.slice(1, 50_001)) {
    const c = cells(line);
    const address = (c[email] ?? "").toLowerCase();
    if (!EMAIL.test(address)) { skipped++; continue; }
    const s = status >= 0 ? (c[status] ?? "").toLowerCase() : "subscribed";
    rows.push({ email: address, firstName: first >= 0 ? (c[first] ?? "").slice(0, 100) : "", lastName: last >= 0 ? (c[last] ?? "").slice(0, 100) : "", subscribed: !/^(unsub|no|false|0|opted_out)/.test(s) });
  }
  return rows.length ? { rows, skipped } : { error: "No valid email addresses found." };
}

export async function startImport(env: QueueEnv, shop: string, rows: ImportRow[]) {
  for (let i = 0; i < rows.length; i += 2500) {
    const chunk = rows.slice(i, i + 2500);
    // sendBatch takes up to 100 messages.
    const messages = [];
    for (let j = 0; j < chunk.length; j += 25) messages.push({ body: { type: "import" as const, shop, rows: chunk.slice(j, j + 25) } });
    await env.EMAIL_QUEUE.sendBatch(messages);
  }
}

async function importRows(env: Env, db: AppDb, shop: string, rows: ImportRow[]) {
  for (const row of rows) {
    const data = await adminGraphql<{ customerSet: { customer: GraphCustomer | null; userErrors: { message: string }[] } }>(env, shop, UPSERT_MUTATION, {
      identifier: { email: row.email },
      input: { email: row.email, ...(row.firstName ? { firstName: row.firstName } : {}), ...(row.lastName ? { lastName: row.lastName } : {}) },
    });
    const customer = data.customerSet.customer;
    if (!customer) {
      logger.warn("email.import_row_rejected", { shopDomain: shop, errors: data.customerSet.userErrors });
      continue;
    }
    // Unsubscribes always apply; never re-subscribe someone who opted out in Shopify.
    const state = customer.defaultEmailAddress?.marketingState;
    const target = row.subscribed ? (state === "UNSUBSCRIBED" ? null : "SUBSCRIBED") : "UNSUBSCRIBED";
    if (target && target !== state) await pushConsent(env, shop, numericId(customer.id), target);
    const record = fromGraph(shop, customer, "import");
    if (record) await upsertSubscribers(db, [{ ...record, consent: (target ?? state ?? "not_subscribed").toLowerCase() }]);
  }
}

// PostShiba status and error code are safe to log; the logger drops error messages.
export const postShibaFields = (error: unknown) => error instanceof PostShibaError ? { postshibaStatus: error.status, postshibaCode: error.code } : {};

// ---------- campaigns ----------

export async function sendTestEmail(env: EmailEnv, db: AppDb, shop: string, to: string, campaign: { subject: string; previewText: string; blocks: unknown }) {
  if (!EMAIL.test(to)) return { error: "Enter a valid email address." };
  const settings = await loadEmailSettings(db, shop);
  const blocked = sendingBlocked(env, settings);
  if (blocked) return { error: blocked };
  const { html, text } = renderEmail({ blocks: parseBlocks(campaign.blocks), brand: settings.brand, previewText: campaign.previewText, shopName: settings.shopName, shopAddress: settings.shopAddress, appUrl: env.SHOPIFY_APP_URL, mode: "preview" });
  const subject = renderSubject(campaign.subject, { kind: "preview", shopName: settings.shopName });
  try {
    await sendOne(env, { from: fromAddress(settings.sendingDomain!, settings.fromName, settings.fromLocal), tenant: settings.tenantId!, to: [to], subject: `[Test] ${subject}`, html, text, ...(settings.replyTo ? { reply_to: settings.replyTo } : {}) });
    return { ok: true as const };
  } catch (error) {
    logger.error("email.test_send_failed", { shopDomain: shop, error, ...postShibaFields(error) });
    return { error: error instanceof PostShibaError ? error.message : "Couldn't send the test email." };
  }
}

/** Renders the campaign once and queues its first batch. Returns an error message for the merchant, or null. */
export async function startCampaign(env: QueueEnv, db: AppDb, shop: string, campaignId: string, scheduledAt?: Date) {
  const campaign = await db.query.emailCampaigns.findFirst({ where: and(eq(emailCampaigns.id, campaignId), eq(emailCampaigns.shop, shop)) });
  if (!campaign) return "Campaign not found.";
  if (campaign.status === "sending" || campaign.status === "sent") return "This campaign has already been sent.";
  if (!campaign.subject.trim()) return "Add a subject line.";
  const blocks = parseBlocks(campaign.blocks);
  if (!blocks.length) return "Add some content to the email.";
  const settings = await loadEmailSettings(db, shop);
  const blocked = sendingBlocked(env, settings);
  if (blocked) return blocked;
  if (scheduledAt) {
    if (scheduledAt.getTime() < Date.now() + 60_000) return "Pick a time at least a minute from now.";
    await db.update(emailCampaigns).set({ status: "scheduled", scheduledAt, updatedAt: new Date() }).where(eq(emailCampaigns.id, campaignId));
    return null;
  }
  const { html, text, links } = renderEmail({ blocks, brand: settings.brand, previewText: campaign.previewText, shopName: settings.shopName, shopAddress: settings.shopAddress, appUrl: env.SHOPIFY_APP_URL, mode: "send" });
  const [started] = await db.update(emailCampaigns)
    .set({ status: "sending", html, text, links, cursor: 0, recipients: 0, error: null, sentAt: new Date(), updatedAt: new Date() })
    .where(and(eq(emailCampaigns.id, campaignId), inArray(emailCampaigns.status, ["draft", "scheduled", "failed"])))
    .returning({ id: emailCampaigns.id });
  if (!started) return "This campaign has already been sent.";
  await env.EMAIL_QUEUE.send({ type: "campaign", campaignId });
  return null;
}

/** Cron: start scheduled campaigns that are due. */
export async function startDueCampaigns(env: QueueEnv) {
  const db = getDb(env);
  const due = await db.select({ id: emailCampaigns.id, shop: emailCampaigns.shop }).from(emailCampaigns)
    .where(and(eq(emailCampaigns.status, "scheduled"), sql`${emailCampaigns.scheduledAt} <= now()`)).limit(50);
  for (const c of due) {
    const error = await startCampaign(env, db, c.shop, c.id);
    if (error) await db.update(emailCampaigns).set({ status: "failed", error, updatedAt: new Date() }).where(eq(emailCampaigns.id, c.id));
  }
}

async function sendCampaignBatch(env: QueueEnv, db: AppDb, campaignId: string) {
  const campaign = await db.query.emailCampaigns.findFirst({ where: eq(emailCampaigns.id, campaignId) });
  if (!campaign || campaign.status !== "sending" || !campaign.html) return;
  const { shop } = campaign;
  const [settings, profile] = await Promise.all([loadEmailSettings(db, shop), shopProfile(db, shop)]);
  const blocked = sendingBlocked(env, settings);
  if (blocked) throw new Error(blocked);

  const batch = await db.select().from(emailSubscribers)
    .where(and(eq(emailSubscribers.shop, shop), eq(emailSubscribers.consent, "subscribed"), gt(emailSubscribers.customerId, campaign.cursor)))
    .orderBy(asc(emailSubscribers.customerId)).limit(BATCH);

  let recipients = batch;
  if (settings.smartSending && batch.length) {
    // Skip anyone another campaign emailed inside the Smart Sending window.
    const recent = await db.selectDistinct({ email: emailSends.email }).from(emailSends).where(and(
      eq(emailSends.shop, shop), inArray(emailSends.email, batch.map(s => s.email)),
      gte(emailSends.sentAt, new Date(Date.now() - settings.smartSendingHours * 3600_000)),
      sql`${emailSends.campaignId} <> ${campaignId}`,
    ));
    const skip = new Set(recent.map(r => r.email));
    recipients = batch.filter(s => !skip.has(s.email));
  }

  if (recipients.length) {
    // Insert is idempotent per (campaign, customer); a retried batch reuses its rows.
    await db.insert(emailSends).values(recipients.map(s => ({ shop, campaignId, customerId: s.customerId, email: s.email }))).onConflictDoNothing();
    const sends = await db.select({ id: emailSends.id, customerId: emailSends.customerId, email: emailSends.email, messageId: emailSends.messageId })
      .from(emailSends).where(and(eq(emailSends.campaignId, campaignId), inArray(emailSends.customerId, recipients.map(s => s.customerId))));
    const byCustomer = new Map(recipients.map(s => [s.customerId, s]));
    const pending = sends.filter(s => !s.messageId);
    const reference = `${campaignId}:${campaign.cursor}`;

    // A retry after a timeout must not send twice.
    if (pending.length && !(await findBulk(env, reference))) {
      const result = await sendBulk(env, {
        from: fromAddress(settings.sendingDomain!, settings.fromName, settings.fromLocal),
        tenant: settings.tenantId!,
        subject: renderSubject(campaign.subject, { kind: "send" }),
        html: campaign.html,
        text: campaign.text ?? "",
        ...(settings.replyTo ? { reply_to: settings.replyTo } : {}),
        headers: { "List-Unsubscribe": `<${env.SHOPIFY_APP_URL}/e/u/{{ t }}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
        unique_args: { campaign: campaignId },
        reference,
        messages: pending.map(s => {
          const sub = byCustomer.get(s.customerId);
          return {
            to: s.email,
            variables: { t: s.id, first_name: sub?.firstName ?? "", last_name: sub?.lastName ?? "", shop_name: settings.shopName },
            unique_args: { send: s.id },
          };
        }),
      });
      const ids = new Map(result.messages.map((m, i) => [pending[i].id, m.message_id]));
      for (const [id, messageId] of ids) await db.update(emailSends).set({ messageId }).where(eq(emailSends.id, id));
      if (profile.id) await queueAppEvents(env, pending.map(s => ({ shopId: profile.id!, handle: "marketing.email_sent" as const, timestamp: new Date().toISOString(), key: `sent:${s.id}`, attributes: { message_type: "campaign" } })));
    }
  }

  const done = batch.length < BATCH;
  await db.update(emailCampaigns).set({
    cursor: batch.at(-1)?.customerId ?? campaign.cursor,
    recipients: sql`${emailCampaigns.recipients} + ${recipients.length}`,
    ...(done ? { status: "sent" as const, html: null, text: null } : {}),
    updatedAt: new Date(),
  }).where(eq(emailCampaigns.id, campaignId));
  if (!done) await env.EMAIL_QUEUE.send({ type: "campaign", campaignId });
}


// ---------- tracking ----------

async function sendWithShop(db: AppDb, token: string) {
  if (!UUID.test(token)) return null;
  const [row] = await db.select({ id: emailSends.id, shop: emailSends.shop, customerId: emailSends.customerId, campaignId: emailSends.campaignId, openedAt: emailSends.openedAt, clickedAt: emailSends.clickedAt, unsubscribedAt: emailSends.unsubscribedAt, links: emailCampaigns.links, shopId: shops.id })
    .from(emailSends).innerJoin(emailCampaigns, eq(emailCampaigns.id, emailSends.campaignId)).leftJoin(shops, eq(shops.shopifyDomain, emailSends.shop))
    .where(eq(emailSends.id, token)).limit(1);
  return row ?? null;
}

export async function trackOpen(env: QueueEnv, token: string) {
  if (!UUID.test(token)) return;
  const db = getDb(env);
  const [opened] = await db.update(emailSends).set({ openedAt: new Date() }).where(and(eq(emailSends.id, token), isNull(emailSends.openedAt)))
    .returning({ shop: emailSends.shop });
  if (!opened) return;
  const { id } = await shopProfile(db, opened.shop);
  if (id) await queueAppEvents(env, [{ shopId: id, handle: "marketing.email_opened", timestamp: new Date().toISOString(), key: `open:${token}` }]);
}

/** Returns the destination URL, or null for an unknown token or link. */
export async function trackClick(env: QueueEnv, token: string, index: number) {
  const db = getDb(env);
  const send = await sendWithShop(db, token);
  const links = (send?.links ?? []) as string[];
  const url = send && Number.isInteger(index) ? links[index] : undefined;
  if (!send || typeof url !== "string") return null;
  const now = new Date();
  await db.update(emailSends).set({ clicks: sql`${emailSends.clicks} + 1`, clickedAt: sql`coalesce(${emailSends.clickedAt}, ${now.toISOString()}::timestamptz)`, openedAt: sql`coalesce(${emailSends.openedAt}, ${now.toISOString()}::timestamptz)` })
    .where(eq(emailSends.id, send.id));
  if (!send.clickedAt && send.shopId) {
    await queueAppEvents(env, [{ shopId: send.shopId, handle: "marketing.email_clicked", timestamp: now.toISOString(), key: `click:${send.id}`, attributes: { link_domain: new URL(url).hostname.slice(0, 128) } }]);
  }
  return url;
}

export async function unsubscribe(env: QueueEnv, token: string) {
  const db = getDb(env);
  const send = await sendWithShop(db, token);
  if (!send) return false;
  if (!send.unsubscribedAt) {
    await db.update(emailSends).set({ unsubscribedAt: new Date() }).where(eq(emailSends.id, send.id));
    await setConsent(env, db, send.shop, send.customerId, false);
    if (send.shopId) await queueAppEvents(env, [{ shopId: send.shopId, handle: "marketing.email_unsubscribed", timestamp: new Date().toISOString(), key: `unsub:${send.id}`, attributes: { consent_state: "unsubscribed" } }]);
  }
  return true;
}

/** PostShiba delivery webhooks. Updates are idempotent so retried deliveries are harmless. */
export async function applyDeliveryEvents(env: QueueEnv, events: DeliveryEvent[]) {
  const db = getDb(env);
  const appEvents: AppEvent[] = [];
  for (const event of events) {
    const token = String(event.unique_args?.send ?? "");
    if (!UUID.test(token)) continue;
    const at = new Date((Number(event.timestamp) || Date.now() / 1000) * 1000);
    const reason = event.reason?.slice(0, 500) ?? null;
    let set: Partial<typeof emailSends.$inferInsert> | null = null;
    let handle: AppEvent["handle"] | null = null;
    let optOut = false;
    switch (event.event) {
      case "delivered": set = { status: "delivered", deliveredAt: at }; handle = "marketing.email_delivered"; break;
      case "deferred": set = { status: "deferred", error: reason }; break;
      case "bounce": set = { status: "bounced", bouncedAt: at, error: reason }; handle = "marketing.email_bounced"; break;
      case "dropped": set = { status: "dropped", error: reason }; break;
      case "spamreport": set = { complainedAt: at }; handle = "marketing.email_marked_spam"; optOut = true; break;
      case "unsubscribe": set = { unsubscribedAt: at }; handle = "marketing.email_unsubscribed"; optOut = true; break;
    }
    if (!set) continue;
    // A later "deferred" must not overwrite a final status.
    const statusGuard = set.status === "deferred" ? inArray(emailSends.status, ["queued", "deferred"]) : undefined;
    const [row] = await db.update(emailSends).set(set).where(and(eq(emailSends.id, token), statusGuard)).returning({ shop: emailSends.shop, customerId: emailSends.customerId });
    if (!row) continue;
    if (optOut) await setConsent(env, db, row.shop, row.customerId, false);
    const { id } = handle ? await shopProfile(db, row.shop) : { id: null };
    if (handle && id) appEvents.push({ shopId: id, handle, timestamp: at.toISOString(), key: event.sg_event_id ?? `${event.event}:${token}`, attributes: event.event === "bounce" ? { recipient_status: event.type === "bounce" ? "hard_bounce" : "blocked" } : {} });
  }
  if (appEvents.length) await queueAppEvents(env, appEvents);
}

/** orders/create: credit the most recent email click from this customer within the attribution window. */
export async function attributeOrder(env: QueueEnv, shop: string, order: Record<string, any>) {
  const db = getDb(env);
  const orderId = Number(order.id);
  const email = typeof order.email === "string" ? order.email.toLowerCase() : "";
  const customerId = Number(order.customer?.id);
  if (!Number.isSafeInteger(orderId) || (!email && !customerId)) return;
  const placedAt = order.created_at ? new Date(order.created_at) : new Date();
  const [send] = await db.select({ id: emailSends.id }).from(emailSends).where(and(
    eq(emailSends.shop, shop),
    or(email ? eq(emailSends.email, email) : undefined, Number.isSafeInteger(customerId) ? eq(emailSends.customerId, customerId) : undefined),
    gte(emailSends.clickedAt, new Date(placedAt.getTime() - ATTRIBUTION_WINDOW_MS)),
    isNull(emailSends.orderId),
  )).orderBy(desc(emailSends.clickedAt)).limit(1);
  if (!send) return;
  const revenue = Number(order.current_subtotal_price ?? order.subtotal_price ?? order.total_price) || 0;
  await db.update(emailSends).set({ orderId, revenue }).where(eq(emailSends.id, send.id));
  const { id } = await shopProfile(db, shop);
  if (id) await queueAppEvents(env, [{ shopId: id, handle: "marketing.conversion_attributed", timestamp: placedAt.toISOString(), key: `order:${orderId}`, attributes: { order_id: orderId, attribution_model: "last_click" } }]);
}

// ---------- queue consumer ----------

export async function handleEmailJob(env: QueueEnv, job: EmailJob) {
  const db = getDb(env);
  switch (job.type) {
    case "sync": return syncPage(env, db, job.shop, job.cursor);
    case "provision": return provisionSending(env, db, job.shop);
    case "campaign": return sendCampaignBatch(env, db, job.campaignId);
    case "consent": return pushConsent(env, job.shop, job.customerId, job.state);
    case "import": return importRows(env, db, job.shop, job.rows);
    case "appEvents": {
      const results = await Promise.all(job.events.map(e => sendAppEvent(env, e).catch(() => false)));
      // Idempotency keys make resending the already-accepted events harmless.
      if (results.includes(false)) throw new Error("App Events asked to retry");
      return;
    }
  }
}

/** After the queue gives up on a job, record the failure so merchants don't see "Sending" or "Setting up" forever. */
export async function jobExhausted(env: Env, job: EmailJob, error: unknown) {
  const message = error instanceof PostShibaError ? error.message : null;
  if (job.type === "campaign") {
    await getDb(env).update(emailCampaigns).set({ status: "failed", error: message ?? "Sending stopped because of an error. Contact support.", updatedAt: new Date() })
      .where(and(eq(emailCampaigns.id, job.campaignId), eq(emailCampaigns.status, "sending")));
  }
  if (job.type === "provision") {
    await saveEmailSettings(getDb(env), job.shop, { domainStatus: "failed", domainError: message ?? "We couldn't set up your sending domain. Retry, or contact support." });
  }
}

// ---------- privacy ----------

/** customers/redact removes one customer's email data; shop/redact removes the shop's. */
export async function redactEmailData(db: AppDb, shop: string, customer?: { id?: number; email?: string }) {
  if (!customer) {
    await db.delete(emailCampaigns).where(eq(emailCampaigns.shop, shop)); // sends cascade
    await db.delete(emailSubscribers).where(eq(emailSubscribers.shop, shop));
    await db.delete(emailSettings).where(eq(emailSettings.shop, shop));
    await db.delete(emailTemplates).where(eq(emailTemplates.shop, shop));
    return;
  }
  const email = customer.email?.toLowerCase();
  const id = Number.isSafeInteger(customer.id) ? customer.id : undefined;
  const match = (cols: typeof emailSends | typeof emailSubscribers) =>
    or(id !== undefined ? eq(cols.customerId, id) : undefined, email ? eq(cols.email, email) : undefined);
  if (id === undefined && !email) return;
  await db.delete(emailSends).where(and(eq(emailSends.shop, shop), match(emailSends)));
  await db.delete(emailSubscribers).where(and(eq(emailSubscribers.shop, shop), match(emailSubscribers)));
}

// ---------- drafts ----------

type Content = { name: string; subject: string; previewText: string; blocks: unknown };

/** Starting content from a starter key, a saved template id, or blank. Never trusts the id across shops. */
export async function contentFrom(db: AppDb, shop: string, source: string | null): Promise<Content> {
  const starter = STARTERS.find(s => s.key === source);
  if (starter) return { name: starter.name, subject: starter.subject, previewText: starter.previewText, blocks: starter.blocks };
  if (source && UUID.test(source)) {
    const t = await db.query.emailTemplates.findFirst({ where: and(eq(emailTemplates.id, source), eq(emailTemplates.shop, shop)) });
    if (t) return { name: t.name, subject: t.subject, previewText: t.previewText, blocks: t.blocks };
  }
  return { name: "Untitled email", subject: "", previewText: "", blocks: [{ id: "logo", type: "logo" }] };
}

export function parseContentForm(form: FormData) {
  let blocks: unknown = [];
  try { blocks = JSON.parse(String(form.get("blocks") ?? "[]")); } catch { /* invalid JSON saves as empty */ }
  return {
    name: String(form.get("name") ?? "").trim().slice(0, 120) || "Untitled email",
    subject: String(form.get("subject") ?? "").trim().slice(0, 200),
    previewText: String(form.get("previewText") ?? "").trim().slice(0, 200),
    blocks: parseBlocks(blocks),
  };
}
