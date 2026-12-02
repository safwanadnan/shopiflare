import { useEffect, useState } from "react";
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { and, count, countDistinct, eq, gte, sql, sum } from "drizzle-orm";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { chatMessages, emailCampaigns, emailSends, shops, whatsappAccounts } from "../db/schema";
import { getEmbedStatus } from "../services/theme-embed.server";
import { openInbox } from "../components/open-inbox";

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session, admin } = await getShopify(env).authenticate.admin(request);
  const shop = session.shop;
  const db = getDb(env);
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [embed, [chats], [whatsapp], [email], [sentCampaign], shopRow] = await Promise.all([
    getEmbedStatus(admin),
    db.select({ conversations: countDistinct(chatMessages.conversation), messages: count() }).from(chatMessages)
      .where(and(eq(chatMessages.shop, shop), gte(chatMessages.createdAt, since.getTime()))),
    db.select({ n: count() }).from(whatsappAccounts).where(eq(whatsappAccounts.shop, shop)),
    db.select({ sent: count(), revenue: sql<number>`coalesce(${sum(emailSends.revenue)}, 0)::float8` }).from(emailSends)
      .where(and(eq(emailSends.shop, shop), gte(emailSends.sentAt, since))),
    db.select({ id: emailCampaigns.id }).from(emailCampaigns).where(and(eq(emailCampaigns.shop, shop), eq(emailCampaigns.status, "sent"))).limit(1),
    db.query.shops.findFirst({ where: eq(shops.shopifyDomain, shop), columns: { currency: true } }),
  ]);
  return {
    themeEmbedUrl: `https://${shop}/admin/themes/current/editor?context=apps&activateAppId=${env.SHOPIFY_API_KEY}/chat`,
    done: { widget: embed.state === "on", whatsapp: whatsapp.n > 0, campaign: Boolean(sentCampaign) },
    metrics: { conversations: chats.conversations, messages: chats.messages, emailsSent: email.sent, emailRevenue: email.revenue },
    currency: shopRow?.currency ?? "USD",
  };
};

type StepId = "widget" | "whatsapp" | "campaign";
type SubApp = { title: string; icon: "chat" | "email" | "phone" | "phone-out"; body: string; status: "active" | "new" | "soon"; href?: string; onClick?: () => void };

// Remembered per browser; the guide also hides itself once every step is done.
const GUIDE_DISMISSED = "chatflow.home.setupGuideDismissed";

