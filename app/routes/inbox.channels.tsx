import { useEffect, useRef, useState } from "react";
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

type FacebookSdk = {
  init: (options: Record<string, unknown>) => void;
  login: (callback: (response: { authResponse?: { code?: string } }) => void, options: Record<string, unknown>) => void;
};

// Meta Embedded Signup: the popup reports the chosen account and number by postMessage, and FB.login returns
// a short-lived code that the server exchanges for the business's token. Both must arrive before we connect.
function useEmbeddedSignup(signup: { appId: string; configId: string; version: string } | null, onDone: (data: Record<string, string>) => void) {
  const pending = useRef<{ code?: string; wabaId?: string; phoneNumberId?: string }>({});
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!/^https:\/\/([a-z0-9-]+\.)?facebook\.com$/.test(event.origin)) return;
      try {
        const data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        if (data?.type !== "WA_EMBEDDED_SIGNUP") return;
        if (data.event === "FINISH" || data.event === "FINISH_ONLY_WABA") {
          pending.current.wabaId = String(data.data?.waba_id ?? "");
          pending.current.phoneNumberId = String(data.data?.phone_number_id ?? "");
        } else if (data.event === "CANCEL") {
          setError("Signup was cancelled before it finished.");
        }
        finish();
      } catch {
        // Other Facebook messages aren't JSON; ignore them.
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  });

  function finish() {
    const { code, wabaId, phoneNumberId } = pending.current;
    if (!code || !wabaId || !phoneNumberId) return;
    pending.current = {};
    onDone({ intent: "connect-signup", code, wabaId, phoneNumberId });
  }

  async function start() {
    if (!signup) return;
    setError(null);
    const sdk = () => (window as unknown as { FB?: FacebookSdk }).FB;
    if (!sdk()) {
      await new Promise<void>((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://connect.facebook.net/en_US/sdk.js";
        script.async = true;
        script.crossOrigin = "anonymous";
        script.onload = () => resolve();
        script.onerror = () => reject(new Error("sdk"));
        document.head.appendChild(script);
      }).catch(() => setError("Couldn't load Facebook. Check your connection or ad blocker and try again."));
      const fb = sdk();
      if (!fb) return;
      fb.init({ appId: signup.appId, autoLogAppEvents: true, xfbml: false, version: signup.version });
    }
    sdk()!.login((response) => {
      if (!response.authResponse?.code) return setError("Signup didn't finish. Try again.");
      pending.current.code = response.authResponse.code;
      finish();
    }, {
      config_id: signup.configId,
      response_type: "code",
      override_default_response_type: true,
      extras: { setup: {}, featureType: "", sessionInfoVersion: "3" },
    });
  }
  return { start, error };
}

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
