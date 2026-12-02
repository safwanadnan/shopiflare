import type { ActionFunctionArgs } from "react-router";
import { uninstallShopifyCredentials } from "../services/shopify-auth-state.server";
import { verifyShopifyWebhook } from "../services/shopify-webhook-auth.server";
import { getDb } from "../db.server";
import { deleteShopInboxAccess } from "../services/inbox-auth.server";
import { deleteShopWhatsApp } from "../services/whatsapp.server";

export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env;
  const { shop } = await verifyShopifyWebhook(request, env, ["app/uninstalled"]);
  await uninstallShopifyCredentials(env, shop, request.headers.get("x-shopify-triggered-at"));
  // Sign everyone out of the standalone inbox; a reinstall goes through Open inbox again.
  await deleteShopInboxAccess(getDb(env), shop);
  // Forget its WhatsApp tokens too; reinstalling means connecting the numbers again.
  await deleteShopWhatsApp(getDb(env), shop);
  return new Response(null, { status: 204 });
};
