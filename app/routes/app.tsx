import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Outlet, useLoaderData, useLocation, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { eq } from "drizzle-orm";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { shops } from "../db/schema";
import { enrichShopFromGraphql } from "../services/shop.server";
import { syncAppSubscriptionsFromGraphql } from "../services/subscription.server";
import { logger } from "../services/logger.server";
import { requestContext } from "../services/request-context.server";
import { AppNameContext } from "../components/analytics";

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env;
  const shopify = getShopify(env);
  const { session, admin } = await shopify.authenticate.admin(request);
  const db = getDb(env);

  // app_events rows carry the app's title; analytics queries filter on it.
  const appName = env.APP_TITLE || "ChatFlow";
  if (requestContext.getStore()?.afterAuthSyncScheduled) return { apiKey: env.SHOPIFY_API_KEY, appName };

  // Background self-healing check: enrich shop data and sync subscriptions ONLY if not yet populated
  context.cloudflare.ctx.waitUntil(
    (async () => {
      try {
        const shop = await db.query.shops.findFirst({
          where: eq(shops.shopifyDomain, session.shop),
          columns: { rawShopData: true, uninstalledAt: true },
        });
        if (!shop || !shop.rawShopData || shop.uninstalledAt) {
          await enrichShopFromGraphql(admin, session.shop, db, {
            scope: session.scope,
          });
          await syncAppSubscriptionsFromGraphql(admin, session.shop, db);
        }
      } catch (err: any) {
        logger.error(`Failed background shop enrichment and subscription sync in app.loader for ${session.shop}`, {
          shopDomain: session.shop,
          error: err,
        });
      }
    })()
  );

  return { apiKey: env.SHOPIFY_API_KEY || "", appName };
};

// The left nav follows the sub-app you're in. Email mirrors Judge.me Email's menu.
const NAV: { prefix: RegExp; links: [string, string][] }[] = [
  {
    prefix: /^\/app\/email(\/|$)/,
    links: [["/app/email", "Email performance"], ["/app/email/analytics", "Analytics"], ["/app/email/subscribers", "Subscribers"], ["/app/email/campaigns", "Campaigns"],
      ["/app/email/popups", "Popups"], ["/app/email/flows", "Flows"], ["/app/email/templates", "Templates"], ["/app/email/settings", "Settings"]],
  },
  { prefix: /^\/app\/whatsapp(\/|$)/, links: [["/app/whatsapp", "WhatsApp"], ["/app/whatsapp/analytics", "Analytics"], ["/app/whatsapp/numbers", "Numbers"]] },
  { prefix: /^\/app\/(live-chat|settings)(\/|$)/, links: [["/app/live-chat", "Live chat"], ["/app/live-chat/analytics", "Analytics"], ["/app/settings", "Settings"]] },
  { prefix: /^\/app\/sms(\/|$)/, links: [["/app/sms", "SMS"]] },
  { prefix: /^\/app\/robocalls(\/|$)/, links: [["/app/robocalls", "Robocalls"]] },
  { prefix: /^/, links: [["/app/analytics", "Analytics"], ["/app/live-chat", "Live chat"], ["/app/whatsapp", "WhatsApp"], ["/app/email", "Email"], ["/app/sms", "SMS"], ["/app/robocalls", "Robocalls"]] },
];

export default function App() {
  const { apiKey, appName } = useLoaderData<typeof loader>();
  const { pathname } = useLocation();
  const links = NAV.find((n) => n.prefix.test(pathname))!.links;

  return (
    <AppProvider apiKey={apiKey}>
      {/* Analytics UI must load after App Bridge and Polaris, which AppProvider renders first. */}
      <script src="https://cdn.shopify.com/shopifycloud/analytics-ui-1.js" />
      <s-app-nav>
        <a href="/app" rel="home">Home</a>
        {links.map(([href, label]) => <s-link key={href} href={href}>{label}</s-link>)}
      </s-app-nav>
      <AppNameContext.Provider value={appName}>
        <Outlet />
      </AppNameContext.Provider>
    </AppProvider>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = boundary.headers;
