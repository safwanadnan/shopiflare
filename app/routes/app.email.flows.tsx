import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getShopify } from "../shopify.server";

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  await getShopify(context.cloudflare.env).authenticate.admin(request);
  return null;
};

// shortcut: the flow builder isn't built yet; this lists the planned automations so the section matches Judge.me's layout.
const FLOWS: [string, string, string][] = [
  ["Welcome email", "Greet new subscribers and convert them with a discount", "Subscribed"],
  ["Post-purchase thank you", "Thank customers and encourage repeat purchases", "Placed order"],
  ["Browse abandoned", "Recover shoppers who view a product and leave without adding it to cart", "Product viewed"],
  ["Abandoned cart", "Recover shoppers who fill a cart and leave before checkout", "Cart abandoned"],
  ["Abandoned checkout", "Recover lost sales when customers abandon checkout", "Abandoned checkout"],
  ["Winback", "Re-engage customers who haven't ordered in a while", "Customer inactive"],
  ["Product recommendation", "Recommend products your customers don't own yet, after their order", "Placed order"],
  ["Back in stock", "Bring customers back the moment a sold-out item returns", "Restock alert"],
  ["Birthday", "Celebrate customers on their birthday with a treat", "Birthday"],
];

export default function Flows() {
  return (
    <s-page heading="Flows">
      <s-button slot="primary-action" variant="primary" disabled>Create flow</s-button>
      <s-paragraph>
        Automated emails. Each flow sends a sequence to customers automatically, based on what they do in your store: like viewing a
        product, subscribing, or placing an order.
      </s-paragraph>
      <s-section padding="none">
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Flow</s-table-header>
            <s-table-header>Trigger</s-table-header>
            <s-table-header format="numeric">Recipients (30 days)</s-table-header>
            <s-table-header format="currency">Revenue (30 days)</s-table-header>
            <s-table-header listSlot="secondary">Status</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {FLOWS.map(([name, description, trigger]) => (
              <s-table-row key={name}>
                <s-table-cell>
                  <s-stack gap="none">
                    <s-text type="strong">{name}</s-text>
                    <s-text color="subdued">{description}</s-text>
                  </s-stack>
                </s-table-cell>
                <s-table-cell>{trigger}</s-table-cell>
                <s-table-cell>—</s-table-cell>
                <s-table-cell>—</s-table-cell>
                <s-table-cell><s-badge>Coming soon</s-badge></s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
