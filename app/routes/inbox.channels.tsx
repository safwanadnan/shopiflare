import type { ActionFunctionArgs, LinksFunction, LoaderFunctionArgs, MetaFunction } from "react-router";
import { Form, Link, redirect, useFetcher, useLoaderData } from "react-router";
import { getDb } from "../db.server";
import { getInboxIdentity, isSameOrigin } from "../services/inbox-auth.server";
import {
  GRAPH_VERSION,
  MAX_NUMBERS_PER_SHOP,
  canEmbeddedSignup,
  connectAccount,
  disconnectAccount,
  exchangeSignupCode,
  isConfigured,
  listAccounts,
  registerNumber,
  WhatsAppError,
  type WhatsAppEnv,
} from "../services/whatsapp.server";
import styles from "../styles/inbox.css?url";
import { useEmbeddedSignup } from "../components/whatsapp-signup";

export const links: LinksFunction = () => [
  { rel: "stylesheet", href: styles },
  { rel: "icon", href: "/chatflow-favicon.svg", type: "image/svg+xml" },
];
export const meta: MetaFunction = () => [{ title: "Channels · ChatFlow inbox" }, { name: "robots", content: "noindex" }];

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env as WhatsAppEnv;
  const db = getDb(env);
  const identity = await getInboxIdentity(db, request);
  if (!identity) throw redirect("/inbox");
  return {
    numbers: await listAccounts(db, identity.shop),
    maxNumbers: MAX_NUMBERS_PER_SHOP,
    available: isConfigured(env),
    signup: canEmbeddedSignup(env) ? { appId: env.META_APP_ID, configId: env.META_CONFIG_ID, version: GRAPH_VERSION } : null,
  };
};

export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env as WhatsAppEnv;
  if (!isSameOrigin(request, env.INBOX_URL)) return new Response("Forbidden", { status: 403 });
  const db = getDb(env);
  const identity = await getInboxIdentity(db, request);
  if (!identity) return new Response("Unauthorized", { status: 401 });
  const form = await request.formData();
  const field = (name: string) => String(form.get(name) ?? "").trim();

  try {
    switch (field("intent")) {
      case "disconnect":
        await disconnectAccount(env, db, identity.shop, field("phoneNumberId"));
        return { ok: true as const, message: "Number disconnected." };
      case "connect-manual": {
        const number = await connectAccount(env, db, identity.shop, {
          wabaId: field("wabaId"), phoneNumberId: field("phoneNumberId"), token: field("token"),
        });
        return { ok: true as const, message: `Connected ${number.displayPhoneNumber ?? "your number"}.` };
      }
      case "connect-signup": {
        const token = await exchangeSignupCode(env, field("code"));
        await registerNumber(field("phoneNumberId"), token);
        const number = await connectAccount(env, db, identity.shop, { wabaId: field("wabaId"), phoneNumberId: field("phoneNumberId"), token });
        return { ok: true as const, message: `Connected ${number.displayPhoneNumber ?? "your number"}.` };
      }
      default:
        return { ok: false as const, message: "Unknown action." };
    }
  } catch (error) {
    if (error instanceof WhatsAppError) return { ok: false as const, message: error.message };
    throw error;
  }
};

export default function Channels() {
  const { numbers, maxNumbers, available, signup } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const busy = fetcher.state !== "idle";
  const result = fetcher.state === "idle" ? fetcher.data : undefined;
  const embedded = useEmbeddedSignup(signup, (data) => void fetcher.submit(data, { method: "POST" }));
  const full = numbers.length >= maxNumbers;

  return (
    <main className="page">
      <header className="page-head">
        <Link to="/inbox" className="back-link">Back to inbox</Link>
        <img src="/chatflow-logo.svg" alt="ChatFlow" />
      </header>
      <h1>Channels</h1>

      <section className="card">
        <div className="card-head">
          <h2>WhatsApp</h2>
          <span className="channel">{numbers.length ? `${numbers.length} connected` : "Not connected"}</span>
        </div>
        <p className="lead">
          Answer WhatsApp messages from this inbox. Connect each WhatsApp Business number your store uses; replies go out from
          the number the customer messaged.
        </p>

        {result && <p className={`notice${result.ok ? "" : " error"}`} role="status">{result.message}</p>}
        {embedded.error && <p className="notice error" role="alert">{embedded.error}</p>}

        {numbers.length > 0 && (
          <ul className="numbers">
            {numbers.map((n) => (
              <li key={n.phoneNumberId}>
                <span>
                  <strong>{n.displayPhoneNumber ?? n.phoneNumberId}</strong>
                  {n.verifiedName && <span className="muted"> · {n.verifiedName}</span>}
                </span>
                <fetcher.Form method="post">
                  <input type="hidden" name="phoneNumberId" value={n.phoneNumberId} />
                  <button className="signout" name="intent" value="disconnect" disabled={busy}>Disconnect</button>
                </fetcher.Form>
              </li>
            ))}
          </ul>
        )}

        {!available ? (
          <p className="notice">WhatsApp is being set up for ChatFlow. You'll be able to connect your numbers here soon.</p>
        ) : full ? (
          <p className="notice">You've connected the maximum of {maxNumbers} numbers.</p>
        ) : (
          <div className="connect">
            {signup && (
              <button className="send" type="button" onClick={() => void embedded.start()} disabled={busy}>
                {numbers.length ? "Connect another number with Facebook" : "Connect with Facebook"}
              </button>
            )}
            <details open={!signup}>
              <summary>Connect manually</summary>
              <p className="muted">
                Use the IDs from WhatsApp Manager and a permanent access token from a system user with whatsapp_business_messaging
                and whatsapp_business_management permissions. The token is encrypted and never shown again.
              </p>
              <fetcher.Form method="post" className="fields" autoComplete="off">
                <label>WhatsApp Business account ID<input name="wabaId" inputMode="numeric" required pattern="\d{5,25}" /></label>
                <label>Phone number ID<input name="phoneNumberId" inputMode="numeric" required pattern="\d{5,25}" /></label>
                <label>Access token<input name="token" type="password" required minLength={20} autoComplete="off" spellCheck={false} /></label>
                <button className="send" name="intent" value="connect-manual" disabled={busy}>{busy ? "Connecting…" : "Connect number"}</button>
              </fetcher.Form>
            </details>
          </div>
        )}
      </section>

      <Form method="post" action="/inbox">
        <button className="signout" name="intent" value="sign-out">Sign out</button>
      </Form>
    </main>
  );
}
