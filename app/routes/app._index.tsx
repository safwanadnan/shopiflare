import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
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
  const { session } = await getShopify(env).authenticate.admin(request);
  const conversations = await listConversations(getDb(env), session.shop);
  return {
    // app embed handle = extensions/chat-widget/blocks/chat.liquid
    themeEmbedUrl: `https://${session.shop}/admin/themes/current/editor?context=apps&activateAppId=${env.SHOPIFY_API_KEY}/chat`,
    conversations: conversations.length,
    awaitingReply: conversations.filter((c) => c.sender === "visitor").length,
  };
};

export default function Index() {
  const { themeEmbedUrl, conversations, awaitingReply } = useLoaderData<typeof loader>();

  return (
    <s-page heading="ChatFlow">
      <s-button slot="primary-action" variant="primary" href="/app/inbox">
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
              <s-text color="subdued">New messages appear in your inbox within a few seconds.</s-text>
            </s-stack>
            <s-button href="/app/inbox">Open inbox</s-button>
          </s-stack>
        </s-stack>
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
              <s-link href="/app/inbox">Open inbox</s-link>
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
