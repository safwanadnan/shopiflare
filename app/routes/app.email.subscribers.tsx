import { useEffect } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useFetcher, useLoaderData, useNavigate, useNavigation } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { and, asc, count, eq, ilike } from "drizzle-orm";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { emailSubscribers } from "../db/schema";
import { loadEmailSettings, parseImportCsv, startImport, startSync } from "../services/email/email.server";

const PAGE = 50;
const FILTERS = [
  ["all", "All"],
  ["subscribed", "Subscribed"],
  ["not_subscribed", "Not subscribed"],
  ["unsubscribed", "Unsubscribed"],
] as const;
const CONSENT_BADGE: Record<string, { tone: "success" | "neutral" | "critical" | "warning"; label: string }> = {
  subscribed: { tone: "success", label: "Subscribed" },
  not_subscribed: { tone: "neutral", label: "Not subscribed" },
  unsubscribed: { tone: "critical", label: "Unsubscribed" },
  pending: { tone: "warning", label: "Pending" },
};

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session } = await getShopify(env).authenticate.admin(request);
  const db = getDb(env);
  const url = new URL(request.url);
  const filter = FILTERS.some(([k]) => k === url.searchParams.get("consent")) ? url.searchParams.get("consent")! : "all";
  const q = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 200);
  const page = Math.max(0, Number(url.searchParams.get("page")) || 0);
  const where = and(
    eq(emailSubscribers.shop, session.shop),
    filter === "all" ? undefined : eq(emailSubscribers.consent, filter),
    // Prefix search keeps the shop+email index usable.
    q ? ilike(emailSubscribers.email, `${q.replace(/[\\%_]/g, "\\$&")}%`) : undefined,
  );
  const [rows, [{ total }], settings] = await Promise.all([
    db.select().from(emailSubscribers).where(where).orderBy(asc(emailSubscribers.email)).limit(PAGE + 1).offset(page * PAGE),
    db.select({ total: count() }).from(emailSubscribers).where(where),
    loadEmailSettings(db, session.shop),
  ]);
  return { rows: rows.slice(0, PAGE), hasNext: rows.length > PAGE, page, filter, q, total, syncStatus: settings.syncStatus, syncedAt: settings.syncedAt };
};

export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session } = await getShopify(env).authenticate.admin(request);
  const form = await request.formData();
  if (form.get("intent") === "sync") {
    await startSync(env, getDb(env), session.shop);
    return { ok: true as const, message: "Syncing subscribers from Shopify" };
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false as const, message: "Choose a CSV file to import." };
  if (file.size > 5 * 1024 * 1024) return { ok: false as const, message: "The file is larger than 5 MB. Split it and import each part." };
  const parsed = parseImportCsv(await file.text());
  if ("error" in parsed) return { ok: false as const, message: parsed.error };
  await startImport(env, session.shop, parsed.rows);
  return { ok: true as const, message: `Importing ${parsed.rows.length.toLocaleString()} subscribers${parsed.skipped ? ` (${parsed.skipped} rows skipped)` : ""}` };
};

