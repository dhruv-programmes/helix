import {
  createId,
  excerpt,
  ISSUE_STATUS_LABEL,
  type Issue,
  type IssueDetail,
  type IssuePatch,
  isOpenStatus,
  type LinkKind,
  type ObjectRef,
  PRIORITY_LABEL,
} from "@helix/contracts";
import { toast } from "@/components/ui/toast.tsx";
import { myId } from "@/data/access.ts";
import { change, mutate } from "@/data/mutate.ts";
import { queryClient } from "@/data/queries.ts";
import { type OptimisticEdit, store } from "@/data/store.ts";
import { plural } from "@/lib/format.ts";

type BulkPatch = Omit<IssuePatch, "title" | "description" | "labelIds" | "sortOrder">;

/** What the server will make of a patch, so the row looks final immediately. */
function preview(issue: Issue, patch: IssuePatch): Partial<Issue> {
  const { description, ...fields } = patch;
  const next: Partial<Issue> = { ...fields, updatedAt: new Date().toISOString() };
  if (description !== undefined) next.excerpt = excerpt(description);
  if (patch.status && patch.status !== issue.status) {
    next.resolvedAt = patch.status === "resolved" ? new Date().toISOString() : null;
    if (patch.status !== "closed") next.closedReason = null;
  }
  return next;
}
const editsFor = (ids: string[], patch: IssuePatch): OptimisticEdit[] =>
  ids.flatMap((id) => {
    const issue = store.get("issues", id);
    return issue ? [{ collection: "issues" as const, id, change: preview(issue, patch) }] : [];
  });

const nameOf = (ids: string[]) =>
  ids.length === 1 ? (store.get("issues", ids[0])?.identifier ?? "the issue") : plural(ids.length, "issue");

function describe(patch: BulkPatch): string {
  if (patch.status) return `moved to ${ISSUE_STATUS_LABEL[patch.status]}`;
  if (patch.priority)
    return patch.priority === "none" ? "has no priority now" : `set to ${PRIORITY_LABEL[patch.priority]}`;
  if (patch.assigneeId !== undefined)
    return patch.assigneeId ? `assigned to ${store.get("users", patch.assigneeId)?.name ?? "someone"}` : "unassigned";
  return "updated";
}

/** Changes one or many issues. Offers Undo when several change at once or an issue leaves the open list. */
export function updateIssues(ids: string[], patch: BulkPatch, options: { quiet?: boolean } = {}): void {
  const issues = ids.flatMap((id) => store.get("issues", id) ?? []);
  if (issues.length === 0) return;
  const closing = patch.status !== undefined && !isOpenStatus(patch.status);
  const before = issues.map((issue) => ({
    id: issue.id,
    patch: {
      ...(Object.fromEntries(Object.keys(patch).map((key) => [key, issue[key as keyof Issue]])) as BulkPatch),
      // Reopening drops the reason, so closing it again has to bring it back.
      ...(patch.status && issue.status === "closed" ? { closedReason: issue.closedReason } : {}),
    },
  }));
  const undo =
    options.quiet || (issues.length === 1 && !closing)
      ? {}
      : {
          undo: {
            message: `${nameOf(ids)} ${describe(patch)}`,
            run: () => {
              for (const item of before)
                change(
                  "issues.update",
                  { params: { id: item.id }, body: item.patch },
                  { optimistic: editsFor([item.id], item.patch), failure: `undo the change to ${nameOf([item.id])}` },
                );
            },
          },
        };
  const failure = `update ${nameOf(ids)}`;
  const [only] = issues;
  if (issues.length === 1 && only)
    change(
      "issues.update",
      { params: { id: only.id }, body: patch },
      { optimistic: editsFor([only.id], patch), failure, ...undo },
    );
  else
    change(
      "issues.bulk",
      { body: { ids: issues.map((issue) => issue.id), patch } },
      { optimistic: editsFor(ids, patch), failure, ...undo },
    );
}

/** The newest description of each issue on its way to the server. An answer to an earlier edit must not replace it. */
const onItsWay = new Map<string, string>();

/**
 * Edits one issue, including its text. Rejects when the server refuses, so the writer can have the text back.
 * `basedOn` is the description a new one was written from: the server refuses to replace any other.
 */
