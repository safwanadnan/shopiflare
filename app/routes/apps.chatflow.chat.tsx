import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getDb } from "../db.server";
import { getShopify } from "../shopify.server";
import { isConversationId, isWebConversation, listMessages, parseBody, sendMessage } from "../services/chat.server";
import { messageActivity } from "../services/chat-analytics.server";
import { publishMessage, signWidgetToken } from "../services/realtime.server";

// Storefront widget API, reached through the app proxy (/apps/chatflow/chat) so Shopify signs the shop.
// The shop always comes from that signature, never from the request body or query.

async function proxyShop(request: Request, env: Env) {
  const { session } = await getShopify(env).authenticate.public.appProxy(request);
  if (!session) throw new Response("App not installed", { status: 401 });
  return session.shop;
}

const tooMany = () => Response.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "60" } });

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env;
  const shop = await proxyShop(request, env);
  const url = new URL(request.url);
  const conversation = url.searchParams.get("conversation");
  if (!isConversationId(conversation)) return Response.json({ error: "Invalid conversation" }, { status: 400 });
  if (!(await env.CHAT_READ_LIMIT.limit({ key: `${shop}:${conversation}` })).success) return tooMany();
  const db = getDb(env);
  if (!(await isWebConversation(db, shop, conversation))) return Response.json({ error: "Invalid conversation" }, { status: 400 });

  const messages = await listMessages(db, shop, conversation, Number(url.searchParams.get("after")) || 0);
  const socket = {
    url: `${new URL(env.SHOPIFY_APP_URL).origin.replace(/^http/, "ws")}/widget/ws`,
    token: await signWidgetToken(env.SHOPIFY_API_SECRET, shop, conversation),
  };
  return Response.json({ messages, socket }, { headers: { "Cache-Control": "no-store" } });
};

export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env;
  const shop = await proxyShop(request, env);
  const form = await request.formData();
  const conversation = form.get("conversation");
  const body = parseBody(form.get("body"));
  if (!isConversationId(conversation) || !body) return Response.json({ error: "Invalid message" }, { status: 400 });
  const [perChat, perShop] = await Promise.all([
    env.CHAT_SEND_LIMIT.limit({ key: `${shop}:${conversation}` }),
    env.SHOP_SEND_LIMIT.limit({ key: shop }),
  ]);
  if (!perChat.success || !perShop.success) return tooMany();
  const db = getDb(env);
  if (!(await isWebConversation(db, shop, conversation))) return Response.json({ error: "Invalid conversation" }, { status: 400 });

  const message = await sendMessage(db, shop, conversation, "visitor", body);
  context.cloudflare.ctx.waitUntil(Promise.all([publishMessage(env, shop, message), messageActivity(env, db, shop, message)]));
  return Response.json({ message });
};
