import type { LoaderFunctionArgs } from "react-router";
import { getShopify } from "../shopify.server";

/** Loader for admin pages whose data comes from the browser (Shopify Analytics) rather than our server. */
export const authOnlyLoader = async ({ request, context }: LoaderFunctionArgs) => {
  await getShopify(context.cloudflare.env).authenticate.admin(request);
  return null;
};
