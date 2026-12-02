// Mirrors email activity into Shopify Analytics (FROM app_events) via the App Events API.
// Declared in extensions/app-events/shopify.extension.toml. No personal data may be sent.

export type AppEvent = {
  shopId: string; // numeric Shopify shop ID
  /** Standard registry handle without the "shopify." prefix, e.g. "marketing.email_sent". */
  handle:
    | `marketing.${"email_sent" | "email_delivered" | "email_opened" | "email_clicked" | "email_bounced" | "email_unsubscribed" | "email_marked_spam" | "conversion_attributed"}`
    | `marketing.${"whatsapp_sent" | "whatsapp_delivered" | "whatsapp_read" | "whatsapp_failed"}`
    | `support.${"ticket_created" | "first_response_sent"}`;
  timestamp: string;
  key: string; // idempotency key, at most 64 chars
  attributes?: Record<string, string | number | boolean>;
};

const API_VERSION = "2026-10";
const USER_AGENT = "ChatFlow/1.0";
// Plain strings, safe to reuse across requests in an isolate. Tokens last 60 minutes.
let cached: { token: string; expiresAt: number; clientId: string } | null = null;

async function token(env: Env) {
  if (cached && cached.clientId === env.SHOPIFY_API_KEY && cached.expiresAt > Date.now()) return cached.token;
  const response = await fetch("https://api.shopify.com/auth/access_token", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
    body: JSON.stringify({ client_id: env.SHOPIFY_API_KEY, client_secret: env.SHOPIFY_API_SECRET, grant_type: "client_credentials" }),
  });
  if (!response.ok) throw new Error(`App Events token request failed: ${response.status}`);
  const { access_token } = (await response.json()) as { access_token: string };
  cached = { token: access_token, expiresAt: Date.now() + 50 * 60_000, clientId: env.SHOPIFY_API_KEY };
  return access_token;
}

/** Returns false when Shopify asked us to retry later (429 or 5xx). Other failures are dropped: analytics is best-effort. */
export async function sendAppEvent(env: Env, event: AppEvent): Promise<boolean> {
  const response = await fetch(`https://api.shopify.com/app/${API_VERSION}/events`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT, Authorization: `Bearer ${await token(env)}` },
    body: JSON.stringify({
      shop_id: event.shopId,
      event_handle: `shopify.${event.handle}`,
      timestamp: event.timestamp,
      idempotency_key: event.key.slice(0, 64),
      attributes: { ...(/^marketing\.(email_|conversion_)/.test(event.handle) ? { channel: "email" } : {}), ...event.attributes },
    }),
  });
  if (response.status === 401) cached = null;
  return !(response.status === 429 || response.status === 401 || response.status >= 500);
}

/** Sent in batches through the queue, which retries on 429s. */
export async function queueAppEvents(env: { EMAIL_QUEUE: Queue<{ type: "appEvents"; events: AppEvent[] }> }, events: AppEvent[]) {
  const messages = [];
  for (let i = 0; i < events.length; i += 50) messages.push({ body: { type: "appEvents" as const, events: events.slice(i, i + 50) } });
  for (let i = 0; i < messages.length; i += 100) await env.EMAIL_QUEUE.sendBatch(messages.slice(i, i + 100));
}
