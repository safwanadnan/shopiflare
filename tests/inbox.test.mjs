import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { testDatabase } from "./pg.mjs";
import { createServer } from "vite";


async function load() {
  const pg = await testDatabase();
  const cacheDir = mkdtempSync(join(tmpdir(), "chatflow-inbox-test-"));
  const server = await createServer({ configFile: false, cacheDir, server: { middlewareMode: true, ws: false } });
  const { getDb } = await server.ssrLoadModule("/app/db.server.ts");
  const db = getDb(pg.env);
  return {
    sql: pg.sql,
    db,
    load: path => server.ssrLoadModule(path),
    async close() {
      await server.close();
      rmSync(cacheDir, { recursive: true, force: true });
      await pg.drop(db);
    },
  };
}

const shop = "one.myshopify.com";
const cookieRequest = setCookie => new Request("https://inbox.example/inbox", { headers: { Cookie: setCookie.split(";")[0] } });

test("inbox handoff links work once, expire, and sessions end when the shop uninstalls", async () => {
  const ctx = await load();
  try {
    const auth = await ctx.load("/app/services/inbox-auth.server.ts");
    await ctx.sql`INSERT INTO "ShopifyAuthState" (shop) VALUES (${shop})`;
    const now = Date.now();

    const token = await auth.createHandoff(ctx.db, shop, "42", now);
    assert.equal(await auth.redeemHandoff(ctx.db, "not-a-token", now), null);
    assert.deepEqual(await auth.redeemHandoff(ctx.db, token, now + 1000), { shop, userId: "42" });
    assert.equal(await auth.redeemHandoff(ctx.db, token, now + 2000), null, "second use is rejected");
    const late = await auth.createHandoff(ctx.db, shop, null, now);
    assert.equal(await auth.redeemHandoff(ctx.db, late, now + 61_000), null, "expired after a minute");
    assert.equal((await ctx.sql`SELECT count(*)::int AS n FROM "InboxAuthToken" WHERE "tokenHash" = ${token}`)[0].n, 0, "raw tokens are never stored");

    const setCookie = await auth.createSession(ctx.db, { shop, userId: "42" }, now);
    assert.match(setCookie, /^__Host-cf_inbox=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax;/);
    assert.deepEqual(await auth.getInboxIdentity(ctx.db, cookieRequest(setCookie), now), { shop, userId: "42" });
    assert.equal(await auth.getInboxIdentity(ctx.db, new Request("https://inbox.example/inbox"), now), null);
    assert.equal(await auth.getInboxIdentity(ctx.db, cookieRequest(setCookie), now + 31 * 86_400_000), null, "sessions expire");

    await ctx.sql`UPDATE "ShopifyAuthState" SET "uninstalledAt" = ${new Date().toISOString()} WHERE shop = ${shop}`;
    assert.equal(await auth.getInboxIdentity(ctx.db, cookieRequest(setCookie), now), null, "uninstalled shops lose access");
    await ctx.sql`UPDATE "ShopifyAuthState" SET "uninstalledAt" = NULL WHERE shop = ${shop}`;

    await auth.destroySession(ctx.db, cookieRequest(setCookie));
    assert.equal(await auth.getInboxIdentity(ctx.db, cookieRequest(setCookie), now), null, "signed out");

    const other = await auth.createSession(ctx.db, { shop, userId: null }, now);
    await auth.deleteShopInboxAccess(ctx.db, shop);
    assert.equal(await auth.getInboxIdentity(ctx.db, cookieRequest(other), now), null, "redact and uninstall clear sessions");

    assert.equal(auth.isSameOrigin(new Request("https://inbox.example/x", { headers: { Origin: "https://inbox.example" } }), "https://inbox.example"), true);
    assert.equal(auth.isSameOrigin(new Request("https://inbox.example/x", { headers: { Origin: "https://evil.example" } }), "https://inbox.example"), false);
    assert.equal(auth.isSameOrigin(new Request("https://inbox.example/x"), "https://inbox.example"), false);
  } finally {
    await ctx.close();
  }
});

test("widget socket passes are bound to one shop and conversation and expire", async () => {
  const ctx = await load();
  try {
    const rt = await ctx.load("/app/services/realtime.server.ts");
    const conversation = "00000000-0000-4000-8000-000000000001";
    const now = Date.now();
    const pass = await rt.signWidgetToken("secret", shop, conversation, now);
    assert.deepEqual(await rt.verifyWidgetToken("secret", pass, now), { shop, conversation });
    assert.equal(await rt.verifyWidgetToken("other-secret", pass, now), null);
    assert.equal(await rt.verifyWidgetToken("secret", pass, now + 61 * 60_000), null);
    const [payload, signature] = pass.split(".");
    const forged = Buffer.from(JSON.stringify({ s: "two.myshopify.com", c: conversation, e: now + 60_000 })).toString("base64url");
    assert.equal(await rt.verifyWidgetToken("secret", `${forged}.${signature}`, now), null);
    assert.equal(await rt.verifyWidgetToken("secret", `${payload}.${signature}.x`, now), null);
    assert.equal(await rt.verifyWidgetToken("secret", "garbage", now), null);
  } finally {
    await ctx.close();
  }
});

test("the theme check finds only ChatFlow's embed", async () => {
  const ctx = await load();
  try {
    const { findEmbed } = await ctx.load("/app/services/theme-embed.server.ts");
    const data = `/* generated */ ${JSON.stringify({
      current: {
        blocks: {
          a: { type: "shopify://apps/other-chat/blocks/chat/11111111-2222", settings: { position: "right" } },
          b: { type: "shopify://apps/chatflow-dev/blocks/chat/0d2f5c1e-0000-4000-8000-000000000001", disabled: false, settings: { position: "left" } },
        },
      },
    })}`;
    assert.equal(findEmbed(data, "chatflow-dev")?.type, "shopify://apps/chatflow-dev/blocks/chat/0d2f5c1e-0000-4000-8000-000000000001");
    assert.equal(findEmbed(data, "chatflow"), undefined, "a handle prefix must not match another app");
    assert.equal(findEmbed(JSON.stringify({ current: {} }), "chatflow-dev"), undefined);
  } finally {
    await ctx.close();
  }
});
