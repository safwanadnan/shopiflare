import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { and, eq, isNotNull } from "drizzle-orm";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { chatMessages } from "../db/schema";
import { isConfigured, listAccounts, type WhatsAppEnv } from "../services/whatsapp.server";
import { openInbox } from "../components/open-inbox";
import { SetupGuide } from "../components/setup-guide";
import { MetricsAtAGlance } from "../components/analytics";
import { WHATSAPP_GLANCE } from "../components/analytics-cards";

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env as WhatsAppEnv;
  const { session } = await getShopify(env).authenticate.admin(request);
  const db = getDb(env);
  const [numbers, [replied]] = await Promise.all([
    listAccounts(db, session.shop),
    db.select({ id: chatMessages.id }).from(chatMessages)
      .where(and(eq(chatMessages.shop, session.shop), eq(chatMessages.sender, "agent"), isNotNull(chatMessages.externalId))).limit(1),
  ]);
  return { numbers, replied: Boolean(replied), available: isConfigured(env) };
};

export default function WhatsApp() {
  const { numbers, replied, available } = useLoaderData<typeof loader>();
  return (
    <s-page heading="WhatsApp">
      <s-button slot="primary-action" variant="primary" onClick={() => void openInbox()}>Open inbox</s-button>
      <s-button slot="secondary-actions" href="/app/whatsapp/numbers">Manage numbers</s-button>

      {!available && <s-banner tone="info">WhatsApp is being set up for ChatFlow. You'll be able to connect numbers here soon.</s-banner>}

      <SetupGuide
        storageKey="chatflow.whatsapp.setupGuide"
        description="Answer WhatsApp messages from the same inbox as live chat."
        items={[
          {
            id: "connect", title: "Connect your WhatsApp Business number", complete: numbers.length > 0,
            description: "Sign in with Facebook to pick your WhatsApp Business account and number, or connect it with IDs from WhatsApp Manager.",
            primaryButton: { content: "Connect a number", props: { href: "/app/whatsapp/numbers" } },
          },
          {
            id: "reply", title: "Reply to a WhatsApp message", complete: replied,
            description: "Customer messages land in your ChatFlow inbox next to live chats. Replies go out from the number they wrote to.",
            primaryButton: { content: "Open inbox", props: { onClick: () => void openInbox() } },
          },
          {
            id: "analytics", title: "See how WhatsApp is performing", complete: false,
            description: "Track conversations, reply times and delivery in Shopify Analytics.",
            primaryButton: { content: "View analytics", props: { href: "/app/whatsapp/analytics" } },
          },
        ]}
      />

      <MetricsAtAGlance label="WhatsApp analytics" cards={WHATSAPP_GLANCE} detailsHref="/app/whatsapp/analytics" />

      <s-section heading="Numbers">
        <s-button slot="secondary-actions" href="/app/whatsapp/numbers">Manage</s-button>
        {numbers.length === 0 ? (
          <s-paragraph>No numbers connected yet.</s-paragraph>
        ) : (
          <s-stack gap="small">
            {numbers.map((n, i) => (
              <s-stack key={n.phoneNumberId} gap="small">
                {i > 0 && <s-divider />}
                <s-stack direction="inline" justifyContent="space-between" alignItems="center">
                  <s-stack gap="none">
                    <s-text type="strong">{n.displayPhoneNumber ?? n.phoneNumberId}</s-text>
                    {n.verifiedName && <s-text color="subdued">{n.verifiedName}</s-text>}
                  </s-stack>
                  <s-badge tone="success">Connected</s-badge>
                </s-stack>
              </s-stack>
            ))}
          </s-stack>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
