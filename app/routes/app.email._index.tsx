import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { and, count, desc, eq, gte, sql, sum } from "drizzle-orm";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { emailCampaigns, emailSends, emailSettings, emailSubscribers, shops } from "../db/schema";
import { emailConfigured, type EmailEnv } from "../services/email/postshiba.server";
import { ensureSendingDomain } from "../services/email/email.server";
import { domainStatusOf } from "../services/email/sending-domain.server";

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
  const since = new Date(Date.now() - 30 * 86_400_000);
  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));

  const [[totals], [month], daily, campaigns, [subscribers], settings, shopRow, [sentCampaign]] = await Promise.all([
    db.select(stats).from(emailSends).where(and(eq(emailSends.shop, shop), gte(emailSends.sentAt, since))),
    db.select({ sent: count() }).from(emailSends).where(and(eq(emailSends.shop, shop), gte(emailSends.sentAt, monthStart))),
    db.select({ day: sql<string>`to_char(date_trunc('day', ${emailSends.sentAt}), 'YYYY-MM-DD')`, sent: count() })
      .from(emailSends).where(and(eq(emailSends.shop, shop), gte(emailSends.sentAt, since))).groupBy(sql`1`).orderBy(sql`1`),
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
    totals, monthSent: month.sent, daily, campaigns, subscribed: subscribers.n,
    currency: shopRow?.currency ?? "USD",
    setup: [
      { label: "Set up your sender and brand", done: Boolean(settings), href: "/app/email/settings", action: "Set up brand" },
      { label: "Sync your subscribers from Shopify", done: Boolean(settings?.syncedAt), href: "/app/email/subscribers", action: "Sync subscribers" },
      { label: "Send your first campaign", done: Boolean(sentCampaign), href: "/app/email/campaigns/new", action: "Create campaign" },
    ],
    sendingReady: emailConfigured(env) && domainStatusOf(settings) === "ready",
  };
};

const pct = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "—");

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <s-box padding="base" border="base" borderRadius="base">
      <s-stack gap="small-100">
        <s-text color="subdued">{label}</s-text>
        <s-heading>{value}</s-heading>
        {detail && <s-text color="subdued">{detail}</s-text>}
      </s-stack>
    </s-box>
  );
}

function SendsChart({ daily }: { daily: { day: string; sent: number }[] }) {
  const days = Array.from({ length: 30 }, (_, i) => new Date(Date.now() - (29 - i) * 86_400_000).toISOString().slice(0, 10));
  const byDay = new Map(daily.map((d) => [d.day, d.sent]));
  const max = Math.max(1, ...days.map((d) => byDay.get(d) ?? 0));
  return (
    <svg viewBox="0 0 600 140" role="img" aria-label="Emails sent per day, last 30 days" style={{ width: "100%", height: 140 }}>
      {days.map((d, i) => {
        const h = ((byDay.get(d) ?? 0) / max) * 120;
        return (
          <rect key={d} x={i * 20 + 2} y={130 - h} width={16} height={Math.max(h, 1)} rx={2} fill={h ? "#303030" : "#e3e3e3"}>
            <title>{`${d}: ${byDay.get(d) ?? 0} sent`}</title>
          </rect>
        );
      })}
    </svg>
  );
}

export default function EmailPerformance() {
  const { totals, monthSent, daily, campaigns, subscribed, currency, setup, sendingReady } = useLoaderData<typeof loader>();
  const money = (n: number) => new Intl.NumberFormat(undefined, { style: "currency", currency }).format(n);
  const remaining = setup.filter((s) => !s.done);

  return (
    <s-page heading="Email performance">
      <s-button slot="primary-action" variant="primary" href="/app/email/campaigns/new">Create campaign</s-button>

      {!sendingReady && (
        <s-banner tone="warning" heading="Email sending isn't ready yet">
          You can build templates and campaigns now. Sending turns on once your sending domain is set up, usually within minutes.
        </s-banner>
      )}

      {remaining.length > 0 && (
        <s-section heading="Finish setting up email">
          <s-stack gap="base">
            <s-text color="subdued">{setup.length - remaining.length} of {setup.length} complete</s-text>
            {setup.map((step) => (
              <s-stack key={step.label} direction="inline" justifyContent="space-between" alignItems="center">
                <s-stack direction="inline" gap="small-200" alignItems="center">
                  <s-icon type={step.done ? "check-circle" : "circle"} tone={step.done ? "success" : "neutral"} />
                  <s-text>{step.label}</s-text>
                </s-stack>
                {!step.done && <s-button href={step.href}>{step.action}</s-button>}
              </s-stack>
            ))}
          </s-stack>
        </s-section>
      )}

      <s-section heading="Last 30 days">
        <s-stack gap="base">
          <s-grid gridTemplateColumns="repeat(auto-fit, minmax(150px, 1fr))" gap="base">
            <Metric label="Email revenue" value={money(totals.revenue)} detail={`${totals.orders} orders`} />
            <Metric label="Emails sent" value={totals.sent.toLocaleString()} detail={`${monthSent.toLocaleString()} this month`} />
            <Metric label="Open rate" value={pct(totals.opened, totals.delivered || totals.sent)} />
            <Metric label="Click rate" value={pct(totals.clicked, totals.delivered || totals.sent)} />
            <Metric label="Subscribers" value={subscribed.toLocaleString()} detail="Can receive marketing" />
          </s-grid>
          <SendsChart daily={daily} />
          <s-grid gridTemplateColumns="repeat(auto-fit, minmax(150px, 1fr))" gap="base">
            <Metric label="Delivered" value={pct(totals.delivered, totals.sent)} />
            <Metric label="Bounced" value={pct(totals.bounced, totals.sent)} />
            <Metric label="Unsubscribed" value={pct(totals.unsubscribed, totals.sent)} />
          </s-grid>
        </s-stack>
      </s-section>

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
