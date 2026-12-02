import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { getEmbedStatus } from "../services/theme-embed.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getShopify } from "../shopify.server";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "../db.server";
import { chatMessages } from "../db/schema";
import { loadSettings } from "../services/business-hours.server";
import { openInbox } from "../components/open-inbox";
import { SetupGuide } from "../components/setup-guide";
import { MetricsAtAGlance } from "../components/analytics";
import { LIVE_CHAT_GLANCE } from "../components/analytics-cards";

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session, admin } = await getShopify(env).authenticate.admin(request);
  const [embed, { settings }, [replied]] = await Promise.all([
    getEmbedStatus(admin),
    loadSettings(admin),
    getDb(env).select({ id: chatMessages.id }).from(chatMessages)
      .where(and(eq(chatMessages.shop, session.shop), eq(chatMessages.sender, "agent"), isNull(chatMessages.externalId))).limit(1),
  ]);
  return {
    embed,
    hoursSet: settings.hoursEnabled,
    replied: Boolean(replied),
    // app embed handle = extensions/chat-widget/blocks/chat.liquid
    themeEmbedUrl: `https://${session.shop}/admin/themes/current/editor?context=apps&activateAppId=${env.SHOPIFY_API_KEY}/chat`,
  };
};

export default function LiveChat() {
  const { themeEmbedUrl, embed, hoursSet, replied } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Live chat">
      <s-button slot="primary-action" variant="primary" onClick={() => void openInbox()}>
        Open inbox
      </s-button>

      <SetupGuide
        storageKey="chatflow.liveChat.setupGuide"
        description="Use this personalized guide to start chatting with shoppers."
        items={[
          {
            id: "widget", title: "Turn on the chat widget", complete: embed.state === "on",
            description: "Enable the ChatFlow app embed in your theme editor and save. Colors, launcher and welcome message are set there too.",
            primaryButton: { content: "Open theme editor", props: { href: themeEmbedUrl, target: "_blank" } },
          },
          {
            id: "hours", title: "Set your business hours", complete: hoursSet,
            description: "Outside your hours, shoppers see an away message so they know when to expect a reply.",
            primaryButton: { content: "Set business hours", props: { href: "/app/settings" } },
          },
          {
            id: "reply", title: "Reply to a shopper", complete: replied,
            description: "Chats arrive in your ChatFlow inbox, which opens in a new tab. New messages appear instantly.",
            primaryButton: { content: "Open inbox", props: { onClick: () => void openInbox() } },
          },
        ]}
      />

      <MetricsAtAGlance label="Live chat analytics" cards={LIVE_CHAT_GLANCE} detailsHref="/app/live-chat/analytics" />

      <s-section heading="Chat widget">
        {embed.state === "on" || embed.state === "off" ? (
          <s-stack gap="base">
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-badge tone={embed.state === "on" ? "success" : "warning"}>{embed.state === "on" ? "On" : "Off"}</s-badge>
              <s-text color="subdued">
                {embed.state === "on" ? `Showing on your live theme, ${embed.themeName}.` : `Not turned on in your live theme, ${embed.themeName}.`}
              </s-text>
            </s-stack>
            <s-paragraph>
              For detailed settings like colors, launcher, position and welcome message, open your theme editor. Business hours and
              the away message are in <s-link href="/app/settings">Live chat settings</s-link>.
            </s-paragraph>
            <s-stack direction="inline">
              <s-button href={themeEmbedUrl} target="_blank">{embed.state === "on" ? "Open theme editor" : "Turn on in theme editor"}</s-button>
            </s-stack>
          </s-stack>
        ) : (
          <s-paragraph>
            {embed.state === "missing-permission"
              ? "Approve ChatFlow's updated permissions to see your widget's live status here."
              : "We couldn't read your live theme right now. Reload to try again."}
          </s-paragraph>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
