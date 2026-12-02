import { useEffect } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getShopify } from "../shopify.server";
import { KnobField } from "../components/knob";
import { DAYS, MAX_AWAY, TIMES } from "../services/business-hours";
import { loadSettings, parseSettingsForm, saveSettings } from "../services/business-hours.server";

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session, admin } = await getShopify(env).authenticate.admin(request);
  const { settings } = await loadSettings(admin);
  return {
    settings,
    themeEditorUrl: `https://${session.shop}/admin/themes/current/editor?context=apps&activateAppId=${env.SHOPIFY_API_KEY}/chat`,
  };
};

export const action = async ({ request, context }: ActionFunctionArgs) => {
  const { admin } = await getShopify(context.cloudflare.env).authenticate.admin(request);
  const { installationId, settings: current } = await loadSettings(admin);
  const parsed = parseSettingsForm(await request.formData(), current.timezone);
  if ("error" in parsed) return { ok: false as const, error: parsed.error };
  await saveSettings(admin, installationId, parsed.settings);
  return { ok: true as const };
};

const label = (time: string) => {
  if (time === "24:00") return "Midnight";
  const [h, m] = time.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

export default function Settings() {
  const { settings, themeEditorUrl } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const saving = fetcher.state !== "idle";

  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if (fetcher.data.ok) shopify.toast.show("Settings saved");
    else shopify.toast.show(fetcher.data.error, { isError: true });
  }, [fetcher.state, fetcher.data]);

  return (
    <s-page heading="Live chat settings">
      <s-section heading="Widget appearance and text">
        <s-stack gap="base">
          <s-paragraph>
            Colors, launcher, position, welcome message and the rest of the widget's settings live in your theme editor, under App embeds.
          </s-paragraph>
          <s-stack direction="inline">
            <s-button href={themeEditorUrl} target="_blank">Open theme editor</s-button>
          </s-stack>
        </s-stack>
      </s-section>

      <fetcher.Form method="post">
        <s-stack gap="base">
          <s-section heading="Business hours">
            <s-stack gap="base">
              <KnobField
                name="hoursEnabled"
                label="Use business hours"
                details={`Outside these hours, shoppers see your away message. Times are in your store's timezone (${settings.timezone}).`}
                defaultSelected={settings.hoursEnabled}
              />
              {DAYS.map(([key, name]) => (
                <s-grid key={key} gridTemplateColumns="140px 1fr 1fr" gap="base" alignItems="center">
                  <s-checkbox name={`${key}.open`} label={name} defaultChecked={settings.days[key].open} />
                  <s-select name={`${key}.start`} label={`${name} opens`} labelAccessibilityVisibility="exclusive" value={settings.days[key].start}>
                    {TIMES.slice(0, -1).map((t) => <s-option key={t} value={t}>{label(t)}</s-option>)}
                  </s-select>
                  <s-select name={`${key}.end`} label={`${name} closes`} labelAccessibilityVisibility="exclusive" value={settings.days[key].end}>
                    {TIMES.slice(1).map((t) => <s-option key={t} value={t}>{label(t)}</s-option>)}
                  </s-select>
                </s-grid>
              ))}
            </s-stack>
          </s-section>

          <s-section heading="Away message">
            <s-text-area
              name="awayMessage"
              label="Shown to shoppers outside business hours"
              rows={3}
              maxLength={MAX_AWAY}
              defaultValue={settings.awayMessage}
            />
          </s-section>

          <s-stack direction="inline" justifyContent="end">
            <s-button type="submit" variant="primary" {...(saving ? { loading: true } : {})}>Save</s-button>
          </s-stack>
        </s-stack>
      </fetcher.Form>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
