import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));

function wranglerJson(args, description) {
  let output;
  try {
    output = execFileSync(process.execPath, [wrangler, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
      env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
    });
  } catch {
    throw new Error(`Could not ${description}. Check Cloudflare access and that the target resource exists.`);
  }
  try {
    return JSON.parse(output);
  } catch {
    throw new Error(`Could not read Wrangler's response while attempting to ${description}.`);
  }
}

// Newest migration timestamp applied by drizzle-kit migrate, or null when the database has never been migrated.
async function readLedger(environment) {
  try {
    process.loadEnvFile();
  } catch {
    // No .env file; the variable may still be set in the shell.
  }
  const name = `DATABASE_URL_${environment.toUpperCase()}`;
  const url = process.env[name];
  if (!url) throw new Error(`Set ${name} (a direct Postgres URL for the ${environment} database) in .env.`);
  const sql = postgres(url, { max: 1, onnotice() {} });
  try {
    const [{ ledger }] = await sql`SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS ledger`;
    if (!ledger) return null;
    const [{ last }] = await sql`SELECT max(created_at)::text AS last FROM drizzle.__drizzle_migrations`;
    return last == null ? null : Number(last);
  } catch (error) {
    throw new Error(`Could not read the ${environment} migration ledger: ${error.message}`);
  } finally {
    await sql.end();
  }
}

export async function checkLiveRelease(environment, configFile, config, run = wranglerJson, readApplied = readLedger) {
  const target = ["--config", configFile, "--env", environment];
  const { entries } = JSON.parse(readFileSync("migrations/meta/_journal.json", "utf8"));
  if (!entries?.length) throw new Error("No migrations found in migrations/meta/_journal.json.");

  // drizzle-kit migrate applies every journal entry newer than the last applied one.
  const last = await readApplied(environment);
  const pending = entries.filter(entry => last == null || entry.when > last).map(entry => `${entry.tag}.sql`);
  if (pending.length) {
    const script = environment === "production" ? "db:migrate:prod" : "db:migrate:dev";
    throw new Error(`Pending migrations for ${environment}: ${pending.join(", ")}. Review and apply with npm run ${script}.`);
  }

  // Named env config resolves the exact script. Passing --name together with
  // --env would cause Wrangler to append an environment suffix to that name.
  const secrets = run(["secret", "list", ...target, "--format", "json"], `list secrets on Worker ${config.name}`);
  if (!Array.isArray(secrets) || secrets.some(secret => typeof secret?.name !== "string")) {
    throw new Error("Wrangler did not return the target Worker's secret names.");
  }
  const names = new Set(secrets.map(secret => secret.name));
  const missing = config.secrets.required.filter(name => !names.has(name));
  if (missing.length) {
    throw new Error(`Missing required Worker secrets for ${environment}: ${missing.join(", ")}.`);
  }
}
