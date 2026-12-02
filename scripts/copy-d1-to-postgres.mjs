// One-off: copy every row from a D1 database into the migrated Postgres database.
// Usage: node scripts/copy-d1-to-postgres.mjs <d1-database-name> <development|production>
// Safe to re-run: existing rows are left alone (ON CONFLICT DO NOTHING).
import { execFileSync } from "node:child_process";
import { getTableColumns, getTableName } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../app/db/schema.ts";

const [d1Name, environment] = process.argv.slice(2);
if (!d1Name || !["development", "production"].includes(environment)) {
  throw new Error("Usage: node scripts/copy-d1-to-postgres.mjs <d1-database-name> <development|production>");
}
process.loadEnvFile();
const url = process.env[`DATABASE_URL_${environment.toUpperCase()}`];
if (!url) throw new Error(`Set DATABASE_URL_${environment.toUpperCase()} in .env`);

const d1 = query => JSON.parse(execFileSync("npx", ["wrangler", "d1", "execute", d1Name, "--remote", "--json", "--command", query], {
  encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"],
}))[0].results;

// SQLite CURRENT_TIMESTAMP is UTC without a zone ("2026-12-02 10:00:00").
const toDate = v => v == null || v === "" ? null : new Date(typeof v === "string" && !/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? `${v.replace(" ", "T")}Z` : v);
// D1 json-mode columns held JSON-encoded strings (sometimes encoded twice).
function toJson(v) {
  while (typeof v === "string") {
    try { v = JSON.parse(v); } catch { break; }
  }
  return v ?? null;
}
const convert = {
  PgBoolean: v => v == null ? null : Boolean(v),
  PgTimestamp: toDate,
  PgJsonb: toJson,
  PgBigInt53: v => v == null ? null : Number(v),
};

const sql = postgres(url, { max: 1, onnotice() {} });
const db = drizzle(sql);
// Parents first so foreign keys hold.
const tables = [schema.shopifyAuthStates, schema.sessions, schema.shops, schema.appSubscriptions, schema.shopifyGdprRequests,
  schema.chatMessages, schema.chatContacts, schema.whatsappAccounts, schema.inboxAuthTokens, schema.inboxSessions];
try {
  for (const table of tables) {
    const name = getTableName(table);
    const columns = Object.entries(getTableColumns(table));
    let copied = 0;
    for (let offset = 0; ; offset += 500) {
      const rows = d1(`SELECT * FROM "${name}" ORDER BY rowid LIMIT 500 OFFSET ${offset}`);
      if (!rows.length) break;
      const values = rows.map(row => Object.fromEntries(columns.map(([key, column]) =>
        [key, (convert[column.columnType] ?? (v => v))(row[column.name])])));
      const result = await db.insert(table).values(values).onConflictDoNothing();
      copied += result.count;
      if (rows.length < 500) break;
    }
    console.log(`${name}: ${copied} copied`);
  }
  // Copied ids were explicit, so move the identity past them.
  await sql`SELECT setval(pg_get_serial_sequence('"ChatMessage"', 'id'), GREATEST((SELECT max(id) FROM "ChatMessage"), 1))`;
} finally {
  await sql.end();
}
