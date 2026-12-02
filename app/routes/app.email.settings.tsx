import { useEffect, useMemo, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { loadEmailSettings, parseSettingsForm, saveEmailSettings } from "../services/email/email.server";
import { emailConfigured, fromAddress, type EmailEnv } from "../services/email/postshiba.server";
import { FONTS, renderEmail, type Brand } from "../services/email/render";
import { STARTERS } from "../services/email/starters";
import { EmailPreview } from "../components/email-editor";

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env as EmailEnv;
  const { session } = await getShopify(env).authenticate.admin(request);
  const settings = await loadEmailSettings(getDb(env), session.shop);
  return {
    settings,
    sendingReady: emailConfigured(env),
    fromPreview: env.POSTSHIBA_FROM_DOMAIN ? fromAddress(env, session.shop, settings.fromName) : null,
  };
};

export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session } = await getShopify(env).authenticate.admin(request);
  const parsed = parseSettingsForm(await request.formData());
  if ("error" in parsed) return { ok: false as const, error: parsed.error };
  await saveEmailSettings(getDb(env), session.shop, parsed);
  return { ok: true as const };
};

const value = (e: Event | React.SyntheticEvent) => (e.currentTarget as unknown as { value: string }).value;

export default function EmailSettingsPage() {
  const { settings, sendingReady, fromPreview } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const [brand, setBrand] = useState<Brand>(settings.brand);
  const set = (key: keyof Brand) => (e: Event | React.SyntheticEvent) => setBrand((b) => ({ ...b, [key]: key === "buttonRadius" ? Number(value(e)) || 0 : value(e) }));
  const sample = STARTERS[0];
  const preview = useMemo(() => renderEmail({ blocks: sample.blocks, brand, previewText: "", shopName: settings.shopName, shopAddress: settings.shopAddress, appUrl: "", mode: "preview" }).html,
    [brand, sample.blocks, settings.shopName, settings.shopAddress]);

  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if (fetcher.data.ok) shopify.toast.show("Settings saved");
    else shopify.toast.show(fetcher.data.error, { isError: true });
  }, [fetcher.state, fetcher.data]);

  return (
    <s-page heading="Email settings">
      <fetcher.Form method="post">
        <input type="hidden" name="brand" value={JSON.stringify(brand)} />
        <s-stack gap="base">
          <s-section heading="Sender">
            <s-stack gap="base">
              <s-text-field name="fromName" label="Sender name" defaultValue={settings.fromName} maxLength={80} details="Shown as the sender in your customers' inboxes." />
              <s-email-field name="replyTo" label="Reply-to email" defaultValue={settings.replyTo} details="Replies to your emails go here." />
              {fromPreview && <s-text color="subdued">Emails are sent from {fromPreview}</s-text>}
              {!sendingReady && <s-banner tone="warning">Email sending isn't connected yet. Your settings will apply once it is.</s-banner>}
            </s-stack>
          </s-section>

          <s-section heading="Sending rules">
            <s-stack gap="base">
              <s-switch name="smartSending" value="on" label="Smart Sending" details="Skip customers who received a marketing email recently." defaultChecked={settings.smartSending} />
              <s-number-field name="smartSendingHours" label="Smart Sending window" suffix="hours" min={1} max={168} defaultValue={String(settings.smartSendingHours)}
                details="Minimum hours between marketing emails to the same customer." />
            </s-stack>
          </s-section>

          <s-section heading="Brand and styling">
            <s-grid gridTemplateColumns="minmax(260px, 1fr) 1.4fr" gap="base">
              <s-stack gap="base">
                <s-url-field label="Logo URL" value={brand.logoUrl} placeholder="https://cdn.shopify.com/..." details="Upload your logo in Content > Files and paste its link." onInput={set("logoUrl")} />
                <s-color-field label="Button color" value={brand.primaryColor} onInput={set("primaryColor")} />
                <s-color-field label="Text color" value={brand.textColor} onInput={set("textColor")} />
                <s-color-field label="Email background" value={brand.contentColor} onInput={set("contentColor")} />
                <s-color-field label="Page background" value={brand.backgroundColor} onInput={set("backgroundColor")} />
                <s-select label="Font" value={brand.font} onInput={set("font")}>
                  {Object.keys(FONTS).map((f) => <s-option key={f} value={f}>{f}</s-option>)}
                </s-select>
                <s-number-field label="Button corner radius" suffix="px" min={0} max={30} value={String(brand.buttonRadius)} onInput={set("buttonRadius")} />
              </s-stack>
              <EmailPreview html={preview} height={560} />
            </s-grid>
          </s-section>

          <s-stack direction="inline" justifyContent="end">
            <s-button type="submit" variant="primary" {...(fetcher.state !== "idle" ? { loading: true } : {})}>Save</s-button>
          </s-stack>
        </s-stack>
      </fetcher.Form>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
