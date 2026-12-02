// PostShiba REST client (https://www.postshiba.com/docs/api-reference/sending) and delivery webhook verification.

export type EmailEnv = Env & {
  POSTSHIBA_API_KEY?: string; // Full or Send-only key
  POSTSHIBA_WEBHOOK_SECRET?: string; // delivery webhook endpoint's signing secret
  POSTSHIBA_CLUSTER_ID?: string; // Marketing (bulk) cluster; PostShiba picks one if empty
  POSTSHIBA_TEAM_ID?: string; // for tenant and domain provisioning
  POSTSHIBA_SENDING_ZONE?: string; // each store sends from <store>.<zone>, e.g. scrptble-test.chatflow.tech
  CLOUDFLARE_DNS_TOKEN?: string; // DNS edit on the sending zone, to publish each store's records
};

const BASE = "https://app.postshiba.com/api/v1";

export const emailConfigured = (env: EmailEnv) => Boolean(env.POSTSHIBA_API_KEY && env.POSTSHIBA_TEAM_ID && env.POSTSHIBA_CLUSTER_ID && env.POSTSHIBA_SENDING_ZONE && env.CLOUDFLARE_DNS_TOKEN);

export class PostShibaError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
  get retryable() {
    return this.status === 429 || this.status >= 500;
  }
}

async function call<T>(env: EmailEnv, method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
  path = path.replace(":team", env.POSTSHIBA_TEAM_ID ?? "");
  if (!emailConfigured(env)) throw new PostShibaError(0, "not_configured", "Email sending isn't set up yet.");
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.POSTSHIBA_API_KEY}`,
      "Content-Type": "application/json",
      ...(env.POSTSHIBA_CLUSTER_ID ? { "X-Capsule-Cluster-Id": env.POSTSHIBA_CLUSTER_ID } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new PostShibaError(response.status, String(data.error ?? "http_error"), String(data.message ?? data.error ?? `PostShiba returned ${response.status}`));
  }
  return data as T;
}

export type BulkMessage = { to: string; variables: Record<string, string>; unique_args?: Record<string, string | number> };
export type BulkRequest = {
  from: string;
  tenant: string;
  subject: string;
  html: string;
  text: string;
  reply_to?: string;
  headers?: Record<string, string>;
  unique_args?: Record<string, string | number>;
  reference: string;
  messages: BulkMessage[];
};
export type BulkResponse = { id: string; status: string; messages: { to: string; message_id: string }[] };

export const sendBulk = (env: EmailEnv, request: BulkRequest) => call<BulkResponse>(env, "POST", "/emails/bulk", request);

/** Bulk sends have no idempotency key; look up the reference before retrying one that may have been accepted. */
export async function findBulk(env: EmailEnv, reference: string) {
  const data = await call<{ data?: BulkResponse[] } | BulkResponse[]>(env, "GET", `/emails/bulk?reference=${encodeURIComponent(reference)}`);
  const list = Array.isArray(data) ? data : data.data ?? [];
  return list.find(bulk => (bulk as { reference?: string }).reference === reference) ?? null;
}

export const sendOne = (env: EmailEnv, message: { from: string; tenant: string; to: string[]; subject: string; html: string; text: string; reply_to?: string }) =>
  call<{ id?: string }>(env, "POST", "/emails", message);

export const FROM_LOCAL = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/i;

/** "Store Name" <hello@store.mail.usechatflow.com>, with the display name reduced to safe characters. */
export function fromAddress(domain: string, fromName: string, local?: string | null) {
  const name = fromName.replace(/["\\<>\r\n]/g, "").trim().slice(0, 80);
  return `${name ? `"${name}" ` : ""}<${local && FROM_LOCAL.test(local) ? local : "hello"}@${domain}>`;
}

// ---------- tenants and sending domains (https://www.postshiba.com/docs/guides/build-an-esp) ----------

export type Tenant = { id: string; name: string };
export type SendingDomain = {
  id: string; name: string; tenant_id: string; sending_allowed: boolean; last_verification_error: string | null;
  dkim_cname_host: string; dkim_cname_target: string | null; return_path_host: string; return_path_target: string;
  dmarc_host: string; dmarc_record: string;
};
export const listTenants = (env: EmailEnv) => call<Tenant[]>(env, "GET", "/teams/:team/tenants");
export const createTenant = (env: EmailEnv, name: string) => call<Tenant>(env, "POST", "/teams/:team/tenants", { tenant: { name } });
export const listDomains = (env: EmailEnv) => call<SendingDomain[]>(env, "GET", "/teams/:team/sending_domains");
export const createDomain = (env: EmailEnv, name: string, tenantId: string) =>
  call<SendingDomain>(env, "POST", "/teams/:team/sending_domains", { sending_domain: { name, tenant_id: tenantId } });
// The password is returned once and never needed: we send over HTTPS. The credential just has to exist.
export const createCredential = (env: EmailEnv, tenantId: string) =>
  call<{ id: string }>(env, "POST", `/teams/:team/clusters/${encodeURIComponent(env.POSTSHIBA_CLUSTER_ID ?? "")}/smtp_credentials`, { smtp_credential: { tenant_id: tenantId } });
export const deleteDomain = (env: EmailEnv, id: string) => call<unknown>(env, "DELETE", `/sending_domains/${encodeURIComponent(id)}`);
export const verifyDomain = (env: EmailEnv, id: string) => call<SendingDomain>(env, "POST", `/sending_domains/${encodeURIComponent(id)}/verify`);

export type DeliveryEvent = {
  event: "processed" | "delivered" | "deferred" | "bounce" | "dropped" | "spamreport" | "unsubscribe" | string;
  email?: string;
  timestamp?: number;
  sg_event_id?: string;
  reason?: string;
  type?: string;
  unique_args?: Record<string, unknown>;
};

const MAX_BODY = 5 * 1024 * 1024;
const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, "0")).join("");

/** HMAC-SHA256 of `{timestamp}.{raw body}` in X-Capsule-Signature (https://www.postshiba.com/docs/webhooks/verify-webhooks-requests). */
export async function verifyPostShibaWebhook(request: Request, secret: string | undefined, now = Date.now()): Promise<DeliveryEvent[]> {
  if (!secret) throw new Response("Webhook secret not configured", { status: 503 });
  const timestamp = request.headers.get("X-Capsule-Timestamp") ?? "";
  const given = (request.headers.get("X-Capsule-Signature") ?? "").replace(/^sha256=/, "");
  if (!/^\d+$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300) throw new Response("Stale signature", { status: 401 });
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY) throw new Response("Too large", { status: 413 });
  const body = await request.text();
  if (body.length > MAX_BODY) throw new Response("Too large", { status: 413 });
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`)));
  // Constant-time compare.
  let diff = expected.length ^ given.length;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ (given.charCodeAt(i) || 0);
  if (diff !== 0) throw new Response("Bad signature", { status: 401 });
  const events = JSON.parse(body) as unknown;
  if (!Array.isArray(events)) throw new Response("Expected an array", { status: 400 });
  return events as DeliveryEvent[];
}
