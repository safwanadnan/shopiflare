import type { ActionFunctionArgs } from "react-router";
import { getDb } from "../db.server";
import { applyCustomerWebhook } from "../services/email/email.server";
import { verifyShopifyWebhook } from "../services/shopify-webhook-auth.server";

// Keeps email subscribers in step with Shopify customers and their marketing consent.
export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env;
  const { shop, topic, payload } = await verifyShopifyWebhook(request, env, ["customers/create", "customers/update", "customers/delete"]);
  await applyCustomerWebhook(getDb(env), shop, topic, payload);
  return new Response(null, { status: 204 });
};
