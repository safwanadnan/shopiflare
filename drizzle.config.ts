import { defineConfig } from "drizzle-kit";

try {
  process.loadEnvFile();
} catch {
  // No .env file; DATABASE_URL_* may come from the shell.
}

// DB_TARGET picks a remote database (see the db:migrate:* scripts); otherwise the local Docker Postgres.
const target = process.env.DB_TARGET;
const url = target ? process.env[`DATABASE_URL_${target.toUpperCase()}`] : "postgres://postgres:postgres@localhost:5432/chatflow";
if (!url) throw new Error(`Set DATABASE_URL_${target?.toUpperCase()} in .env`);

export default defineConfig({
  schema: "./app/db/schema.ts",
  out: "./migrations",
  dialect: "postgresql",
  migrations: { prefix: "timestamp" },
  dbCredentials: { url },
});
