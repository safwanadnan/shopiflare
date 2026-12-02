import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkLiveRelease } from "../scripts/check-live-release.mjs";

const { entries } = JSON.parse(readFileSync("migrations/meta/_journal.json", "utf8"));
const config = { name: "fixture-worker", secrets: { required: ["SHOPIFY_API_SECRET"] } };

function runCheck({ last = entries.at(-1).when, secrets = [{ name: "SHOPIFY_API_SECRET" }] } = {}) {
  return checkLiveRelease("production", "wrangler.jsonc", config, (args) => {
    assert.deepEqual(args, ["secret", "list", "--config", "wrangler.jsonc", "--env", "production", "--format", "json"]);
    return secrets;
  }, async (environment) => {
    assert.equal(environment, "production");
    return last;
  });
}

test("live preflight reads only the selected target's migration ledger and secret names", async () => {
  await assert.doesNotReject(runCheck());
  await assert.rejects(runCheck({ last: null }), new RegExp(`Pending migrations.*${entries[0].tag}\\.sql`));
  await assert.rejects(runCheck({ last: entries.at(-1).when - 1 }), /Pending migrations/);
  await assert.rejects(runCheck({ secrets: [] }), /Missing required Worker secrets.*SHOPIFY_API_SECRET/);
  await assert.rejects(runCheck({ secrets: { unexpected: true } }), /did not return.*secret names/);
});
