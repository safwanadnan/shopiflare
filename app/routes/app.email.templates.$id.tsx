import { useEffect, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { redirect, useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { and, eq } from "drizzle-orm";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { emailCampaigns, emailTemplates } from "../db/schema";
import { ContentFields, EmailEditor, submitIntent } from "../components/email-editor";
import { loadEmailSettings, parseContentForm, UUID } from "../services/email/email.server";
import { parseBlocks } from "../services/email/render";

async function load(request: Request, env: Env, id: string | undefined) {
  const { session } = await getShopify(env).authenticate.admin(request);
  const db = getDb(env);
  if (!id || !UUID.test(id)) throw new Response("Not found", { status: 404 });
  const template = await db.query.emailTemplates.findFirst({ where: and(eq(emailTemplates.id, id), eq(emailTemplates.shop, session.shop)) });
  if (!template) throw new Response("Not found", { status: 404 });
  return { db, shop: session.shop, template };
}

export const loader = async ({ request, context, params }: LoaderFunctionArgs) => {
  const { db, shop, template } = await load(request, context.cloudflare.env, params.id);
  const settings = await loadEmailSettings(db, shop);
  return { template: { ...template, blocks: parseBlocks(template.blocks) }, brand: settings.brand, shopName: settings.shopName, shopAddress: settings.shopAddress };
};

export const action = async ({ request, context, params }: ActionFunctionArgs) => {
  const { db, shop, template } = await load(request, context.cloudflare.env, params.id);
  const form = await request.formData();
  const intent = form.get("intent");
  if (intent === "delete") {
    await db.delete(emailTemplates).where(eq(emailTemplates.id, template.id));
    return redirect("/app/email/templates");
  }
  const content = parseContentForm(form);
  await db.update(emailTemplates).set({ ...content, updatedAt: new Date() }).where(eq(emailTemplates.id, template.id));
  if (intent === "campaign") {
    const [campaign] = await db.insert(emailCampaigns).values({ ...content, shop }).returning({ id: emailCampaigns.id });
    return redirect(`/app/email/campaigns/${campaign.id}`);
  }
  return { ok: true as const };
};

export default function TemplateEditor() {
  const { template, brand, shopName, shopAddress } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const [previewText, setPreviewText] = useState(template.previewText);

  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data && "ok" in fetcher.data) shopify.toast.show("Template saved");
  }, [fetcher.state, fetcher.data]);

  return (
    <s-page heading={template.name} inlineSize="large">
      <s-link slot="breadcrumb-actions" href="/app/email/templates">Templates</s-link>
      <fetcher.Form method="post" id="template-form">
        <s-stack gap="base">
          <s-section>
            <ContentFields nameLabel="Template name" name={template.name} subject={template.subject} previewText={template.previewText} onPreviewText={setPreviewText} />
          </s-section>
          <s-section heading="Content">
            <EmailEditor name="blocks" initialBlocks={template.blocks} previewText={previewText} brand={brand} shopName={shopName} shopAddress={shopAddress} />
          </s-section>
          <s-stack direction="inline" justifyContent="space-between">
            <s-button tone="critical" variant="tertiary" onClick={() => confirm("Delete this template?") && submitIntent(fetcher, "template-form", "delete")}>Delete template</s-button>
            <s-stack direction="inline" gap="small-200">
              <s-button onClick={() => submitIntent(fetcher, "template-form", "campaign")}>Use in a campaign</s-button>
              <s-button variant="primary" onClick={() => submitIntent(fetcher, "template-form", "save")} {...(fetcher.state !== "idle" ? { loading: true } : {})}>Save</s-button>
            </s-stack>
          </s-stack>
        </s-stack>
      </fetcher.Form>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
