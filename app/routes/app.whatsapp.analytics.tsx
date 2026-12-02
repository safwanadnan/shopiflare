import type { HeadersFunction } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authOnlyLoader } from "../services/admin-page.server";
import { AnalyticsBento } from "../components/analytics";
import { WHATSAPP_BENTO } from "../components/analytics-cards";

export const loader = authOnlyLoader;

export default function Analytics() {
  return (
    <s-page heading="WhatsApp analytics" inlineSize="large">
      <s-paragraph>Conversations, replies and delivery across your WhatsApp numbers.</s-paragraph>
      <AnalyticsBento cards={WHATSAPP_BENTO} />
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
