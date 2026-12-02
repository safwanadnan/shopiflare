import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { getEmbedStatus } from "../services/theme-embed.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getShopify } from "../shopify.server";
import { openInbox } from "../components/open-inbox";

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session, admin } = await getShopify(env).authenticate.admin(request);
  const embed = await getEmbedStatus(admin);
  return {
    embed,
    // app embed handle = extensions/chat-widget/blocks/chat.liquid
    themeEmbedUrl: `https://${session.shop}/admin/themes/current/editor?context=apps&activateAppId=${env.SHOPIFY_API_KEY}/chat`,
  };
};

export default function LiveChat() {
  const { themeEmbedUrl, embed } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Live chat">
      <s-button slot="primary-action" variant="primary" onClick={() => void openInbox()}>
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
            <s-button onClick={() => void openInbox()}>Open inbox</s-button>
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
