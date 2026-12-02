// Shared by the settings page (browser) and app/services/business-hours.server.ts.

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
// Half-hour steps; "24:00" closes at midnight.
export const TIMES = [...Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`), "24:00"];
