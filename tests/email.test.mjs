import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createServer } from "vite";
import { testDatabase } from "./pg.mjs";

async function setup() {
  const pg = await testDatabase();
  const cacheDir = mkdtempSync(join(tmpdir(), "chatflow-email-test-"));
  const server = await createServer({ configFile: false, cacheDir, server: { middlewareMode: true, ws: false } });
  const load = path => server.ssrLoadModule(path);
  const { getDb } = await load("/app/db.server.ts");
  const queued = [];
  const env = {
    ...pg.env,
    SHOPIFY_APP_URL: "https://app.example", SHOPIFY_API_KEY: "key", SHOPIFY_API_SECRET: "secret",
    POSTSHIBA_API_KEY: "ps-key", POSTSHIBA_TEAM_ID: "team1", POSTSHIBA_CLUSTER_ID: "cl1", POSTSHIBA_SENDING_ZONE: "chatflow.tech", CLOUDFLARE_DNS_TOKEN: "cf", POSTSHIBA_WEBHOOK_SECRET: "whsec",
    EMAIL_QUEUE: { send: async body => queued.push(body), sendBatch: async messages => queued.push(...messages.map(m => m.body)) },
  };
  return {
    env, queued, sql: pg.sql, db: getDb(env), load,
    async close() { await server.close(); rmSync(cacheDir, { recursive: true, force: true }); await pg.drop(getDb(env)); },
  };
}

test("rendering escapes merchant text and only keeps merge tags as Liquid", async () => {
  const ctx = await setup();
  try {
    const r = await ctx.load("/app/services/email/render.ts");
    const blocks = r.parseBlocks([
      { id: "a", type: "text", text: "Hi {{ first_name }} <b>x</b> {% assign a = 1 %} {{ t }}", align: "left" },
      { id: "b", type: "button", label: "Shop", href: "https://shop.example/sale", align: "center" },
      { id: "c", type: "button", label: "Bad", href: "javascript:alert(1)", align: "center" },
      { id: "d", type: "nonsense" },
    ]);
    assert.equal(blocks.length, 3, "unknown block types are dropped");
    assert.equal(blocks[2].href, "", "only http(s) links survive");
    const out = r.renderEmail({ blocks, brand: r.DEFAULT_BRAND, previewText: "", shopName: "Shop <&>", shopAddress: "", appUrl: "https://app.example", mode: "send" });
    assert.match(out.html, /Hi \{\{ first_name \| escape \}\}/);
    assert.ok(!out.html.includes("<b>x</b>") && !out.html.includes("{%") && !out.html.includes("{{ t }} &"), "merchant markup and Liquid are inert");
    assert.ok(out.html.includes("&#123;&#123; t &#125;&#125;"), "a merchant can't reference the tracking token");
    assert.deepEqual(out.links, ["https://shop.example/sale"]);
    assert.ok(out.html.includes('href="https://app.example/e/c/{{ t }}/0"'), "links go through click tracking");
    assert.ok(out.html.includes("https://app.example/e/u/{{ t }}") && out.html.includes("https://app.example/e/o/{{ t }}"));
    assert.ok(out.html.includes("Shop &lt;&amp;&gt;"));
    assert.equal(r.renderSubject("{{ first_name }}, {% if x %}sale", { kind: "send" }), "{{ first_name }},  if x sale");
  } finally {
    await ctx.close();
  }
});