export async function updateIssue(
  id: string,
  { basedOn, ...patch }: IssuePatch & { basedOn?: string },
  refused?: { label: string; run: () => void },
): Promise<void> {
  const key = ["issues.get", id];
  const { description } = patch;
  const show = (text: string) =>
    queryClient.setQueryData<IssueDetail>(key, (detail) => detail && { ...detail, description: text });
  if (description !== undefined) {
    // An answer that is already on its way holds the old text.
    void queryClient.cancelQueries({ queryKey: key });
    onItsWay.set(id, description);
    show(description);
  }
  try {
    await mutate(
      "issues.update",
      { params: { id }, body: basedOn === undefined ? patch : { ...patch, basedOn } },
      {
        optimistic: editsFor([id], patch),
        failure: `update ${nameOf([id])}`,
        ...(refused ? { refused } : {}),
        onSuccess: (detail) => {
          if (!detail) return;
          queryClient.setQueryData(key, detail);
          const newer = onItsWay.get(id);
          if (newer !== undefined) show(newer);
        },
      },
    );
  } catch (error) {
    // The row goes back by itself. The text is not part of it.
    if (description !== undefined) void queryClient.invalidateQueries({ queryKey: key });
    throw error;
  } finally {
    if (onItsWay.get(id) === description) onItsWay.delete(id);
  }
}

export function toggleLabel(ids: string[], labelId: string): void {
  const issues = ids.flatMap((id) => store.get("issues", id) ?? []);
  const everyHas = issues.every((issue) => issue.labelIds.includes(labelId));
  const changed = issues.filter((issue) => issue.labelIds.includes(labelId) === everyHas);
  if (changed.length === 0) return;
  change(
    "issues.bulk",
    {
      body: {
        ids: changed.map((issue) => issue.id),
        ...(everyHas ? { removeLabelIds: [labelId] } : { addLabelIds: [labelId] }),
      },
    },
    {
      optimistic: changed.map((issue) => ({
        collection: "issues",
        id: issue.id,
        change: { labelIds: everyHas ? issue.labelIds.filter((id) => id !== labelId) : [...issue.labelIds, labelId] },
      })),
      failure: `change the labels of ${nameOf(changed.map((issue) => issue.id))}`,
    },
  );
}

export interface NewIssue {
  projectId: string;
  title: string;
  description?: string;
  type?: Issue["type"];
  status?: Issue["status"];
  priority?: Issue["priority"];
  severity?: Issue["severity"];
  assigneeId?: string | null;
  labelIds?: string[];
  parentId?: string | null;
  feedbackIds?: string[];
}
/**
 * The issue exists on screen at once. Its number is only known to the server, so it shows the project key until then.
 * `refused` offers a way back to what was typed; `settled` hears whether the server has it.
 */
export function createIssue(
  input: NewIssue,
  { refused, settled }: { refused?: { label: string; run: () => void }; settled?: (isStored: boolean) => void } = {},
): string {
  const id = createId("issue");
  const now = new Date().toISOString();
  const me = store.get("users", myId());
  const { description = "", feedbackIds = [], ...fields } = input;
  const row: Issue = {
    number: 0,
    identifier: `${store.get("projects", input.projectId)?.key ?? "NEW"}-…`,
    excerpt: excerpt(description),
    type: "bug",
    status: "triage",
    closedReason: null,
    priority: "none",
    severity: null,
    reporter: { type: "user", id: me?.id ?? null, name: me?.name ?? "You" },
    assigneeId: null,
    labelIds: [],
    parentId: null,
    duplicateOfId: null,
    environment: null,
    dueDate: null,
    sortOrder: Number.MAX_SAFE_INTEGER,
    commentCount: 0,
    feedbackCount: feedbackIds.length,
    occurrenceCount: 0,
    reopenedCount: 0,
    latestExecutionId: null,
    createdAt: now,
    updatedAt: now,
    resolvedAt: null,
    ...fields,
    id,
  };
  void change(
    "issues.create",
    { body: { ...input, id, quoteFeedback: feedbackIds.length > 0 } },
    {
      optimistic: [
        { collection: "issues", id, change: row },
        ...feedbackIds.map((feedbackId) => ({
          collection: "feedback" as const,
          id: feedbackId,
          change: { issueId: id, status: "linked" as const },
        })),
      ],
      failure: "create the issue",
      ...(refused ? { refused } : {}),
      onSuccess: (issue) =>
        issue &&
        toast({ message: `${issue.identifier} created`, detail: issue.title, href: `/issues/${issue.identifier}` }),
    },
  ).then(settled);
  return id;
}

export function deleteIssue(id: string): void {
  change(
    "issues.delete",
    { params: { id } },
    { optimistic: [{ collection: "issues", id, change: null }], failure: `delete ${nameOf([id])}` },
  );
}

/** Links two objects. For an issue, "duplicates" also closes it on the server. */
export function linkObjects(source: ObjectRef, target: ObjectRef, kind: LinkKind): void {
  const id = createId("link");
  const row = { id, sourceType: source.type, sourceId: source.id, targetType: target.type, targetId: target.id, kind };
  change(
    "links.create",
    { body: row },
    {
      optimistic: [{ collection: "links", id, change: { ...row, createdAt: new Date().toISOString() } }],
      failure: "add the relation",
    },
  );
}
export function unlink(linkId: string): void {
  change(
    "links.delete",
    { params: { id: linkId } },
    { optimistic: [{ collection: "links", id: linkId, change: null }], failure: "remove the relation" },
  );
}
