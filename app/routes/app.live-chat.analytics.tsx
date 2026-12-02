import type { HeadersFunction } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authOnlyLoader } from "../services/admin-page.server";
import { AnalyticsBento } from "../components/analytics";
import { LIVE_CHAT_BENTO } from "../components/analytics-cards";

export const loader = authOnlyLoader;

export default function Analytics() {
  return (
    <s-page heading="Live chat analytics" inlineSize="large">
      <s-paragraph>Chats started on your store and how quickly they get a reply.</s-paragraph>
      <AnalyticsBento cards={LIVE_CHAT_BENTO} />
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
