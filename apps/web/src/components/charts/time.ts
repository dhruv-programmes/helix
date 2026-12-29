/** One column of a chart: a stretch of whole days. `to` is the first day after it. */
export interface Bucket {
  from: string;
  to: string;
  /** "3 Dec", for an axis. */
  label: string;
  /** "3 December 2026" or "3 to 9 December 2026", for a sentence. */
  name: string;
}

const DAY = 86_400_000;
const utc = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" });
const short = utc({ day: "numeric", month: "short" });
const long = utc({ day: "numeric", month: "long", year: "numeric" });
const dayMonth = utc({ day: "numeric", month: "long" });
const dayOnly = utc({ day: "numeric" });
const isoDay = (at: number) => new Date(at).toISOString().slice(0, 10);

/** "3 to 9 December 2026". The last day is part of it. */
export function spanName(first: number, last: number): string {
  if (isoDay(first) === isoDay(last)) return long.format(last);
  const [a, b] = [new Date(first), new Date(last)];
  if (a.getUTCFullYear() !== b.getUTCFullYear()) return `${long.format(first)} to ${long.format(last)}`;
  const start = a.getUTCMonth() === b.getUTCMonth() ? dayOnly.format(first) : dayMonth.format(first);
  return `${start} to ${long.format(last)}`;
}

/** The server labels buckets with their first day, in UTC. `size` joins that many neighbours into one. */
export function bucketsOf(labels: readonly string[], unit: "day" | "week", size = 1): Bucket[] {
  const step = (unit === "week" ? 7 : 1) * DAY;
  return fold(labels, size).map((group) => {
    const from = Date.parse(group[0] as string);
    const to = from + step * group.length;
    return { from: isoDay(from), to: isoDay(to), label: short.format(from), name: spanName(from, to - DAY) };
  });
}

export function fold<T>(items: readonly T[], size: number): T[][] {
  const groups: T[][] = [];
  for (let i = 0; i < items.length; i += size) groups.push(items.slice(i, i + size));
  return groups;
}
export const foldSum = (values: readonly number[], size: number): number[] =>
  fold(values, size).map((group) => group.reduce((sum, value) => sum + value, 0));

/**
 * How many neighbouring buckets to join so that each column is wide enough to see and hit. Only sizes that divide the
 * count are used: a last column covering fewer days than the others would look like a drop.
 */
export function groupSize(count: number, width: number, minimum = 9): number {
  if (width <= 0) return 1;
  for (let size = 1; size < count; size++) if (count % size === 0 && (count / size) * minimum <= width) return size;
  return Math.max(1, count);
}

/**
 * A filter for the records counted between two days, such as "created:>=2026-12-01 created:<2026-12-08". The server
 * counts UTC days and the lists read a plain date in the reader's time zone, so anyone outside UTC gets exact times:
 * the list then holds the records the figure counted.
 */
export function periodFilter(
  field: string,
  from: string,
  to?: string,
  offsetMinutes = new Date(from).getTimezoneOffset(),
): string {
  const point = (day: string) => (offsetMinutes === 0 ? day : `${day}T00:00Z`);
  const start = from.slice(0, 10);
  if (!to) return `${field}:>=${point(start)}`;
  if (offsetMinutes === 0 && Date.parse(to) - Date.parse(start) === DAY) return `${field}:${start}`;
  return `${field}:>=${point(start)} ${field}:<${point(to)}`;
}
