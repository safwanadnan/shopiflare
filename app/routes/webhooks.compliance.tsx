import type { ActionFunctionArgs } from "react-router";
import { getDb } from "../db.server";
import { shopifyGdprRequests } from "../db/schema";
import { verifyShopifyWebhook } from "../services/shopify-webhook-auth.server";
import { deleteShopMessages } from "../services/chat.server";
import { deleteShopInboxAccess } from "../services/inbox-auth.server";
import { deleteShopWhatsApp } from "../services/whatsapp.server";
import { redactEmailData } from "../services/email/email.server";

const complianceTopics = ["customers/data_request", "customers/redact", "shop/redact"];

export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env;
  const { topic, shop, payload } = await verifyShopifyWebhook(request, env, complianceTopics);
  const deliveryId = request.headers.get("x-shopify-event-id") || request.headers.get("x-shopify-webhook-id");
  if (!deliveryId || !/^[a-z0-9-]{1,128}$/i.test(deliveryId)) {
    return new Response("Missing or invalid webhook ID", { status: 400 });
  }

  const db = getDb(env);
  // shortcut: chats are keyed by anonymous visitor ids, not customer ids, so chat needs no customers/* lookup yet.
  if (topic === "customers/redact") {
    const customer = (payload.customer ?? {}) as { id?: unknown; email?: unknown };
    await redactEmailData(db, shop, { id: Number(customer.id), email: typeof customer.email === "string" ? customer.email : undefined });
  }
  if (topic === "shop/redact") {
    await redactEmailData(db, shop);
    await deleteShopMessages(db, shop);
    await deleteShopInboxAccess(db, shop);
    await deleteShopWhatsApp(db, shop, { contacts: true });
  }

  // Keep the intake independent of the Shop row, which may already be gone.
  await db.insert(shopifyGdprRequests).values({
    id: [shop, topic, deliveryId].join(":"),
    shopDomain: shop,
    topic,
    payload,
  }).onConflictDoNothing({ target: shopifyGdprRequests.id });

  return new Response(null, { status: 204 });
};
