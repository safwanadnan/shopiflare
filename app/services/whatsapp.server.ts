import { and, eq } from "drizzle-orm";
import type { AppDb } from "../db.server";
import { chatContacts, chatMessages, whatsappAccounts, type ChatMessageRecord } from "../db/schema";
import { MAX_BODY } from "./chat.server";

// WhatsApp Business through Meta's Cloud API. One Meta app (ChatFlow) serves every store; each store connects
// one or more of its own WhatsApp Business numbers, each with its access token stored encrypted.

// shortcut: pinned Graph API version; bump it before Meta retires it (about two years after release).
export const GRAPH_VERSION = "v23.0";
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
// WhatsApp allows free-form replies only within 24 hours of the customer's last message.
export const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_NUMBERS_PER_SHOP = 20;

export type WhatsAppEnv = Env & {
  META_APP_SECRET?: string; // signs webhooks; exchanges Embedded Signup codes
  WHATSAPP_VERIFY_TOKEN?: string; // echoed back when Meta verifies the webhook URL
  WHATSAPP_TOKEN_KEY?: string; // encrypts stored access tokens
};

export const isConfigured = (env: WhatsAppEnv) => Boolean(env.META_APP_SECRET && env.WHATSAPP_VERIFY_TOKEN && env.WHATSAPP_TOKEN_KEY);
export const canEmbeddedSignup = (env: WhatsAppEnv) => isConfigured(env) && Boolean(env.META_APP_ID && env.META_CONFIG_ID);

// Messages shown to merchants. Anything else is logged, not shown.
export class WhatsAppError extends Error {}

// ---------- crypto ----------

const enc = new TextEncoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

async function aesKey(secret: string) {
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(`chatflow-whatsapp-token:${secret}`));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptToken(secret: string, token: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret), enc.encode(token));
  return `${b64(iv)}.${b64(new Uint8Array(data))}`;
}

export async function decryptToken(secret: string, value: string) {
  const [iv, data] = value.split(".");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv!) }, await aesKey(secret), unb64(data!));
  return new TextDecoder().decode(plain);
}

// Meta signs each webhook body with the app secret: X-Hub-Signature-256: sha256=<hex>.
export async function verifySignature(appSecret: string, body: ArrayBuffer, header: string | null) {
  const hex = header?.match(/^sha256=([0-9a-f]{64})$/)?.[1];
  if (!hex) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signature = Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16));
  return crypto.subtle.verify("HMAC", key, signature, body); // constant-time
}

// ---------- Graph API ----------

type GraphResult = Record<string, unknown> & { error?: { message?: string; code?: number } };

async function graph(path: string, token: string, init: { method?: string; body?: unknown } = {}): Promise<GraphResult> {
  const response = await fetch(`${GRAPH}/${path}`, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await response.json().catch(() => ({}))) as GraphResult;
  if (!response.ok || json.error) {
    const error = new Error(`Graph ${init.method ?? "GET"} ${path.split("?")[0]} failed: ${json.error?.message ?? response.status}`);
    (error as Error & { code?: number }).code = json.error?.code;
    throw error;
  }
  return json;
}

// ---------- connecting a number ----------

const ID = /^\d{5,25}$/;

export type Connection = { wabaId: string; phoneNumberId: string; token: string };

