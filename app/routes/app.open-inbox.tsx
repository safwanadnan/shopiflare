import type { ActionFunctionArgs } from "react-router";
import { getShopify } from "../shopify.server";
import { getDb } from "../db.server";
import { createHandoff } from "../services/inbox-auth.server";

// Mints a single-use, 60-second sign-in link to the standalone inbox for the signed-in staff member's store.
export const action = async ({ request, context }: ActionFunctionArgs) => {
  const env = context.cloudflare.env;
  const { session, sessionToken } = await getShopify(env).authenticate.admin(request);
  const token = await createHandoff(getDb(env), session.shop, sessionToken?.sub ?? null);
  const next = new URL(request.url).searchParams.get("next") === "channels" ? "&next=channels" : "";
  return Response.json({ url: `${env.INBOX_URL}/inbox/auth?t=${token}${next}` }, { headers: { "Cache-Control": "no-store" } });
};
