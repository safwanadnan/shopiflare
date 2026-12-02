import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { testDatabase } from "./pg.mjs";
import { createServer } from "vite";


test("chat messages are scoped to a shop and conversation, and validated", async () => {
  const pg = await testDatabase();
  let db;
  const cacheDir = mkdtempSync(join(tmpdir(), "chatflow-chat-test-"));
  const server = await createServer({ configFile: false, cacheDir, server: { middlewareMode: true, ws: false } });
  try {
    const { getDb } = await server.ssrLoadModule("/app/db.server.ts");
    const chat = await server.ssrLoadModule("/app/services/chat.server.ts");
    db = getDb(pg.env);

    const a = "00000000-0000-4000-8000-000000000001";
    const b = "00000000-0000-4000-8000-000000000002";
    const first = await chat.sendMessage(db, "one.myshopify.com", a, "visitor", "hello");
    await chat.sendMessage(db, "one.myshopify.com", a, "agent", "hi there");
    await chat.sendMessage(db, "one.myshopify.com", b, "visitor", "other");
    await chat.sendMessage(db, "two.myshopify.com", a, "visitor", "another shop");

    const bodies = rows => rows.map(m => m.body);
    assert.deepEqual(bodies(await chat.listMessages(db, "one.myshopify.com", a)), ["hello", "hi there"]);
    assert.deepEqual(bodies(await chat.listMessages(db, "one.myshopify.com", a, first.id)), ["hi there"]);
    assert.deepEqual(bodies(await chat.listConversations(db, "one.myshopify.com")), ["other", "hi there"]);

    // A long chat opens on its newest 200 messages, oldest first.
    const c = "00000000-0000-4000-8000-000000000003";
    for (let i = 0; i < 205; i++) await chat.sendMessage(db, "one.myshopify.com", c, "visitor", `m${i}`);
    const long = bodies(await chat.listMessages(db, "one.myshopify.com", c));
    assert.equal(long.length, 200);
    assert.equal(long[0], "m5");
    assert.equal(long.at(-1), "m204");

    await chat.deleteShopMessages(db, "one.myshopify.com");
    assert.deepEqual(await chat.listConversations(db, "one.myshopify.com"), []);
    assert.equal((await chat.listConversations(db, "two.myshopify.com")).length, 1);

    assert.equal(chat.parseBody("  hi "), "hi");
    assert.equal(chat.parseBody("   "), null);
    assert.equal(chat.parseBody("x".repeat(2001)), null);
    assert.equal(chat.parseBody(null), null);
    assert.equal(chat.isConversationId(a), true);
    assert.equal(chat.isConversationId("../etc"), false);
  } finally {
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
    await pg.drop(db);
  }
});
