import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { testDatabase } from "./pg.mjs";
import { verifyShopifyWebhook } from "../app/services/shopify-webhook-auth.server.ts";

const secret = "fixture-secret";
const body = '{ "shop_id": 123 }';
const signature = createHmac("sha256", secret).update(body).digest("base64");

function request(raw = body, headers = {}) {
  return new Request("https://worker.example/webhooks/compliance", {
    method: "POST",
    body: raw,
    headers: {
      "x-shopify-shop-domain": "fixture.myshopify.com",
      "x-shopify-topic": "shop/redact",
      "x-shopify-hmac-sha256": signature,
      ...headers,
    },
  });
}

const verify = input => verifyShopifyWebhook(input, { SHOPIFY_API_SECRET: secret }, ["shop/redact"]);

test("a signed compliance delivery needs no session or database binding", async () => {
  assert.deepEqual(await verify(request()), {
    shop: "fixture.myshopify.com",
    topic: "shop/redact",
    payload: { shop_id: 123 },
  });
  await assert.rejects(verify(request('{"shop_id":123}')), { status: 401 });
  await assert.rejects(verify(request(body, { "x-shopify-topic": "app/uninstalled" })), { status: 400 });
  await assert.rejects(verify(request(body, { "x-shopify-shop-domain": "other.example" })), { status: 400 });
});

test("an oversized stream is rejected without trusting Content-Length", async () => {
  await assert.rejects(verify(request("x".repeat(1024 * 1024 + 1))), { status: 413 });
});

test("the migration blocks new non-expiring offline credentials and allows rotation", async () => {
  const pg = await testDatabase();
  try {
    const insert = (id, isOnline, token, expires) => pg.sql`INSERT INTO "Session" (id, shop, state, "isOnline", "accessToken", expires)
      VALUES (${id}, 'fixture.myshopify.com', '', ${isOnline}, ${token}, ${expires})`;
    await assert.rejects(insert("offline", false, "legacy", null), /Session_offline_expiry/);
    await insert("offline", false, "new", new Date("2099-01-01T00:00:00.000Z"));
    await assert.rejects(pg.sql`UPDATE "Session" SET expires = NULL WHERE id = 'offline'`, /Session_offline_expiry/);
    await pg.sql`UPDATE "Session" SET "accessToken" = '', expires = NULL WHERE id = 'offline'`;
    await insert("online", true, "online", null);
    assert.equal((await pg.sql`SELECT count(*)::int AS n FROM "Session"`)[0].n, 2);
  } finally {
    await pg.drop();
  }
});
