import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { redirect, useLoaderData, useSubmit } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { desc, eq } from "drizzle-orm";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { emailTemplates } from "../db/schema";
import { contentFrom } from "../services/email/email.server";
import { STARTERS } from "../services/email/starters";
import { TemplateCard } from "../components/email-editor";

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session } = await getShopify(env).authenticate.admin(request);
  const saved = await getDb(env).select({ id: emailTemplates.id, name: emailTemplates.name, updatedAt: emailTemplates.updatedAt })
    .from(emailTemplates).where(eq(emailTemplates.shop, session.shop)).orderBy(desc(emailTemplates.updatedAt)).limit(100);
  return { saved, starters: STARTERS.map(({ key, name, description }) => ({ key, name, description })) };
};

export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session } = await getShopify(env).authenticate.admin(request);
  const db = getDb(env);
  const source = String((await request.formData()).get("source") ?? "");
  const content = await contentFrom(db, session.shop, source || null);
  const [created] = await db.insert(emailTemplates).values({ ...content, shop: session.shop }).returning({ id: emailTemplates.id });
  return redirect(`/app/email/templates/${created.id}`);
};

export default function Templates() {
  const { saved, starters } = useLoaderData<typeof loader>();
  const submit = useSubmit();
  const create = (source: string) => submit({ source }, { method: "post" });

  return (
    <s-page heading="Templates">
      <s-button slot="secondary-actions" href="/app/email/settings">Manage brand and styling</s-button>
      <s-section heading="Start a new template">
        <s-grid gridTemplateColumns="repeat(auto-fill, minmax(200px, 1fr))" gap="base">
          <TemplateCard title="Start from blank" body="Build an email from an empty canvas." onSelect={() => create("")} />
          {starters.map((s) => <TemplateCard key={s.key} title={s.name} body={s.description} onSelect={() => create(s.key)} />)}
        </s-grid>
      </s-section>
      <s-section heading="Your templates">
        {saved.length === 0 ? (
          <s-paragraph>Templates you save appear here.</s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Name</s-table-header>
              <s-table-header>Last edited</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {saved.map((t) => (
                <s-table-row key={t.id}>
                  <s-table-cell><s-link href={`/app/email/templates/${t.id}`}>{t.name}</s-link></s-table-cell>
                  <s-table-cell>{new Date(t.updatedAt).toLocaleDateString()}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
