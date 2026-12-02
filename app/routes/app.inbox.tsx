import { useEffect } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Link, useFetcher, useLoaderData, useRevalidator } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { isConversationId, listConversations, listMessages, parseBody, sendMessage } from "../services/chat.server";

const POLL_MS = 3000;

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session } = await getShopify(env).authenticate.admin(request);
  const db = getDb(env);
  const selected = new URL(request.url).searchParams.get("c");
  const active = isConversationId(selected) ? selected : null;
  return {
    active,
    conversations: await listConversations(db, session.shop),
    messages: active ? await listMessages(db, session.shop, active) : [],
  };
};

export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session } = await getShopify(env).authenticate.admin(request);
  const form = await request.formData();
  const conversation = form.get("conversation");
  const body = parseBody(form.get("body"));
  if (!isConversationId(conversation) || !body) {
    return Response.json({ error: "Invalid message" }, { status: 400 });
  }
  await sendMessage(getDb(env), session.shop, conversation, "agent", body);
  return { ok: true };
};

export default function Inbox() {
  const { active, conversations, messages } = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const fetcher = useFetcher();

  // shortcut: polling, same as the storefront widget; swap for a websocket if inbox volume grows
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible" && revalidator.state === "idle") void revalidator.revalidate();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [revalidator]);

  return (
    <s-page heading="Live chat inbox" inlineSize="large">
      <s-grid gridTemplateColumns="1fr 2fr" gap="base">
        <s-section heading="Conversations">
          {conversations.length === 0 && (
            <s-paragraph>No conversations yet. Enable the ChatFlow embed in your theme editor.</s-paragraph>
          )}
          <s-stack gap="small-200">
            {conversations.map((c) => (
              <Link key={c.conversation} to={`?c=${c.conversation}`} style={{ color: "inherit", textDecoration: "none" }}>
                <s-box padding="small" borderRadius="base" background={c.conversation === active ? "strong" : "subdued"}>
                  <s-text type="strong">Visitor {c.conversation.slice(0, 8)}</s-text>
                  {c.sender === "visitor" && <s-badge tone="info">New</s-badge>}
                  <s-paragraph>{c.body.slice(0, 80)}</s-paragraph>
                </s-box>
              </Link>
            ))}
          </s-stack>
        </s-section>

        <s-section heading={active ? `Visitor ${active.slice(0, 8)}` : "Chat"}>
          {!active ? (
            <s-paragraph>Select a conversation</s-paragraph>
          ) : (
            <s-stack gap="base">
              <s-stack gap="small-200">
                {messages.map((m) => (
                  <s-box
                    key={m.id}
                    padding="small"
                    borderRadius="base"
                    background={m.sender === "agent" ? "strong" : "subdued"}
                  >
                    <s-text color="subdued">
                      {m.sender === "agent" ? "You" : "Visitor"} · {new Date(m.createdAt).toLocaleTimeString()}
                    </s-text>
                    <s-paragraph>{m.body}</s-paragraph>
                  </s-box>
                ))}
              </s-stack>
              <fetcher.Form
                method="POST"
                onSubmit={(ev) => {
                  ev.preventDefault();
                  const form = ev.currentTarget;
                  void fetcher.submit(new FormData(form), { method: "POST" });
                  form.reset();
                }}
              >
                <input type="hidden" name="conversation" value={active} />
                <s-stack gap="small-200">
                  <s-text-area label="Reply" name="body" rows={3} required />
                  <s-button type="submit" variant="primary" {...(fetcher.state !== "idle" ? { loading: true } : {})}>
                    Send
                  </s-button>
                </s-stack>
              </fetcher.Form>
            </s-stack>
          )}
        </s-section>
      </s-grid>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
