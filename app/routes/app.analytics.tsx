import type { HeadersFunction } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authOnlyLoader } from "../services/admin-page.server";
import { AnalyticsBento } from "../components/analytics";
import { HOME_BENTO } from "../components/analytics-cards";

export const loader = authOnlyLoader;

export default function Analytics() {
  return (
    <s-page heading="Analytics" inlineSize="large">
      <s-paragraph>How shoppers reach you across live chat, WhatsApp and email.</s-paragraph>
      <AnalyticsBento cards={HOME_BENTO} />
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