// Checks the token can see the number inside that WhatsApp Business account, subscribes ChatFlow's app to the
// account's webhooks, and stores the encrypted token. Used by both Embedded Signup and manual connect.
export async function connectAccount(env: WhatsAppEnv, db: AppDb, shop: string, { wabaId, phoneNumberId, token }: Connection) {
  if (!isConfigured(env)) throw new WhatsAppError("WhatsApp isn't available yet.");
  if (!ID.test(wabaId) || !ID.test(phoneNumberId)) throw new WhatsAppError("Enter the numeric IDs from WhatsApp Manager.");
  if (!/^\S{20,2048}$/.test(token)) throw new WhatsAppError("Enter a valid access token.");

  let numbers: { id: string; display_phone_number?: string; verified_name?: string }[];
  try {
    const result = await graph(`${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name`, token);
    numbers = (result.data as typeof numbers) ?? [];
  } catch (error) {
    console.warn({ message: "whatsapp.connect_lookup_failed", error: String(error) });
    throw new WhatsAppError("Meta rejected these details. Check the account ID and that the token can manage this account.");
  }
  const number = numbers.find((n) => n.id === phoneNumberId);
  if (!number) throw new WhatsAppError("That phone number isn't in this WhatsApp Business account.");

  const owner = await db.query.whatsappAccounts.findFirst({ where: eq(whatsappAccounts.phoneNumberId, phoneNumberId), columns: { shop: true } });
  if (owner && owner.shop !== shop) throw new WhatsAppError("This number is already connected to another store.");
  if (!owner && (await listAccounts(db, shop)).length >= MAX_NUMBERS_PER_SHOP) {
    throw new WhatsAppError(`You can connect up to ${MAX_NUMBERS_PER_SHOP} WhatsApp numbers.`);
  }

  try {
    await graph(`${wabaId}/subscribed_apps`, token, { method: "POST" });
  } catch (error) {
    console.warn({ message: "whatsapp.subscribe_failed", error: String(error) });
    throw new WhatsAppError("Couldn't subscribe ChatFlow to this account's messages. Check the token's permissions.");
  }

  const values = {
    shop,
    wabaId,
    phoneNumberId,
    displayPhoneNumber: number.display_phone_number ?? null,
    verifiedName: number.verified_name ?? null,
    tokenCiphertext: await encryptToken(env.WHATSAPP_TOKEN_KEY!, token),
    connectedAt: Date.now(),
  };
  // Reconnecting a number refreshes its token; the shop never changes (checked above).
  await db.insert(whatsappAccounts).values(values).onConflictDoUpdate({ target: whatsappAccounts.phoneNumberId, set: values });
  return { displayPhoneNumber: values.displayPhoneNumber, verifiedName: values.verifiedName };
}

// Embedded Signup returns a short-lived code; exchange it server-side for the business's access token.
export async function exchangeSignupCode(env: WhatsAppEnv, code: string) {
  if (!canEmbeddedSignup(env)) throw new WhatsAppError("WhatsApp signup isn't available yet.");
  if (!/^[A-Za-z0-9_-]{10,1024}$/.test(code)) throw new WhatsAppError("Signup didn't finish. Try again.");
  const params = new URLSearchParams({ client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET!, code });
  const response = await fetch(`${GRAPH}/oauth/access_token?${params}`, { redirect: "manual", signal: AbortSignal.timeout(15_000) });
  const json = (await response.json().catch(() => ({}))) as { access_token?: string; error?: { message?: string } };
  if (!response.ok || !json.access_token) {
    console.warn({ message: "whatsapp.code_exchange_failed", error: json.error?.message ?? response.status });
    throw new WhatsAppError("Signup didn't finish. Try again.");
  }
  return json.access_token;
}

// New numbers from Embedded Signup must be registered for the Cloud API before they can send.
export async function registerNumber(phoneNumberId: string, token: string) {
  const pin = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, "0");
  try {
    await graph(`${phoneNumberId}/register`, token, { method: "POST", body: { messaging_product: "whatsapp", pin } });
  } catch (error) {
    // Already-registered numbers reject this; that's fine. Other errors surface on first send.
    console.warn({ message: "whatsapp.register_skipped", error: String(error) });
  }
}

export function listAccounts(db: AppDb, shop: string) {
  return db.query.whatsappAccounts.findMany({
    where: eq(whatsappAccounts.shop, shop),
    columns: { phoneNumberId: true, wabaId: true, displayPhoneNumber: true, verifiedName: true, connectedAt: true },
    orderBy: (a, { asc }) => [asc(a.connectedAt)],
  });
}

// Disconnects one number. The webhook subscription is per WhatsApp Business account, so it's only removed
// when no other connected number still uses that account.
export async function disconnectAccount(env: WhatsAppEnv, db: AppDb, shop: string, phoneNumberId: string) {
  const account = await db.query.whatsappAccounts.findFirst({
    where: and(eq(whatsappAccounts.shop, shop), eq(whatsappAccounts.phoneNumberId, phoneNumberId)),
  });
  if (!account) return;
  const siblings = await db.query.whatsappAccounts.findMany({ where: eq(whatsappAccounts.wabaId, account.wabaId), columns: { phoneNumberId: true } });
  if (env.WHATSAPP_TOKEN_KEY && siblings.length === 1) {
    try {
      const token = await decryptToken(env.WHATSAPP_TOKEN_KEY, account.tokenCiphertext);
      await graph(`${account.wabaId}/subscribed_apps`, token, { method: "DELETE" });
    } catch (error) {
      console.warn({ message: "whatsapp.unsubscribe_failed", error: String(error) }); // still forget the token
    }
  }
  await db.delete(whatsappAccounts).where(eq(whatsappAccounts.phoneNumberId, account.phoneNumberId));
}

// ---------- receiving ----------

