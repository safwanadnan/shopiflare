import type { ShopInbox } from "../../workers/shop-inbox";
import type { ChatMessageRecord } from "../db/schema";
import { isConversationId } from "./chat.server";

const WIDGET_TOKEN_MS = 60 * 60 * 1000;

function inbox(env: Env, shop: string) {
  // wrangler types leaves the binding untyped, so name the class for RPC.
  const namespace = env.SHOP_INBOX as unknown as DurableObjectNamespace<ShopInbox>;
  return namespace.get(namespace.idFromName(shop));
}

// Pushes a stored message to the shop's open inbox and widget sockets. Best effort: clients refetch on reconnect.
export function publishMessage(env: Env, shop: string, message: ChatMessageRecord) {
  return inbox(env, shop).publish(message).catch(() => undefined);
}

// Hands an already-authenticated WebSocket upgrade to the shop's hub.
export function connectSocket(env: Env, shop: string, request: Request, tag: string) {
  const headers = new Headers(request.headers);
  headers.set("X-ChatFlow-Socket", tag);
  return inbox(env, shop).fetch(new Request(request.url, { headers }));
}

// Widget socket passes. App proxies can't carry WebSockets, so the proxied GET (signed by Shopify)
// issues a short-lived HMAC pass that the widget presents when it connects to us directly.
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (value: string) =>
  Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));

function hmacKey(secret: string) {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(`chatflow-widget-socket:${secret}`),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signWidgetToken(secret: string, shop: string, conversation: string, now = Date.now()) {
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ s: shop, c: conversation, e: now + WIDGET_TOKEN_MS })));
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(payload));
  return `${payload}.${b64url(new Uint8Array(signature))}`;
}

export async function verifyWidgetToken(secret: string, token: string, now = Date.now()) {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  try {
    const valid = await crypto.subtle.verify("HMAC", await hmacKey(secret), fromB64url(signature), new TextEncoder().encode(payload));
    if (!valid) return null;
    const { s, c, e } = JSON.parse(new TextDecoder().decode(fromB64url(payload)));
    if (typeof s !== "string" || !isConversationId(c) || typeof e !== "number" || e <= now) return null;
    return { shop: s, conversation: c as string };
  } catch {
    return null;
  }
}
