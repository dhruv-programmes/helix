import type { Execution, Feedback, Notification } from "@helix/contracts";
import { toast } from "@/components/ui/toast.tsx";
import { change, mutate } from "@/data/mutate.ts";
import { store } from "@/data/store.ts";
import { plural } from "@/lib/format.ts";

/**
 * Pause, resume or cancel. The state on screen does not change until the server confirms it: showing "Canceled" while
 * an agent may still be running would be a false claim.
 */
export function controlExecution(id: string, action: "pause" | "resume" | "cancel"): void {
  const run = store.get("executions", id);
  // A finished proposal is only being checked. Canceling there ends the checks and keeps the proposal.
  const isChecking = action === "cancel" && run?.state === "verifying";
  change(
    "executions.control",
    { params: { id }, body: { action } },
    {
      failure: `${isChecking ? "stop the checks of" : action} run ${run?.number ?? ""}`.trim(),
      onSuccess: () =>
        toast({
          message: isChecking
            ? "Stopping the checks"
            : { pause: "Pausing after the current step", resume: "Resuming", cancel: "Canceling" }[action],
        }),
    },
  );
}
export const canPause = (run: Execution) => run.state === "running";
export const canResume = (run: Execution) => run.state === "paused";
export const canCancel = (run: Execution) =>
  ["queued", "preparing", "running", "paused", "verifying"].includes(run.state);

export function updateNotifications(
  ids: string[],
  patch: { read?: boolean; archived?: boolean; snoozedUntil?: string | null },
): void {
  const now = new Date().toISOString();
  const optimistic: Partial<Notification> = {
    ...(patch.read === undefined ? {} : { readAt: patch.read ? now : null }),
    ...(patch.archived === undefined ? {} : { archivedAt: patch.archived ? now : null }),
    ...(patch.snoozedUntil === undefined ? {} : { snoozedUntil: patch.snoozedUntil }),
  };
  change(
    "notifications.update",
    { body: { ids, ...patch } },
    {
      optimistic: ids.map((id) => ({ collection: "notifications", id, change: optimistic })),
      failure: "update your inbox",
      ...(patch.archived
        ? {
            undo: {
              message: `${plural(ids.length, "notification")} archived`,
              run: () => updateNotifications(ids, { archived: false }),
            },
          }
        : {}),
    },
  );
}

/** Sends one change for each, and resolves with those the server accepted. What it refused has its message by then. */
export async function acceptedOf(ids: readonly string[], send: (id: string) => Promise<unknown>): Promise<string[]> {
  const results = await Promise.allSettled(ids.map(send));
  return ids.filter((_, i) => results[i]?.status === "fulfilled");
}

/** Links feedback to an issue, dismisses it, or puts it back. Resolves with the reports that were changed. */
export async function updateFeedback(
  ids: readonly string[],
  patch: {
    status?: "new" | "linked" | "dismissed";
    issueId?: string | null;
    customerId?: string | null;
    kind?: "bug" | "feature" | "general";
    projectId?: string;
  },
): Promise<string[]> {
  const next = {
    ...patch,
    ...(patch.issueId
      ? { status: "linked" as const }
      : patch.issueId === null
        ? { status: patch.status ?? ("new" as const) }
        : {}),
  };
  const done = await acceptedOf(
    feedbackRows(ids).map((item) => item.id),
    (id) =>
      mutate(
        "feedback.update",
        { params: { id }, body: patch },
        { optimistic: [{ collection: "feedback", id, change: next }], failure: "update the feedback" },
      ),
  );
  if (patch.status === "dismissed" && done.length > 0)
    toast({
      message: `${plural(done.length, "report")} dismissed`,
      action: { label: "Undo", run: () => void updateFeedback(done, { status: "new" }) },
    });
  return done;
}

export const feedbackRows = (ids: readonly string[]) => ids.flatMap((id) => store.get("feedback", id) ?? []);
/** Puts reports back to the state and the issue they had. */
export const restoreFeedback = (before: readonly Feedback[]) => {
  for (const { id, status, issueId } of before)
    change(
      "feedback.update",
      { params: { id }, body: { status, issueId } },
      {
        optimistic: [{ collection: "feedback", id, change: { status, issueId } }],
        failure: "undo the change to the report",
      },
    );
};

/** Links that already have their message, so the page does not announce them a second time. */
const announced = new Set<string>();
/** Call it before linking with a message of your own. */
export const willAnnounce = (id: string) => announced.add(id);
export const wasAnnounced = (id: string) => announced.delete(id);

export async function linkFeedback(ids: readonly string[], issueId: string): Promise<void> {
  const before = feedbackRows(ids).filter((item) => item.issueId !== issueId);
  for (const { id } of before) willAnnounce(id);
  const done = new Set(
    await updateFeedback(
      before.map((item) => item.id),
      { issueId },
    ),
  );
  for (const { id } of before) if (!done.has(id)) wasAnnounced(id);
  if (done.size > 0)
    announceLink(
      before.filter((item) => done.has(item.id)),
      issueId,
    );
}
export function announceLink(before: readonly Feedback[], issueId: string): void {
  const issue = store.get("issues", issueId);
  toast({
    message: `${before.length === 1 ? "Report" : plural(before.length, "report")} linked to ${issue?.identifier ?? "the issue"}`,
    detail: issue?.title,
    action: { label: "Undo", run: () => restoreFeedback(before) },
  });
}
