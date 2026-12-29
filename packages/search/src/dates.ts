import type { FilterOp } from "./grammar.ts";
import { normalize } from "./text.ts";

/** A stretch of time, end not included. Everything is in the reader's time zone, because "today" means theirs. */
export interface Period {
  start: number;
  end: number;
}

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const ISO_DATE = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/i;
const AGO = /^(\d{1,4})(min|mins|minute|minutes|h|hour|hours|d|day|days|w|week|weeks|m|mo|month|months|y|year|years)$/;

/** Midnight a number of days after the day that contains `at`. Goes through the calendar, as some days have 23 or 25 hours. */
function midnight(at: number, days = 0): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
}
const firstOfMonth = (at: number, months: number) => {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth() + months, 1).getTime();
};
const firstOfYear = (at: number, years: number) => new Date(new Date(at).getFullYear() + years, 0, 1).getTime();
/** Weeks start on Monday. */
const monday = (at: number, weeks: number) => midnight(at, 7 * weeks - ((new Date(at).getDay() + 6) % 7));

function calendarPeriod(value: string, now: number, coming: boolean): Period | null {
  const iso = ISO_DATE.exec(value);
  if (iso) {
    const [year, month, day] = [Number(iso[1]), Number(iso[2] ?? 1), Number(iso[3] ?? 1)];
    const start = new Date(year, month - 1, day);
    // 2026-02-30 would silently become the 2nd of March.
    if (year < 100 || start.getMonth() !== month - 1 || start.getDate() !== day) return null;
    const end = iso[3] ? new Date(year, month - 1, day + 1) : new Date(iso[2] ? year : year + 1, iso[2] ? month : 0, 1);
    return { start: start.getTime(), end: end.getTime() };
  }
  if (ISO_TIME.test(value)) {
    const start = Date.parse(value);
    return Number.isNaN(start) ? null : { start, end: start + 60_000 };
  }
  const name = normalize(value).replace(/[\s_-]+/g, "");
  if (name === "today") return { start: midnight(now), end: midnight(now, 1) };
  if (name === "yesterday") return { start: midnight(now, -1), end: midnight(now) };
  if (name === "tomorrow") return { start: midnight(now, 1), end: midnight(now, 2) };
  const relative = /^(this|last|next)(week|month|year)$/.exec(name);
  if (relative) {
    const offset = relative[1] === "this" ? 0 : relative[1] === "last" ? -1 : 1;
    const first = relative[2] === "week" ? monday : relative[2] === "month" ? firstOfMonth : firstOfYear;
    return { start: first(now, offset), end: first(now, offset + 1) };
  }
  const weekday = DAYS.indexOf(name);
  if (weekday < 0) return null;
  const today = new Date(now).getDay();
  const distance = coming ? (weekday - today + 7) % 7 : -((today - weekday + 7) % 7);
  return { start: midnight(now, distance), end: midnight(now, distance + 1) };
}

/** The moment "7d" away from now: back for things that happened, ahead for things that are due. */
function distantMoment(value: string, now: number, coming: boolean): number | null {
  const match = AGO.exec(normalize(value).replace(/[\s_-]+/g, ""));
  if (!match) return null;
  const amount = Number(match[1]) * (coming ? 1 : -1);
  const unit = match[2]!;
  const date = new Date(now);
  if (unit.startsWith("min")) date.setMinutes(date.getMinutes() + amount);
  else if (unit.startsWith("h")) date.setHours(date.getHours() + amount);
  else if (unit.startsWith("d")) date.setDate(date.getDate() + amount);
  else if (unit.startsWith("w")) date.setDate(date.getDate() + 7 * amount);
  else {
    // A month before the 31st of March is the end of February, not the 3rd of March.
    const day = date.getDate();
    date.setMonth(date.getMonth() + (unit.startsWith("m") ? amount : 12 * amount));
    if (date.getDate() !== day) date.setDate(0);
  }
  return date.getTime();
}

export const isDate = (value: string, now: number) =>
  calendarPeriod(value, now, false) !== null || distantMoment(value, now, false) !== null;

/**
 * Turns a date filter into the period it stands for, which may be open at either side. Both forms of a date are
 * points on the same line, so ">" always means later: `created:>2026-01-31` is after that day, and `created:>7d` is
 * after the moment 7 days ago, so within the last week. Without a comparison `created:7d` means the last 7 days and
 * `due:7d` the next 7. Null when it is not a date.
 */
export function toPeriod(value: string, op: FilterOp, now: number, coming: boolean): Period | null {
  const period = calendarPeriod(value.trim(), now, coming);
  if (period) {
    const { start, end } = period;
    if (op === "eq") return period;
    if (op === "gt" || op === "gte") return { start: op === "gt" ? end : start, end: Infinity };
    return { start: -Infinity, end: op === "lt" ? start : end };
  }
  const moment = distantMoment(value, now, coming);
  if (moment === null) return null;
  if (op === "lt" || op === "lte") return { start: -Infinity, end: moment + 1 };
  if (op !== "eq" || !coming) return { start: moment, end: Infinity };
  return { start: midnight(now), end: moment + 1 };
}

/** Sorts before or after every timestamp when the period is open, or ends in a year with five digits. */
const asText = (at: number) => (at === -Infinity ? "" : at > Date.UTC(9999, 0) ? "~" : new Date(at).toISOString());

/** Tests timestamps. The API writes them all in one format that sorts as text, which is much faster than parsing. */
export function withinAny(periods: readonly Period[]): (timestamp: string | number) => boolean {
  const written = periods.map(({ start, end }) => ({ start: asText(start), end: asText(end) }));
  return (timestamp) => {
    if (typeof timestamp === "string" && timestamp.length === 24 && timestamp.endsWith("Z")) {
      return written.some(({ start, end }) => timestamp >= start && timestamp < end);
    }
    const at = typeof timestamp === "string" ? Date.parse(timestamp) : timestamp;
    return periods.some(({ start, end }) => at >= start && at < end);
  };
}

/**
 * The day someone means by "2026-05-01", "friday", "next week" or "2w", as "2026-05-01". Of a longer stretch it is the
 * last day, because that is when something is due. Null when it is not a date.
 */
export function dueDay(text: string, now: number): string | null {
  const period = calendarPeriod(text.trim(), now, true);
  const moment = period ? period.end - 1 : distantMoment(text.trim(), now, true);
  if (moment === null) return null;
  const date = new Date(moment);
  const [month, day] = [date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0"));
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Due dates are days. One saved as midnight UTC names that calendar day everywhere; any other is a local time. */
export function endOfDueDay(due: string): number {
  const date = /^(\d{4})-(\d\d)-(\d\d)(?:T00:00(?::00(?:\.0+)?)?Z)?$/.exec(due);
  return date
    ? new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]) + 1).getTime()
    : midnight(Date.parse(due), 1);
}
