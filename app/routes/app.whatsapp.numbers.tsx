import { useEffect } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import {
  GRAPH_VERSION, MAX_NUMBERS_PER_SHOP, canEmbeddedSignup, connectAccount, disconnectAccount, exchangeSignupCode, isConfigured, listAccounts,
  registerNumber, WhatsAppError, type WhatsAppEnv,
} from "../services/whatsapp.server";
import { useEmbeddedSignup } from "../components/whatsapp-signup";

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env as WhatsAppEnv;
  const { session } = await getShopify(env).authenticate.admin(request);
  return {
    numbers: await listAccounts(getDb(env), session.shop),
    maxNumbers: MAX_NUMBERS_PER_SHOP,
    available: isConfigured(env),
    signup: canEmbeddedSignup(env) ? { appId: env.META_APP_ID, configId: env.META_CONFIG_ID, version: GRAPH_VERSION } : null,
  };
};

// Same operations as the inbox's Channels page, authenticated as the Shopify admin.
export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env as WhatsAppEnv;
  const { session } = await getShopify(env).authenticate.admin(request);
  const db = getDb(env);
  const form = await request.formData();
  const field = (name: string) => String(form.get(name) ?? "").trim();
  try {
    switch (field("intent")) {
      case "disconnect":
        await disconnectAccount(env, db, session.shop, field("phoneNumberId"));
        return { ok: true as const, message: "Number disconnected" };
      case "connect-manual": {
        const number = await connectAccount(env, db, session.shop, { wabaId: field("wabaId"), phoneNumberId: field("phoneNumberId"), token: field("token") });
        return { ok: true as const, message: `Connected ${number.displayPhoneNumber ?? "your number"}` };
      }
      case "connect-signup": {
        const token = await exchangeSignupCode(env, field("code"));
        await registerNumber(field("phoneNumberId"), token);
        const number = await connectAccount(env, db, session.shop, { wabaId: field("wabaId"), phoneNumberId: field("phoneNumberId"), token });
        return { ok: true as const, message: `Connected ${number.displayPhoneNumber ?? "your number"}` };
      }
      default:
        return { ok: false as const, message: "Unknown action." };
    }
  } catch (error) {
    if (error instanceof WhatsAppError) return { ok: false as const, message: error.message };
    throw error;
  }
};

export default function Numbers() {
  const { numbers, maxNumbers, available, signup } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const busy = fetcher.state !== "idle";
  const embedded = useEmbeddedSignup(signup, (data) => void fetcher.submit(data, { method: "POST" }));
  const full = numbers.length >= maxNumbers;

  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data) shopify.toast.show(fetcher.data.message, { isError: !fetcher.data.ok });
  }, [fetcher.state, fetcher.data]);

  return (
    <s-page heading="Numbers">
      <s-paragraph>
        Connect each WhatsApp Business number your store uses. Messages arrive in your ChatFlow inbox, and replies go out from the number the customer wrote to.
      </s-paragraph>
      {embedded.error && <s-banner tone="critical">{embedded.error}</s-banner>}

      <s-section heading="Connected numbers">
        <s-text slot="supplemental" color="subdued">{numbers.length} of {maxNumbers}</s-text>
        {numbers.length === 0 ? <s-paragraph>No numbers connected yet.</s-paragraph> : (
          <s-stack gap="small">
            {numbers.map((n, i) => (
              <s-stack key={n.phoneNumberId} gap="small">
                {i > 0 && <s-divider />}
                <s-stack direction="inline" justifyContent="space-between" alignItems="center">
                  <s-stack gap="none">
                    <s-text type="strong">{n.displayPhoneNumber ?? n.phoneNumberId}</s-text>
                    <s-text color="subdued">{[n.verifiedName, `Connected ${new Date(n.connectedAt).toLocaleDateString()}`].filter(Boolean).join(" · ")}</s-text>
                  </s-stack>
                  <s-button tone="critical" variant="tertiary" disabled={busy}
                    onClick={() => confirm(`Disconnect ${n.displayPhoneNumber ?? "this number"}? Messages to it stop reaching ChatFlow.`) &&
                      fetcher.submit({ intent: "disconnect", phoneNumberId: n.phoneNumberId }, { method: "POST" })}>Disconnect</s-button>
                </s-stack>
              </s-stack>
            ))}
          </s-stack>
        )}
      </s-section>

      {!available ? (
        <s-banner tone="info">WhatsApp is being set up for ChatFlow. You'll be able to connect numbers here soon.</s-banner>
      ) : full ? (
        <s-banner tone="info">You've connected the maximum of {maxNumbers} numbers.</s-banner>
      ) : (
        <>
          {signup && (
            <s-section heading="Connect with Facebook" subheading="The quickest way: pick your WhatsApp Business account and number in a Facebook window.">
              <s-stack direction="inline">
                <s-button variant="primary" disabled={busy} onClick={() => void embedded.start()}>
                  {numbers.length ? "Connect another number" : "Connect with Facebook"}
                </s-button>
              </s-stack>
            </s-section>
          )}
          <s-section heading="Connect manually"
            subheading="Use the IDs from WhatsApp Manager and a permanent access token from a system user with whatsapp_business_messaging and whatsapp_business_management permissions.">
            <fetcher.Form method="post" autoComplete="off">
              <input type="hidden" name="intent" value="connect-manual" />
              <s-stack gap="base">
                <s-text-field name="wabaId" label="WhatsApp Business account ID" required />
                <s-text-field name="phoneNumberId" label="Phone number ID" required />
                <s-password-field name="token" label="Access token" details="Encrypted when saved, and never shown again." required />
                <s-stack direction="inline"><s-button type="submit" disabled={busy}>Connect number</s-button></s-stack>
              </s-stack>
            </fetcher.Form>
          </s-section>
        </>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
