import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";
import { getDb } from "../db.server";
import { createSession, redeemHandoff } from "../services/inbox-auth.server";

// Redeems the one-time link minted from ChatFlow in Shopify Admin and starts an inbox session.
export const loader = async ({ request, context }: LoaderFunctionArgs) => {
  const db = getDb(context.cloudflare.env);
  const params = new URL(request.url).searchParams;
  const identity = await redeemHandoff(db, params.get("t") ?? "");
  if (!identity) throw redirect("/inbox?expired=1", { headers: { "Referrer-Policy": "no-referrer" } });
  // Only known destinations, never a URL from the query.
  return redirect(params.get("next") === "channels" ? "/inbox/channels" : "/inbox", {
    headers: { "Set-Cookie": await createSession(db, identity), "Referrer-Policy": "no-referrer" },
  });
};
