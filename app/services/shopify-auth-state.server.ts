import { AsyncLocalStorage } from "node:async_hooks";
import type { AbstractFetchFunc } from "@shopify/shopify-api/runtime";
import { and, eq, gt, lte, sql } from "drizzle-orm";
import { getDb } from "../db.server";
import { sessions, shopifyAuthStates as auth, shops } from "../db/schema";

const leaseMs = 60_000;
const oauthTimeoutMs = 15_000;
// Database clock, so leases don't depend on Worker clock skew.
const dbNow = sql`(extract(epoch from clock_timestamp()) * 1000)::bigint`;

type AuthMode = "admin" | "background";
type AuthState = {
  generation: number;
  authorizedAt: number;
  uninstalledAt: string | null;
};

export type ShopifyAuthLease = AuthState & {
  shop: string;
  token: string;
  startedAt: number;
  expiresAt: number;
};

type AuthContext = {
  env: Env;
  mode: AuthMode;
  lease?: ShopifyAuthLease;
  grantReceived?: boolean;
  afterAuth?: () => Promise<void>;
};

export const shopifyAuthContext = new AsyncLocalStorage<AuthContext>();

export function ownedLease(lease: ShopifyAuthLease) {
  return and(
    eq(auth.shop, lease.shop), eq(auth.generation, lease.generation), eq(auth.leaseToken, lease.token),
    gt(auth.leaseExpiresAt, dbNow),
  );
}

export async function acquireShopifyAuthLease(env: Env, shop: string, waitMs: number): Promise<ShopifyAuthLease> {
  const token = crypto.randomUUID();
  const deadline = Date.now() + waitMs;
  while (true) {
    const [state] = await getDb(env).insert(auth)
      .values({ shop, leaseToken: token, leaseExpiresAt: sql`${dbNow} + ${leaseMs}` })
      .onConflictDoUpdate({
        target: auth.shop,
        set: { leaseToken: sql`excluded."leaseToken"`, leaseExpiresAt: sql`excluded."leaseExpiresAt"` },
        setWhere: lte(auth.leaseExpiresAt, dbNow),
      })
      .returning({
        generation: auth.generation, authorizedAt: auth.authorizedAt,
        uninstalledAt: auth.uninstalledAt, expiresAt: auth.leaseExpiresAt,
      });
    if (state) return { ...state, shop, token, startedAt: state.expiresAt - leaseMs };
    if (Date.now() >= deadline) {
      throw new Response("Shopify authorization is busy. Retry shortly.", {
        status: 503,
        headers: { "Retry-After": "1" },
      });
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}

async function releaseShopifyAuthLease(env: Env, lease: ShopifyAuthLease) {
  try {
    await getDb(env).update(auth).set({ leaseToken: null, leaseExpiresAt: 0 })
      .where(and(eq(auth.shop, lease.shop), eq(auth.leaseToken, lease.token)));
  } catch {
    // Expiry still frees the lease if the database is temporarily unavailable.
    console.warn({ message: "shopify.auth_lease_release_failed" });
  }
}

export async function runWithShopifyAuth<T>(env: Env, mode: AuthMode, work: () => Promise<T>): Promise<T> {
  const context: AuthContext = { env, mode };
  let result: T;
  try {
    result = await shopifyAuthContext.run(context, work);
  } finally {
    if (context.lease) await releaseShopifyAuthLease(env, context.lease);
  }
  await context.afterAuth?.();
  return result;
}

/** Only the pinned SDK's credential exchange/refresh endpoint needs the lease. */
export function coordinateShopifyOAuth(transport: AbstractFetchFunc): AbstractFetchFunc {
  return async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname !== "/admin/oauth/access_token") return transport(input, init);
    const context = shopifyAuthContext.getStore();
    const lease = context?.lease;
    if (!lease || url.protocol !== "https:" || url.hostname !== lease.shop ||
      lease.expiresAt - Date.now() <= oauthTimeoutMs) {
      throw new Error("Shopify OAuth requires an active lease for this shop.");
    }

    context.grantReceived = false;
    const timeout = AbortSignal.timeout(oauthTimeoutMs);
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const response = await transport(input, {
      ...init,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      // Workers reject redirect: "error" without a compatibility flag; "manual" plus this check never follows one either.
      redirect: "manual",
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error("Shopify OAuth token endpoint responded with a redirect.");
    }
    context.grantReceived = response.ok;
    return response;
  };
}

export async function uninstallShopifyCredentials(env: Env, shop: string, triggeredAt: string | null) {
  const eventAt = triggeredAt ? Date.parse(triggeredAt) : NaN;
  if ((triggeredAt && !Number.isFinite(eventAt)) || eventAt > Date.now() + 300_000) {
    throw new Response("Invalid Shopify uninstall timestamp.", { status: 400 });
  }

  // Shopify webhooks have a short response deadline. Let Shopify retry contention.
  const lease = await acquireShopifyAuthLease(env, shop, 500);
  try {
    if (lease.uninstalledAt) return;
    if (lease.authorizedAt && !Number.isFinite(eventAt)) {
      throw new Response("Shopify uninstall timestamp is required.", { status: 503 });
    }
    if (Number.isFinite(eventAt) && eventAt < lease.authorizedAt) return;

    const now = new Date();
    // The fencing UPDATE locks the auth row until commit, so the later writes can't race a new grant.
    await getDb(env).transaction(async tx => {
      const fenced = await tx.update(auth)
        .set({ generation: sql`${auth.generation} + 1`, uninstalledAt: now.toISOString() })
        .where(ownedLease(lease))
        .returning({ shop: auth.shop });
      if (fenced.length !== 1) {
        throw new Response("Shopify authorization changed during uninstall.", { status: 503 });
      }
      await tx.delete(sessions).where(eq(sessions.shop, shop));
      await tx.update(shops).set({ accessToken: null, uninstalledAt: now, updatedAt: now })
        .where(eq(shops.shopifyDomain, shop));
    });
  } finally {
    await releaseShopifyAuthLease(env, lease);
  }
}