test("CSV import parsing and webhook signatures", async () => {
  const ctx = await setup();
  try {
    const email = await ctx.load("/app/services/email/email.server.ts");
    const parsed = email.parseImportCsv("Email,First Name,Status\nA@x.com,Ann,subscribed\nnot-an-email,B,\nc@x.com,,unsubscribed\n");
    assert.deepEqual(parsed, { rows: [
      { email: "a@x.com", firstName: "Ann", lastName: "", subscribed: true },
      { email: "c@x.com", firstName: "", lastName: "", subscribed: false },
    ], skipped: 1 });
    assert.ok("error" in email.parseImportCsv("name\nAnn"));

    const { verifyPostShibaWebhook } = await ctx.load("/app/services/email/postshiba.server.ts");
    const body = '[{"event":"delivered"}]';
    const ts = String(Math.floor(Date.now() / 1000));
    const sign = (secret, t = ts) => `sha256=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
    const req = (sig, t = ts) => new Request("https://app.example/webhooks/postshiba", { method: "POST", body, headers: { "X-Capsule-Timestamp": t, "X-Capsule-Signature": sig } });
    assert.deepEqual(await verifyPostShibaWebhook(req(sign("whsec")), "whsec"), [{ event: "delivered" }]);
    await assert.rejects(verifyPostShibaWebhook(req(sign("other")), "whsec"), { status: 401 });
    const old = String(Number(ts) - 3600);
    await assert.rejects(verifyPostShibaWebhook(req(sign("whsec", old), old), "whsec"), { status: 401 });
  } finally {
    await ctx.close();
  }
});

test("a campaign sends to subscribed customers once, then tracking, delivery and attribution update its sends", async () => {
  const ctx = await setup();
  const originalFetch = globalThis.fetch;
  const bulks = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("/emails/bulk?reference=")) return Response.json([]);
    if (url.endsWith("/emails/bulk")) {
      const body = JSON.parse(init.body);
      bulks.push({ body, headers: init.headers });
      return Response.json({ id: "b1", status: "accepted", messages: body.messages.map((m, i) => ({ to: m.to, message_id: `m${i}` })) }, { status: 202 });
    }
    if (url.startsWith("https://api.shopify.com/")) return Response.json({ access_token: "t" }, { status: 202 });
    throw new Error(`unexpected fetch ${url}`);
  };
  try {
    const email = await ctx.load("/app/services/email/email.server.ts");
    const shop = "one.myshopify.com";
    await ctx.sql`INSERT INTO "Shop" (id, "shopifyDomain", name, currency) VALUES ('77', ${shop}, 'One Shop', 'USD')`;
    assert.match(await email.startCampaign(ctx.env, ctx.db, shop, "00000000-0000-4000-8000-000000000000") ?? "", /not found/i);
    await ctx.sql`INSERT INTO "EmailSettings" (shop, "tenantId", "credentialId", "domainName", "domainStatus") VALUES (${shop}, 'tn1', 'cr1', 'one.chatflow.tech', 'ready')`;
    await ctx.sql`INSERT INTO "EmailSubscriber" (shop, "customerId", email, "firstName", consent) VALUES
      (${shop}, 1, 'a@x.com', 'Ann', 'subscribed'), (${shop}, 2, 'b@x.com', null, 'unsubscribed'),
      (${shop}, 3, 'c@x.com', 'Cy', 'subscribed'), ('two.myshopify.com', 4, 'd@x.com', null, 'subscribed')`;
    const [{ id }] = await ctx.sql`INSERT INTO "EmailCampaign" (shop, name, subject, blocks) VALUES
      (${shop}, 'Launch', 'Hi {{ first_name }}', ${ctx.sql.json([{ id: "b", type: "button", label: "Go", href: "https://one.example/p", align: "center" }])}) RETURNING id`;

    assert.equal(await email.startCampaign(ctx.env, ctx.db, shop, id), null);
    assert.equal(await email.startCampaign(ctx.env, ctx.db, shop, id), "This campaign has already been sent.");
    const job = ctx.queued.shift();
    assert.deepEqual(job, { type: "campaign", campaignId: id });
    await email.handleEmailJob(ctx.env, job);
    await email.handleEmailJob(ctx.env, job); // a redelivered queue message must not send again

    assert.equal(bulks.length, 1);
    const [{ body, headers }] = bulks;
    assert.equal(headers["X-Capsule-Cluster-Id"], "cl1");
    assert.equal(body.from, '"One Shop" <hello@one.chatflow.tech>');
    assert.equal(body.tenant, "tn1", "each store sends as its own PostShiba tenant");
    assert.deepEqual(body.messages.map(m => m.to).sort(), ["a@x.com", "c@x.com"], "only this shop's subscribed customers");
    assert.match(body.headers["List-Unsubscribe"], /^<https:\/\/app\.example\/e\/u\/\{\{ t \}\}>$/);
    const sends = await ctx.sql`SELECT id, email, "messageId" FROM "EmailSend" ORDER BY email`;
    assert.equal(sends.length, 2);
    assert.ok(sends.every(s => s.messageId));
    const [campaign] = await ctx.sql`SELECT status, recipients, html FROM "EmailCampaign" WHERE id = ${id}`;
    assert.deepEqual(campaign, { status: "sent", recipients: 2, html: null });
    assert.ok(ctx.queued.some(j => j.type === "appEvents" && j.events.every(e => e.handle === "marketing.email_sent" && e.shopId === "77")));

    const ann = sends[0].id;
    await email.trackOpen(ctx.env, ann);
    assert.equal(await email.trackClick(ctx.env, ann, 0), "https://one.example/p");
    assert.equal(await email.trackClick(ctx.env, ann, 5), null);
    assert.equal(await email.trackClick(ctx.env, "not-a-uuid", 0), null);

    await email.applyDeliveryEvents(ctx.env, [
      { event: "delivered", unique_args: { send: ann }, timestamp: 1790000000, sg_event_id: "capsule-1" },
      { event: "deferred", unique_args: { send: ann } },
      { event: "bounce", type: "bounce", reason: "5.1.1 no such user", unique_args: { send: sends[1].id } },
    ]);
    const after = await ctx.sql`SELECT email, status, clicks, "openedAt" IS NOT NULL AS opened FROM "EmailSend" ORDER BY email`;
    assert.deepEqual(after.map(r => ({ ...r })), [
      { email: "a@x.com", status: "delivered", clicks: 1, opened: true },
      { email: "c@x.com", status: "bounced", clicks: 0, opened: false },
    ], "a late deferral doesn't undo delivery");

    await email.attributeOrder(ctx.env, shop, { id: 9001, email: "A@x.com", subtotal_price: "42.50", created_at: new Date().toISOString() });
    const [credited] = await ctx.sql`SELECT "orderId", revenue FROM "EmailSend" WHERE id = ${ann}`;
    assert.deepEqual({ orderId: Number(credited.orderId), revenue: credited.revenue }, { orderId: 9001, revenue: 42.5 });

    assert.equal(await email.unsubscribe(ctx.env, ann), true);
    const [sub] = await ctx.sql`SELECT consent FROM "EmailSubscriber" WHERE shop = ${shop} AND "customerId" = 1`;
    assert.equal(sub.consent, "unsubscribed");
    assert.ok(ctx.queued.some(j => j.type === "consent" && j.customerId === 1 && j.state === "UNSUBSCRIBED"), "Shopify consent is updated");

    await email.redactEmailData(ctx.db, shop, { id: 1 });
    assert.equal((await ctx.sql`SELECT 1 FROM "EmailSend" WHERE "customerId" = 1`).length, 0);
    await email.redactEmailData(ctx.db, shop);
    assert.equal((await ctx.sql`SELECT 1 FROM "EmailSubscriber" WHERE shop = ${shop}`).length, 0);
    assert.equal((await ctx.sql`SELECT 1 FROM "EmailSubscriber" WHERE shop = 'two.myshopify.com'`).length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    await ctx.close();
  }
});

test("provisioning creates the store's tenant and subdomain, publishes only its DNS, and waits for verification", async () => {
  const ctx = await setup();
  const env = { ...ctx.env, POSTSHIBA_SENDING_ZONE: "mail.chatflow.tech" };
  const originalFetch = globalThis.fetch;
  const calls = [];
  let verified = false;
  const domain = {
    id: "dom1", name: "one.mail.chatflow.tech", sending_allowed: false, last_verification_error: null,
    dkim_cname_host: "ps1._domainkey.one.mail.chatflow.tech", dkim_cname_target: "dom1.customers.postshiba.com",
    return_path_host: "rp.one.mail.chatflow.tech", return_path_target: "rp.postshiba.com",
    dmarc_host: "_dmarc.one.mail.chatflow.tech", dmarc_record: "v=DMARC1; p=none;",
  };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    calls.push(`${method} ${url.pathname}`);
    const cf = result => Response.json({ success: true, result });
    if (url.pathname === "/api/v1/teams/team1/tenants") return method === "GET" ? Response.json([]) : Response.json({ id: "tn1", name: "one.myshopify.com" });
    if (url.pathname === "/api/v1/teams/team1/sending_domains") {
      if (method === "GET") return Response.json([]);
      assert.deepEqual(JSON.parse(init.body), { sending_domain: { name: "one.mail.chatflow.tech", tenant_id: "tn1" } });
      return Response.json(domain);
    }
    if (url.pathname === "/api/v1/teams/team1/clusters/cl1/smtp_credentials") {
      assert.deepEqual(JSON.parse(init.body), { smtp_credential: { tenant_id: "tn1" } });
      return Response.json({ id: "cr1", password: "once" });
    }
    if (url.pathname === "/api/v1/sending_domains/dom1/verify") return Response.json({ ...domain, sending_allowed: verified });
    // The sending zone is a label inside the Cloudflare zone, as with mail.usechatflow.com.
    if (url.pathname === "/client/v4/zones") return cf(url.searchParams.get("name") === "chatflow.tech" ? [{ id: "z1" }] : []);
    if (url.pathname === "/client/v4/zones/z1/dns_records") {
      if (method === "GET") return cf(url.searchParams.get("type") === "TXT" ? [{ id: "r9", content: '"v=DMARC1; p=none;"' }] : []);
      return cf({ id: "new" });
    }
    throw new Error(`unexpected ${method} ${url}`);
  };
  try {
    const email = await ctx.load("/app/services/email/email.server.ts");
    const shop = "one.myshopify.com";
    await email.ensureSendingDomain(env, ctx.db, shop, null);
    const job = ctx.queued.shift();
    assert.deepEqual(job, { type: "provision", shop });
    await assert.rejects(email.handleEmailJob(env, job), /not verified yet/, "the queue retries until DNS verifies");
    assert.equal(calls.filter(c => c === "POST /client/v4/zones/z1/dns_records").length, 2, "existing matching records are left alone");

    verified = true;
    calls.length = 0;
    await email.handleEmailJob(env, job);
    assert.ok(!calls.includes("POST /api/v1/teams/team1/tenants") && !calls.includes("POST /api/v1/teams/team1/clusters/cl1/smtp_credentials"), "a rerun reuses the saved tenant and credential");
    const settings = await email.loadEmailSettings(ctx.db, shop);
    assert.deepEqual([settings.tenantId, settings.domainName, settings.domainStatus], ["tn1", "one.mail.chatflow.tech", "ready"]);

    const { publishDns } = await ctx.load("/app/services/email/sending-domain.server.ts");
    await assert.rejects(publishDns(env, { ...domain, dmarc_host: "_dmarc.chatflow.tech" }), /Unexpected DNS records/, "never writes outside the store's subdomain");
  } finally {
    globalThis.fetch = originalFetch;
    await ctx.close();
  }
});

test("chat and WhatsApp activity become support and WhatsApp App Events", async () => {
  const ctx = await setup();
  try {
    const { messageActivity } = await ctx.load("/app/services/chat-analytics.server.ts");
    const shop = "one.myshopify.com";
    await ctx.sql`INSERT INTO "Shop" (id, "shopifyDomain") VALUES ('77', ${shop})`;
    const t0 = Date.now() - 10 * 60_000;
    const add = async (conversation, sender, createdAt, extra = {}) => (await ctx.sql`INSERT INTO "ChatMessage" ${ctx.sql({ shop, conversation, sender, body: "x", createdAt, ...extra })} RETURNING *`)[0];
    const asRecord = (m) => ({ ...m, id: Number(m.id), createdAt: Number(m.createdAt) });
    const events = () => ctx.queued.filter(j => j.type === "appEvents").flatMap(j => j.events);

    const web = "00000000-0000-4000-8000-000000000001";
    const first = asRecord(await add(web, "visitor", t0));
    await messageActivity(ctx.env, ctx.db, shop, first);
    await messageActivity(ctx.env, ctx.db, shop, asRecord(await add(web, "visitor", t0 + 1000)));
    const reply = asRecord(await add(web, "agent", t0 + 3 * 60_000));
    await messageActivity(ctx.env, ctx.db, shop, reply);
    await messageActivity(ctx.env, ctx.db, shop, asRecord(await add(web, "agent", t0 + 4 * 60_000)));
    assert.deepEqual(events().map(e => [e.handle, e.attributes]), [
      ["support.ticket_created", { ticket_id: first.id, channel: "live_chat" }],
      ["support.first_response_sent", { ticket_id: first.id, channel: "live_chat", response_time_bucket: "1_5m" }],
    ], "one ticket and one first response per conversation");

    ctx.queued.length = 0;
    const wa = "00000000-0000-4000-8000-000000000002";
    await messageActivity(ctx.env, ctx.db, shop, asRecord(await add(wa, "visitor", t0, { externalId: "wamid.in" })));
    const out = asRecord(await add(wa, "agent", t0 + 30_000, { externalId: "wamid.out", status: "sent" }));
    await messageActivity(ctx.env, ctx.db, shop, out);
    await messageActivity(ctx.env, ctx.db, shop, { ...out, status: "read" });
    await messageActivity(ctx.env, ctx.db, shop, { ...out, status: "failed", error: "Re-engagement message" });
    assert.deepEqual(events().map(e => e.handle), [
      "support.ticket_created", "marketing.whatsapp_sent", "support.first_response_sent", "marketing.whatsapp_read", "marketing.whatsapp_failed",
    ]);
    assert.equal(events().at(-1).attributes.failure_reason, "Re-engagement message");
    assert.ok(events().every(e => e.shopId === "77" && e.key.length <= 64));

    const domains = await ctx.load("/app/services/email/sending-domain.server.ts");
    assert.match(await domains.addCustomDomain({ ...ctx.env, POSTSHIBA_SENDING_ZONE: "mail.usechatflow.com" }, ctx.db, shop, "other.mail.usechatflow.com"), /domain your store owns/);
    assert.match(await domains.addCustomDomain(ctx.env, ctx.db, shop, "not a domain"), /Enter a domain/);
  } finally {
    await ctx.close();
  }
});
