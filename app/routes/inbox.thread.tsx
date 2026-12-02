import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getDb } from "../db.server";
import { getInboxIdentity, isSameOrigin } from "../services/inbox-auth.server";
import { isConversationId, parseBody, sendMessage } from "../services/chat.server";
import { loadThread } from "../services/inbox.server";
import { getContact, sendWhatsAppText, WhatsAppError, type WhatsAppEnv } from "../services/whatsapp.server";
import { messageActivity } from "../services/chat-analytics.server";
import { publishMessage } from "../services/realtime.server";

// JSON endpoint behind the inbox: GET ?c= loads one conversation, POST sends a reply.
// Kept apart from the page loader so opening a conversation doesn't reload the whole list.
export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const db = getDb(context.cloudflare.env);
  const identity = await getInboxIdentity(db, request);
  if (!identity) return Response.json({ error: "Signed out" }, { status: 401 });
  const conversation = new URL(request.url).searchParams.get("c");
  if (!isConversationId(conversation)) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json(await loadThread(db, identity.shop, conversation));
};

export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env;
  if (!isSameOrigin(request, env.INBOX_URL)) return new Response("Forbidden", { status: 403 });
  const db = getDb(env);
  const identity = await getInboxIdentity(db, request);
  if (!identity) return Response.json({ ok: false, error: "You're signed out. Open the inbox from Shopify again." }, { status: 401 });
  const form = await request.formData();
  const conversation = form.get("conversation");
  const body = parseBody(form.get("body"));
  if (!isConversationId(conversation) || !body) return Response.json({ ok: false, error: "Invalid message" }, { status: 400 });
  let message;
  if (await getContact(db, identity.shop, conversation)) {
    try {
      message = await sendWhatsAppText(env as WhatsAppEnv, db, identity.shop, conversation, body);
    } catch (error) {
      if (error instanceof WhatsAppError) return Response.json({ ok: false, error: error.message });
      throw error;
    }
  } else {
    message = await sendMessage(db, identity.shop, conversation, "agent", body);
  }
  context.cloudflare.ctx.waitUntil(Promise.all([publishMessage(env, identity.shop, message), messageActivity(env, db, identity.shop, message)]));
  return Response.json({ ok: true, message });
};
