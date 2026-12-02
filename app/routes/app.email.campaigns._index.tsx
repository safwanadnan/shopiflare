import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { count, desc, eq, sql, sum } from "drizzle-orm";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { emailCampaigns, emailSends, shops } from "../db/schema";
import { CAMPAIGN_STATUS as STATUS } from "../components/email-editor";


export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session } = await getShopify(env).authenticate.admin(request);
  const db = getDb(env);
  const [campaigns, shop] = await Promise.all([
    db.select({
      id: emailCampaigns.id, name: emailCampaigns.name, status: emailCampaigns.status, sentAt: emailCampaigns.sentAt,
      scheduledAt: emailCampaigns.scheduledAt, updatedAt: emailCampaigns.updatedAt,
      sent: count(emailSends.id), delivered: count(emailSends.deliveredAt), opened: count(emailSends.openedAt), clicked: count(emailSends.clickedAt),
      revenue: sql<number>`coalesce(${sum(emailSends.revenue)}, 0)::float8`,
    }).from(emailCampaigns).leftJoin(emailSends, eq(emailSends.campaignId, emailCampaigns.id))
      .where(eq(emailCampaigns.shop, session.shop)).groupBy(emailCampaigns.id).orderBy(desc(emailCampaigns.updatedAt)).limit(200),
    db.query.shops.findFirst({ where: eq(shops.shopifyDomain, session.shop), columns: { currency: true } }),
  ]);
  return { campaigns, currency: shop?.currency ?? "USD" };
};

const pct = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "—");

export default function Campaigns() {
  const { campaigns, currency } = useLoaderData<typeof loader>();
  const money = (n: number) => new Intl.NumberFormat(undefined, { style: "currency", currency }).format(n);

  return (
    <s-page heading="Campaigns">
      <s-button slot="primary-action" variant="primary" href="/app/email/campaigns/new">Create campaign</s-button>
      {campaigns.length === 0 ? (
        <s-section>
          <s-stack gap="base" alignItems="center">
            <s-heading>No campaigns yet</s-heading>
            <s-paragraph>Create your first campaign to send a one-off email to your subscribers.</s-paragraph>
            <s-paragraph>Moving from another email provider? Import your list first, so people who unsubscribed there don't get your campaign.</s-paragraph>
            <s-stack direction="inline" gap="small-200">
              <s-button variant="primary" href="/app/email/campaigns/new">Create campaign</s-button>
              <s-button href="/app/email/subscribers">Import a list</s-button>
            </s-stack>
          </s-stack>
        </s-section>
      ) : (
        <s-section padding="none">
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Campaign</s-table-header>
              <s-table-header listSlot="secondary">Status</s-table-header>
              <s-table-header>Date</s-table-header>
              <s-table-header format="numeric">Recipients</s-table-header>
              <s-table-header format="numeric">Open</s-table-header>
              <s-table-header format="numeric">Click</s-table-header>
              <s-table-header format="currency">Revenue</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {campaigns.map((c) => {
                const status = STATUS[c.status];
                const date = c.status === "scheduled" ? c.scheduledAt : c.sentAt ?? c.updatedAt;
                return (
                  <s-table-row key={c.id}>
                    <s-table-cell><s-link href={`/app/email/campaigns/${c.id}`}>{c.name}</s-link></s-table-cell>
                    <s-table-cell><s-badge tone={status.tone}>{status.label}</s-badge></s-table-cell>
                    <s-table-cell>{date ? new Date(date).toLocaleString() : "—"}</s-table-cell>
                    <s-table-cell>{c.sent ? c.sent.toLocaleString() : "—"}</s-table-cell>
                    <s-table-cell>{c.sent ? pct(c.opened, c.delivered || c.sent) : "—"}</s-table-cell>
                    <s-table-cell>{c.sent ? pct(c.clicked, c.delivered || c.sent) : "—"}</s-table-cell>
                    <s-table-cell>{c.sent ? money(c.revenue) : "—"}</s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        </s-section>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
