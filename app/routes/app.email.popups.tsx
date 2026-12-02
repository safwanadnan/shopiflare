import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getShopify } from "../shopify.server";

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  await getShopify(context.cloudflare.env).authenticate.admin(request);
  return null;
};

export default function Popups() {
  return (
    <s-page heading="Sign-up popup">
      <s-paragraph>Capture email subscribers from your storefront.</s-paragraph>
      <s-section>
        <s-stack gap="base" alignItems="center">
          <s-heading>Sign-up popups are coming soon</s-heading>
          <s-paragraph>Grow your list with a popup on your store that offers a discount for subscribing. New subscribers will land in Subscribers and can get your Welcome flow.</s-paragraph>
          <s-badge>Coming soon</s-badge>
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
