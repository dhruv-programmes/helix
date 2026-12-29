import type { Activity } from "@helix/contracts";
import { ACTIVITY_VERBS } from "@helix/search";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ActivityText, ActivityWords, isEcho } from "./activity-text.tsx";

const entry = (verb: string, data: Record<string, unknown> = {}, subjectType = verb.split(".")[0]): Activity => ({
  id: "act_one",
  actor: { type: "user", id: "usr_maya", name: "Maya" },
  verb,
  subjectType: (subjectType === "comment" || subjectType === "link" ? "issue" : subjectType) as Activity["subjectType"],
  subjectId: "one",
  projectId: null,
  data,
  createdAt: "2026-01-01T00:00:00.000Z",
});
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .replaceAll("&#x27;", "'");
const said = (activity: Activity) => words(renderToStaticMarkup(<ActivityWords activity={activity} />));

describe("what happened, in words", () => {
  const other = { type: "issue", id: "two", title: "Slow checkout" };
  it.each<[string, Activity]>([
    ["marked this as blocking Slow checkout", entry("link.added", { kind: "blocks", direction: "outgoing", other })],
    ["related this to Slow checkout", entry("link.added", { kind: "relates", direction: "incoming", other })],
    ["removed the relation between this issue and Slow checkout", entry("link.removed", { kind: "relates", other })],
    ["approved this run: Good", entry("execution.reviewed", { decision: "approved", number: 4, note: "Good" })],
    ["approved run 4", entry("execution.reviewed", { decision: "approved", number: 4 }, "issue")],
    [
      "recorded that this run ended: the agent finished without changing any code",
      entry("execution.failed", { reason: "no_changes", number: 4 }),
    ],
    ["stopped this run: the time limit was reached", entry("execution.failed", { reason: "timeout", number: 4 })],
    [
      "no longer counts ana's request for changes to this pull request, because they have no write access to the repository",
      entry("pull_request.request_dropped", { by: "ana", number: 7 }),
    ],
    ["moved this issue from To do to In review", entry("issue.status_changed", { from: "todo", to: "in_review" })],
  ])("%s", (sentence, activity) => {
    expect(said(activity)).toBe(sentence);
  });

  it("has a sentence for everything the server records", () => {
    const bare = ACTIVITY_VERBS.filter((verb) => {
      const plain = (verb.split(".")[1] ?? "").replaceAll("_", " ");
      return said(entry(verb)) === plain && !/^(commented)$/.test(plain);
    });
    expect(bare).toEqual([]);
  });

  it("has nothing to click or point at inside a search result, and has in a feed", () => {
    const linked = entry("feedback.linked", { issueId: "two", identifier: "HEL-2" });
    const assigned = entry("issue.updated", { changes: { assigneeId: { from: null, to: "usr_maya" } } });
    for (const activity of [linked, assigned])
      expect(renderToStaticMarkup(<ActivityWords activity={activity} />)).not.toMatch(/<a |data-obj/);
    expect(renderToStaticMarkup(<ActivityText activity={assigned} />)).toContain('data-obj="user:usr_maya"');
  });

  it("shows once what was written for two objects", () => {
    const twice = ["issue.feedback_linked", "issue.feedback_unlinked", "issue.error_linked", "issue.error_unlinked"];
    for (const verb of twice) expect(isEcho(entry(verb))).toBe(true);
    for (const verb of ["feedback.linked", "issue.created"]) expect(isEcho(entry(verb))).toBe(false);
    expect(isEcho(entry("execution.ready", {}, "issue"))).toBe(true);
    expect(isEcho(entry("execution.ready"))).toBe(false);
  });
});
