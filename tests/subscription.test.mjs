import assert from "node:assert/strict";
import { globSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createServer } from "vite";
import { sqliteBinding } from "./d1.mjs";

test("a billing webhook updates the price and keeps what only the sync knows", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const cacheDir = mkdtempSync(join(tmpdir(), "shopiflare-subscription-test-"));
  const server = await createServer({ configFile: false, cacheDir, server: { middlewareMode: true, ws: false } });
  try {
    for (const file of globSync("migrations/*.sql").sort()) sqlite.exec(readFileSync(file, "utf8"));
    const shop = "fixture.myshopify.com";
    sqlite.prepare("INSERT INTO Shop (id, shopifyDomain) VALUES ('77', ?)").run(shop);
    const { getDb } = await server.ssrLoadModule("/app/db.server.ts");
    const { processAppSubscriptionWebhook, syncAppSubscriptionsFromGraphql } = await server.ssrLoadModule("/app/services/subscription.server.ts");
    const db = getDb({ DB: sqliteBinding(sqlite) });

    const id = "gid://shopify/AppSubscription/5";
    const lineItems = [{ id: "1", plan: { pricingDetails: { __typename: "AppRecurringPricing", price: { amount: "19.0", currencyCode: "USD" }, interval: "EVERY_30_DAYS" } } }];
    const admin = { graphql: async () => Response.json({ data: { appInstallation: { activeSubscriptions: [
      { id, name: "Pro", status: "ACTIVE", test: true, trialDays: 7, currentPeriodEnd: "2027-02-01T00:00:00Z", lineItems },
    ] } } }) };
    const [synced] = await syncAppSubscriptionsFromGraphql(admin, shop, db);
    assert.equal(synced.price, 19);
    // The sync reads one line item, so usage terms are set by hand to check they survive.
    sqlite.exec("UPDATE AppSubscription SET terms = 'Per order'");

    // Shopify's documented payload: the price sits on the subscription itself.
    const saved = await processAppSubscriptionWebhook({ app_subscription: {
      admin_graphql_api_id: id, name: "Pro", status: "ACTIVE", admin_graphql_api_shop_id: "gid://shopify/Shop/77",
      created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-02T00:00:00Z",
      currency: "EUR", capped_amount: "30.0", price: "290.00", interval: "annual", plan_handle: "pro",
    } }, shop, db);
    assert.deepEqual([saved.price, saved.currency, saved.interval, saved.cappedAmount], [290, "EUR", "ANNUAL", 30]);
    assert.deepEqual(
      [saved.lineItems, saved.trialDays, saved.currentPeriodEnd, saved.test, saved.terms],
      [JSON.stringify(lineItems), 7, new Date("2027-02-01T00:00:00Z"), true, "Per order"],
    );
  } finally {
    await server.close();
    sqlite.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});
