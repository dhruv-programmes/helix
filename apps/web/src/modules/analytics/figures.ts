import type { Analytics } from "@helix/contracts";
import {
  type Change,
  changeOf,
  durationChange,
  ENOUGH,
  type Metric,
  type MetricId,
  metricOf,
  percent,
  rateChange,
} from "@/components/charts/change.ts";
import { periodFilter } from "@/components/charts/time.ts";
import { hours, plural } from "@/lib/format.ts";

export const RANGES = [
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "90d", label: "90 days" },
  { id: "365d", label: "1 year" },
] as const;
export type Range = (typeof RANGES)[number]["id"];
export const toRange = (value: string | null): Range => RANGES.find((range) => range.id === value)?.id ?? "30d";

/** The list behind a figure. `project` keeps the page's own filter, so the list counts what the figure counted. */
export function listLink(path: string, filters: readonly (string | null | undefined)[]): string {
  const query = filters.filter(Boolean).join(" ");
  return query ? `${path}?q=${encodeURIComponent(query)}` : path;
}
export const inProject = (key: string | null) => (key ? `project:${key}` : null);

interface Figure {
  id: MetricId;
  label: string;
  /** Formatted, or a dash when there is nothing to report. */
  value: string | number;
  change: Change;
  lowerIsBetter?: boolean;
  neutral?: boolean;
  spark: readonly (number | null)[];
  /** What the value rests on, and what it was before. */
  note: string;
  href: string;
}
export const FIGURES: Record<"issues" | "runs", { id: MetricId; label: string }[]> = {
  issues: [
    { id: "opened", label: "Opened" },
    { id: "resolved", label: "Resolved" },
    { id: "median_resolution_hours", label: "Median time to resolve" },
    { id: "reopened", label: "Reopened" },
    { id: "feedback", label: "Feedback received" },
  ],
  runs: [
    { id: "executions", label: "Agent runs" },
    { id: "execution_success_rate", label: "Runs that succeeded" },
    { id: "verification_failure_rate", label: "Checks that failed" },
    { id: "pull_requests_merged", label: "Pull requests merged" },
  ],
};

/** Drawn only when at least half of the days have a value. A line across the gaps would show a trend that is not there. */
const sparkOf = (metric: Metric) =>
  metric.series.filter((value) => value !== null).length * 2 >= metric.series.length ? metric.series : [];

export function figureOf(data: Analytics, id: MetricId, label: string, project: string | null): Figure {
  const metric = metricOf(data, id) ?? { id, value: null, previous: null, series: [], sample: 0, previousSample: 0 };
  const { value, previous, sample, previousSample } = metric;
  const comparable = sample >= ENOUGH && previousSample >= ENOUGH;
  const since = (field: string) => periodFilter(field, data.range.from);
  const base = { id, label, spark: sparkOf(metric), note: "", change: { delta: null } as Change };
  const counted = {
    ...base,
    value: value ?? "–",
    change: changeOf(value, previous),
    note:
      previous === null ? "Nothing was recorded before" : `${previous.toLocaleString("en-US")} in the period before`,
  };
  const rate = (one: string, none: string) => ({
    ...base,
    value: value === null ? "–" : percent(value),
    change: comparable ? rateChange(value, previous) : ({ delta: null } as Change),
    note:
      value === null
        ? none
        : `Of ${plural(sample, one)}${previous === null ? "" : `. Before: ${percent(previous)} of ${previousSample}`}`,
  });
  const scope = inProject(project);
  switch (id) {
    case "opened":
      return { ...counted, neutral: true, href: listLink("/issues", [scope, since("created")]) };
    case "resolved":
      return { ...counted, href: listLink("/issues", [scope, "status:resolved", since("resolved")]) };
    case "median_resolution_hours":
      return {
        ...base,
        value: value === null ? "–" : hours(value),
        lowerIsBetter: true,
        change: comparable ? durationChange(value, previous) : { delta: null },
        note:
          value === null
            ? "Nothing was resolved"
            : `Of ${plural(sample, "issue")}${previous === null ? "" : `. Before: ${hours(previous)} of ${previousSample}`}`,
        href: listLink("/issues", [scope, "status:resolved", since("resolved")]),
      };
    case "reopened":
      return { ...counted, lowerIsBetter: true, href: listLink("/issues", [scope, "is:reopened", since("updated")]) };
    case "feedback":
      return { ...counted, neutral: true, href: listLink("/feedback", [scope, since("created")]) };
    case "executions":
      return { ...counted, neutral: true, href: listLink("/executions", [scope, since("created")]) };
    case "execution_success_rate":
      return {
        ...rate("judged run", "No run was judged"),
        href: listLink("/executions", [scope, "is:judged", since("created")]),
      };
    case "verification_failure_rate":
      return {
        ...rate("check", "No check was run"),
        lowerIsBetter: true,
        href: listLink("/executions", [scope, "is:failing", since("created")]),
      };
    case "pull_requests_merged":
      return { ...counted, href: listLink("/development", [scope, since("merged")]) };
  }
}

/** How many columns hold a value. Fewer than this and a chart over time would suggest a course nobody measured. */
export const hasCourse = (values: readonly (number | null)[]) =>
  values.filter((value) => value !== null).length >= ENOUGH;

/** For "in the last 30 days". A year is counted in whole weeks, and "364 days" would only raise a question. */
export const periodOf = (data: Analytics) =>
  data.range.bucket === "week" ? "the last year" : `the last ${data.labels.length} days`;
