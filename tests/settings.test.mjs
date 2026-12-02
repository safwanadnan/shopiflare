import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createServer } from "vite";

test("live chat settings are validated before they reach the storefront", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "chatflow-settings-test-"));
  const server = await createServer({ configFile: false, cacheDir, server: { middlewareMode: true, ws: false } });
  try {
    const { parseSettingsForm } = await server.ssrLoadModule("/app/services/business-hours.server.ts");
    const { DAYS } = await server.ssrLoadModule("/app/services/business-hours.ts");
    const form = (overrides = {}) => {
      const data = new FormData();
      data.set("hoursEnabled", "on");
      for (const [key] of DAYS) {
        data.set(`${key}.open`, "on");
        data.set(`${key}.start`, "09:00");
        data.set(`${key}.end`, "17:30");
      }
      data.set("awayMessage", "  Back soon  ");
      for (const [k, v] of Object.entries(overrides)) v === null ? data.delete(k) : data.set(k, v);
      return data;
    };

    const ok = parseSettingsForm(form({ "sun.open": null, "sat.end": "24:00", timezone: "Evil/Zone" }), "Asia/Karachi");
    assert.equal(ok.settings.hoursEnabled, true);
    assert.equal(ok.settings.timezone, "Asia/Karachi", "timezone comes from Shopify, never the form");
    assert.deepEqual(ok.settings.days.sun, { open: false, start: "09:00", end: "17:30" });
    assert.equal(ok.settings.days.sat.end, "24:00");
    assert.equal(ok.settings.awayMessage, "Back soon");

    assert.match(parseSettingsForm(form({ "mon.start": "9am" }), "UTC").error, /Monday/);
    assert.match(parseSettingsForm(form({ "tue.start": "18:00", "tue.end": "09:00" }), "UTC").error, /Tuesday must close after/);
    assert.ok("settings" in parseSettingsForm(form({ "tue.open": null, "tue.start": "18:00", "tue.end": "09:00" }), "UTC"), "closed days skip the order check");
    assert.match(parseSettingsForm(form({ "wed.end": "<script>" }), "UTC").error, /Wednesday/);
    assert.match(parseSettingsForm(form({ awayMessage: "   " }), "UTC").error, /away message/);
    assert.match(parseSettingsForm(form({ awayMessage: "x".repeat(501) }), "UTC").error, /away message/);
  } finally {
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});
