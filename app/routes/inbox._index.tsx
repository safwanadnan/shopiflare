import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ActionFunctionArgs, LinksFunction, LoaderFunctionArgs, MetaFunction, ShouldRevalidateFunction } from "react-router";
import { Form, Link, redirect, useLoaderData, useNavigate, useRevalidator, useSearchParams } from "react-router";
import { eq } from "drizzle-orm";
import { getDb } from "../db.server";
import { shops } from "../db/schema";
import { destroySession, getInboxIdentity, isSameOrigin } from "../services/inbox-auth.server";
import { isConversationId, listContacts, listConversations } from "../services/chat.server";
import { loadThread } from "../services/inbox.server";
import styles from "../styles/inbox.css?url";

export const links: LinksFunction = () => [
  { rel: "stylesheet", href: styles },
  { rel: "icon", href: "/chatflow-favicon.svg", type: "image/svg+xml" },
  { rel: "preload", href: "/fonts/instrument-sans.woff2", as: "font", type: "font/woff2", crossOrigin: "anonymous" },
];
export const meta: MetaFunction = () => [{ title: "ChatFlow inbox" }, { name: "robots", content: "noindex" }];

// The page loader returns the conversation list (plus the open thread on first paint). Switching
// conversations only changes ?c=, which must not refetch the list: threads come from /inbox/thread.
export const shouldRevalidate: ShouldRevalidateFunction = ({ currentUrl, nextUrl, formMethod, defaultShouldRevalidate }) => {
  if (!formMethod && currentUrl.pathname === nextUrl.pathname && currentUrl.search !== nextUrl.search) return false;
  return defaultShouldRevalidate;
};

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const db = getDb(context.cloudflare.env);
  const identity = await getInboxIdentity(db, request);
  const url = new URL(request.url);
  if (!identity) return { signedIn: false as const, expired: url.searchParams.has("expired") };

  const selected = url.searchParams.get("c");
  const active = isConversationId(selected) ? selected : null;
  const [shop, latest, open] = await Promise.all([
    db.query.shops.findFirst({ where: eq(shops.shopifyDomain, identity.shop), columns: { name: true } }),
    listConversations(db, identity.shop),
    active ? loadThread(db, identity.shop, active) : Promise.resolve(null),
  ]);
  const contacts = new Map((await listContacts(db, identity.shop, latest.map((c) => c.conversation))).map((c) => [c.conversation, c]));
  const conversations = latest.map((c) => {
    const contact = contacts.get(c.conversation);
    return { ...c, channel: contact?.channel ?? "web", contactName: contact?.name ?? null, phone: contact?.externalId ?? null };
  });
  return { signedIn: true as const, shopName: shop?.name || identity.shop, active, conversations, open };
};

export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env;
  if (!isSameOrigin(request, env.INBOX_URL)) return new Response("Forbidden", { status: 403 });
  const db = getDb(env);
  const form = await request.formData();
  if (form.get("intent") === "sign-out") {
    return redirect("/inbox", { headers: { "Set-Cookie": await destroySession(db, request) } });
  }
  return new Response("Bad Request", { status: 400 });
};

type Data = Extract<ReturnType<typeof useLoaderData<typeof loader>>, { signedIn: true }>;
type Row = Data["conversations"][number];
type Msg = Pick<Row, "id" | "conversation" | "sender" | "body" | "createdAt" | "status" | "error"> & { pending?: boolean };
type ThreadData = { messages: Msg[]; thread: NonNullable<Data["open"]>["thread"] };
type Person = { conversation: string; channel: string; contactName: string | null; phone: string | null };

const visitorName = (id: string) => `Visitor ${id.slice(0, 6).toUpperCase()}`;
const displayName = (c: Person) => (c.channel === "whatsapp" ? c.contactName || `+${c.phone}` : visitorName(c.conversation));
const initials = (name: string) => (name.startsWith("+") ? "#" : name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase());
const STATUS: Record<string, string> = { sending: "Sending…", sent: "Sent", delivered: "Delivered", read: "Read", failed: "Not delivered" };
const time = (ms: number) => {
  const date = new Date(ms);
  return Date.now() - ms < 86_400_000
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
};
const day = (ms: number) => {
  const start = new Date().setHours(0, 0, 0, 0);
  if (ms >= start) return "Today";
  if (ms >= start - 86_400_000) return "Yesterday";
  return new Date(ms).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
};