export default function Subscribers() {
  const { rows, hasNext, page, filter, q, total, syncStatus, syncedAt } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const navigation = useNavigation();
  const navigate = useNavigate();
  const link = (params: Record<string, string | number>) => `?${new URLSearchParams({ consent: filter, q, page: String(page), ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) })}`;

  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data) shopify.toast.show(fetcher.data.message, { isError: !fetcher.data.ok });
  }, [fetcher.state, fetcher.data]);

  return (
    <s-page heading="Subscribers">
      <fetcher.Form method="post" slot="primary-action">
        <input type="hidden" name="intent" value="sync" />
        <s-button type="submit" variant="primary" {...(syncStatus === "syncing" || fetcher.state !== "idle" ? { loading: true } : {})}>Sync from Shopify</s-button>
      </fetcher.Form>

      <s-grid gridTemplateColumns="220px 1fr" gap="base" alignItems="start">
        <s-box padding="small-200" border="base" borderRadius="base" background="base">
          <s-stack gap="small-100">
            <s-box padding="small-200" borderRadius="base" background="subdued">
              <s-stack direction="inline" gap="small-200" alignItems="center"><s-icon type="person" /><s-text type="strong">Subscribers</s-text></s-stack>
            </s-box>
            <s-box padding="small-200">
              <s-stack direction="inline" gap="small-200" alignItems="center"><s-icon type="filter" /><s-text color="subdued">Segments</s-text><s-badge>Soon</s-badge></s-stack>
            </s-box>
          </s-stack>
        </s-box>
        <s-stack gap="base">
      <s-paragraph>
        Subscribers are your Shopify customers. To add, edit or tag them, manage them in Shopify. Changes sync here automatically.
        {syncedAt ? ` Last full sync ${new Date(syncedAt).toLocaleString()}.` : ""}
      </s-paragraph>

      <s-section heading="Moving from another email provider?">
        <fetcher.Form method="post" encType="multipart/form-data">
          <s-stack gap="base">
            <s-paragraph>
              Import a CSV with an <s-text type="strong">email</s-text> column, and optional first_name, last_name and status columns.
              Anyone marked unsubscribed is unsubscribed in Shopify too, so they won't get your campaigns.
            </s-paragraph>
            <s-drop-zone name="file" accept=".csv,text/csv" label="CSV file" />
            <s-stack direction="inline"><s-button type="submit">Import list</s-button></s-stack>
          </s-stack>
        </fetcher.Form>
      </s-section>

      <s-section padding="none">
        <s-box padding="base">
          <Form method="get">
            <input type="hidden" name="consent" value={filter} />
            <s-stack direction="inline" gap="base" alignItems="end">
              <s-search-field name="q" label="Search by email" labelAccessibilityVisibility="exclusive" placeholder="Search by email" value={q} />
              <s-select name="consent" label="Consent" labelAccessibilityVisibility="exclusive" value={filter} onInput={(e) => (e.currentTarget as unknown as HTMLElement).closest("form")?.requestSubmit()}>
                {FILTERS.map(([key, label]) => <s-option key={key} value={key}>{label}</s-option>)}
              </s-select>
              <s-button type="submit">Search</s-button>
            </s-stack>
          </Form>
        </s-box>
        <s-table
          paginate
          hasPreviousPage={page > 0}
          hasNextPage={hasNext}
          loading={navigation.state === "loading"}
          onPreviousPage={() => navigate(link({ page: page - 1 }))}
          onNextPage={() => navigate(link({ page: page + 1 }))}
        >
          <s-table-header-row>
            <s-table-header listSlot="primary">Customer</s-table-header>
            <s-table-header>Consent status</s-table-header>
            <s-table-header>Signup source</s-table-header>
            <s-table-header format="numeric">Orders</s-table-header>
            <s-table-header>Last updated</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {rows.map((s) => {
              const badge = CONSENT_BADGE[s.consent] ?? { tone: "neutral" as const, label: s.consent };
              return (
                <s-table-row key={s.customerId}>
                  <s-table-cell>
                    <s-stack gap="none">
                      <s-link href={`shopify://admin/customers/${s.customerId}`} target="_blank">{[s.firstName, s.lastName].filter(Boolean).join(" ") || s.email}</s-link>
                      <s-text color="subdued">{s.email}</s-text>
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell><s-badge tone={badge.tone}>{badge.label}</s-badge></s-table-cell>
                  <s-table-cell>{s.source === "import" ? "Import" : s.source === "popup" ? "Popup" : "Shopify"}</s-table-cell>
                  <s-table-cell>{s.ordersCount}</s-table-cell>
                  <s-table-cell>{new Date(s.consentUpdatedAt ?? s.updatedAt).toLocaleDateString()}</s-table-cell>
                </s-table-row>
              );
            })}
          </s-table-body>
        </s-table>
        <s-box padding="base"><s-text color="subdued">{total.toLocaleString()} {total === 1 ? "customer" : "customers"}</s-text></s-box>
      </s-section>
        </s-stack>
      </s-grid>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
