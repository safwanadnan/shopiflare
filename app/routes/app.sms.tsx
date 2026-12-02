import type { HeadersFunction } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authOnlyLoader } from "../services/admin-page.server";

export const loader = authOnlyLoader;

export default function ComingSoon() {
  return (
    <s-page heading="SMS">
      <s-section>
        <s-stack gap="base" alignItems="center" paddingBlock="large">
          <s-badge>Coming soon</s-badge>
          <s-heading>SMS is on the way</s-heading>
          <s-paragraph>Send order updates and cash-on-delivery confirmations by text message, with delivery and reply analytics alongside your other channels.</s-paragraph>
          <s-button href="/app">Back to ChatFlow</s-button>
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
