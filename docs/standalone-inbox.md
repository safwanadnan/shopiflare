# Standalone inbox plan

Status: plan only, nothing built. Written 2026-12-02.

Goal: merchants and their support agents answer ChatFlow chats from a normal browser tab or phone, like Crisp or Intercom, without opening Shopify Admin. The embedded inbox (`app/routes/app.inbox.tsx`) stays and reads the same data.

## 1. Where it lives

**Recommendation: same `chatflow` Worker, served on an extra hostname `inbox.usechatflow.com` (dev: `inbox-dev.usechatflow.com`), with routes under `app/routes/inbox.*`.**

Why not a separate web app now:

- Both inboxes and the widget write the same `ChatMessage` rows. Two Workers on one D1 database means two codebases owning one schema and one migrations folder. That gets messy fast.
- Real-time needs the widget's POST, the embedded inbox and the standalone inbox to reach the same Durable Object. Keeping them in one script means a plain DO binding, with no service bindings or duplicated `chat.server.ts`.
- One deploy and one release check (`scripts/checkLiveRelease`) instead of two.

Why a separate hostname instead of `shopify.usechatflow.com/inbox`:

- The agent session cookie stays host-only on `inbox.usechatflow.com` and never mixes with the embedded app's paths or the app proxy.
- It is a clean URL to give agents and to install as a PWA.
- If ChatFlow later serves non-Shopify stores, the inbox host is already the product and the Shopify app becomes one connector. At that point splitting it into its own Worker is a move, not a rewrite.

What it needs: a second `custom_domain` route per env in `wrangler.jsonc`, plus a check in `workers/app.ts` that serves `/inbox/*` only on the inbox host (and redirects `/` to `/inbox` there). The `/app` and `/auth` routes keep working as they do today.

## 2. Auth for people who aren't Shopify staff

No passwords. Two ways in:

**a. Magic link by email (everyone).** The agent enters an email address, we email a single-use link (token stored as a SHA-256 hash, 15 min expiry), and clicking it sets a session cookie (`HttpOnly; Secure; SameSite=Lax`, host-only, 30-day sliding expiry, backed by a D1 row so it can be revoked). POSTs also check `Origin`.

**b. Handoff from Shopify Admin (owners and staff who already use the embedded app).** An "Open inbox in browser" button in the embedded app:

1. The action runs Shopify token exchange for an **online** access token. Per shopify.dev "Access tokens", the response carries `associated_user` (`id`, `email`, `email_verified`, `account_owner`, `collaborator`). We only need it once, so we don't switch the whole app to online tokens.
2. We upsert `Agent` by that email and `ShopMember` with role `owner` (account owner) or `admin` (other staff). Collaborators (agencies, `collaborator: true`) get no automatic membership; an owner has to invite them.
3. We mint a 60-second single-use handoff token and open `https://inbox.usechatflow.com/inbox/auth/handoff?t=…` in a new tab, which sets the session cookie.

This links a shop to a person through their real Shopify login, without us running a second OAuth flow on the inbox host. After the first handoff, that person can also sign in by magic link. If `email_verified` is false, we send a magic link first instead of trusting the address.

**Invites.** Owners and admins invite by email and role (`admin` or `agent`) from either inbox. The invite is the same magic-link token type with `shop` and `role` attached. Accepting it creates the `Agent` if needed, then the `ShopMember`. One agent can belong to several shops and switch between them, the way Crisp workspaces work.

**Access rules.** Every inbox request resolves `session → agent → ShopMember(shop)`. A shop whose `Shop.uninstalledAt` (or `ShopifyAuthState.uninstalledAt`) is set is read-only and shows "app uninstalled". Memberships are deleted with everything else on `shop/redact`.

Email delivery needs a provider (see open questions). A WhatsApp OTP is a good second login method for Pakistani teams once the WhatsApp channel exists. It isn't in v1.

## 3. Data

Keep `ChatMessage` as the message log. Changes:

- `ChatMessage.agentId` (nullable text) so a reply shows who sent it. The `sender` enum stays as it is.
- Later, for SMS, WhatsApp and email, add `channel` to the conversation, not to each message. Not needed for this work.

New tables (Drizzle in `app/db/schema.ts`, one migration):

