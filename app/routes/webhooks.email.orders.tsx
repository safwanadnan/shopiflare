import type { ActionFunctionArgs } from "react-router";
import { attributeOrder } from "../services/email/email.server";
import { verifyShopifyWebhook } from "../services/shopify-webhook-auth.server";

// Credits orders to the email click that led to them.
export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env;
  const { shop, payload } = await verifyShopifyWebhook(request, env, ["orders/create"]);
  await attributeOrder(env, shop, payload);
  return new Response(null, { status: 204 });
};
