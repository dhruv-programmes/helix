import { DASHBOARD_SECTIONS } from "@helix/contracts";

/**
 * The sections of the Command Center, by the ids in DASHBOARD_SECTIONS. "main" sections are lists to work through and "side" ones are there to keep an
 * eye on; "wide" ones cross the page. In one column they follow each other in the chosen order.
 */
export const SECTIONS = {
  reviews: { title: "Waiting for review", place: "main" },
  attention: { title: "Urgent and critical issues", place: "main" },
  executions: { title: "Active runs", place: "side" },
  failures: { title: "Failed runs", place: "side" },
  notifications: { title: "For you", place: "side" },
  metrics: { title: "Last 30 days", place: "main" },
  feedback: { title: "New feedback", place: "main" },
  projects: { title: "Project health", place: "side" },
  resolutions: { title: "Recently resolved", place: "main" },
  flow: { title: "Opened and resolved", place: "side" },
  activity: { title: "Recent activity", place: "main" },
  repositories: { title: "Repositories", place: "wide" },
} as const satisfies Record<(typeof DASHBOARD_SECTIONS)[number], { title: string; place: "main" | "side" | "wide" }>;
export type SectionId = keyof typeof SECTIONS;

export const DEFAULT_ORDER: readonly SectionId[] = DASHBOARD_SECTIONS;

const isSection = (id: string): id is SectionId => Object.hasOwn(SECTIONS, id);

/** The sections to show, in order. Skips what another version of HELIX saved and this one does not know. */
export const chosenSections = (saved: readonly string[]): SectionId[] => [...new Set(saved)].filter(isSection);

/** Every section for the list to choose from: the visible ones in order, then the hidden ones. */
export const withHidden = (order: readonly SectionId[]): SectionId[] => [
  ...order,
  ...DEFAULT_ORDER.filter((id) => !order.includes(id)),
];
export function move(order: readonly SectionId[], id: SectionId, step: 1 | -1): SectionId[] {
  const from = order.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= order.length) return [...order];
  const next = [...order];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}
/** Hides a section, or shows it again before the first one that normally comes after it. */
export function toggle(order: readonly SectionId[], id: SectionId): SectionId[] {
  if (order.includes(id)) return order.filter((each) => each !== id);
  const rank = DEFAULT_ORDER.indexOf(id);
  const at = order.findIndex((each) => DEFAULT_ORDER.indexOf(each) > rank);
  return at < 0 ? [...order, id] : [...order.slice(0, at), id, ...order.slice(at)];
}

type Band = { kind: "wide"; id: SectionId } | { kind: "columns"; main: SectionId[]; side: SectionId[] };
/** A wide section ends the two columns above it, and new ones start below it. */
export function bandsOf(order: readonly SectionId[]): Band[] {
  const bands: Band[] = [];
  for (const id of order) {
    const { place } = SECTIONS[id];
    if (place === "wide") {
      bands.push({ kind: "wide", id });
      continue;
    }
    let last = bands.at(-1);
    if (last?.kind !== "columns") {
      last = { kind: "columns", main: [], side: [] };
      bands.push(last);
    }
    last[place].push(id);
  }
  return bands;
}
