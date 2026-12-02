import { and, desc, eq, gt, inArray, max } from "drizzle-orm";
import type { AppDb } from "../db.server";
import { chatContacts, chatMessages, type ChatMessageRecord } from "../db/schema";

export const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MAX_BODY = 2000;

export type ChatSender = ChatMessageRecord["sender"];

export function isConversationId(value: unknown): value is string {
  return typeof value === "string" && CONVERSATION_ID.test(value);
}

// Returns a trimmed body, or null when empty or too long.
export function parseBody(value: unknown) {
  if (typeof value !== "string") return null;
  const body = value.trim();
  return body && body.length <= MAX_BODY ? body : null;
}

export async function sendMessage(db: AppDb, shop: string, conversation: string, sender: ChatSender, body: string) {
  const [message] = await db
    .insert(chatMessages)
    .values({ shop, conversation, sender, body, createdAt: Date.now() })
    .returning();
  return message!;
}

// Messages after `after`, oldest first. With no cursor, the newest 200 (not the oldest), so long chats open at the end.
export async function listMessages(db: AppDb, shop: string, conversation: string, after = 0) {
  const where = and(eq(chatMessages.shop, shop), eq(chatMessages.conversation, conversation), gt(chatMessages.id, after));
  if (after) return db.select().from(chatMessages).where(where).orderBy(chatMessages.id).limit(200);
  return (await db.select().from(chatMessages).where(where).orderBy(desc(chatMessages.id)).limit(200)).reverse();
}

// Latest message of each conversation, newest first.
export function listConversations(db: AppDb, shop: string) {
  const latest = db
    .select({ id: max(chatMessages.id) })
    .from(chatMessages)
    .where(eq(chatMessages.shop, shop))
    .groupBy(chatMessages.conversation);
  return db
    .select()
    .from(chatMessages)
    .where(inArray(chatMessages.id, latest))
    .orderBy(desc(chatMessages.id))
    .limit(50);
}

export function deleteShopMessages(db: AppDb, shop: string) {
  return db.delete(chatMessages).where(eq(chatMessages.shop, shop));
}

// Web chats have no contact row. The storefront API only serves web chats, so a WhatsApp conversation ID
// can never be read or written through the widget.
export async function isWebConversation(db: AppDb, shop: string, conversation: string) {
  const contact = await db.query.chatContacts.findFirst({
    where: and(eq(chatContacts.shop, shop), eq(chatContacts.conversation, conversation)),
    columns: { channel: true },
  });
  return !contact;
}

export function listContacts(db: AppDb, shop: string, conversations: string[]) {
  if (!conversations.length) return Promise.resolve([]);
  return db.select().from(chatContacts)
    .where(and(eq(chatContacts.shop, shop), inArray(chatContacts.conversation, conversations)));
}