const VIEWS = [
  { id: "all", label: "All conversations", icon: "inbox", match: () => true },
  { id: "waiting", label: "Waiting on you", icon: "clock", match: (c: Row) => c.sender === "visitor" },
  { id: "replied", label: "Replied", icon: "check", match: (c: Row) => c.sender === "agent" },
] as const;
const CHANNELS = [
  { id: "web", label: "Web chat", icon: "chat", match: (c: Row) => c.channel === "web" },
  { id: "whatsapp", label: "WhatsApp", icon: "whatsapp", match: (c: Row) => c.channel === "whatsapp" },
] as const;
const ALL_VIEWS = [...VIEWS, ...CHANNELS];

const ICONS: Record<string, ReactNode> = {
  inbox: <path d="M3 13h5l1.5 2.5h5L16 13h5M5.5 5h13L21 13v6H3v-6z" />,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  chat: <path d="M4 5h16v11H9l-5 4z" />,
  whatsapp: <><path d="M4 20l1.3-4A8.5 8.5 0 1 1 8.5 19z" /><path d="M9 9.5c0 3 2.5 5.5 5.5 5.5l1-1.5-2-1-1 1a3.5 3.5 0 0 1-2-2l1-1-1-2z" /></>,
  channels: <><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="6" r="2.5" /><circle cx="18" cy="18" r="2.5" /><path d="m8.2 10.9 7.6-3.8M8.2 13.1l7.6 3.8" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></>,
  out: <path d="M14 4h5v16h-5M10 8l-4 4 4 4M6 12h10" />,
  back: <path d="M15 5l-7 7 7 7" />,
  send: <path d="M5 12h13M13 6l6 6-6 6" />,
};
const Icon = ({ name }: { name: string }) => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {ICONS[name]}
  </svg>
);

