import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { getEmbedStatus } from "../services/theme-embed.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { listConversations } from "../services/chat.server";

const UPCOMING_CHANNELS = [
  { title: "Email automations", icon: "email", body: "Abandoned cart, order confirmation and win-back emails." },
  { title: "SMS", icon: "phone", body: "Order updates and COD confirmations by text message." },
  { title: "WhatsApp", icon: "chat", body: "Two-way WhatsApp messaging and order notifications." },
  { title: "Robocalls", icon: "phone-out", body: "Automated voice calls to confirm cash-on-delivery orders." },
] as const;

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session, admin } = await getShopify(env).authenticate.admin(request);
  const [conversations, embed] = await Promise.all([listConversations(getDb(env), session.shop), getEmbedStatus(admin)]);
  return {
    embed,
    // app embed handle = extensions/chat-widget/blocks/chat.liquid
    themeEmbedUrl: `https://${session.shop}/admin/themes/current/editor?context=apps&activateAppId=${env.SHOPIFY_API_KEY}/chat`,
    conversations: conversations.length,
    awaitingReply: conversations.filter((c) => c.sender === "visitor").length,
  };
};

// Opens the tab during the click so pop-up blockers allow it, then points it at a fresh one-time sign-in link.
async function openInbox() {
  const tab = window.open("about:blank", "_blank");
  try {
    const response = await fetch("/app/open-inbox", { method: "POST" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { url } = (await response.json()) as { url: string };
    if (tab) tab.location.href = url;
    else window.open(url, "_blank");
  } catch {
    tab?.close();
    shopify.toast.show("Couldn't open the inbox. Try again.", { isError: true });
  }
}

const SCHEMES: Record<string, string> = { light: "Light", dark: "Dark", auto: "Matches shopper's device" };

export default function Index() {
  const { themeEmbedUrl, conversations, awaitingReply, embed } = useLoaderData<typeof loader>();

  return (
    <s-page heading="ChatFlow">
      <s-button slot="primary-action" variant="primary" onClick={openInbox}>
        Open inbox
      </s-button>

      <s-section heading="Setup guide">
        <s-stack gap="base">
          <s-stack direction="inline" gap="base" alignItems="center" justifyContent="space-between">
            <s-stack gap="small-200">
              <s-text type="strong">1. Turn on the chat widget</s-text>
              <s-text color="subdued">Enable the ChatFlow app embed in your theme editor and save.</s-text>
            </s-stack>
            <s-button href={themeEmbedUrl} target="_blank">
              Open theme editor
            </s-button>
          </s-stack>
          <s-divider />
          <s-stack direction="inline" gap="base" alignItems="center" justifyContent="space-between">
            <s-stack gap="small-200">
              <s-text type="strong">2. Reply to shoppers</s-text>
              <s-text color="subdued">Your inbox opens in a new tab at inbox.usechatflow.com. New messages appear instantly.</s-text>
            </s-stack>
            <s-button onClick={openInbox}>Open inbox</s-button>
          </s-stack>
        </s-stack>
      </s-section>

      <s-section heading="Chat widget">
        {embed.state === "on" || embed.state === "off" ? (
          <s-stack gap="base">
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-badge tone={embed.state === "on" ? "success" : "warning"}>{embed.state === "on" ? "On" : "Off"}</s-badge>
              <s-text color="subdued">
                {embed.state === "on" ? `Showing on your live theme, ${embed.themeName}.` : `Not turned on in your live theme, ${embed.themeName}.`}
              </s-text>
            </s-stack>
            {embed.state === "on" && (
              <s-grid gridTemplateColumns="repeat(auto-fill, minmax(180px, 1fr))" gap="base">
                <s-stack gap="small-100">
                  <s-text color="subdued">Position</s-text>
                  <s-text>{embed.settings.position === "left" ? "Bottom left" : "Bottom right"}</s-text>
                </s-stack>
                <s-stack gap="small-100">
                  <s-text color="subdued">Color scheme</s-text>
                  <s-text>{SCHEMES[String(embed.settings.color_scheme)] ?? "Light"}</s-text>
                </s-stack>
                <s-stack gap="small-100">
                  <s-text color="subdued">Powered by ChatFlow</s-text>
                  <s-text>{embed.settings.show_branding ? "Shown" : "Hidden"}</s-text>
                </s-stack>
                <s-stack gap="small-100">
                  <s-text color="subdued">On mobile</s-text>
                  <s-text>{embed.settings.show_on_mobile ? "Shown" : "Hidden"}</s-text>
                </s-stack>
                <s-stack gap="small-100">
                  <s-text color="subdued">Welcome message</s-text>
                  <s-text>{String(embed.settings.welcome_message)}</s-text>
                </s-stack>
              </s-grid>
            )}
            <s-stack direction="inline">
              <s-button href={themeEmbedUrl} target="_blank">{embed.state === "on" ? "Edit in theme editor" : "Turn on in theme editor"}</s-button>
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

      <s-section heading="Live chat">
        <s-grid gridTemplateColumns="1fr 1fr" gap="base">
          <s-box padding="base" borderRadius="base" background="subdued">
            <s-text color="subdued">Conversations</s-text>
            <s-heading>{conversations}</s-heading>
          </s-box>
          <s-box padding="base" borderRadius="base" background="subdued">
            <s-text color="subdued">Awaiting reply</s-text>
            <s-heading>{awaitingReply}</s-heading>
          </s-box>
        </s-grid>
      </s-section>

      <s-section heading="Channels">
        <s-grid gridTemplateColumns="repeat(auto-fill, minmax(220px, 1fr))" gap="base">
          <s-box padding="base" borderRadius="base" border="base">
            <s-stack gap="small-200">
              <s-stack direction="inline" gap="small-200" alignItems="center">
                <s-icon type="chat" />
                <s-text type="strong">Live chat</s-text>
                <s-badge tone="success">Active</s-badge>
              </s-stack>
              <s-text color="subdued">Chat with shoppers in real time from your storefront.</s-text>
              <s-link onClick={openInbox}>Open inbox</s-link>
            </s-stack>
          </s-box>
          {UPCOMING_CHANNELS.map(({ title, icon, body }) => (
            <s-box key={title} padding="base" borderRadius="base" border="base">
              <s-stack gap="small-200">
                <s-stack direction="inline" gap="small-200" alignItems="center">
                  <s-icon type={icon} />
                  <s-text type="strong">{title}</s-text>
                  <s-badge>Coming soon</s-badge>
                </s-stack>
                <s-text color="subdued">{body}</s-text>
              </s-stack>
            </s-box>
          ))}
        </s-grid>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
