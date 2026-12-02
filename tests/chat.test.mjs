import assert from "node:assert/strict";
import { globSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createServer } from "vite";

// Minimal D1 binding over node:sqlite, same shape as tests/shopify-auth.test.mjs.
function sqliteBinding(db) {
  function prepare(query, args = []) {
    return {
      bind: (...values) => prepare(query, values),
      first: async () => db.prepare(query).get(...args) ?? null,
      all: async () => ({ success: true, results: db.prepare(query).all(...args) }),
      raw: async () => {
        const statement = db.prepare(query);
        statement.setReturnArrays(true);
        return statement.all(...args);
      },
      run: async () => ({ success: true, meta: db.prepare(query).run(...args) }),
    };
  }
  return { prepare };
}

test("chat messages are scoped to a shop and conversation, and validated", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const cacheDir = mkdtempSync(join(tmpdir(), "chatflow-chat-test-"));
  const server = await createServer({ configFile: false, cacheDir, server: { middlewareMode: true, ws: false } });
  try {
    for (const file of globSync("migrations/*.sql").sort()) sqlite.exec(readFileSync(file, "utf8"));
    const { getDb } = await server.ssrLoadModule("/app/db.server.ts");
    const chat = await server.ssrLoadModule("/app/services/chat.server.ts");
    const db = getDb({ DB: sqliteBinding(sqlite) });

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
    sqlite.close();
  }
});
