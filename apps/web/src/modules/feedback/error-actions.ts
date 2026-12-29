import { create } from "zustand";
import { updateIssue } from "@/actions/issues.ts";
import { toast } from "@/components/ui/toast.tsx";
import { change, mutate } from "@/data/mutate.ts";
import { store } from "@/data/store.ts";

function update(id: string, patch: { ignored?: boolean; issueId?: string | null }, failure: string): void {
  change(
    "errorGroups.update",
    { params: { id }, body: patch },
    {
      optimistic: [
        {
          collection: "errorGroups",
          id,
          change: {
            ...(patch.ignored === undefined ? {} : { ignoredAt: patch.ignored ? new Date().toISOString() : null }),
            ...(patch.issueId === undefined ? {} : { issueId: patch.issueId }),
          },
        },
      ],
      failure,
    },
  );
}

export function ignoreError(id: string): void {
  update(id, { ignored: true }, "ignore the error");
  toast({
    message: "Error ignored",
    detail: "HELIX keeps counting it, and shows it under ignored errors.",
    action: { label: "Undo", run: () => stopIgnoring(id) },
  });
}
export const stopIgnoring = (id: string) => update(id, { ignored: false }, "stop ignoring the error");

export function linkError(id: string, issueId: string | null): void {
  const before = store.get("errorGroups", id)?.issueId ?? null;
  if (before === issueId) return;
  update(id, { issueId }, issueId ? "link the error" : "unlink the error");
  const identifier = store.get("issues", issueId ?? before)?.identifier ?? "the issue";
  toast({
    message: issueId ? `Linked to ${identifier}` : `Unlinked from ${identifier}`,
    action: { label: "Undo", run: () => update(id, { issueId: before }, "undo the change") },
  });
}

/** Errors an issue is being created for. The server gives it its number, so nothing is shown until it exists. */
export const useCreating = create<{ ids: ReadonlySet<string> }>()(() => ({ ids: new Set() }));

export function createIssueFrom(id: string): void {
  if (useCreating.getState().ids.has(id)) return;
  useCreating.setState(({ ids }) => ({ ids: new Set([...ids, id]) }));
  mutate("errorGroups.convert", { params: { id } }, { failure: "create the issue" })
    .then(
      (issue) =>
        issue &&
        toast({ message: `${issue.identifier} created`, detail: issue.title, href: `/issues/${issue.identifier}` }),
      () => {},
    )
    .finally(() => useCreating.setState(({ ids }) => ({ ids: new Set([...ids].filter((each) => each !== id)) })));
}

export function reopenIssue(issueId: string): void {
  const before = store.get("issues", issueId);
  if (!before) return;
  updateIssue(issueId, { status: "todo" }).then(
    () =>
      toast({
        message: `${before.identifier} is open again`,
        action: { label: "Undo", run: () => void updateIssue(issueId, { status: before.status }).catch(() => {}) },
      }),
    () => {},
  );
}
