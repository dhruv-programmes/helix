import {
  type Application,
  type Document,
  type Execution,
  type Feedback,
  type Issue,
  isActiveExecution,
  isOpenStatus,
  isWorkingExecution,
  type PullRequest,
} from "@helix/contracts";

export interface ProjectRows {
  issues: readonly Issue[];
  feedback: readonly Feedback[];
  executions: readonly Execution[];
  pullRequests: readonly PullRequest[];
  documents: readonly Document[];
}
export interface ProjectFacts {
  open: number;
  /** By severity, as the health of a project counts them. */
  critical: number;
  /** Feedback nobody has handled yet. */
  feedback: number;
  /** Runs that are not over, with the queued and paused ones. */
  active: number;
  /** Runs an agent or HELIX is busy with right now. */
  working: number;
  /** Runs that wait for a person. */
  ready: number;
  openPullRequests: number;
  /** When anything in it last changed. Null for a project that is still empty. */
  lastChange: string | null;
}
export function projectFacts({ issues, feedback, executions, pullRequests, documents }: ProjectRows): ProjectFacts {
  const open = issues.filter((issue) => isOpenStatus(issue.status));
  let lastChange: string | null = null;
  for (const rows of [issues, feedback, executions, pullRequests, documents])
    for (const { updatedAt } of rows) if (lastChange === null || updatedAt > lastChange) lastChange = updatedAt;
  return {
    open: open.length,
    critical: open.filter((issue) => issue.severity === "critical").length,
    feedback: feedback.filter((item) => item.status === "new").length,
    active: executions.filter((run) => isActiveExecution(run.state)).length,
    working: executions.filter((run) => isWorkingExecution(run.state)).length,
    ready: executions.filter((run) => run.state === "ready").length,
    openPullRequests: pullRequests.filter((pull) => pull.state === "open" || pull.state === "draft").length,
    lastChange,
  };
}

/* ── A new project ── */

export const PROJECT_KEY = /^[A-Z][A-Z0-9]{1,5}$/;
/** "Payments API" becomes PA, "Storefront" becomes STOR. Never one that is taken. */
export function suggestKey(name: string, taken: ReadonlySet<string>): string {
  const words = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  const letters = words.join("");
  const start = letters.search(/[A-Z]/);
  if (start < 0) return "";
  const joined = letters.slice(start);
  const initials = words.map((word) => word[0]).join("");
  const candidates = [
    ...(words.length > 1 && PROJECT_KEY.test(initials) ? [initials] : []),
    joined.slice(0, 4),
    joined.slice(0, 3),
    joined.slice(0, 5),
    joined.slice(0, 6),
    ...Array.from({ length: 98 }, (_, i) => `${joined.slice(0, 4)}${i + 2}`),
  ];
  return candidates.find((key) => PROJECT_KEY.test(key) && !taken.has(key)) ?? "";
}

/** Far enough apart to tell projects from each other by their mark. */
export const HUES = [28, 60, 95, 130, 158, 190, 212, 255, 290, 330] as const;
/** The colour that is furthest from the ones in use. */
export function freeHue(used: readonly number[]): number {
  const distance = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
  const room = (hue: number) => Math.min(360, ...used.map((other) => distance(hue, other)));
  return HUES.reduce<number>((best, hue) => (room(hue) > room(best) ? hue : best), HUES[0]);
}

/* ── Applications ── */

/**
 * What a browser sends as its origin: scheme, host and port, without a path. People paste whole addresses, so those
 * are shortened. "https://*.example.com" stands for every subdomain.
 */
export function readOrigin(text: string): { origin: string } | { problem: string } {
  const typed = text.trim();
  if (typed === "*") return { problem: "To allow every site, leave the list empty" };
  const isLocal = /^(localhost|127\.|\[::1\])/i.test(typed);
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `${isLocal ? "http" : "https"}://${typed}`;
  const [, scheme = "", rest = ""] = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)/i.exec(full) ?? [];
  const wildcard = rest.startsWith("*.");
  const host = wildcard ? rest.slice(2) : rest;
  const name = scheme.toLowerCase();
  // Apps have schemes of their own, such as capacitor://. These never belong to a page that could show the widget.
  const isNoPage = /^(ftps?|sftp|file|wss?|data|blob)$/.test(name);
  if (!host || isNoPage || /[*@\s]/.test(host) || !URL.canParse(`https://${host}`))
    return { problem: `“${typed}” is not a site. Write it like https://shop.example.com` };
  // Browsers leave the usual port out, so an address that spells it out would never match.
  const normal =
    name === "http" || name === "https" ? new URL(`${name}://${host}`).host : host.toLowerCase().replace(/\/$/, "");
  return { origin: `${name}://${wildcard ? "*." : ""}${normal}` };
}

/** One entry per line, without empty lines and repeats. */
export const readLines = (text: string): string[] => [
  ...new Set(
    text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  ),
];

const escapeAttribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
/** What a site needs before </body>. The environment is only written out when it is not the usual one. */
export function widgetSnippet(origin: string, app: Pick<Application, "ingestKey" | "environment">): string {
  const environment = app.environment === "production" ? "" : ` data-environment="${escapeAttribute(app.environment)}"`;
  return `<script src="${origin}/widget/widget.js" data-key="${app.ingestKey}"${environment} async></script>`;
}

/** "Order number" becomes order_number. Reports store answers under it. */
export function fieldKey(label: string, taken: readonly string[]): string {
  const base =
    label
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^[^a-z]+|_+$/g, "")
      .slice(0, 36) || "field";
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}_${n}`)) n++;
  return `${base}_${n}`;
}

/** The same rule the widget uses, so the text on the button is as readable here as there. */
export function textOn(hex: string): "#ffffff" | "#000000" {
  const luminance = [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const channel = Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return sum + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  }, 0);
  return luminance <= 0.1833 ? "#ffffff" : "#000000";
}
