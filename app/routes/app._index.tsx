import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { and, count, eq } from "drizzle-orm";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { emailCampaigns, whatsappAccounts } from "../db/schema";
import { getEmbedStatus } from "../services/theme-embed.server";
import { openInbox } from "../components/open-inbox";
import { SetupGuide } from "../components/setup-guide";
import { MetricsAtAGlance } from "../components/analytics";
import { HOME_GLANCE } from "../components/analytics-cards";

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session, admin } = await getShopify(env).authenticate.admin(request);
  const shop = session.shop;
  const db = getDb(env);
  const [embed, [whatsapp], [sentCampaign]] = await Promise.all([
    getEmbedStatus(admin),
    db.select({ n: count() }).from(whatsappAccounts).where(eq(whatsappAccounts.shop, shop)),
    db.select({ id: emailCampaigns.id }).from(emailCampaigns).where(and(eq(emailCampaigns.shop, shop), eq(emailCampaigns.status, "sent"))).limit(1),
  ]);
  return {
    themeEmbedUrl: `https://${shop}/admin/themes/current/editor?context=apps&activateAppId=${env.SHOPIFY_API_KEY}/chat`,
    done: { widget: embed.state === "on", whatsapp: whatsapp.n > 0, campaign: Boolean(sentCampaign) },
  };
};

type SubApp = { title: string; icon: "chat" | "email" | "phone" | "phone-out"; body: string; status: "active" | "new" | "soon"; href: string };

export default function Home() {
  const { themeEmbedUrl, done } = useLoaderData<typeof loader>();

  const apps: SubApp[] = [
    { title: "Live chat", icon: "chat", body: "Chat with shoppers in real time from your storefront.", status: "active", href: "/app/live-chat" },
    { title: "WhatsApp", icon: "chat", body: "Answer WhatsApp messages from your inbox.", status: "active", href: "/app/whatsapp" },
    { title: "Email", icon: "email", body: "Campaigns, flows and sign-up popups that drive repeat sales.", status: "new", href: "/app/email" },
    { title: "SMS", icon: "phone", body: "Order updates and COD confirmations by text message.", status: "soon", href: "/app/sms" },
    { title: "Robocalls", icon: "phone-out", body: "Automated calls to confirm cash-on-delivery orders.", status: "soon", href: "/app/robocalls" },
  ];
  return (
    <s-page heading="ChatFlow">
      <s-button slot="primary-action" variant="primary" onClick={() => void openInbox()}>Open inbox</s-button>
      <s-button slot="secondary-actions" href="/app/email/campaigns/new">Create campaign</s-button>

      <SetupGuide
        storageKey="chatflow.home.setupGuide"
        description="Use this personalized guide to get ChatFlow working for your store."
        items={[
          {
            id: "widget", title: "Turn on the live chat widget", complete: done.widget,
            description: "Enable the ChatFlow app embed in your theme editor and save, so shoppers can chat with you from your store.",
            primaryButton: { content: "Open theme editor", props: { href: themeEmbedUrl, target: "_blank" } },
            secondaryButton: { content: "Live chat settings", props: { href: "/app/settings" } },
          },
          {
            id: "whatsapp", title: "Connect your WhatsApp number", complete: done.whatsapp,
            description: "Answer WhatsApp messages from the same inbox as live chat. You can connect several business numbers.",
            primaryButton: { content: "Connect a number", props: { href: "/app/whatsapp/numbers" } },
          },
          {
            id: "campaign", title: "Send your first email campaign", complete: done.campaign,
            description: "Pick a template, add your brand, and send a campaign to your subscribed customers.",
            primaryButton: { content: "Create campaign", props: { href: "/app/email/campaigns/new" } },
            secondaryButton: { content: "Set up your brand", props: { href: "/app/email/settings" } },
          },
        ]}
      />

      <MetricsAtAGlance label="ChatFlow analytics" cards={HOME_GLANCE} detailsHref="/app/analytics" />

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
                <s-icon type="chevron-right" />
              </s-grid>
            );
            return (
              <s-clickable key={app.title} href={app.href} border="base" borderRadius="base" padding="base" accessibilityLabel={`Open ${app.title}`}>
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
