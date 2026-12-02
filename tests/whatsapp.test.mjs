import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { globSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createServer } from "vite";

// Minimal D1 binding over node:sqlite, same shape as tests/chat.test.mjs.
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

const env = { META_APP_SECRET: "app-secret", WHATSAPP_VERIFY_TOKEN: "verify", WHATSAPP_TOKEN_KEY: "token-key", META_APP_ID: "1", META_CONFIG_ID: "" };
const shop = "one.myshopify.com";
const NUMBER_A = "111111111111111";
const NUMBER_B = "222222222222222";
const WABA = "999999999999999";
const CUSTOMER = "923001234567";

const inbound = (phoneNumberId, id, body, ts = Math.floor(Date.now() / 1000) - 60, extra = {}) => ({
  object: "whatsapp_business_account",
  entry: [{ changes: [{ field: "messages", value: {
    metadata: { phone_number_id: phoneNumberId },
    contacts: [{ wa_id: CUSTOMER, profile: { name: "Ayesha" } }],
    messages: [{ id, from: CUSTOMER, timestamp: String(ts), type: "text", text: { body }, ...extra }],
  } }] }],
});
const statusUpdate = (phoneNumberId, id, status, errors) => ({
  object: "whatsapp_business_account",
  entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: phoneNumberId }, statuses: [{ id, status, errors }] } }] }],
});

async function setup() {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of globSync("migrations/*.sql").sort()) sqlite.exec(readFileSync(file, "utf8"));
  const cacheDir = mkdtempSync(join(tmpdir(), "chatflow-wa-test-"));
  const server = await createServer({ configFile: false, cacheDir, server: { middlewareMode: true, ws: false } });
  const { getDb } = await server.ssrLoadModule("/app/db.server.ts");
  const wa = await server.ssrLoadModule("/app/services/whatsapp.server.ts");
  const chat = await server.ssrLoadModule("/app/services/chat.server.ts");
  return {
    sqlite, wa, chat, db: getDb({ DB: sqliteBinding(sqlite) }),
    async close() { await server.close(); rmSync(cacheDir, { recursive: true, force: true }); sqlite.close(); },
  };
}

