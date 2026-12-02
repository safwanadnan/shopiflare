import type { HeadersFunction } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authOnlyLoader } from "../services/admin-page.server";
import { AnalyticsBento } from "../components/analytics";
import { EMAIL_BENTO } from "../components/analytics-cards";

export const loader = authOnlyLoader;

export default function Analytics() {
  return (
    <s-page heading="Email analytics" inlineSize="large">
      <s-paragraph>Sends, engagement, bounces and the orders your emails bring in.</s-paragraph>
      <AnalyticsBento cards={EMAIL_BENTO} />
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
