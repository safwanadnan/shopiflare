import { useEffect, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { redirect, useFetcher, useLoaderData, useRevalidator } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { and, count, eq, sql, sum } from "drizzle-orm";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { emailCampaigns, emailSends, emailSubscribers, shops } from "../db/schema";
import { CAMPAIGN_STATUS as STATUS, ContentFields, EmailEditor, submitIntent } from "../components/email-editor";
import { ensureSendingDomain, loadEmailSettings, parseContentForm, sendTestEmail, startCampaign, UUID } from "../services/email/email.server";
import { emailConfigured, type EmailEnv } from "../services/email/postshiba.server";
import { parseBlocks } from "../services/email/render";


async function load(request: Request, env: EmailEnv, id: string | undefined) {
  const { session } = await getShopify(env).authenticate.admin(request);
  const db = getDb(env);
  if (!id || !UUID.test(id)) throw new Response("Not found", { status: 404 });
  const campaign = await db.query.emailCampaigns.findFirst({ where: and(eq(emailCampaigns.id, id), eq(emailCampaigns.shop, session.shop)) });
  if (!campaign) throw new Response("Not found", { status: 404 });
  return { db, shop: session.shop, campaign };
}

export const loader = async ({ request, context, params }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env as EmailEnv;
  const { db, shop, campaign } = await load(request, env, params.id);
  const [settings, [audience], [report], shopRow] = await Promise.all([
    loadEmailSettings(db, shop),
    db.select({ n: count() }).from(emailSubscribers).where(and(eq(emailSubscribers.shop, shop), eq(emailSubscribers.consent, "subscribed"))),
    db.select({
      sent: count(), delivered: count(emailSends.deliveredAt), opened: count(emailSends.openedAt), clicked: count(emailSends.clickedAt),
      bounced: count(emailSends.bouncedAt), unsubscribed: count(emailSends.unsubscribedAt), complaints: count(emailSends.complainedAt),
      orders: count(emailSends.orderId), revenue: sql<number>`coalesce(${sum(emailSends.revenue)}, 0)::float8`,
    }).from(emailSends).where(eq(emailSends.campaignId, campaign.id)),
    db.query.shops.findFirst({ where: eq(shops.shopifyDomain, shop), columns: { currency: true } }),
  ]);
  await ensureSendingDomain(env, db, shop, settings.domainStatus);
  const { html: _h, text: _t, links: _l, ...rest } = campaign;
  return {
    campaign: { ...rest, blocks: parseBlocks(campaign.blocks) },
    settings: { brand: settings.brand, shopName: settings.shopName, shopAddress: settings.shopAddress, fromName: settings.fromName, smartSending: settings.smartSending, smartSendingHours: settings.smartSendingHours },
    audience: audience.n, report, currency: shopRow?.currency ?? "USD", sendingReady: emailConfigured(env) && settings.domainStatus === "ready",
  };
};

export const action = async ({ request, context, params }: ActionFunctionArgs) => {
  const env = context.cloudflare.env as EmailEnv;
  const { db, shop, campaign } = await load(request, env, params.id);
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const editable = campaign.status === "draft" || campaign.status === "failed" || campaign.status === "scheduled";

  if (intent === "delete") {
    if (campaign.status === "sending") return { error: "A campaign can't be deleted while it's sending." };
    await db.delete(emailCampaigns).where(eq(emailCampaigns.id, campaign.id));
    return redirect("/app/email/campaigns");
  }
  if (intent === "unschedule") {
    await db.update(emailCampaigns).set({ status: "draft", scheduledAt: null, updatedAt: new Date() })
      .where(and(eq(emailCampaigns.id, campaign.id), eq(emailCampaigns.status, "scheduled")));
    return { ok: "Schedule canceled" };
  }
  if (!editable) return { error: "This campaign has already been sent." };

  const content = parseContentForm(form);
  await db.update(emailCampaigns).set({ ...content, updatedAt: new Date() }).where(eq(emailCampaigns.id, campaign.id));
  if (intent === "save") return { ok: "Campaign saved" };
  if (intent === "test") {
    const result = await sendTestEmail(env, db, shop, String(form.get("testTo") ?? "").trim(), content);
    return "error" in result ? { error: result.error } : { ok: "Test email sent" };
  }
  if (intent === "send" || intent === "schedule") {
    const at = intent === "schedule" ? new Date(String(form.get("scheduleAt") ?? "")) : undefined;
    if (at && Number.isNaN(at.getTime())) return { error: "Pick a date and time to schedule." };
    const error = await startCampaign(env, db, shop, campaign.id, at);
    return error ? { error } : { ok: at ? "Campaign scheduled" : "Campaign is sending" };
  }
  return { error: "Unknown action." };
};

const pct = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "—");
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);

