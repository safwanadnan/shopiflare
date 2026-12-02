// Live chat settings that don't fit the theme editor (business hours, away message).
// Stored as one app-data metafield on the app installation, which the theme embed reads in Liquid
// (app.metafields.chatflow.settings), so the widget gets them with no extra request or scope.

export const DAYS = [
  ["mon", "Monday"],
  ["tue", "Tuesday"],
  ["wed", "Wednesday"],
  ["thu", "Thursday"],
  ["fri", "Friday"],
  ["sat", "Saturday"],
  ["sun", "Sunday"],
] as const;
export type DayKey = (typeof DAYS)[number][0];
export type DayHours = { open: boolean; start: string; end: string };
export type LiveChatSettings = {
  hoursEnabled: boolean;
  timezone: string;
  days: Record<DayKey, DayHours>;
  awayMessage: string;
};

export const MAX_AWAY = 500;
const TIME = /^([01]\d|2[0-3]):(00|30)$/;
// Half-hour steps; "24:00" closes at midnight.
export const TIMES = [...Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`), "24:00"];

export function defaultSettings(timezone = "UTC"): LiveChatSettings {
  const day = (open: boolean): DayHours => ({ open, start: "10:00", end: "19:00" });
  return {
    hoursEnabled: false,
    timezone,
    days: { mon: day(true), tue: day(true), wed: day(true), thu: day(true), fri: day(true), sat: day(true), sun: day(false) },
    awayMessage: "We're away right now. Leave a message and we'll reply when we're back.",
  };
}

// Validates the settings form. The timezone always comes from Shopify, never from the form.
export function parseSettingsForm(form: FormData, timezone: string): { settings: LiveChatSettings } | { error: string } {
  const settings = defaultSettings(timezone);
  settings.hoursEnabled = form.get("hoursEnabled") === "on";
  for (const [key, label] of DAYS) {
    const start = String(form.get(`${key}.start`) ?? "");
    const end = String(form.get(`${key}.end`) ?? "");
    const open = form.get(`${key}.open`) === "on";
    if (!TIME.test(start) || !(TIME.test(end) || end === "24:00")) return { error: `Choose valid hours for ${label}.` };
    if (open && end <= start) return { error: `${label} must close after it opens.` };
    settings.days[key] = { open, start, end };
  }
  const away = String(form.get("awayMessage") ?? "").trim();
  if (!away || away.length > MAX_AWAY) return { error: `Write an away message of up to ${MAX_AWAY} characters.` };
  settings.awayMessage = away;
  return { settings };
}

// Merges a stored value over the defaults so older or partial values still load.
function readStored(value: string | undefined, timezone: string): LiveChatSettings {
  const base = defaultSettings(timezone);
  if (!value) return base;
  try {
    const stored = JSON.parse(value) as Partial<LiveChatSettings>;
    return { ...base, ...stored, timezone, days: { ...base.days, ...stored.days } };
  } catch {
    return base;
  }
}

type Admin = { graphql: (query: string, options?: { variables: Record<string, unknown> }) => Promise<Response> };

export async function loadSettings(admin: Admin) {
  const response = await admin.graphql(`#graphql
    query ChatFlowSettings {
      shop { ianaTimezone }
      currentAppInstallation { id metafield(namespace: "chatflow", key: "settings") { value } }
    }`);
  const { data } = (await response.json()) as {
    data: { shop: { ianaTimezone: string }; currentAppInstallation: { id: string; metafield: { value: string } | null } };
  };
  const timezone = data.shop.ianaTimezone || "UTC";
  return { installationId: data.currentAppInstallation.id, settings: readStored(data.currentAppInstallation.metafield?.value, timezone) };
}

export async function saveSettings(admin: Admin, installationId: string, settings: LiveChatSettings) {
  const response = await admin.graphql(
    `#graphql
    mutation ChatFlowSaveSettings($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) { userErrors { message } }
    }`,
    { variables: { metafields: [{ ownerId: installationId, namespace: "chatflow", key: "settings", type: "json", value: JSON.stringify(settings) }] } },
  );
  const { data } = (await response.json()) as { data: { metafieldsSet: { userErrors: { message: string }[] } } };
  const error = data.metafieldsSet.userErrors[0]?.message;
  if (error) throw new Error(error);
}
