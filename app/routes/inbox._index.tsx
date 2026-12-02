import { useEffect, useRef, useState } from "react";
import type { ActionFunctionArgs, LinksFunction, LoaderFunctionArgs, MetaFunction } from "react-router";
import { Form, Link, redirect, useFetcher, useLoaderData, useRevalidator } from "react-router";
import { eq } from "drizzle-orm";
import { getDb } from "../db.server";
import { shops } from "../db/schema";
import { destroySession, getInboxIdentity, isSameOrigin } from "../services/inbox-auth.server";
import { isConversationId, listContacts, listConversations, listMessages, parseBody, sendMessage } from "../services/chat.server";
import { getContact, listAccounts, replyWindowOpen, sendWhatsAppText, WhatsAppError, type WhatsAppEnv } from "../services/whatsapp.server";
import { publishMessage } from "../services/realtime.server";
import styles from "../styles/inbox.css?url";

export const links: LinksFunction = () => [
  { rel: "stylesheet", href: styles },
  { rel: "icon", href: "/chatflow-favicon.svg", type: "image/svg+xml" },
];
export const meta: MetaFunction = () => [{ title: "ChatFlow inbox" }, { name: "robots", content: "noindex" }];

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const db = getDb(context.cloudflare.env);
  const identity = await getInboxIdentity(db, request);
  const url = new URL(request.url);
  if (!identity) return { signedIn: false as const, expired: url.searchParams.has("expired") };

  const selected = url.searchParams.get("c");
  const active = isConversationId(selected) ? selected : null;
  const [shop, latest, messages] = await Promise.all([
    db.query.shops.findFirst({ where: eq(shops.shopifyDomain, identity.shop), columns: { name: true } }),
    listConversations(db, identity.shop),
    active ? listMessages(db, identity.shop, active) : Promise.resolve([]),
  ]);
  const contacts = new Map((await listContacts(db, identity.shop, latest.map((c) => c.conversation))).map((c) => [c.conversation, c]));
  const conversations = latest.map((c) => {
    const contact = contacts.get(c.conversation);
    return { ...c, channel: contact?.channel ?? "web", contactName: contact?.name ?? null, phone: contact?.externalId ?? null };
  });
  const contact = active ? (contacts.get(active) ?? (await getContact(db, identity.shop, active))) : undefined;
  const numbers = contact ? await listAccounts(db, identity.shop) : [];
  const thread = active
    ? {
        channel: contact?.channel ?? "web",
        contactName: contact?.name ?? null,
        phone: contact?.externalId ?? null,
        canReply: !contact || replyWindowOpen(contact.lastInboundAt),
        // Which of the store's numbers the customer wrote to, when it has several.
        via: contact ? numbers.find((n) => n.phoneNumberId === contact.accountId)?.displayPhoneNumber ?? "a disconnected number" : null,
        manyNumbers: numbers.length > 1,
      }
    : null;
  return { signedIn: true as const, shopName: shop?.name || identity.shop, active, conversations, messages, thread };
};

export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env;
  if (!isSameOrigin(request, env.INBOX_URL)) return new Response("Forbidden", { status: 403 });
  const db = getDb(env);
  const form = await request.formData();

  if (form.get("intent") === "sign-out") {
    return redirect("/inbox", { headers: { "Set-Cookie": await destroySession(db, request) } });
  }

  const identity = await getInboxIdentity(db, request);
  if (!identity) return new Response("Unauthorized", { status: 401 });
  const conversation = form.get("conversation");
  const body = parseBody(form.get("body"));
  if (!isConversationId(conversation) || !body) return Response.json({ error: "Invalid message" }, { status: 400 });
  let message;
  if (await getContact(db, identity.shop, conversation)) {
    try {
      message = await sendWhatsAppText(env as WhatsAppEnv, db, identity.shop, conversation, body);
    } catch (error) {
      if (error instanceof WhatsAppError) return { ok: false as const, error: error.message };
      throw error;
    }
  } else {
    message = await sendMessage(db, identity.shop, conversation, "agent", body);
  }
  context.cloudflare.ctx.waitUntil(publishMessage(env, identity.shop, message));
  return { ok: true as const };
};

const visitorName = (id: string) => `Visitor ${id.slice(0, 6).toUpperCase()}`;
type Person = { conversation: string; channel: string; contactName: string | null; phone: string | null };
const displayName = (c: Person) => (c.channel === "whatsapp" ? c.contactName || `+${c.phone}` : visitorName(c.conversation));
const STATUS: Record<string, string> = { sent: "Sent", delivered: "Delivered", read: "Read", failed: "Not delivered" };
const time = (ms: number) => {
  const date = new Date(ms);
  return Date.now() - ms < 86_400_000
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
};