// Replaces fetch with a fake Graph API and records calls.
function mockGraph(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ method: init.method ?? "GET", path: u.pathname.replace(/^\/v[\d.]+\//, ""), body: init.body ? JSON.parse(init.body) : null, auth: init.headers?.Authorization });
    const [status, json] = handler(calls.at(-1)) ?? [200, {}];
    return new Response(JSON.stringify(json), { status, headers: { "Content-Type": "application/json" } });
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("webhook signatures and token encryption", async () => {
  const ctx = await setup();
  try {
    const body = new TextEncoder().encode('{"object":"whatsapp_business_account"}');
    const good = `sha256=${createHmac("sha256", "app-secret").update(body).digest("hex")}`;
    assert.equal(await ctx.wa.verifySignature("app-secret", body.buffer, good), true);
    assert.equal(await ctx.wa.verifySignature("other", body.buffer, good), false);
    assert.equal(await ctx.wa.verifySignature("app-secret", new TextEncoder().encode("{}").buffer, good), false);
    assert.equal(await ctx.wa.verifySignature("app-secret", body.buffer, null), false);
    assert.equal(await ctx.wa.verifySignature("app-secret", body.buffer, "sha1=abc"), false);

    const sealed = await ctx.wa.encryptToken("token-key", "EAAG-secret-token");
    assert.ok(!sealed.includes("EAAG"));
    assert.equal(await ctx.wa.decryptToken("token-key", sealed), "EAAG-secret-token");
    await assert.rejects(ctx.wa.decryptToken("wrong-key", sealed));
  } finally {
    await ctx.close();
  }
});

test("parsing keeps text, labels media, drops reactions and malformed data", async () => {
  const ctx = await setup();
  try {
    const { parseWebhook } = ctx.wa;
    assert.deepEqual(parseWebhook({ object: "page", entry: [] }), { messages: [], statuses: [] });
    const media = inbound(NUMBER_A, "wamid.2", "", undefined, { type: "image", image: { caption: "is this in stock?" } });
    assert.equal(parseWebhook(media).messages[0].body, "[Photo] is this in stock?");
    const reaction = inbound(NUMBER_A, "wamid.3", "", undefined, { type: "reaction" });
    assert.equal(parseWebhook(reaction).messages.length, 0);
    const spoofed = inbound("not-a-number", "wamid.4", "hi");
    assert.equal(parseWebhook(spoofed).messages.length, 0);
    const badSender = inbound(NUMBER_A, "wamid.5", "hi", undefined, { from: "<script>" });
    assert.equal(parseWebhook(badSender).messages.length, 0);
  } finally {
    await ctx.close();
  }
});

test("inbound messages are routed by number, idempotent, and statuses only move forward", async () => {
  const ctx = await setup();
  try {
    const { wa, db, sqlite, chat } = ctx;
    const insert = sqlite.prepare("INSERT INTO WhatsAppAccount (phoneNumberId, shop, wabaId, tokenCiphertext, connectedAt) VALUES (?, ?, ?, ?, ?)");
    insert.run(NUMBER_A, shop, WABA, await wa.encryptToken("token-key", "token-a"), 1);
    insert.run(NUMBER_B, shop, WABA, await wa.encryptToken("token-key", "token-b"), 2);

    const first = await wa.handleWebhook(db, inbound(NUMBER_A, "wamid.1", "Is COD available?"));
    assert.equal(first.length, 1);
    assert.equal(first[0].shop, shop);
    assert.equal((await wa.handleWebhook(db, inbound(NUMBER_A, "wamid.1", "Is COD available?"))).length, 0, "Meta retries don't duplicate");
    assert.equal((await wa.handleWebhook(db, inbound("333333333333333", "wamid.x", "hi"))).length, 0, "unknown numbers are ignored");

    const otherNumber = await wa.handleWebhook(db, inbound(NUMBER_B, "wamid.b1", "Hello second store number"));
    assert.notEqual(otherNumber[0].message.conversation, first[0].message.conversation, "one thread per store number");
    assert.equal(await chat.isWebConversation(db, shop, first[0].message.conversation), false, "widget can't touch WhatsApp threads");

    // An agent reply goes out from the number the customer wrote to.
    const graph = mockGraph((call) => (call.path.endsWith("/messages") ? [200, { messages: [{ id: "wamid.out" }] }] : undefined));
    try {
      const reply = await wa.sendWhatsAppText(env, db, shop, otherNumber[0].message.conversation, "Yes, we deliver to Karachi.");
      assert.equal(graph.calls[0].path, `${NUMBER_B}/messages`);
      assert.equal(graph.calls[0].auth, "Bearer token-b");
      assert.deepEqual(graph.calls[0].body.to, CUSTOMER);
      assert.equal(reply.externalId, "wamid.out");
      assert.equal(reply.status, "sent");
    } finally {
      graph.restore();
    }

    assert.equal((await wa.handleWebhook(db, statusUpdate(NUMBER_B, "wamid.out", "read"))).at(0).message.status, "read");
    assert.equal((await wa.handleWebhook(db, statusUpdate(NUMBER_B, "wamid.out", "delivered"))).length, 0, "late delivered doesn't undo read");
    const failed = await wa.handleWebhook(db, statusUpdate(NUMBER_B, "wamid.out", "failed", [{ message: "Re-engagement message" }]));
    assert.equal(failed[0].message.status, "failed");
    assert.equal(failed[0].message.error, "Re-engagement message");
  } finally {
    await ctx.close();
  }
});

test("replies respect the 24-hour window and disconnected numbers", async () => {
  const ctx = await setup();
  try {
    const { wa, db, sqlite } = ctx;
    sqlite.prepare("INSERT INTO WhatsAppAccount (phoneNumberId, shop, wabaId, tokenCiphertext, connectedAt) VALUES (?, ?, ?, ?, ?)")
      .run(NUMBER_A, shop, WABA, await wa.encryptToken("token-key", "token-a"), 1);
    const old = Math.floor((Date.now() - 25 * 3600_000) / 1000);
    const [{ message }] = await wa.handleWebhook(db, inbound(NUMBER_A, "wamid.old", "hello", old));
    const graph = mockGraph(() => [200, { messages: [{ id: "x" }] }]);
    try {
      await assert.rejects(wa.sendWhatsAppText(env, db, shop, message.conversation, "late reply"), /24 hours/);
      await wa.handleWebhook(db, inbound(NUMBER_A, "wamid.new", "still there?"));
      await wa.disconnectAccount(env, db, shop, NUMBER_A);
      await assert.rejects(wa.sendWhatsAppText(env, db, shop, message.conversation, "reply"), /disconnected/);
      assert.equal(graph.calls.filter((c) => c.path.endsWith("/messages")).length, 0, "nothing was sent");
      assert.deepEqual(graph.calls.map((c) => `${c.method} ${c.path}`), [`DELETE ${WABA}/subscribed_apps`], "last number unsubscribes the account");
      await assert.rejects(wa.sendWhatsAppText(env, db, shop, "00000000-0000-4000-8000-000000000001", "hi"), /isn't a WhatsApp conversation/);
    } finally {
      graph.restore();
    }
  } finally {
    await ctx.close();
  }
});

test("connecting checks the number belongs to the account and to no other store", async () => {
  const ctx = await setup();
  try {
    const { wa, db, sqlite } = ctx;
    const numbers = { data: [{ id: NUMBER_A, display_phone_number: "+92 300 0000000", verified_name: "Demo Store" }] };
    const graph = mockGraph((call) => (call.path.startsWith(`${WABA}/phone_numbers`) ? [200, numbers] : [200, { success: true }]));
    try {
      await assert.rejects(wa.connectAccount(env, db, shop, { wabaId: WABA, phoneNumberId: NUMBER_B, token: "x".repeat(40) }), /isn't in this WhatsApp Business account/);
      await assert.rejects(wa.connectAccount(env, db, shop, { wabaId: "abc", phoneNumberId: NUMBER_A, token: "x".repeat(40) }), /numeric IDs/);
      await assert.rejects(wa.connectAccount({}, db, shop, { wabaId: WABA, phoneNumberId: NUMBER_A, token: "x".repeat(40) }), /isn't available/);

      const connected = await wa.connectAccount(env, db, shop, { wabaId: WABA, phoneNumberId: NUMBER_A, token: "EAAG".padEnd(40, "z") });
      assert.equal(connected.displayPhoneNumber, "+92 300 0000000");
      assert.ok(graph.calls.some((c) => c.method === "POST" && c.path === `${WABA}/subscribed_apps`), "subscribes the account's webhooks");
      const stored = sqlite.prepare("SELECT tokenCiphertext FROM WhatsAppAccount WHERE phoneNumberId = ?").get(NUMBER_A).tokenCiphertext;
      assert.ok(!stored.includes("EAAG"), "token is stored encrypted");

      await assert.rejects(wa.connectAccount(env, db, "two.myshopify.com", { wabaId: WABA, phoneNumberId: NUMBER_A, token: "y".repeat(40) }), /another store/);
      await wa.connectAccount(env, db, shop, { wabaId: WABA, phoneNumberId: NUMBER_A, token: "z".repeat(40) }); // reconnect refreshes
      assert.equal((await wa.listAccounts(db, shop)).length, 1);
    } finally {
      graph.restore();
    }
  } finally {
    await ctx.close();
  }
});
