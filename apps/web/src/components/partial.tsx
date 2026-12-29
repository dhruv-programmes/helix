import type { SyncCollection } from "@helix/contracts";
import { parseQuery } from "@helix/search";
import { openCommandBar } from "@/commands/registry.ts";
import { useSession } from "@/data/sync.ts";
import { getLocation } from "@/nav/router.ts";

const NOUN: Partial<Record<SyncCollection, string>> = {
  issues: "issue",
  feedback: "report",
  customers: "customer",
  executions: "run",
  pullRequests: "pull request",
  errorGroups: "error",
  documents: "document",
  links: "link",
};
/** What a page has to admit when the collections it is made from did not fit into the browser. Null when they did. */
export function partialText(of: readonly SyncCollection[], truncated: readonly string[]): string | null {
  const nouns = of.flatMap((name) => (truncated.includes(name) ? (NOUN[name] ?? []) : []));
  if (nouns.length === 0) return null;
  const list = nouns.length > 1 ? `${nouns.slice(0, -1).join(", ")} and ${nouns.at(-1)}` : nouns[0];
  return `Not every ${list} is in the browser, so what you see and count here is incomplete.`;
}

/** One quiet line. It is known before the page is drawn, so nothing moves when it appears. */
export function PartialNote({ of }: { of: readonly SyncCollection[] }) {
  const text = useSession((session) => partialText(of, session.truncated));
  if (!text) return null;
  return (
    <p className="shrink-0 border-b border-line px-4 py-1.5 text-xs text-pretty text-muted">
      {text}{" "}
      <button
        type="button"
        onClick={() =>
          openCommandBar({
            initialQuery: parseQuery(getLocation().query.get("q") ?? "").text,
            context: { targets: [], path: window.location.pathname },
          })
        }
        className="relative font-medium text-ink pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-3 underline decoration-line-strong underline-offset-3 hover:decoration-ink"
      >
        Search the server
      </button>
    </p>
  );
}
