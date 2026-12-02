import { eq } from "drizzle-orm";
import type { AppDb } from "../../db.server";
import { emailSettings } from "../../db/schema";
import { createCredential, createDomain, createTenant, deleteDomain, listDomains, listTenants, verifyDomain, type EmailEnv, type SendingDomain } from "./postshiba.server";

// Each store gets its own PostShiba tenant (separate suppressions, spam complaints and pause switch) and its own
// sending subdomain under POSTSHIBA_SENDING_ZONE, whose DNS records we publish in Cloudflare.

export const storeDomain = (env: EmailEnv, shop: string) =>
  `${shop.replace(/\.myshopify\.com$/, "").replace(/[^a-z0-9-]/gi, "").toLowerCase().slice(0, 63)}.${env.POSTSHIBA_SENDING_ZONE}`;

async function cloudflare<T>(env: EmailEnv, method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: { Authorization: `Bearer ${env.CLOUDFLARE_DNS_TOKEN}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as { success?: boolean; result?: T; errors?: { code: number }[] };
  if (!response.ok || !data.success) throw new Error(`Cloudflare ${method} ${path.split("?")[0]} failed: ${response.status} ${JSON.stringify(data.errors ?? []).slice(0, 200)}`);
  return data.result as T;
}

export type DnsRecord = { type: "CNAME" | "TXT"; name: string; content: string };
const recordsOf = (d: SendingDomain): DnsRecord[] => [
  { type: "CNAME", name: d.dkim_cname_host, content: d.dkim_cname_target ?? "" },
  { type: "CNAME", name: d.return_path_host, content: d.return_path_target },
  { type: "TXT", name: d.dmarc_host, content: d.dmarc_record },
];

/** Creates or corrects the store domain's DKIM, return-path and DMARC records. Only hosts under that domain are written. */
export async function publishDns(env: EmailEnv, domain: SendingDomain) {
  const records = recordsOf(domain);
  // The records come from PostShiba; never let them touch anything outside this store's subdomain.
  if (records.some(r => !r.content || !r.name.endsWith(`.${domain.name}`))) throw new Error(`Unexpected DNS records for ${domain.name}`);
  // The sending zone may be a label inside a Cloudflare zone (mail.usechatflow.com lives in usechatflow.com).
  let zone: { id: string } | undefined;
  for (let name = env.POSTSHIBA_SENDING_ZONE!; !zone && name.includes("."); name = name.slice(name.indexOf(".") + 1)) {
    [zone] = await cloudflare<{ id: string }[]>(env, "GET", `/zones?name=${encodeURIComponent(name)}`);
  }
  if (!zone) throw new Error(`No Cloudflare zone holds ${env.POSTSHIBA_SENDING_ZONE}`);
  for (const record of records) {
    const [existing] = await cloudflare<{ id: string; content: string }[]>(env, "GET", `/zones/${zone.id}/dns_records?type=${record.type}&name=${encodeURIComponent(record.name)}`);
    const body = { ...record, ttl: 1, proxied: false };
    if (!existing) await cloudflare(env, "POST", `/zones/${zone.id}/dns_records`, body);
    else if (existing.content.replace(/^"|"$/g, "") !== record.content) await cloudflare(env, "PATCH", `/zones/${zone.id}/dns_records/${existing.id}`, body);
  }
}

/** Ready means the domain verified and the tenant can send on our cluster; stores set up before credentials existed redo setup. */
export const domainStatusOf = (row: { domainStatus: string | null; credentialId: string | null } | undefined) =>
  row?.domainStatus === "ready" && !row.credentialId ? null : row?.domainStatus ?? null;

/** Queue job. Idempotent: safe to rerun after any step fails. Throws until the domain verifies so the queue retries. */
export async function provisionSending(env: EmailEnv, db: AppDb, shop: string) {
  const settings = await db.query.emailSettings.findFirst({ where: eq(emailSettings.shop, shop) });
  const save = (values: Partial<typeof emailSettings.$inferInsert>) =>
    db.insert(emailSettings).values({ shop, ...values }).onConflictDoUpdate({ target: emailSettings.shop, set: { ...values, updatedAt: new Date() } });

  let tenantId = settings?.tenantId;
  if (!tenantId) {
    // A failed earlier run may have created it without saving the id.
    const tenant = (await listTenants(env)).find(t => t.name === shop) ?? await createTenant(env, shop);
    tenantId = tenant.id;
    await save({ tenantId });
  }

  if (!settings?.credentialId) {
    const credential = await createCredential(env, tenantId);
    await save({ credentialId: credential.id });
  }

  const name = settings?.domainName ?? storeDomain(env, shop);
  const domain = (await listDomains(env)).find(d => d.name === name) ?? await createDomain(env, name, tenantId);
  await save({ domainId: domain.id, domainName: domain.name });
  await publishDns(env, domain);

  const verified = await verifyDomain(env, domain.id);
  if (!verified.sending_allowed) throw new Error(`Sending domain ${name} not verified yet: ${verified.last_verification_error ?? "waiting for DNS"}`);
  await save({ domainStatus: "ready", domainError: null });
}

// ---------- the merchant's own domain ----------

const HOSTNAME = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Adds the merchant's domain to their tenant. They publish the returned records at their DNS host, then verify. */
export async function addCustomDomain(env: EmailEnv, db: AppDb, shop: string, input: string) {
  const name = input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!HOSTNAME.test(name)) return "Enter a domain like mail.yourstore.com.";
  const ours = [env.POSTSHIBA_SENDING_ZONE, "usechatflow.com"].filter(Boolean) as string[];
  if (ours.some(zone => name === zone || name.endsWith(`.${zone}`))) return "Use a domain your store owns.";
  const settings = await db.query.emailSettings.findFirst({ where: eq(emailSettings.shop, shop) });
  if (!settings?.tenantId) return "Your sending setup isn't finished yet. Try again in a few minutes.";
  const domain = (await listDomains(env)).find(d => d.name === name);
  if (domain && domain.tenant_id !== settings.tenantId) return "That domain is already in use.";
  const created = domain ?? await createDomain(env, name, settings.tenantId);
  await db.update(emailSettings).set({
    customDomainId: created.id, customDomainName: created.name, customDomainStatus: created.sending_allowed ? "verified" : "pending",
    customDomainRecords: recordsOf(created), updatedAt: new Date(),
  }).where(eq(emailSettings.shop, shop));
  return null;
}

export async function verifyCustomDomain(env: EmailEnv, db: AppDb, shop: string) {
  const settings = await db.query.emailSettings.findFirst({ where: eq(emailSettings.shop, shop) });
  if (!settings?.customDomainId) return { error: "Add a domain first." };
  const domain = await verifyDomain(env, settings.customDomainId);
  await db.update(emailSettings).set({ customDomainStatus: domain.sending_allowed ? "verified" : "pending", customDomainRecords: recordsOf(domain), updatedAt: new Date() })
    .where(eq(emailSettings.shop, shop));
  return domain.sending_allowed ? { ok: `Verified. Emails now come from ${domain.name}.` }
    : { error: `Not verified yet${domain.last_verification_error ? `: ${domain.last_verification_error}` : ". DNS changes can take up to an hour."}` };
}

/** Goes back to the ChatFlow subdomain and removes the domain from PostShiba. */
export async function removeCustomDomain(env: EmailEnv, db: AppDb, shop: string) {
  const settings = await db.query.emailSettings.findFirst({ where: eq(emailSettings.shop, shop) });
  if (settings?.customDomainId) await deleteDomain(env, settings.customDomainId).catch(() => { /* already gone */ });
  await db.update(emailSettings).set({ customDomainId: null, customDomainName: null, customDomainStatus: null, customDomainRecords: null, updatedAt: new Date() })
    .where(eq(emailSettings.shop, shop));
}
