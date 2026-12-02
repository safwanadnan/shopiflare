import { randomUUID } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import postgres from "postgres";

// Each test gets a throwaway database on a real Postgres with the real migrations applied.
// Start one with: docker run -d --name chatflow-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:17
const adminUrl = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";

export async function testDatabase() {
  const name = `test_${randomUUID().replaceAll("-", "")}`;
  const admin = postgres(adminUrl, { max: 1, onnotice() {} });
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const sql = postgres(url.href, { max: 1, onnotice() {} });
  for (const file of globSync("migrations/*.sql").sort()) await sql.unsafe(readFileSync(file, "utf8"));
  return {
    sql,
    env: { HYPERDRIVE: { connectionString: url.href } },
    async drop(db) {
      await db?.$client.end();
      await sql.end();
      await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}
