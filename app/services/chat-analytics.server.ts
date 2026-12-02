import { and, asc, count, eq, lt } from "drizzle-orm";
import type { AppDb } from "../db.server";
import { chatMessages, shops, type ChatMessageRecord } from "../db/schema";
import { queueAppEvents, type AppEvent } from "./email/app-events.server";
import { logger } from "./logger.server";

// Live chat and WhatsApp activity as standard App Events, so their analytics live in Shopify (FROM app_events).
// A conversation is a support "ticket" whose ID is its first message's ID.

const bucket = (ms: number) =>
  ms < 60_000 ? "under_1m" : ms < 5 * 60_000 ? "1_5m" : ms < 30 * 60_000 ? "5_30m" : ms < 2 * 3600_000 ? "30m_2h" : ms < 24 * 3600_000 ? "2_24h" : "over_24h";

const WHATSAPP_STATUS: Record<string, AppEvent["handle"]> = {
  delivered: "marketing.whatsapp_delivered",
  read: "marketing.whatsapp_read",
  failed: "marketing.whatsapp_failed",
};

/** Called for every new message and WhatsApp status change, next to publishMessage. Never throws. */
export async function messageActivity(env: Env, db: AppDb, shop: string, message: ChatMessageRecord) {
  try {
    const shopRow = await db.query.shops.findFirst({ where: eq(shops.shopifyDomain, shop), columns: { id: true } });
    if (!shopRow) return;
    const channel = message.externalId ? "whatsapp" : "live_chat";
    const [first] = await db.select({ id: chatMessages.id, createdAt: chatMessages.createdAt }).from(chatMessages)
      .where(and(eq(chatMessages.shop, shop), eq(chatMessages.conversation, message.conversation))).orderBy(asc(chatMessages.id)).limit(1);
    if (!first) return;
    const at = new Date(message.createdAt).toISOString();
    const event = (handle: AppEvent["handle"], key: string, attributes: AppEvent["attributes"]): AppEvent =>
      ({ shopId: shopRow.id, handle, timestamp: at, key, attributes });
    const events: AppEvent[] = [];

    const statusEvent = message.sender === "agent" && message.status ? WHATSAPP_STATUS[message.status] : undefined;
    if (statusEvent) {
      // A status update for an earlier reply, not a new message.
      events.push(event(statusEvent, `wa_${message.status}:${message.id}`, {
        channel, message_type: "reply", ...(message.status === "failed" ? { failure_reason: (message.error ?? "unknown").slice(0, 128) } : {}),
      }));
    } else if (message.sender === "visitor" && message.id === first.id) {
      events.push(event("support.ticket_created", `ticket:${first.id}`, { ticket_id: first.id, channel }));
    } else if (message.sender === "agent") {
      if (channel === "whatsapp") events.push(event("marketing.whatsapp_sent", `wa_sent:${message.id}`, { channel, message_type: "reply" }));
      const [earlier] = await db.select({ n: count() }).from(chatMessages).where(and(
        eq(chatMessages.shop, shop), eq(chatMessages.conversation, message.conversation), eq(chatMessages.sender, "agent"), lt(chatMessages.id, message.id),
      ));
      if (earlier.n === 0) {
        events.push(event("support.first_response_sent", `first_response:${first.id}`, {
          ticket_id: first.id, channel, response_time_bucket: bucket(message.createdAt - first.createdAt),
        }));
      }
    }
    if (events.length) await queueAppEvents(env, events);
  } catch (error) {
    logger.error("chat.app_events_failed", { shopDomain: shop, error });
  }
}