function Report({ report, currency, recipients }: { report: Record<string, number>; currency: string; recipients: number }) {
  const money = new Intl.NumberFormat(undefined, { style: "currency", currency }).format(report.revenue);
  const base = report.delivered || report.sent;
  const tiles: [string, string, string?][] = [
    ["Recipients", recipients.toLocaleString()],
    ["Delivered", pct(report.delivered, report.sent), `${report.delivered.toLocaleString()} emails`],
    ["Open rate", pct(report.opened, base), `${report.opened.toLocaleString()} opens`],
    ["Click rate", pct(report.clicked, base), `${report.clicked.toLocaleString()} clicks`],
    ["Revenue", money, `${report.orders} orders`],
    ["Bounced", pct(report.bounced, report.sent)],
    ["Unsubscribed", pct(report.unsubscribed, report.sent)],
    ["Spam complaints", pct(report.complaints, report.sent)],
  ];
  return (
    <s-grid gridTemplateColumns="repeat(auto-fit, minmax(160px, 1fr))" gap="base">
      {tiles.map(([label, value, detail]) => (
        <s-box key={label} padding="base" border="base" borderRadius="base">
          <s-stack gap="small-100">
            <s-text color="subdued">{label}</s-text>
            <s-heading>{value}</s-heading>
            {detail && <s-text color="subdued">{detail}</s-text>}
          </s-stack>
        </s-box>
      ))}
    </s-grid>
  );
}