// Live updates: the socket pushes each stored message (new ones and WhatsApp status changes), which we
// apply in place with no refetch. On (re)connect we catch up once; while it's down we refresh every 15s.
function useLive(onMessage: (m: Msg) => void, onCatchUp: () => void) {
  const [live, setLive] = useState(false);
  const handlers = useRef({ onMessage, onCatchUp });
  handlers.current = { onMessage, onCatchUp };
  useEffect(() => {
    let socket: WebSocket | null = null;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout>;
    let closed = false;
    const fallback = setInterval(() => { if (!socket || socket.readyState !== WebSocket.OPEN) handlers.current.onCatchUp(); }, 15_000);
    const ping = setInterval(() => socket?.readyState === WebSocket.OPEN && socket.send("ping"), 30_000);
    const connect = () => {
      socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/inbox/ws`);
      socket.onopen = () => { if (retry) handlers.current.onCatchUp(); retry = 0; setLive(true); };
      socket.onmessage = (event) => {
        if (event.data === "pong") return;
        try {
          const data = JSON.parse(event.data);
          if (data?.type === "message" && data.message) handlers.current.onMessage(data.message);
        } catch {
          handlers.current.onCatchUp();
        }
      };
      socket.onclose = () => {
        setLive(false);
        if (!closed) { retry++; timer = setTimeout(connect, Math.min(30_000, 500 * 2 ** retry)); }
      };
    };
    connect();
    return () => { closed = true; clearTimeout(timer); clearInterval(fallback); clearInterval(ping); socket?.close(); };
  }, []);
  return live;
}

// Pending (optimistic) messages stay after the stored ones until the server confirms them.
const withMessage = (messages: Msg[], m: Msg) => {
  const i = messages.findIndex((x) => x.id === m.id);
  if (i >= 0) return messages.map((x) => (x.id === m.id ? m : x));
  const stored = messages.filter((x) => !x.pending);
  return [...stored, m].sort((a, b) => a.id - b.id).concat(messages.filter((x) => x.pending));
};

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

function InboxView({ shopName, conversations, active: initialActive, open }: Data) {
  const revalidator = useRevalidator();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const selected = params.get("c");
  const active = selected && /^[0-9a-f-]{36}$/.test(selected) ? selected : null;

  const [rows, setRows] = useState(conversations);
  useEffect(() => setRows(conversations), [conversations]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const [threads, setThreads] = useState<Record<string, ThreadData>>(() => (initialActive && open ? { [initialActive]: open } : {}));
  const inflight = useRef(new Map<string, Promise<void>>());
  const [view, setView] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  const messagesEl = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);

  const loadThread = useCallback((c: string) => {
    const running = inflight.current.get(c);
    if (running) return running;
    const request = fetch(`/inbox/thread?c=${c}`, { headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (res.status === 401) return location.reload();
        if (!res.ok) return;
        const fresh: ThreadData = await res.json();
        setThreads((all) => ({ ...all, [c]: { ...fresh, messages: fresh.messages.concat(all[c]?.messages.filter((m) => m.pending) ?? []) } }));
      })
      .catch(() => undefined)
      .finally(() => inflight.current.delete(c));
    inflight.current.set(c, request);
    return request;
  }, []);
  const prefetch = (c: string) => { if (!threads[c]) void loadThread(c); };

  const apply = useCallback((m: Msg) => {
    setThreads((all) => (all[m.conversation] ? { ...all, [m.conversation]: { ...all[m.conversation]!, messages: withMessage(all[m.conversation]!.messages, m) } } : all));
    // A new conversation: its contact details come from the server.
    if (!rowsRef.current.some((r) => r.conversation === m.conversation)) {
      if (revalidator.state === "idle") void revalidator.revalidate();
      return;
    }
    setRows((list) => {
      const i = list.findIndex((r) => r.conversation === m.conversation);
      if (i < 0) return list;
      const row = list[i]!;
      if (m.id < row.id) return list;
      const next = { ...row, ...m };
      return m.id === row.id ? list.map((r, j) => (j === i ? next : r)) : [next, ...list.filter((_, j) => j !== i)];
    });
  }, [revalidator]);

  const catchUp = useCallback(() => {
    if (revalidator.state === "idle") void revalidator.revalidate();
    const c = new URLSearchParams(location.search).get("c");
    if (c) void loadThread(c);
  }, [revalidator, loadThread]);
  const live = useLive(apply, catchUp);

  // Show the cached thread at once, then refresh it in the background.
  useEffect(() => { if (active) { void loadThread(active); setSendError(null); } }, [active, loadThread]);

  const current = active ? threads[active] : undefined;
  const activeRow = rows.find((r) => r.conversation === active);
  const person: Person | null = current?.thread && active ? { conversation: active, ...current.thread } : activeRow ?? null;

  const counts = useMemo(() => Object.fromEntries(ALL_VIEWS.map((v) => [v.id, rows.filter(v.match).length])), [rows]);
  const viewDef = ALL_VIEWS.find((v) => v.id === view) ?? VIEWS[0];
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) => viewDef.match(r) && (!q || displayName(r).toLowerCase().includes(q) || r.body.toLowerCase().includes(q) || (r.phone ?? "").includes(q)));
  }, [rows, viewDef, query]);

  const waiting = counts.waiting ?? 0;
  useEffect(() => { document.title = waiting ? `(${waiting}) ChatFlow inbox` : "ChatFlow inbox"; }, [waiting]);

  const lastId = current?.messages.at(-1)?.id;
  useEffect(() => {
    const el = messagesEl.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [active, lastId, current?.messages.length]);

  const select = useCallback((c: string) => navigate(`?c=${c}`, { preventScrollReset: true }), [navigate]);

  // j/k or arrow keys move through the list; neighbours are prefetched so the next open is instant.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || target.closest("input, textarea, [contenteditable]")) return;
      if (e.key === "/") { e.preventDefault(); document.getElementById("inbox-search")?.focus(); return; }
      if (e.key === "r" && active) { e.preventDefault(); composer.current?.focus(); return; }
      const step = e.key === "j" || e.key === "ArrowDown" ? 1 : e.key === "k" || e.key === "ArrowUp" ? -1 : 0;
      if (!step || !visible.length) return;
      e.preventDefault();
      const i = visible.findIndex((r) => r.conversation === active);
      const next = visible[Math.min(visible.length - 1, Math.max(0, i + step))]!;
      select(next.conversation);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, active, select]);
  useEffect(() => {
    const i = visible.findIndex((r) => r.conversation === active);
    for (const r of [visible[i + 1], visible[i - 1], visible[i + 2], visible[i - 2]]) if (r && !threads[r.conversation]) void loadThread(r.conversation);
  }, [active, visible, threads, loadThread]);

  const send = async () => {
    const body = draft.trim();
    if (!body || !active) return;
    const c = active;
    const temp: Msg = { id: -Date.now(), conversation: c, sender: "agent", body, createdAt: Date.now(), status: "sending", error: null, pending: true };
    const drop = () => setThreads((all) => (all[c] ? { ...all, [c]: { ...all[c]!, messages: all[c]!.messages.filter((m) => m.id !== temp.id) } } : all));
    setThreads((all) => (all[c] ? { ...all, [c]: { ...all[c]!, messages: [...all[c]!.messages, temp] } } : all));
    setDraft("");
    setSendError(null);
    try {
      const res = await fetch("/inbox/thread", { method: "POST", body: new URLSearchParams({ conversation: c, body }) });
      const result = (await res.json().catch(() => null)) as { ok?: boolean; message?: Msg; error?: string } | null;
      drop();
      if (result?.ok && result.message) apply(result.message);
      else { setSendError(result?.error ?? "Couldn't send that message. Try again."); setDraft((d) => d || body); }
    } catch {
      drop();
      setSendError("You're offline. Your message wasn't sent.");
      setDraft((d) => d || body);
    }
  };

  const navItem = (v: (typeof ALL_VIEWS)[number]) => (
    <li key={v.id}>
      <button type="button" className="nav-item" aria-current={view === v.id ? "true" : undefined} onClick={() => setView(v.id)}>
        <Icon name={v.icon} />
        <span className="nav-label">{v.label}</span>
        <span className={`nav-count${v.id === "waiting" && counts.waiting ? " hot" : ""}`}>{counts[v.id]}</span>
      </button>
    </li>
  );

  return (
    <div className={`inbox${active ? " has-thread" : ""}`}>
      <nav className="rail" aria-label="App">
        <img className="rail-logo" src="/chatflow-favicon.svg" alt="ChatFlow" />
        <Link className="rail-btn" to="/inbox" aria-current="page" title="Inbox"><Icon name="inbox" /><span className="sr">Inbox</span></Link>
        <Link className="rail-btn" to="/inbox/channels" title="Channels"><Icon name="channels" /><span className="sr">Channels</span></Link>
        <span className="rail-spacer" />
        <span className={`rail-status${live ? " live" : ""}`} role="status" title={live ? "Live: new messages appear instantly" : "Reconnecting…"}>
          <span className="sr">{live ? "Live" : "Reconnecting"}</span>
        </span>
        <Form method="post">
          <button className="rail-btn" name="intent" value="sign-out" title="Sign out"><Icon name="out" /><span className="sr">Sign out</span></button>
        </Form>
      </nav>

      <aside className="nav" aria-label="Views">
        <header className="pane-head">
          <h1>Inbox</h1>
        </header>
        <p className="nav-shop" title={shopName}>{shopName}</p>
        <ul className="nav-list">{VIEWS.map(navItem)}</ul>
        <p className="nav-section">Channels</p>
        <ul className="nav-list">{CHANNELS.map(navItem)}</ul>
      </aside>

      <section className="list-pane" aria-label="Conversations">
        <header className="pane-head">
          <h2>{viewDef.label}</h2>
          <span className="pane-count">{visible.length} {visible.length === 1 ? "conversation" : "conversations"}</span>
        </header>
        <label className="search">
          <Icon name="search" />
          <input id="inbox-search" type="search" placeholder="Search name, number or message" value={query} onChange={(e) => setQuery(e.target.value)} />
          <kbd>/</kbd>
        </label>
        <div className="view-chips" role="group" aria-label="Views">
          {ALL_VIEWS.map((v) => (
            <button key={v.id} type="button" className="chip" aria-pressed={view === v.id} onClick={() => setView(v.id)}>{v.label} {counts[v.id]}</button>
          ))}
        </div>
        <ul className="list">
          {visible.length === 0 && (
            <li className="empty">
              {rows.length === 0 ? "No conversations yet. Turn on the ChatFlow embed in your theme editor to start chatting." : "Nothing here. Try another view or search."}
            </li>
          )}
          {visible.map((c) => {
            const name = displayName(c);
            return (
              <li key={c.conversation}>
                <Link
                  className={`row${c.sender === "visitor" ? " unread" : ""}`}
                  to={`?c=${c.conversation}`}
                  preventScrollReset
                  aria-current={c.conversation === active ? "page" : undefined}
                  onPointerEnter={() => prefetch(c.conversation)}
                  onFocus={() => prefetch(c.conversation)}
                  onPointerDown={() => prefetch(c.conversation)}
                >
                  <span className={`avatar ${c.channel}`} aria-hidden="true">{initials(name)}</span>
                  <span className="row-main">
                    <span className="row-top">
                      <span className="row-name">{name}</span>
                      <span className="row-time">{time(c.createdAt)}</span>
                    </span>
                    <span className="row-bottom">
                      <span className="row-preview">{c.sender === "agent" ? "You: " : ""}{c.body}</span>
                      {c.channel === "whatsapp" && <span className="row-channel" title="WhatsApp"><Icon name="whatsapp" /></span>}
                      {c.sender === "visitor" && <span className="dot" role="img" aria-label="Waiting on you" />}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </section>

      <main className="thread">
        {!active || !person ? (
          <div className="placeholder">
            <Icon name="chat" />
            <h2>{active ? "Conversation not found" : "No conversation selected"}</h2>
            <p>{active ? "It may have been removed." : "Pick one from the list. Use j and k to move between conversations."}</p>
          </div>
        ) : (
          <>
            <header className="thread-head">
              <Link className="back" to="." aria-label="Back to conversations"><Icon name="back" /></Link>
              <span className={`avatar ${person.channel}`} aria-hidden="true">{initials(displayName(person))}</span>
              <div className="thread-title">
                <h2>{displayName(person)}</h2>
                <p>
                  {person.channel === "whatsapp"
                    ? `WhatsApp · +${person.phone}${current?.thread.manyNumbers ? ` · to ${current.thread.via}` : ""}`
                    : "Web chat on your store"}
                </p>
              </div>
            </header>
            <div className="messages" ref={messagesEl} role="log" aria-live="polite" aria-busy={!current}>
              {!current && <div className="loading" aria-label="Loading messages"><span /><span /><span /></div>}
              {current?.messages.map((m, i, all) => {
                const prev = all[i - 1];
                const newDay = !prev || day(prev.createdAt) !== day(m.createdAt);
                return (
                  <Fragment key={m.id}>
                    {newDay && <div className="day"><span>{day(m.createdAt)}</span></div>}
                    <div className={`msg ${m.sender}${m.pending ? " pending" : ""}`}>
                      <div className="bubble">{m.body}</div>
                      <div className={`meta${m.status === "failed" ? " failed" : ""}`}>
                        {m.sender === "agent" ? "You" : person.channel === "whatsapp" ? "Customer" : "Visitor"} · {time(m.createdAt)}
                        {m.sender === "agent" && m.status ? ` · ${STATUS[m.status] ?? m.status}` : ""}
                        {m.status === "failed" && m.error ? ` (${m.error})` : ""}
                      </div>
                    </div>
                  </Fragment>
                );
              })}
            </div>
            {sendError && <p className="notice error" role="alert">{sendError}</p>}
            {current && !current.thread.canReply ? (
              <p className="notice">
                WhatsApp only allows replies within 24 hours of the customer's last message. You can reply again once they message you.
              </p>
            ) : (
              <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
                <textarea
                  ref={composer}
                  aria-label="Reply"
                  placeholder={person.channel === "whatsapp" ? "Reply on WhatsApp…" : "Reply to the visitor…"}
                  rows={1}
                  maxLength={2000}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
                  }}
                />
                <div className="composer-bar">
                  <span className="hint"><kbd>Enter</kbd> to send · <kbd>Shift</kbd>+<kbd>Enter</kbd> new line</span>
                  <button className="send" type="submit" disabled={!draft.trim() || !current}>Send <Icon name="send" /></button>
                </div>
              </form>
            )}
          </>
        )}
      </main>
    </div>
  );
}