| Table | Columns (main ones) | Why |
| --- | --- | --- |
| `Agent` | id, email (unique, lowercased), name, createdAt | A person, independent of shops |
| `ShopMember` | shop, agentId, role (`owner`/`admin`/`agent`), invitedBy, createdAt; unique(shop, agentId) | Which shops an agent can see |
| `AuthToken` | tokenHash (pk), purpose (`login`/`invite`/`handoff`), email, shop?, role?, expiresAt, usedAt | Magic links, invites and handoffs, all in one table |
| `AgentSession` | idHash (pk), agentId, expiresAt, createdAt, userAgent | Revocable login sessions |
| `Conversation` | shop, id (the widget's UUID), status (`open`/`closed`), assigneeId?, lastMessageId, lastMessageAt, lastSender; pk(shop, id) | Assignment and status, and an index for the list |
| `ConversationRead` | agentId, shop, conversation, lastReadMessageId; pk of all three but lastRead | Per-agent unread state |
| `PushSubscription` | endpoint (pk), agentId, p256dh, auth, createdAt | Web Push targets |

`Conversation` also replaces the `max(id) … group by conversation` query in `listConversations`, which scans every message for the shop. `sendMessage` upserts the conversation row in the same `db.batch`. The migration backfills it from existing `ChatMessage` rows.

Unread for the conversation list = `Conversation.lastMessageId > ConversationRead.lastReadMessageId` where `lastSender = 'visitor'`. Assignment is `Conversation.assigneeId`; unassigned chats are visible to everyone in the shop.

Compliance: `shop/redact` (`webhooks.shop.redact.tsx`) and `deleteShopMessages` must also clear `Conversation`, `ConversationRead` and `ShopMember` for the shop. `Agent`, `AgentSession` and `PushSubscription` belong to the person, not the shop. An agent with no memberships left can be deleted on request.

## 4. Real-time

Today the widget polls every 3s while open and every 20s while closed, and the embedded inbox revalidates every 3s.

**Durable Object `ShopInbox`, one per shop** (`idFromName(shop)`), using the WebSocket Hibernation API so idle sockets cost nothing.

- D1 stays the source of truth. The DO only fans out events and keeps no message state.
- Every write path (widget POST, embedded inbox, standalone inbox) calls `sendMessage`, then `ctx.waitUntil(stub.publish(event))` over RPC. Doing it in `chat.server.ts` covers all three at once.
- Events: `message`, `conversation` (status or assignee changed), `read`, and later `typing` and `presence`.
- Standalone inbox: the browser opens `wss://inbox.usechatflow.com/inbox/ws?shop=…`. The Worker checks the session cookie and membership before forwarding the upgrade to the DO. Sockets are tagged `agent:<agentId>`.
- On reconnect the client refetches with `after=<lastId>` (the existing `listMessages` already supports it), so a dropped socket never loses messages.
- The embedded inbox can use the same socket later (auth with the App Bridge session token in the first frame). Until then it keeps polling, which is fine.

**Moving the storefront widget off polling.** App proxies can't upgrade to WebSockets, so the widget connects to our host directly:

1. The widget's existing proxied GET (`/apps/chatflow/chat`) also returns a short-lived token: an HMAC over `shop|conversation|exp` with a new `WIDGET_SOCKET_SECRET`, valid for 1 hour. The proxy signature proves the shop and the token carries that proof to the direct connection.
2. The widget opens `wss://shopify.usechatflow.com/widget/ws?token=…`. The Worker verifies the HMAC and hands the socket to the same `ShopInbox` DO, tagged `visitor:<conversation>`, so agent replies are pushed only to that visitor.
3. Sending still goes through the proxy POST, so messages stay shop-signed.
4. If the socket fails (a theme CSP, a corporate proxy), the widget falls back to the current polling. The token is refreshed on each proxied GET.

One DO per shop is plenty for small and mid-size stores. If one shop ever gets heavy visitor traffic, visitor sockets can move to one DO per conversation without changing the protocol.

## 5. Notifications

1. **In the open tab (v1):** title badge count, a sound, and the browser Notification API when the tab is hidden. No server work.
2. **Web Push via a PWA (v1.5):** the inbox ships a manifest and a service worker so it installs on Android, desktop Chrome and Edge, and iOS 16.4+ (iOS only once it's added to the home screen). Sending happens from the Worker with VAPID keys (`VAPID_PRIVATE_KEY` secret). To skip payload encryption at first we send an empty push, and the service worker fetches `/inbox/api/notifications/latest` to build the notification. Rule: on a visitor message, push to members of that shop who have no open socket in the DO (the DO knows who is online). Throttle to one push per conversation per 2 minutes. Dead endpoints (404/410) are deleted.
3. **Later:** an email or WhatsApp alert for chats unanswered after N minutes (fits the Pakistani market, where merchants live in WhatsApp), and a native app shell (Capacitor around the PWA) only if push on iOS without home-screen install turns out to matter.

## 6. Order of work

| # | Step | Ships on its own? |
| --- | --- | --- |
| 1 | `Conversation` table and backfill, `agentId` on messages, `listConversations` on the new table, redact cleanup | Yes, invisible to users, speeds up the embedded inbox |
| 2 | `Agent`, `ShopMember`, `AuthToken`, `AgentSession`; email provider; magic-link login; Shopify Admin handoff button | Yes, behind the dev host first |
| 3 | Standalone inbox UI on `inbox.usechatflow.com`: shop switcher, conversation list, thread, reply, invite teammates. Still polls every 3s | **This is the first release** |
| 4 | `ShopInbox` DO and inbox WebSocket; `publish` from `sendMessage`; in-tab notifications | Yes |
| 5 | Assignment, open/closed status, per-agent unread, in both inboxes | Yes |
| 6 | PWA and Web Push | Yes |
| 7 | Widget WebSocket with polling fallback | Yes, last, because it touches every storefront |

Ship first: steps 1 to 3. That gives merchants a usable standalone inbox with teammates. Polling is acceptable for a first release and nothing in steps 1 to 3 gets thrown away later. Every step goes to `dev.usechatflow.com` and the dev inbox host before production.

Not in this plan: SMS, WhatsApp, email and robocall channels; visitor identity (name, email, Shopify customer link, cart); canned replies; per-seat billing.

## Open questions

1. **Email provider for magic links and invites:** Cloudflare Email Service, Resend or Postmark? Whichever is picked will probably also be used by the planned email channel.
2. **Hostname:** is `inbox.usechatflow.com` (and `inbox-dev.usechatflow.com`) right, or should it be `app.usechatflow.com`?
3. **Seats and billing:** are agent seats limited by plan? That decides whether invites need a plan check.
4. **Shopify staff access:** should every staff member who opens the embedded app be able to hand off into the standalone inbox, or only the account owner, with everyone else invited?
5. **After uninstall:** read-only until `shop/redact` (about 48h later), or locked immediately?
6. **Login method for Pakistani teams:** is email enough for v1, or is a WhatsApp or SMS OTP needed early because agents may not use email much?
7. **Store-agnostic future:** is the inbox expected to serve non-Shopify stores within the next few months? If so, `Agent` and `ShopMember` should key on a ChatFlow workspace id now instead of the Shopify domain.
