import { and, eq, gt, isNull } from "drizzle-orm";
import type { AppDb } from "../db.server";
import { inboxAuthTokens, inboxSessions, shopifyAuthStates } from "../db/schema";

// Sign-in for the standalone inbox. A staff member opens it from ChatFlow in Shopify Admin, which mints a
// single-use handoff token; redeeming it sets a host-only session cookie on the inbox host.

const HANDOFF_MS = 60_000;
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE = "__Host-cf_inbox";

export type InboxIdentity = { shop: string; userId: string | null };

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}

export async function createHandoff(db: AppDb, shop: string, userId: string | null, now = Date.now()) {
  const token = randomToken();
  await db.insert(inboxAuthTokens).values({ tokenHash: await sha256(token), shop, userId, expiresAt: now + HANDOFF_MS });
  return token;
}

// Marks the token used in the same statement that checks it, so it can be redeemed once.
export async function redeemHandoff(db: AppDb, token: string, now = Date.now()): Promise<InboxIdentity | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [row] = await db
    .update(inboxAuthTokens)
    .set({ usedAt: now })
    .where(and(eq(inboxAuthTokens.tokenHash, await sha256(token)), isNull(inboxAuthTokens.usedAt), gt(inboxAuthTokens.expiresAt, now)))
    .returning({ shop: inboxAuthTokens.shop, userId: inboxAuthTokens.userId });
  return row ?? null;
}

export async function createSession(db: AppDb, identity: InboxIdentity, now = Date.now()) {
  const id = randomToken();
  await db.insert(inboxSessions).values({ idHash: await sha256(id), ...identity, createdAt: now, expiresAt: now + SESSION_MS });
  return `${SESSION_COOKIE}=${id}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_MS / 1000}`;
}

function sessionId(request: Request) {
  const match = request.headers.get("Cookie")?.match(/(?:^|;\s*)__Host-cf_inbox=([A-Za-z0-9_-]{43})(?:;|$)/);
  return match?.[1] ?? null;
}

// Returns the signed-in shop, or null when there is no live session or the shop has uninstalled ChatFlow.
export async function getInboxIdentity(db: AppDb, request: Request, now = Date.now()): Promise<InboxIdentity | null> {
  const id = sessionId(request);
  if (!id) return null;
  const [row] = await db
    .select({ shop: inboxSessions.shop, userId: inboxSessions.userId })
    .from(inboxSessions)
    .innerJoin(shopifyAuthStates, eq(shopifyAuthStates.shop, inboxSessions.shop))
    .where(and(eq(inboxSessions.idHash, await sha256(id)), gt(inboxSessions.expiresAt, now), isNull(shopifyAuthStates.uninstalledAt)))
    .limit(1);
  return row ?? null;
}

export async function destroySession(db: AppDb, request: Request) {
  const id = sessionId(request);
  if (id) await db.delete(inboxSessions).where(eq(inboxSessions.idHash, await sha256(id)));
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export async function deleteShopInboxAccess(db: AppDb, shop: string) {
  await db.delete(inboxSessions).where(eq(inboxSessions.shop, shop));
  await db.delete(inboxAuthTokens).where(eq(inboxAuthTokens.shop, shop));
}

// Cookie-authenticated writes and WebSocket upgrades must come from the inbox page itself.
export function isSameOrigin(request: Request, inboxUrl: string) {
  return request.headers.get("Origin") === new URL(inboxUrl).origin;
}