export default function Home() {
  const { themeEmbedUrl, done, metrics, currency } = useLoaderData<typeof loader>();
  const [showGuide, setShowGuide] = useState(false);
  const [expanded, setExpanded] = useState<StepId | null>(null);
  useEffect(() => setShowGuide(localStorage.getItem(GUIDE_DISMISSED) !== "1"), []);

  const steps: { id: StepId; label: string; description: string; primary: [string, { href?: string; onClick?: () => void; target?: string }]; secondary: [string, string] }[] = [
    {
      id: "widget",
      label: "Turn on the live chat widget",
      description: "Enable the ChatFlow app embed in your theme editor and save, so shoppers can chat with you from your store.",
      primary: ["Open theme editor", { href: themeEmbedUrl, target: "_blank" }],
      secondary: ["Live chat settings", "/app/settings"],
    },
    {
      id: "whatsapp",
      label: "Connect your WhatsApp number",
      description: "Answer WhatsApp messages from the same inbox as live chat. You can connect several business numbers.",
      primary: ["Connect in inbox", { onClick: () => void openInbox("channels") }],
      secondary: ["Open live chat", "/app/live-chat"],
    },
    {
      id: "campaign",
      label: "Send your first email campaign",
      description: "Pick a template, add your brand, and send a campaign to your subscribed customers.",
      primary: ["Create campaign", { href: "/app/email/campaigns/new" }],
      secondary: ["Set up your brand", "/app/email/settings"],
    },
  ];
  const completed = steps.filter((s) => done[s.id]).length;

  const apps: SubApp[] = [
    { title: "Live chat", icon: "chat", body: "Chat with shoppers in real time from your storefront.", status: "active", href: "/app/live-chat" },
    { title: "WhatsApp", icon: "chat", body: "Answer WhatsApp messages from your inbox.", status: "active", onClick: () => void openInbox("channels") },
    { title: "Email", icon: "email", body: "Campaigns, flows and sign-up popups that drive repeat sales.", status: "new", href: "/app/email" },
    { title: "SMS", icon: "phone", body: "Order updates and COD confirmations by text message.", status: "soon" },
    { title: "Robocalls", icon: "phone-out", body: "Automated calls to confirm cash-on-delivery orders.", status: "soon" },
  ];
  const money = new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 0 });
  const tiles: [string, string, string][] = [
    ["Chats (30 days)", metrics.conversations.toLocaleString(), "/app/live-chat"],
    ["Chat messages", metrics.messages.toLocaleString(), "/app/live-chat"],
    ["Emails sent", metrics.emailsSent.toLocaleString(), "/app/email"],
    ["Email revenue", money.format(metrics.emailRevenue), "/app/email"],
  ];

  return (
    <s-page heading="ChatFlow">
      <s-button slot="primary-action" variant="primary" onClick={() => void openInbox()}>Open inbox</s-button>
      <s-button slot="secondary-actions" href="/app/email/campaigns/new">Create campaign</s-button>

      {showGuide && completed < steps.length && (
        <s-section heading="Setup guide" subheading="Use this guide to get ChatFlow working for your store.">
          <s-text slot="supplemental" color="subdued">{completed} of {steps.length} steps completed</s-text>
          <s-button slot="secondary-actions" accessibilityLabel="Dismiss guide" variant="tertiary" tone="neutral" icon="x"
            onClick={() => { localStorage.setItem(GUIDE_DISMISSED, "1"); setShowGuide(false); }} />
          <s-stack gap="small">
            {steps.map((step, index) => (
              <s-stack key={step.id} gap="small">
                {index > 0 && <s-divider />}
                <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="center">
                  <s-stack direction="inline" gap="small-200" alignItems="center">
                    <s-icon type={done[step.id] ? "check-circle" : "circle"} tone={done[step.id] ? "success" : "neutral"} />
                    <s-text type={done[step.id] ? "generic" : "strong"} color={done[step.id] ? "subdued" : "base"}>{step.label}</s-text>
                  </s-stack>
                  <s-button variant="tertiary" icon={expanded === step.id ? "chevron-up" : "chevron-down"} accessibilityLabel={`Toggle ${step.label} details`}
                    onClick={() => setExpanded(expanded === step.id ? null : step.id)} />
                </s-grid>
                {expanded === step.id && (
                  <s-stack gap="small-200" paddingInlineStart="large-200">
                    <s-paragraph color="subdued">{step.description}</s-paragraph>
                    <s-stack direction="inline" gap="small-200">
                      <s-button variant="primary" {...step.primary[1]}>{step.primary[0]}</s-button>
                      <s-button variant="tertiary" tone="neutral" href={step.secondary[1]}>{step.secondary[0]}</s-button>
                    </s-stack>
                  </s-stack>
                )}
              </s-stack>
            ))}
          </s-stack>
        </s-section>
      )}

      <s-section padding="base" accessibilityLabel="ChatFlow metrics, last 30 days">
        <s-grid gridTemplateColumns="@container (inline-size <= 500px) 1fr 1fr, 1fr auto 1fr auto 1fr auto 1fr" gap="small">
          {tiles.flatMap(([label, value, href], i) => [
            ...(i > 0 ? [<s-divider key={`d${i}`} direction="block" />] : []),
            <s-clickable key={label} href={href} paddingBlock="small-400" paddingInline="small-100" borderRadius="base">
              <s-grid gap="small-300">
                <s-heading>{label}</s-heading>
                <s-text>{value}</s-text>
              </s-grid>
            </s-clickable>,
          ])}
        </s-grid>
      </s-section>

      <s-section heading="Apps" subheading="ChatFlow is five apps in one. Open one to manage it.">
        <s-grid gridTemplateColumns="repeat(auto-fit, minmax(240px, 1fr))" gap="base">
          {apps.map((app) => {
            const body = (
              <s-grid gridTemplateColumns="auto 1fr auto" alignItems="start" gap="base">
                <s-box padding="small-200" background="subdued" borderRadius="base"><s-icon type={app.icon} /></s-box>
                <s-box>
                  <s-stack direction="inline" gap="small-200" alignItems="center">
                    <s-heading>{app.title}</s-heading>
                    {app.status === "soon" ? <s-badge>Coming soon</s-badge> : app.status === "new" ? <s-badge tone="info">New</s-badge> : <s-badge tone="success">Active</s-badge>}
                  </s-stack>
                  <s-paragraph color="subdued">{app.body}</s-paragraph>
                </s-box>
                {app.status !== "soon" && <s-icon type="chevron-right" />}
              </s-grid>
            );
            return app.status === "soon" ? (
              <s-box key={app.title} border="base" borderRadius="base" padding="base">{body}</s-box>
            ) : (
              <s-clickable key={app.title} href={app.href} onClick={app.onClick} border="base" borderRadius="base" padding="base" accessibilityLabel={`Open ${app.title}`}>
                {body}
              </s-clickable>
            );
          })}
        </s-grid>
      </s-section>

      <s-stack alignItems="center" paddingBlock="large">
        <s-text color="subdued">Need help? <s-link href="mailto:support@usechatflow.com">Contact ChatFlow support</s-link>.</s-text>
      </s-stack>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
