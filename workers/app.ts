import { createRequestHandler } from "react-router";
import { logger } from "../app/services/logger.server";
import { requestContext } from "../app/services/request-context.server";
import { getDb } from "../app/db.server";
import { getInboxIdentity, isSameOrigin } from "../app/services/inbox-auth.server";
import { connectSocket, verifyWidgetToken } from "../app/services/realtime.server";

export { ShopInbox } from "./shop-inbox";

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

async function readiness(env: Env) {
  const configured = Boolean(
    env.SHOPIFY_API_KEY && !env.SHOPIFY_API_KEY.startsWith("<") &&
    env.SHOPIFY_API_SECRET && env.SHOPIFY_APP_URL && !env.SHOPIFY_APP_URL.includes("<"),
  );
  let databaseReady = false;
  try {
    const [expiryGuard] = await env.DB.batch<{ count: number }>([
      env.DB.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'trigger' AND name IN ('Session_offline_expiry_insert', 'Session_offline_expiry_update')"),
      env.DB.prepare("SELECT refreshTokenExpires FROM Session LIMIT 0"),
      env.DB.prepare("SELECT generation, authorizedAt, uninstalledAt, leaseToken, leaseExpiresAt FROM ShopifyAuthState LIMIT 0"),
      env.DB.prepare("SELECT id FROM Shop LIMIT 0"),
      env.DB.prepare("SELECT id FROM AppSubscription LIMIT 0"),
      env.DB.prepare("SELECT id FROM ShopifyGdprRequest LIMIT 0"),
      env.DB.prepare("SELECT id, externalId, status, error FROM ChatMessage LIMIT 0"),
      env.DB.prepare("SELECT accountId FROM ChatContact LIMIT 0"),
      env.DB.prepare("SELECT phoneNumberId FROM WhatsAppAccount LIMIT 0"),
      env.DB.prepare("SELECT tokenHash FROM InboxAuthToken LIMIT 0"),
      env.DB.prepare("SELECT idHash FROM InboxSession LIMIT 0"),
    ]);
    databaseReady = expiryGuard.results[0]?.count === 2;
  } catch (error) {
    logger.error("readiness.database_failed", { error });
  }

  const ok = configured && databaseReady;
  return Response.json(
    { ok, configured, databaseReady, version: env.VERSION_METADATA?.id ?? null },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}

// Authenticates a WebSocket upgrade, then hands it to the shop's hub.
async function socket(request: Request, env: Env, url: URL) {
  if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  if (!(await env.SOCKET_LIMIT.limit({ key: ip })).success) return new Response("Too many connections", { status: 429 });

  if (url.pathname === "/inbox/ws") {
    // Cookie-authenticated, so it must come from the inbox page itself (blocks cross-site socket hijacking).
    if (!isSameOrigin(request, env.INBOX_URL)) return new Response("Forbidden", { status: 403 });
    const identity = await getInboxIdentity(getDb(env), request);
    if (!identity) return new Response("Unauthorized", { status: 401 });
    return connectSocket(env, identity.shop, request, "agent");
  }

  const pass = await verifyWidgetToken(env.SHOPIFY_API_SECRET, url.searchParams.get("token") ?? "");
  if (!pass) return new Response("Unauthorized", { status: 401 });
  return connectSocket(env, pass.shop, request, `visitor:${pass.conversation}`);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const path = url.pathname;
    const requestId = crypto.randomUUID();
    return requestContext.run({
      requestId,
      environment: env.ENVIRONMENT,
      version: env.VERSION_METADATA?.id,
      execution: ctx,
    }, async () => {
      if (request.method === "GET" && path === "/health/live") {
        return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET" && path === "/health") return readiness(env);

      // The inbox host serves only the inbox; the app host never serves it. Locally both share localhost.
      const inboxHost = new URL(env.INBOX_URL).host;
      const separateHosts = inboxHost !== new URL(env.SHOPIFY_APP_URL).host;
      const onInboxHost = url.host === inboxHost;
      const inboxPath = /^\/inbox(?:\/|\.data$|$)/.test(path);
      if (separateHosts && onInboxHost) {
        if (path === "/") return Response.redirect(new URL("/inbox", url), 302);
        if (!inboxPath && !path.startsWith("/assets/") && path !== "/favicon.ico") return new Response("Not Found", { status: 404 });
      } else if (separateHosts && inboxPath) {
        return new Response("Not Found", { status: 404 });
      }

      if (path === "/inbox/ws" || path === "/widget/ws") return socket(request, env, url);

      let response: Response;
      try {
        response = await requestHandler(request, { cloudflare: { env, ctx } });
      } catch (error) {
        logger.error("worker.request_failed", { error });
        response = new Response("Internal Server Error", { status: 500 });
      }
      // Includes React Router's .data requests and document redirects.
      if (/^\/app(?:\/|\.data$|$)/.test(path) || /^\/auth(?:\/|\.data$|$)/.test(path) || inboxPath) {
        response = new Response(response.body, response);
        response.headers.set("Cache-Control", "private, no-store");
      }
      return response;
    });
  },
} satisfies ExportedHandler<Env>;