type WaMessage = {
  id?: string; from?: string; timestamp?: string; type?: string;
  text?: { body?: string };
  button?: { text?: string };
  interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
  image?: { caption?: string }; video?: { caption?: string }; document?: { caption?: string; filename?: string };
  location?: { name?: string; address?: string };
};
type WaStatus = { id?: string; status?: string; errors?: { title?: string; message?: string }[] };

export type Inbound = { phoneNumberId: string; from: string; name: string | null; id: string; at: number; body: string };
export type StatusUpdate = { phoneNumberId: string; id: string; status: "sent" | "delivered" | "read" | "failed"; error: string | null };

const LABELS: Record<string, string> = {
  image: "Photo", video: "Video", audio: "Voice message", document: "Document", sticker: "Sticker",
  location: "Location", contacts: "Contact card",
};

// What the inbox shows for a WhatsApp message. Reactions return null (not shown); media becomes a label for now.
export function messageText(m: WaMessage): string | null {
  const caption = m.image?.caption ?? m.video?.caption ?? m.document?.caption;
  let body: string | undefined;
  if (m.type === "text") body = m.text?.body;
  else if (m.type === "button") body = m.button?.text;
  else if (m.type === "interactive") body = m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title;
  else if (m.type === "reaction") return null;
  else if (m.type === "location") body = `[Location] ${[m.location?.name, m.location?.address].filter(Boolean).join(", ")}`.trim();
  else if (m.type && LABELS[m.type]) body = `[${LABELS[m.type]}]${caption ? ` ${caption}` : m.document?.filename ? ` ${m.document.filename}` : ""}`;
  else body = "[Message type not supported yet. Open WhatsApp to see it.]";
  const trimmed = body?.trim();
  return trimmed ? trimmed.slice(0, MAX_BODY) : null;
}

// Flattens Meta's webhook payload. Anything malformed is skipped rather than trusted.
export function parseWebhook(payload: unknown): { messages: Inbound[]; statuses: StatusUpdate[] } {
  const out = { messages: [] as Inbound[], statuses: [] as StatusUpdate[] };
  const p = payload as { object?: string; entry?: { changes?: { field?: string; value?: Record<string, unknown> }[] }[] };
  if (p?.object !== "whatsapp_business_account" || !Array.isArray(p.entry)) return out;
  for (const entry of p.entry) {
    for (const change of entry?.changes ?? []) {
      if (change?.field !== "messages" || !change.value) continue;
      const value = change.value as { metadata?: { phone_number_id?: string }; contacts?: { wa_id?: string; profile?: { name?: string } }[]; messages?: WaMessage[]; statuses?: WaStatus[] };
      const phoneNumberId = value.metadata?.phone_number_id;
      if (!phoneNumberId || !ID.test(phoneNumberId)) continue;
      const names = new Map((value.contacts ?? []).map((c) => [c.wa_id, c.profile?.name?.slice(0, 100) ?? null]));
      for (const m of value.messages ?? []) {
        const body = messageText(m);
        const at = Number(m.timestamp) * 1000;
        if (!body || !m.id || !m.from || !/^\d{6,20}$/.test(m.from) || !Number.isFinite(at)) continue;
        out.messages.push({ phoneNumberId, from: m.from, name: names.get(m.from) ?? null, id: m.id.slice(0, 200), at, body });
      }
      for (const s of value.statuses ?? []) {
        if (!s.id || !["sent", "delivered", "read", "failed"].includes(s.status ?? "")) continue;
        const error = s.status === "failed" ? (s.errors?.[0]?.message ?? s.errors?.[0]?.title ?? "Not delivered").slice(0, 300) : null;
        out.statuses.push({ phoneNumberId, id: s.id.slice(0, 200), status: s.status as StatusUpdate["status"], error });
      }
    }
  }
  return out;
}

const RANK = { sent: 1, delivered: 2, read: 3, failed: 4 } as const;

