import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { redirect, useLoaderData, useSubmit } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { desc, eq } from "drizzle-orm";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { emailCampaigns, emailTemplates } from "../db/schema";
import { contentFrom } from "../services/email/email.server";
import { STARTERS } from "../services/email/starters";
import { TemplateCard } from "../components/email-editor";

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session } = await getShopify(env).authenticate.admin(request);
  const saved = await getDb(env).select({ id: emailTemplates.id, name: emailTemplates.name, subject: emailTemplates.subject })
    .from(emailTemplates).where(eq(emailTemplates.shop, session.shop)).orderBy(desc(emailTemplates.updatedAt)).limit(50);
  return { saved, starters: STARTERS.map(({ key, name, description }) => ({ key, name, description })) };
};

export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session } = await getShopify(env).authenticate.admin(request);
  const db = getDb(env);
  const source = String((await request.formData()).get("source") ?? "");
  const content = await contentFrom(db, session.shop, source || null);
  const name = `${content.name} – ${new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
  const [created] = await db.insert(emailCampaigns).values({ ...content, name, shop: session.shop }).returning({ id: emailCampaigns.id });
  return redirect(`/app/email/campaigns/${created.id}`);
};

export default function NewCampaign() {
  const { saved, starters } = useLoaderData<typeof loader>();
  const submit = useSubmit();
  const create = (source: string) => submit({ source }, { method: "post" });
  return (
    <s-page heading="Create campaign">
      <s-link slot="breadcrumb-actions" href="/app/email/campaigns">Campaigns</s-link>
      {saved.length > 0 && (
        <s-section heading="Your templates">
          <s-grid gridTemplateColumns="repeat(auto-fill, minmax(200px, 1fr))" gap="base">
            {saved.map((t) => <TemplateCard key={t.id} title={t.name} body={t.subject || "No subject yet"} onSelect={() => create(t.id)} />)}
          </s-grid>
        </s-section>
      )}
      <s-section heading="Pick a template to start">
        <s-grid gridTemplateColumns="repeat(auto-fill, minmax(200px, 1fr))" gap="base">
          <TemplateCard title="Start from blank" body="Build an email from an empty canvas." onSelect={() => create("")} />
          {starters.map((s) => <TemplateCard key={s.key} title={s.name} body={s.description} onSelect={() => create(s.key)} />)}
        </s-grid>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
