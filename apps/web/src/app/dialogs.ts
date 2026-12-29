import { type Execution, hasUnfinishedWork, type ObjectRef } from "@helix/contracts";
import { create } from "zustand";
import type { NewIssue } from "@/actions/issues.ts";
import type { Incoming } from "@/lib/files.ts";

/** What is known about a new issue already. `kept` opens one that was typed before and did not become an issue. */
export type NewIssueDefaults = Partial<NewIssue> & { kept?: string; files?: Incoming };

interface ResolveOptions {
  previousExecutionId?: string;
  instructions?: string;
  /** From the base branch, although the earlier run left work to go on from. */
  startOver?: boolean;
}

/** Things that open over any page. */
interface Overlays {
  /** The new-issue dialog, with whatever is already known filled in. */
  createIssue: NewIssueDefaults | null;
  /** Resolve now: which issue, and which earlier run it follows. */
  resolve: ({ issueId: string } & ResolveOptions) | null;
  shortcuts: boolean;
  /** An object shown beside the current page, without leaving it. */
  peek: ObjectRef | null;
}
export const useOverlays = create<Overlays>()(() => ({
  createIssue: null,
  resolve: null,
  shortcuts: false,
  peek: null,
}));

export const openCreateIssue = (defaults: NewIssueDefaults = {}) => useOverlays.setState({ createIssue: defaults });
export const openResolve = (issueId: string, options: ResolveOptions = {}) =>
  useOverlays.setState({ resolve: { issueId, ...options } });
/** Another attempt from the start. Going on from work that a run left is a choice of its own. */
export const openRunAgain = (run: Execution) =>
  openResolve(run.issueId, { previousExecutionId: run.id, ...(hasUnfinishedWork(run) && { startOver: true }) });
export const openPeek = (ref: ObjectRef) => useOverlays.setState({ peek: ref });
export const closePeek = () => useOverlays.setState({ peek: null });
export const togglePeek = (ref: ObjectRef) =>
  useOverlays.setState(({ peek }) => ({ peek: peek?.type === ref.type && peek.id === ref.id ? null : ref }));