// Live updates: the socket pushes each new message and we refetch. If it drops, reconnect with
// backoff and refresh every 15s meanwhile, so nothing is missed.
function useLive(onMessage: () => void) {
  const [live, setLive] = useState(false);
  const callback = useRef(onMessage);
  callback.current = onMessage;
  useEffect(() => {
    let socket: WebSocket | null = null;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout>;
    let closed = false;
    const fallback = setInterval(() => { if (!socket || socket.readyState !== WebSocket.OPEN) callback.current(); }, 15_000);
    const ping = setInterval(() => socket?.readyState === WebSocket.OPEN && socket.send("ping"), 30_000);
    const connect = () => {
      socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/inbox/ws`);
      socket.onopen = () => { retry = 0; setLive(true); callback.current(); };
      socket.onmessage = (event) => { if (event.data !== "pong") callback.current(); };
      socket.onclose = () => {
        setLive(false);
        if (!closed) timer = setTimeout(connect, Math.min(30_000, 1000 * 2 ** retry++));
      };
    };
    connect();
    return () => { closed = true; clearTimeout(timer); clearInterval(fallback); clearInterval(ping); socket?.close(); };
  }, []);
  return live;
}

export default function Inbox() {
  const data = useLoaderData<typeof loader>();
  if (!data.signedIn) return <SignedOut expired={data.expired} />;
  return <InboxView {...data} />;
}

function SignedOut({ expired }: { expired: boolean }) {
  return (
    <main className="gate">
      <div className="gate-card">
        <img src="/chatflow-logo.svg" alt="ChatFlow" />
        <h1>{expired ? "This sign-in link has expired" : "Open your inbox from Shopify"}</h1>
        <p>In Shopify Admin, open the ChatFlow app and choose Open inbox. We'll sign you in here.</p>
        <p>Sign-in links work once and expire after a minute.</p>
      </div>
    </main>
  );
}

function InboxView({ shopName, active, conversations, messages, thread }: Extract<ReturnType<typeof useLoaderData<typeof loader>>, { signedIn: true }>) {
  const revalidator = useRevalidator();
  const live = useLive(() => { if (revalidator.state === "idle") void revalidator.revalidate(); });
  const fetcher = useFetcher<typeof action>();
  const sendError = fetcher.state === "idle" && fetcher.data && "error" in fetcher.data ? fetcher.data.error : null;
  const [draft, setDraft] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const waiting = conversations.filter((c) => c.sender === "visitor").length;

  useEffect(() => { document.title = waiting ? `(${waiting}) ChatFlow inbox` : "ChatFlow inbox"; }, [waiting]);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [messages.length, active]);

  const send = () => {
    const body = draft.trim();
    if (!body || !active) return;
    void fetcher.submit({ conversation: active, body }, { method: "POST" });
    setDraft("");
  };

  return (
    <div className={`inbox${active ? " has-thread" : ""}`}>
      <aside className="sidebar" aria-label="Conversations">
        <div className="sidebar-head">
          <img src="/chatflow-logo.svg" alt="ChatFlow" />
        </div>
        <div className="shop">
          <p className="shop-name">{shopName}</p>
          <span className={`status${live ? " live" : ""}`}>{live ? "Live" : "Reconnecting…"}</span>
        </div>
        <ul className="list">
          {conversations.length === 0 && (
            <li className="empty">No conversations yet. Enable the ChatFlow embed in your theme editor.</li>
          )}
          {conversations.map((c) => (
            <li key={c.conversation}>
              <Link className="row" to={`?c=${c.conversation}`} aria-current={c.conversation === active ? "page" : undefined}>
                <span className="row-top">
                  {c.sender === "visitor" && <span className="dot" role="img" aria-label="Awaiting reply" />}
                  <span className="row-name">{displayName(c)}</span>
                  {c.channel === "whatsapp" && <span className="channel">WhatsApp</span>}
                  <span className="row-time">{time(c.createdAt)}</span>
                </span>
                <p className="row-preview">{c.sender === "agent" ? "You: " : ""}{c.body}</p>
              </Link>
            </li>
          ))}
        </ul>
        <div className="sidebar-foot">
          <Link className="signout" to="/inbox/channels">Channels</Link>
          <Form method="post">
            <button className="signout" name="intent" value="sign-out">Sign out</button>
          </Form>
        </div>
      </aside>

      <main className="thread">
        {!active ? (
          <div className="placeholder">
            <h1>Select a conversation</h1>
            <p>New messages appear here as shoppers send them.</p>
          </div>
        ) : (
          <>
            <header className="thread-head">
              <Link className="back" to=".">Back</Link>
              <h1>{thread && displayName({ conversation: active, ...thread })}</h1>
              {thread?.channel === "whatsapp" && (
                <span className="channel">WhatsApp · +{thread.phone}{thread.manyNumbers ? ` · to ${thread.via}` : ""}</span>
              )}
            </header>
            <div className="messages" role="log" aria-live="polite">
              {messages.map((m) => (
                <div key={m.id} className={`msg ${m.sender}`}>
                  <div className="bubble">{m.body}</div>
                  <div className={`meta${m.status === "failed" ? " failed" : ""}`}>
                    {m.sender === "agent" ? "You" : thread?.channel === "whatsapp" ? "Customer" : "Visitor"} · {time(m.createdAt)}
                    {m.sender === "agent" && m.status ? ` · ${STATUS[m.status] ?? m.status}` : ""}
                    {m.status === "failed" && m.error ? ` (${m.error})` : ""}
                  </div>
                </div>
              ))}
              <div ref={end} />
            </div>
            {sendError && <p className="notice error" role="alert">{sendError}</p>}
            {thread && !thread.canReply ? (
              <p className="notice">
                WhatsApp only allows replies within 24 hours of the customer's last message. You can reply again once they message you.
              </p>
            ) : (
            <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
              <textarea
                aria-label="Reply"
                placeholder="Write a reply…"
                rows={1}
                maxLength={2000}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
                }}
              />
              <button className="send" type="submit" disabled={!draft.trim()}>Send</button>
            </form>
            )}
          </>
        )}
      </main>
    </div>
  );
}
