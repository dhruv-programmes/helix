import type { Analytics } from "@helix/contracts";

export type Metric = Analytics["metrics"][number];
export type MetricId = Metric["id"];

/** Below this many records a percentage says more about chance than about change. */
export const ENOUGH = 5;

export interface Change {
  /** For the direction and its colour. Null when there is nothing fair to compare. */
  delta: number | null;
  /** In words, where a percentage would mislead. */
  text?: string;
}
const NONE: Change = { delta: null };

/** A count or a duration against the period before. Small numbers are compared as numbers: 2 after 1 is not "100%". */
export function changeOf(value: number | null | undefined, before: number | null | undefined): Change {
  if (value === null || value === undefined || before === null || before === undefined) return NONE;
  const difference = value - before;
  if (difference === 0) return { delta: 0 };
  if (before < 10)
    return { delta: difference, text: `${Math.abs(Math.round(difference))} ${difference > 0 ? "more" : "fewer"}` };
  const percent = (difference / before) * 100;
  // From 34 to 340 is easier to grasp as "10 times" than as "900%".
  if (percent >= 400) return { delta: percent, text: `${Math.round(value / before)} times` };
  // Rounding to "0%" beside an arrow would contradict itself.
  if (Math.abs(percent) < 0.5) return { delta: 0 };
  return { delta: percent };
}
/** Hours, where "fewer" and "more" need a unit to mean anything. */
export function durationChange(value: number | null, before: number | null): Change {
  if (value === null || !before) return NONE;
  const percent = ((value - before) / before) * 100;
  if (Math.abs(percent) < 0.5) return { delta: 0 };
  return percent >= 400 ? { delta: percent, text: `${Math.round(value / before)} times` } : { delta: percent };
}
/** Rates differ by points. "50% more" of a rate leaves open whether 40% became 60% or 90%. */
export function rateChange(value: number | null, before: number | null): Change {
  if (value === null || before === null) return NONE;
  const points = Math.round(value * 100) - Math.round(before * 100);
  return points === 0
    ? { delta: 0 }
    : { delta: points, text: `${Math.abs(points)} ${Math.abs(points) === 1 ? "point" : "points"}` };
}
export const metricOf = (data: Analytics | undefined, id: MetricId): Metric | undefined =>
  data?.metrics.find((metric) => metric.id === id);
export const percent = (rate: number) => `${Math.round(rate * 100)}%`;
