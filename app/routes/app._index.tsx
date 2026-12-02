import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useNavigate } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getShopify } from "../shopify.server";
import { openInbox } from "../components/open-inbox";

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  await getShopify(context.cloudflare.env).authenticate.admin(request);
  return null;
};

type SubApp = { title: string; icon: "chat" | "email" | "phone" | "phone-out"; body: string; status: "active" | "new" | "soon"; open?: () => void };

// ChatFlow is five apps in one; each opens its own section with its own navigation.
export default function Home() {
  const navigate = useNavigate();
  const apps: SubApp[] = [
    { title: "Live chat", icon: "chat", body: "Chat with shoppers in real time from your storefront.", status: "active", open: () => navigate("/app/live-chat") },
    { title: "WhatsApp", icon: "chat", body: "Answer WhatsApp messages from your inbox. Connect one or more business numbers.", status: "active", open: () => void openInbox("channels") },
    { title: "Email", icon: "email", body: "Campaigns, automated flows and sign-up popups that drive repeat sales.", status: "new", open: () => navigate("/app/email") },
    { title: "SMS", icon: "phone", body: "Order updates and COD confirmations by text message.", status: "soon" },
    { title: "Robocalls", icon: "phone-out", body: "Automated voice calls to confirm cash-on-delivery orders.", status: "soon" },
  ];

  return (
    <s-page heading="ChatFlow">
      <s-button slot="primary-action" onClick={() => void openInbox()}>Open inbox</s-button>
      <s-grid gridTemplateColumns="repeat(auto-fill, minmax(260px, 1fr))" gap="base">
        {apps.map((app) => {
          const content = (
            <s-stack gap="base">
              <s-stack direction="inline" justifyContent="space-between" alignItems="center">
                <s-box padding="small-200" background="subdued" borderRadius="base"><s-icon type={app.icon} /></s-box>
                {app.status === "soon" ? <s-badge>Coming soon</s-badge> : app.status === "new" ? <s-badge tone="info">New</s-badge> : <s-badge tone="success">Active</s-badge>}
              </s-stack>
              <s-stack gap="small-200">
                <s-heading>{app.title}</s-heading>
                <s-text color="subdued">{app.body}</s-text>
              </s-stack>
            </s-stack>
          );
          return app.open ? (
            <s-clickable key={app.title} onClick={app.open} padding="base" border="base" borderRadius="base" background="base" accessibilityLabel={`Open ${app.title}`}>
              {content}
            </s-clickable>
          ) : (
            <s-box key={app.title} padding="base" border="base" borderRadius="base" background="base">{content}</s-box>
          );
        })}
      </s-grid>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
