import type { Diagnostic, ErrorGroup, Feedback, Recording } from "@helix/contracts";
import { useQueries } from "@tanstack/react-query";
import { useDerived } from "@/data/hooks.ts";
import { keyOf } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { api } from "@/lib/api.ts";
import { candidateReports, isSameError } from "./error-state.ts";

/** A report whose browser recorded this error. */
export interface ReportWithError {
  report: Feedback;
  recording: Recording | null;
  /** Everything the browser recorded. */
  diagnostics: Diagnostic[];
  /** This error in it, oldest first. */
  hits: Diagnostic[];
}
const LIMIT = 12;

/**
 * Finds the reports that show an error. The API lists occurrences without saying which report or recording they belong
 * to, so this reads what was recorded with the reports that could hold it, the likeliest ones first.
 */
export function useReportsWithError(error: ErrorGroup): {
  found: ReportWithError[];
  isPending: boolean;
  /** True when there were more reports to look at than were looked at. */
  partial: boolean;
  /** True when some could not be read, so nothing certain can be said about how many there are. */
  failed: boolean;
} {
  const candidates = useDerived(["feedback"], () => candidateReports(error, store.all("feedback"), LIMIT + 1), [error]);
  const looked = candidates.slice(0, LIMIT);
  const answers = useQueries({
    queries: looked.map((report) => ({
      queryKey: keyOf("feedback.context", { params: { id: report.id } }),
      queryFn: ({ signal }: { signal: AbortSignal }) => api("feedback.context", { params: { id: report.id }, signal }),
    })),
  });
  const found = looked.flatMap((report, i): ReportWithError[] => {
    const context = answers[i]?.data;
    const hits = context?.diagnostics.filter((item) => isSameError(item, error)) ?? [];
    return context && hits.length > 0
      ? [{ report, recording: context.recording, diagnostics: context.diagnostics, hits }]
      : [];
  });
  return {
    found: found.sort((a, b) => b.report.createdAt.localeCompare(a.report.createdAt)),
    isPending: answers.some((answer) => answer.isPending),
    partial: candidates.length > LIMIT,
    failed: answers.some((answer) => answer.isError),
  };
}
