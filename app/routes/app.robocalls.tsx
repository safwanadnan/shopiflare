import type { HeadersFunction } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authOnlyLoader } from "../services/admin-page.server";

export const loader = authOnlyLoader;

export default function ComingSoon() {
  return (
    <s-page heading="Robocalls">
      <s-section>
        <s-stack gap="base" alignItems="center" paddingBlock="large">
          <s-badge>Coming soon</s-badge>
          <s-heading>Robocalls is on the way</s-heading>
          <s-paragraph>Confirm cash-on-delivery orders with automated voice calls, and see confirmation rates next to your other channels.</s-paragraph>
          <s-button href="/app">Back to ChatFlow</s-button>
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
