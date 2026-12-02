import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./db/schema";
import { requestContext } from "./services/request-context.server";

function connect(connectionString: string) {
  return drizzle(postgres(connectionString, { max: 5, fetch_types: false }), { schema });
}

export type AppDb = ReturnType<typeof connect>;

// Workers can't reuse a socket across requests, so each request gets its own client (Hyperdrive pools behind it).
// Outside a request (tests, scripts) one client per env is reused; call db.$client.end() when done.
const clients = new WeakMap<object, AppDb>();

export function getDb(env: Pick<Env, "HYPERDRIVE">): AppDb {
  if (!env.HYPERDRIVE?.connectionString) {
    throw new Error("Missing Hyperdrive binding 'HYPERDRIVE'. Configure hyperdrive in wrangler.jsonc.");
  }
  const owner = requestContext.getStore() ?? env;
  let db = clients.get(owner);
  if (!db) clients.set(owner, db = connect(env.HYPERDRIVE.connectionString));
  return db;
}
