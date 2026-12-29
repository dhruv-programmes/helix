const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const dayMonth = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const dayMonthYear = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const full = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const calendar = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** "now", "4m", "3h", "2d", then a date. Short enough for a table column. */
export function ago(iso: string | null, now: number = Date.now()): string {
  if (!iso) return "";
  const at = Date.parse(iso);
  const passed = now - at;
  if (passed < 45_000) return "now";
  if (passed < HOUR) return `${Math.max(1, Math.round(passed / MINUTE))}m`;
  if (passed < DAY) return `${Math.round(passed / HOUR)}h`;
  if (passed < 14 * DAY) return `${Math.round(passed / DAY)}d`;
  return new Date(at).getFullYear() === new Date(now).getFullYear() ? dayMonth.format(at) : dayMonthYear.format(at);
}
/** For sentences: "just now", "4 minutes ago". */
export function agoLong(iso: string, now: number = Date.now()): string {
  const passed = now - Date.parse(iso);
  if (passed < 45_000) return "just now";
  const [value, unit] =
    passed < HOUR ? [passed / MINUTE, "minute"] : passed < DAY ? [passed / HOUR, "hour"] : [passed / DAY, "day"];
  if (unit === "day" && value > 14) return `on ${ago(iso, now)}`;
  const n = Math.max(1, Math.round(value));
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}
export const dateTime = (iso: string) => full.format(Date.parse(iso));
export const timeOfDay = (iso: string) => clock.format(Date.parse(iso));
/** A day without a time, such as a due date. It is stored as midnight UTC and is the same day everywhere. */
export const calendarDay = (iso: string) => calendar.format(Date.parse(iso));
export const shortDate = (iso: string) => dayMonth.format(Date.parse(iso));

/** "840 ms", "12 s", "4m 05s", "1h 12m". */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(seconds / 3600)}h ${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}m`;
}
export function hours(value: number): string {
  return value < 1
    ? `${Math.round(value * 60)}m`
    : value < 48
      ? `${value.toFixed(value < 10 ? 1 : 0)}h`
      : `${(value / 24).toFixed(value < 240 ? 1 : 0)}d`;
}
export function compactNumber(value: number): string {
  if (Math.abs(value) < 1000) return String(Math.round(value * 10) / 10);
  if (Math.abs(value) < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}
export const money = (value: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: value < 10 ? 2 : 0,
  }).format(value);
export function bytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${Math.round(value / 1024)} KB`;
  return `${(value / 1024 ** 2).toFixed(1)} MB`;
}
export const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
export const initials = (name: string) =>
  name
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
