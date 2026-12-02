import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getDb } from "../db.server";
import { getShopify } from "../shopify.server";
import { isConversationId, listMessages, parseBody, sendMessage } from "../services/chat.server";

// Storefront widget API, reached through the app proxy (/apps/chatflow/chat) so Shopify signs the shop.
// shortcut: the widget polls every few seconds (app proxies can't carry websockets); add a direct websocket if latency matters.

async function proxyShop(request: Request, env: Env) {
  const { session } = await getShopify(env).authenticate.public.appProxy(request);
  if (!session) throw new Response("App not installed", { status: 401 });
  return session.shop;
}

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env;
  const shop = await proxyShop(request, env);
  const url = new URL(request.url);
  const conversation = url.searchParams.get("conversation");
  if (!isConversationId(conversation)) return Response.json({ error: "Invalid conversation" }, { status: 400 });
  const messages = await listMessages(getDb(env), shop, conversation, Number(url.searchParams.get("after")) || 0);
  return Response.json({ messages }, { headers: { "Cache-Control": "no-store" } });
};

export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env;
  const shop = await proxyShop(request, env);
  const form = await request.formData();
  const conversation = form.get("conversation");
  const body = parseBody(form.get("body"));
  if (!isConversationId(conversation) || !body) return Response.json({ error: "Invalid message" }, { status: 400 });
  const message = await sendMessage(getDb(env), shop, conversation, "visitor", body);
  return Response.json({ message });
};
