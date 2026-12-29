import type { CapturedDiagnostic } from "@helix/contracts";
import type { Report } from "../guard.ts";
import { patch } from "../patch.ts";
import { formatConsole } from "../redact.ts";
import type { Ring } from "./ring.ts";

const LEVELS = { debug: "debug", log: "info", info: "info", warn: "warn", error: "error" } as const;

export function startConsole(ring: Ring<CapturedDiagnostic>, report: Report): () => void {
  // Set while we format, so a proxy or toString() of the page that logs cannot recurse into us.
  let busy = false;
  const restore = Object.entries(LEVELS).map(([method, level]) =>
    patch(console, method as keyof typeof LEVELS, (call, _self, args) => {
      if (!busy) {
        busy = true;
        try {
          const failure = args.find((arg) => arg instanceof Error);
          ring.push({
            kind: "console",
            level,
            message: formatConsole(args),
            data: failure?.stack ? { method, stack: formatConsole([failure.stack]) } : { method },
            at: Date.now(),
          });
        } catch (error) {
          report(error);
        } finally {
          busy = false;
        }
      }
      return call();
    }),
  );
  return () => {
    for (const undo of restore) undo();
  };
}