export default function CampaignEditor() {
  const { campaign, settings, audience, report, currency, sendingReady } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const revalidator = useRevalidator();
  const [previewText, setPreviewText] = useState(campaign.previewText);
  const [date, setDate] = useState(new Date(Date.now() + 86_400_000).toISOString().slice(0, 10));
  const [time, setTime] = useState("10:00");
  const busy = fetcher.state !== "idle";
  const status = STATUS[campaign.status];
  const editable = campaign.status === "draft" || campaign.status === "failed";

  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if ("error" in fetcher.data && fetcher.data.error) shopify.toast.show(fetcher.data.error, { isError: true });
    else if ("ok" in fetcher.data && fetcher.data.ok) shopify.toast.show(fetcher.data.ok);
  }, [fetcher.state, fetcher.data]);

  // Refresh progress while a campaign is going out.
  useEffect(() => {
    if (campaign.status !== "sending") return;
    const timer = setInterval(() => revalidator.revalidate(), 5000);
    return () => clearInterval(timer);
  }, [campaign.status, revalidator]);

  const send = (intent: string, extra: Record<string, string> = {}) => submitIntent(fetcher, "campaign-form", intent, extra);

  if (!editable && campaign.status !== "scheduled") {
    return (
      <s-page heading={campaign.name}>
        <s-link slot="breadcrumb-actions" href="/app/email/campaigns">Campaigns</s-link>
        <s-badge slot="title-metadata" tone={status.tone}>{status.label}</s-badge>
        {campaign.error && <s-banner tone="critical" heading="Sending stopped">{campaign.error}</s-banner>}
        <s-section heading={campaign.status === "sending" ? "Sending now" : `Sent ${campaign.sentAt ? new Date(campaign.sentAt).toLocaleString() : ""}`}>
          <s-stack gap="base">
            <s-text color="subdued">Subject: {campaign.subject}</s-text>
            <Report report={report} currency={currency} recipients={campaign.recipients} />
          </s-stack>
        </s-section>
      </s-page>
    );
  }

  return (
    <s-page heading={campaign.name} inlineSize="large">
      <s-link slot="breadcrumb-actions" href="/app/email/campaigns">Campaigns</s-link>
      <s-badge slot="title-metadata" tone={status.tone}>{status.label}</s-badge>
      {campaign.status === "failed" && campaign.error && <s-banner tone="critical" heading="Sending failed">{campaign.error}</s-banner>}
      {campaign.status === "scheduled" && (
        <s-banner tone="info" heading={`Scheduled for ${new Date(campaign.scheduledAt!).toLocaleString()}`}>
          <s-button slot="secondary-actions" onClick={() => send("unschedule")}>Cancel schedule</s-button>
        </s-banner>
      )}
      {!sendingReady && <s-banner tone="warning">Sending isn't ready yet: your sending domain is still being set up. You can build and save this campaign now.</s-banner>}

      <fetcher.Form method="post" id="campaign-form">
        <s-stack gap="base">
          <s-section>
            <ContentFields nameLabel="Campaign name" name={campaign.name} subject={campaign.subject} previewText={campaign.previewText} onPreviewText={setPreviewText} />
          </s-section>
          <s-section heading="Content">
            <EmailEditor name="blocks" initialBlocks={campaign.blocks} previewText={previewText} brand={settings.brand} shopName={settings.shopName} shopAddress={settings.shopAddress} />
          </s-section>
          <s-section heading="Send">
            <s-stack gap="base">
              <s-paragraph>
                To <s-text type="strong">all subscribed customers ({audience.toLocaleString()})</s-text> from {settings.fromName}.
                {settings.smartSending ? ` Smart Sending skips anyone who got a campaign in the last ${settings.smartSendingHours} hours.` : ""}
              </s-paragraph>
              <s-stack direction="inline" gap="small-200" alignItems="end">
                <s-email-field name="testTo" label="Send a test to" placeholder="you@example.com" />
                <s-button disabled={busy || !sendingReady} onClick={() => send("test")}>Send test</s-button>
              </s-stack>
              <s-divider />
              <s-stack direction="inline" gap="small-200" alignItems="end">
                <s-date-field label="Schedule date" value={date} onInput={(e) => setDate((e.currentTarget as unknown as { value: string }).value)} />
                <s-select label="Time" value={time} onInput={(e) => setTime((e.currentTarget as unknown as { value: string }).value)}>
                  {TIMES.map((t) => <s-option key={t} value={t}>{t}</s-option>)}
                </s-select>
                <s-button disabled={busy || !sendingReady} onClick={() => send("schedule", { scheduleAt: new Date(`${date}T${time}`).toISOString() })}>Schedule</s-button>
              </s-stack>
              <s-text color="subdued">Times are in your computer's time zone.</s-text>
            </s-stack>
          </s-section>
          <s-stack direction="inline" justifyContent="space-between">
            <s-button tone="critical" variant="tertiary" onClick={() => confirm("Delete this campaign?") && send("delete")}>Delete</s-button>
            <s-stack direction="inline" gap="small-200">
              <s-button disabled={busy} onClick={() => send("save")}>Save</s-button>
              <s-button variant="primary" disabled={busy || !sendingReady || audience === 0}
                onClick={() => confirm(`Send "${campaign.name}" to ${audience.toLocaleString()} subscribers now?`) && send("send")}>Send now</s-button>
            </s-stack>
          </s-stack>
        </s-stack>
      </fetcher.Form>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