// Stores inbound messages (idempotent on the WhatsApp message ID) and delivery updates. Returns rows to publish.
export async function handleWebhook(db: AppDb, payload: unknown, now = Date.now()) {
  const { messages, statuses } = parseWebhook(payload);
  const changed: { shop: string; message: ChatMessageRecord }[] = [];
  const shops = new Map<string, string | null>();
  const shopFor = async (phoneNumberId: string) => {
    if (!shops.has(phoneNumberId)) {
      const account = await db.query.whatsappAccounts.findFirst({ where: eq(whatsappAccounts.phoneNumberId, phoneNumberId), columns: { shop: true } });
      shops.set(phoneNumberId, account?.shop ?? null);
    }
    return shops.get(phoneNumberId)!;
  };

  for (const m of messages) {
    const shop = await shopFor(m.phoneNumberId);
    if (!shop) continue; // number disconnected; Meta stops sending once unsubscribed
    const at = Math.min(m.at, now);
    // One conversation per customer per store number.
    await db.insert(chatContacts)
      .values({ shop, conversation: crypto.randomUUID(), channel: "whatsapp", accountId: m.phoneNumberId, externalId: m.from, name: m.name, lastInboundAt: at })
      .onConflictDoNothing();
    const contact = (await db.query.chatContacts.findFirst({
      where: and(eq(chatContacts.shop, shop), eq(chatContacts.channel, "whatsapp"), eq(chatContacts.accountId, m.phoneNumberId), eq(chatContacts.externalId, m.from)),
    }))!;
    await db.update(chatContacts)
      .set({ name: m.name ?? contact.name, lastInboundAt: Math.max(contact.lastInboundAt ?? 0, at) })
      .where(and(eq(chatContacts.shop, shop), eq(chatContacts.conversation, contact.conversation)));
    const [row] = await db.insert(chatMessages)
      .values({ shop, conversation: contact.conversation, sender: "visitor", body: m.body, createdAt: at, externalId: m.id })
      .onConflictDoNothing()
      .returning();
    if (row) changed.push({ shop, message: row });
  }

  for (const s of statuses) {
    const shop = await shopFor(s.phoneNumberId);
    if (!shop) continue;
    const current = await db.query.chatMessages.findFirst({ where: and(eq(chatMessages.shop, shop), eq(chatMessages.externalId, s.id)) });
    // Webhooks can arrive out of order: only move forward (sent → delivered → read), and failed always wins.
    if (!current || (current.status && RANK[current.status as keyof typeof RANK] >= RANK[s.status] && s.status !== "failed")) continue;
    const [row] = await db.update(chatMessages).set({ status: s.status, error: s.error })
      .where(eq(chatMessages.id, current.id)).returning();
    if (row) changed.push({ shop, message: row });
  }
  return changed;
}

// ---------- sending ----------

export async function getContact(db: AppDb, shop: string, conversation: string) {
  return db.query.chatContacts.findFirst({ where: and(eq(chatContacts.shop, shop), eq(chatContacts.conversation, conversation)) });
}

export const replyWindowOpen = (lastInboundAt: number | null | undefined, now = Date.now()) =>
  Boolean(lastInboundAt && now - lastInboundAt < REPLY_WINDOW_MS);

// Sends an agent reply to a WhatsApp conversation and stores it with its WhatsApp message ID.
export async function sendWhatsAppText(env: WhatsAppEnv, db: AppDb, shop: string, conversation: string, body: string, now = Date.now()) {
  const contact = await getContact(db, shop, conversation);
  if (!contact || contact.channel !== "whatsapp") throw new WhatsAppError("This isn't a WhatsApp conversation.");
  if (!replyWindowOpen(contact.lastInboundAt, now)) {
    throw new WhatsAppError("WhatsApp only allows replies within 24 hours of the customer's last message.");
  }
  // Reply from the number the customer wrote to.
  const account = await db.query.whatsappAccounts.findFirst({
    where: and(eq(whatsappAccounts.shop, shop), eq(whatsappAccounts.phoneNumberId, contact.accountId)),
  });
  if (!account || !env.WHATSAPP_TOKEN_KEY) throw new WhatsAppError("This WhatsApp number is disconnected. Connect it again in Channels to reply.");

  let wamid: string | undefined;
  try {
    const token = await decryptToken(env.WHATSAPP_TOKEN_KEY, account.tokenCiphertext);
    const result = await graph(`${account.phoneNumberId}/messages`, token, {
      method: "POST",
      body: { messaging_product: "whatsapp", recipient_type: "individual", to: contact.externalId, type: "text", text: { body, preview_url: false } },
    });
    wamid = (result.messages as { id?: string }[] | undefined)?.[0]?.id;
  } catch (error) {
    console.warn({ message: "whatsapp.send_failed", error: String(error) });
    throw new WhatsAppError("WhatsApp didn't accept this message. Try again, or check the number's status in WhatsApp Manager.");
  }
  const [row] = await db.insert(chatMessages)
    .values({ shop, conversation, sender: "agent", body, createdAt: now, externalId: wamid ?? null, status: "sent" })
    .returning();
  return row!;
}

// Uninstall forgets the shop's WhatsApp tokens; shop/redact also removes its WhatsApp contacts.
export async function deleteShopWhatsApp(db: AppDb, shop: string, { contacts = false } = {}) {
  await db.delete(whatsappAccounts).where(eq(whatsappAccounts.shop, shop));
  if (contacts) await db.delete(chatContacts).where(eq(chatContacts.shop, shop));
}
