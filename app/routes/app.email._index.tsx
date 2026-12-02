import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { and, count, desc, eq, sql, sum } from "drizzle-orm";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { emailCampaigns, emailSends, emailSettings, emailSubscribers, shops } from "../db/schema";
import { emailConfigured, type EmailEnv } from "../services/email/postshiba.server";
import { ensureSendingDomain } from "../services/email/email.server";
import { domainStatusOf } from "../services/email/sending-domain.server";
import { SetupGuide } from "../components/setup-guide";
import { MetricsAtAGlance } from "../components/analytics";
import { EMAIL_GLANCE } from "../components/analytics-cards";

const stats = {
  sent: count(),
  delivered: count(emailSends.deliveredAt),
  opened: count(emailSends.openedAt),
  clicked: count(emailSends.clickedAt),
  bounced: count(emailSends.bouncedAt),
  unsubscribed: count(emailSends.unsubscribedAt),
  orders: count(emailSends.orderId),
  revenue: sql<number>`coalesce(${sum(emailSends.revenue)}, 0)::float8`,
};

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env as EmailEnv;
  const { session } = await getShopify(env).authenticate.admin(request);
  const shop = session.shop;
  const db = getDb(env);
  const [campaigns, [subscribers], settings, shopRow, [sentCampaign]] = await Promise.all([
    db.select({ id: emailCampaigns.id, name: emailCampaigns.name, sentAt: emailCampaigns.sentAt, status: emailCampaigns.status, ...stats })
      .from(emailCampaigns).leftJoin(emailSends, eq(emailSends.campaignId, emailCampaigns.id))
      .where(and(eq(emailCampaigns.shop, shop), sql`${emailCampaigns.status} in ('sending', 'sent')`))
      .groupBy(emailCampaigns.id).orderBy(desc(emailCampaigns.sentAt)).limit(5),
    db.select({ n: count() }).from(emailSubscribers).where(and(eq(emailSubscribers.shop, shop), eq(emailSubscribers.consent, "subscribed"))),
    db.query.emailSettings.findFirst({ where: eq(emailSettings.shop, shop) }),
    db.query.shops.findFirst({ where: eq(shops.shopifyDomain, shop), columns: { currency: true } }),
    db.select({ id: emailCampaigns.id }).from(emailCampaigns).where(and(eq(emailCampaigns.shop, shop), eq(emailCampaigns.status, "sent"))).limit(1),
  ]);

  await ensureSendingDomain(env, db, shop, domainStatusOf(settings));

  return {
    campaigns, subscribed: subscribers.n,
    currency: shopRow?.currency ?? "USD",
    done: {
      domain: domainStatusOf(settings) === "ready",
      brand: Boolean(settings?.fromName) || JSON.stringify(settings?.brand ?? {}) !== "{}",
      subscribers: Boolean(settings?.syncedAt),
      campaign: Boolean(sentCampaign),
    },
    sendingReady: emailConfigured(env) && domainStatusOf(settings) === "ready",
  };
};

const pct = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "—");

export default function EmailPerformance() {
  const { campaigns, subscribed, currency, done, sendingReady } = useLoaderData<typeof loader>();
  const money = (n: number) => new Intl.NumberFormat(undefined, { style: "currency", currency }).format(n);

  return (
    <s-page heading="Email performance">
      <s-button slot="primary-action" variant="primary" href="/app/email/campaigns/new">Create campaign</s-button>

      {!sendingReady && (
        <s-banner tone="warning" heading="Email sending isn't ready yet">
          You can build templates and campaigns now. Sending turns on once your sending domain is set up, usually within minutes.
        </s-banner>
      )}

      <SetupGuide
        storageKey="chatflow.email.setupGuide"
        description="Use this personalized guide to start sending email from your store."
        items={[
          {
            id: "domain", title: "Set up your sending address", complete: done.domain,
            description: "ChatFlow gives your store its own sending address and sets it up for you. You can change the address or use your own domain.",
            primaryButton: { content: "Review sender", props: { href: "/app/email/settings" } },
          },
          {
            id: "brand", title: "Add your brand", complete: done.brand,
            description: "Set your logo, colors and font once so every email looks like your store.",
            primaryButton: { content: "Set up brand", props: { href: "/app/email/settings" } },
          },
          {
            id: "subscribers", title: "Sync your subscribers", complete: done.subscribers,
            description: `Bring in your Shopify customers and their email consent. ${subscribed.toLocaleString()} can receive marketing now.`,
            primaryButton: { content: "Sync subscribers", props: { href: "/app/email/subscribers" } },
            secondaryButton: { content: "Import a list", props: { href: "/app/email/subscribers" } },
          },
          {
            id: "campaign", title: "Send your first campaign", complete: done.campaign,
            description: "Pick a template, make it yours, and send it to your subscribed customers.",
            primaryButton: { content: "Create campaign", props: { href: "/app/email/campaigns/new" } },
            secondaryButton: { content: "Browse templates", props: { href: "/app/email/templates" } },
          },
        ]}
      />

      <MetricsAtAGlance label="Email analytics" cards={EMAIL_GLANCE} detailsHref="/app/email/analytics" />

      <s-section heading="Recent campaigns">
        {campaigns.length === 0 ? (
          <s-paragraph>No campaigns sent yet. <s-link href="/app/email/campaigns/new">Create your first campaign</s-link>.</s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Campaign</s-table-header>
              <s-table-header>Sent</s-table-header>
              <s-table-header format="numeric">Recipients</s-table-header>
              <s-table-header format="numeric">Open</s-table-header>
              <s-table-header format="numeric">Click</s-table-header>
              <s-table-header format="currency">Revenue</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {campaigns.map((c) => (
                <s-table-row key={c.id}>
                  <s-table-cell><s-link href={`/app/email/campaigns/${c.id}`}>{c.name}</s-link></s-table-cell>
                  <s-table-cell>{c.sentAt ? new Date(c.sentAt).toLocaleDateString() : "—"}</s-table-cell>
                  <s-table-cell>{c.sent.toLocaleString()}</s-table-cell>
                  <s-table-cell>{pct(c.opened, c.delivered || c.sent)}</s-table-cell>
                  <s-table-cell>{pct(c.clicked, c.delivered || c.sent)}</s-table-cell>
                  <s-table-cell>{money(c.revenue)}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
