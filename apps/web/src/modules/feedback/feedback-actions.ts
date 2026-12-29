import {
  createId,
  excerpt,
  type Feedback,
  type FeedbackKind,
  type FileLink,
  type ObjectRef,
  type Priority,
} from "@helix/contracts";
import { create } from "zustand";
import { addComment } from "@/actions/comments.ts";
import {
  acceptedOf,
  restoreFeedback as restore,
  feedbackRows as rows,
  updateFeedback,
  wasAnnounced,
  willAnnounce,
} from "@/actions/other.ts";
import { type CommandOption, runCommand } from "@/commands/registry.ts";
import { toast } from "@/components/ui/toast.tsx";
import { iCan } from "@/data/access.ts";
import { change, mutate } from "@/data/mutate.ts";
import { plural } from "@/lib/format.ts";
import { getLocation, navigate } from "@/nav/router.ts";
import { titleFrom } from "./feedback-state.ts";

/** What is unfolded in the open report. Commands and buttons both set it, so the keyboard can start either. */
export const useUnfolded = create<{ id: string | null; part: "create" | "tell" | null }>()(() => ({
  id: null,
  part: null,
}));
export const unfold = (id: string, part: "create" | "tell") => useUnfolded.setState({ id, part });
/** Opens the form that turns a report into an issue, on the page of feedback or from anywhere else. */
export function convertHere(id: string): void {
  // The queue keeps its place and its filter when it is on screen.
  if (runCommand("triage.create", { targets: [{ type: "feedback", id }], path: getLocation().path })) return;
  navigate(`/feedback/${id}`);
  unfold(id, "create");
}
export const foldAll = () => useUnfolded.setState({ id: null, part: null });

/** Reports whose people were just told. Nothing is optimistic there, so the store alone cannot say who did it. */
const handled = new Set<string>();
export function markHandled(ids: readonly string[], on: boolean): void {
  for (const id of ids)
    if (on) handled.add(id);
    else handled.delete(id);
}
export const wasHandled = (id: string) => handled.delete(id);

export async function unlinkFeedback(ids: readonly string[], options: { dismiss?: boolean } = {}): Promise<void> {
  const before = rows(ids).filter((item) => item.issueId !== null);
  const status = options.dismiss ? "dismissed" : "new";
  const accepted = await acceptedOf(
    before.map((item) => item.id),
    (id) =>
      mutate(
        "feedback.update",
        { params: { id }, body: { issueId: null, status } },
        {
          optimistic: [{ collection: "feedback", id, change: { issueId: null, status } }],
          failure: "unlink the report",
        },
      ),
  );
  const done = before.filter((item) => accepted.includes(item.id));
  if (done.length > 0)
    toast({
      message: `${done.length === 1 ? "Report" : plural(done.length, "report")} unlinked${options.dismiss ? " and dismissed" : ""}`,
      action: { label: "Undo", run: () => restore(done) },
    });
}

/** Dismissed reports become new again. */
export function putBack(ids: readonly string[]): void {
  const gone = rows(ids).filter((item) => item.status === "dismissed");
  if (gone.length > 0)
    updateFeedback(
      gone.map((item) => item.id),
      { status: "new" },
    );
}

/** The reason goes into the report's history as a comment: a dismissed report should explain itself later. */
export async function dismissFeedback(ids: readonly string[], reason?: string): Promise<void> {
  const open = rows(ids).filter((item) => item.status === "new");
  if (open.length === 0) return;
  const dismissed = await updateFeedback(
    open.map((item) => item.id),
    { status: "dismissed" },
  );
  if (!reason) return;
  for (const id of dismissed) void addComment({ type: "feedback", id }, `Dismissed: ${reason}`).catch(() => {});
}
export const REASONS = [
  "No action needed",
  "Already answered",
  "Works as intended",
  "Not enough to go on",
  "Spam or a test",
] as const;
export const reasonOptions = (ids: readonly string[]): CommandOption[] =>
  REASONS.map((reason) => ({
    id: reason,
    title: reason,
    run: () => void dismissFeedback(ids, reason.charAt(0).toLowerCase() + reason.slice(1)),
  }));

/**
 * Turns one report into an issue. The server copies the whole message, the page details and the reporter, and what was
 * captured stays reachable from the issue. The report leaves the queue at once and comes back if the server refuses.
 */
export function convertFeedback(
  id: string,
  options: { title?: string; priority?: Priority; also?: readonly string[] } = {},
): void {
  const { also = [], ...body } = options;
  willAnnounce(id);
  mutate(
    "feedback.convert",
    { params: { id }, body },
    {
      optimistic: [{ collection: "feedback", id, change: { status: "linked" } }],
      failure: "create the issue",
    },
  ).then(
    (issue) => {
      if (!issue) return;
      if (also.length > 0) updateFeedback([...also], { issueId: issue.id });
      toast({
        message: `${issue.identifier} created${also.length > 0 ? ` from ${plural(also.length + 1, "report")}` : ""}`,
        detail: issue.title,
        href: `/issues/${issue.identifier}`,
      });
    },
    () => wasAnnounced(id),
  );
}

export function setCustomer(ids: readonly string[], customerId: string | null): void {
  updateFeedback([...ids], { customerId });
}
export function setKind(ids: readonly string[], kind: FeedbackKind): void {
  updateFeedback([...ids], { kind });
}
export function setProject(ids: readonly string[], projectId: string): void {
  for (const id of ids)
    change(
      "feedback.update",
      { params: { id }, body: { projectId } },
      { optimistic: [{ collection: "feedback", id, change: { projectId } }], failure: "move the report" },
    );
}

/** How something reached the team when it did not come through HELIX. Kept as the first note on the report. */
export const CHANNELS = [
  { id: "email", label: "Email", note: null },
  { id: "call", label: "Call", note: "Told us on a call." },
  { id: "chat", label: "Chat", note: "Arrived in a chat." },
  { id: "person", label: "In person", note: "Told us in person." },
] as const;
export type Channel = (typeof CHANNELS)[number]["id"];

export interface NewReport {
  projectId: string;
  kind: FeedbackKind;
  body: string;
  customerId: string | null;
  channel: Channel | null;
  files?: readonly FileLink[];
}
/** Shows the report at once. Resolves with its id when it is stored; what was typed is kept until then. */
export async function recordFeedback({ channel, files = [], ...input }: NewReport): Promise<string> {
  const id = createId("feedback");
  const now = new Date().toISOString();
  const body = input.body.trim();
  const source = channel === "email" ? "email" : "manual";
  const row: Feedback = {
    id,
    projectId: input.projectId,
    applicationId: null,
    customerId: input.customerId,
    source,
    kind: input.kind,
    status: "new",
    title: titleFrom(body),
    excerpt: excerpt(body),
    issueId: null,
    recordingId: null,
    attachmentCount: files.length,
    errorCount: 0,
    notifiedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await mutate(
    "feedback.create",
    { body: { ...input, id, body, source, attachmentIds: files.map((file) => file.id) } },
    { optimistic: [{ collection: "feedback", id, change: row }], failure: null },
  );
  const note = CHANNELS.find((each) => each.id === channel)?.note;
  // Writing a comment needs more rights than recording feedback. Without them the report is still complete.
  if (note && iCan("issues.write")) await addComment({ type: "feedback", id }, note).catch(() => {});
  return id;
}

export const feedbackRef = (id: string): ObjectRef => ({ type: "feedback", id });
