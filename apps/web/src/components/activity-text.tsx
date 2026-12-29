import {
  type Activity,
  type ClosedReason,
  type EvidenceStatus,
  FAILURE_REASON_LABEL,
  type FailureReason,
  ISSUE_STATUS_LABEL,
  type IssueStatus,
  type ObjectRef,
  type ObjectType,
  PRIORITY_LABEL,
  type Priority,
  SEVERITY_LABEL,
  type Severity,
} from "@helix/contracts";
import { createContext, Fragment, type ReactNode, useContext } from "react";
import { useDerived, useRow } from "@/data/hooks.ts";
import { collectionOf, useTitle } from "@/data/objects.ts";
import { store } from "@/data/store.ts";
import { calendarDay } from "@/lib/format.ts";
import { ObjectLink } from "./ui/object-link.tsx";

type Data = Record<string, unknown>;
type Change = { from: unknown; to: unknown };
const text = (value: unknown) => (typeof value === "string" ? value : "");
const Strong = ({ children }: { children: ReactNode }) => <span className="font-medium text-ink">{children}</span>;

export const CLOSED_REASON_LABEL: Record<ClosedReason, string> = {
  wont_fix: "won't fix",
  duplicate: "duplicate",
  cannot_reproduce: "cannot reproduce",
  not_a_bug: "not a bug",
};

/** A run writes its history on itself and on its issue. A feed of everything shows it once. */
export const isEcho = ({ verb, subjectType }: Activity) =>
  (subjectType === "issue" && /^(execution|pull_request)\./.test(verb)) ||
  /^issue\.(feedback|error)_(un)?linked$/.test(verb);

/** In a list of results the whole line opens one thing, so the names in it are words and not links. */
const AsWords = createContext(false);
export const ActivityWords = ({ activity }: { activity: Activity }) => (
  <AsWords value={true}>
    <ActivityText activity={activity} />
  </AsWords>
);

/**
 * What happened, as the rest of a sentence that starts with a name: "set priority to High". In a feed (`named`) the
 * object is linked; on the object's own page it would only repeat the title.
 */
export function ActivityText({ activity, named = false }: { activity: Activity; named?: boolean }) {
  const data = (activity.data ?? {}) as Data;
  const subject: ObjectRef = { type: activity.subjectType, id: activity.subjectId };
  const thing = named ? <Thing target={subject} fallback={text(data.title) || text(data.name)} /> : null;
  const on = named ? <> on {thing}</> : null;
  const it = (noun: string) => thing ?? <>this {noun}</>;
  const run = <RunLink data={data} subject={subject} named={named} />;
  const { verb } = activity;

  switch (verb) {
    case "issue.created":
      return <>created {it("issue")}</>;
    case "issue.deleted":
      return <>deleted an issue: {text(data.title)}</>;
    case "issue.description_changed":
      return <>edited the description{named && <> of {thing}</>}</>;
    case "issue.status_changed":
      return (
        <>
          moved {it("issue")} from {ISSUE_STATUS_LABEL[data.from as IssueStatus] ?? text(data.from)} to{" "}
          <Strong>{ISSUE_STATUS_LABEL[data.to as IssueStatus] ?? text(data.to)}</Strong>
          {data.reason ? <> as {CLOSED_REASON_LABEL[data.reason as ClosedReason]}</> : null}
        </>
      );
    case "issue.updated":
    case "feedback.updated":
    case "project.updated":
      return (
        <>
          <Changes changes={(data.changes ?? {}) as Record<string, Change>} />
          {on}
        </>
      );
    case "issue.feedback_linked":
      return (
        <>
          linked feedback <Ref type="feedback" id={data.feedbackId} />
          {on}
        </>
      );
    case "issue.feedback_unlinked":
      return (
        <>
          unlinked feedback <Ref type="feedback" id={data.feedbackId} />
          {on}
        </>
      );
    case "issue.error_linked":
      return (
        <>
          linked the error <Ref type="error_group" id={data.errorGroupId} fallback={text(data.title)} />
          {on}
        </>
      );
    case "issue.error_unlinked":
      return (
        <>
          unlinked the error <Ref type="error_group" id={data.errorGroupId} fallback={text(data.title)} />
          {on}
        </>
      );
    case "feedback.created":
      return named ? (
        <>sent feedback: {thing}</>
      ) : (
        <>sent this {data.source === "widget" ? "through the widget" : ""}</>
      );
    case "feedback.linked":
    case "error_group.linked":
      return (
        <>
          linked {it(noun(activity.subjectType))} to{" "}
          <Ref type="issue" id={data.issueId} fallback={text(data.identifier)} />
        </>
      );
    case "feedback.unlinked":
    case "error_group.unlinked":
      return (
        <>
          unlinked {it(noun(activity.subjectType))} from{" "}
          <Ref type="issue" id={data.issueId} fallback={text(data.identifier)} />
        </>
      );
    case "feedback.customer_notified":
      return (
        <>
          {data.delivery === "elsewhere" ? "told the customer outside HELIX" : "wrote to the customer"}
          {on}
        </>
      );
    case "error_group.created":
      return <>recorded a new error: {thing ?? text(data.title)}</>;
    case "error_group.regressed":
      return <>saw a resolved error again: {thing ?? text(data.title)}</>;
    case "error_group.spiked":
      return <>saw a sudden rise in {it("error")}</>;
    case "error_group.ignored":
      return <>ignored {it("error")}</>;
    case "error_group.unignored":
      return <>stopped ignoring {it("error")}</>;
    case "comment.added":
      return <>commented{on}</>;
    case "comment.deleted":
      return <>deleted a comment{on}</>;
    case "comment.resolved":
      return <>resolved a thread{on}</>;
    case "comment.reopened":
      return <>reopened a thread{on}</>;
    case "link.added":
    case "link.removed":
      return <LinkText data={data} removed={verb === "link.removed"} thing={it(noun(activity.subjectType))} />;
    case "document.created":
      return <>created {it("document")}</>;
    case "document.updated":
      return <>edited {it("document")}</>;
    case "document.archived":
    case "project.archived":
      return <>archived {it(noun(activity.subjectType))}</>;
    case "document.restored":
    case "project.restored":
      return <>restored {it(noun(activity.subjectType))}</>;
    case "project.created":
      return <>created the project {thing ?? text(data.name)}</>;
    case "repository.linked":
      return (
        <>
          connected the repository <Strong>{text(data.name)}</Strong>
        </>
      );
    case "repository.unlinked":
      return (
        <>
          disconnected the repository <Strong>{text(data.name)}</Strong>
        </>
      );
    case "application.connected":
      return (
        <>
          connected the application <Strong>{text(data.name)}</Strong> ({text(data.environment)})
        </>
      );
    case "application.disconnected":
      return (
        <>
          disconnected the application <Strong>{text(data.name)}</Strong> ({text(data.environment)})
        </>
      );
    case "execution.dispatched":
      return (
        <>
          sent {run} to <Strong>{text(data.agent) || "an agent"}</Strong>
        </>
      );
    case "execution.started":
      return <>started {run}</>;
    case "execution.ready":
      return (
        <>
          finished {run}: {countFiles(data.filesChanged)} changed, ready for review
        </>
      );
    case "execution.failed":
      return (
        <>
          {STOPPED_BY_HELIX.has(text(data.reason)) ? <>stopped {run}</> : <>recorded that {run} ended</>}:{" "}
          {lower(FAILURE_REASON_LABEL[data.reason as FailureReason] ?? text(data.reason))}
        </>
      );
    case "execution.canceled":
      return <>canceled {run}</>;
    case "execution.resumed":
      return <>resumed {run}</>;
    case "execution.reviewed":
      return (
        <>
          {REVIEWED[text(data.decision)] ?? "reviewed"} {run}
          {data.note ? <>: {text(data.note)}</> : null}
        </>
      );
    case "execution.branch_pushed":
      return (
        <>
          pushed the branch <code className="font-mono text-xs">{text(data.branch)}</code> of {run}
        </>
      );
    case "execution.push_failed":
      return (
        <>
          could not push the branch of {run}: {text(data.detail)}
        </>
      );
    case "execution.deployed":
      return (
        <>
          reported a deployment of {run}
          {data.environment ? <> to {text(data.environment)}</> : null}:{" "}
          {OUTCOME[data.status as EvidenceStatus] ?? "recorded"}
        </>
      );
    case "execution.resolution_confirmed":
      return (
        <>
          {data.status === "failed"
            ? "reported that the problem is still there after"
            : "confirmed the problem is gone after"}{" "}
          {run}
        </>
      );
    case "pull_request.ready":
      return (
        <>
          marked the draft <Ref type="pull_request" id={data.pullRequestId} fallback={text(data.title)} /> as ready
        </>
      );
    case "pull_request.opened":
      return <>opened {it("pull request")}</>;
    case "pull_request.merged":
      return <>merged {it("pull request")}</>;
    case "pull_request.closed":
      return <>closed {it("pull request")}</>;
    case "pull_request.reopened":
      return <>reopened {it("pull request")}</>;
    case "pull_request.reviewed":
      return (
        <>
          {REVIEWED[text(data.decision)] ?? "reviewed"} {it("pull request")}
        </>
      );
    case "pull_request.request_dropped":
      return (
        <>
          no longer counts {text(data.by)}'s request for changes to {it("pull request")}, because they have no write
          access to the repository
        </>
      );
    case "pull_request.open_failed":
      return (
        <>
          could not open a pull request for {run}: {text(data.detail)}
        </>
      );
    case "pull_request.merge_failed":
      return (
        <>
          could not merge the pull request of {run}: {text(data.detail)}
        </>
      );
    default:
      if (verb.endsWith(".file_attached"))
        return (
          <>
            attached {text(data.filename) || "a file"}
            {on}
          </>
        );
      // A verb from a newer server than this page.
      return (
        <>
          {(verb.split(".")[1] ?? verb).replaceAll("_", " ")}
          {on}
        </>
      );
  }
}
/** Limits HELIX enforces while the agent works. For any other reason the run ended by itself. */
const STOPPED_BY_HELIX: ReadonlySet<string> = new Set<FailureReason>(["timeout", "budget_exceeded", "loop_detected"]);
const REVIEWED: Record<string, string> = {
  approved: "approved",
  changes_requested: "asked for changes to",
  rejected: "rejected",
};
const OUTCOME: Partial<Record<EvidenceStatus, string>> = { passed: "it succeeded", failed: "it failed" };
const lower = (value: string) => value.charAt(0).toLowerCase() + value.slice(1);
const noun = (type: ObjectType) => ({ pull_request: "pull request", error_group: "error" })[type as string] ?? type;
const countFiles = (value: unknown) =>
  typeof value === "number" ? `${value} ${value === 1 ? "file" : "files"}` : "files";

/** A link while the object exists, and the name it had once it does not. */
function Thing({ target, fallback }: { target: ObjectRef; fallback: string }) {
  const collection = collectionOf(target.type);
  const row = useRow(collection ?? "issues", collection ? target.id : null);
  const title = useTitle(target);
  if (useContext(AsWords)) return <Strong>{title || fallback || "something deleted"}</Strong>;
  return row || !fallback ? (
    <ObjectLink target={target} className="font-medium text-ink" />
  ) : (
    <Strong>{fallback}</Strong>
  );
}
const Ref = ({ type, id, fallback = "" }: { type: ObjectType; id: unknown; fallback?: string }) => (
  <Thing target={{ type, id: text(id) }} fallback={fallback} />
);

function RunLink({ data, subject, named }: { data: Data; subject: ObjectRef; named: boolean }) {
  const id = text(data.executionId) || (subject.type === "execution" ? subject.id : "");
  const issue = useDerived(
    ["executions", "issues"],
    () => store.get("issues", store.get("executions", id)?.issueId)?.identifier,
    [id],
  );
  const asWords = useContext(AsWords);
  if (subject.type === "execution" && !named) return <>this run</>;
  if (asWords) return <>run {String(data.number ?? "")}</>;
  return (
    <>
      <ObjectLink target={{ type: "execution", id }} mark={false} className="font-medium text-ink">
        run {String(data.number ?? "")}
      </ObjectLink>
      {named && issue && <> on {issue}</>}
    </>
  );
}

const LINK_TEXT: Record<string, [outgoing: string, incoming: string]> = {
  mentions: ["mentioned", "was mentioned in"],
  relates: ["related this to", "related this to"],
  blocks: ["marked this as blocking", "marked this as blocked by"],
  duplicates: ["marked this as a duplicate of", "marked as a duplicate of this:"],
  implements: ["marked this as implementing", "marked this as implemented by"],
};
function LinkText({ data, removed, thing }: { data: Data; removed: boolean; thing: ReactNode }) {
  const other = data.other as (ObjectRef & { title: string }) | null;
  const target = other ? (
    <Thing target={{ type: other.type, id: other.id }} fallback={other.title} />
  ) : (
    "something deleted"
  );
  if (removed)
    return (
      <>
        removed the relation between {thing} and {target}
      </>
    );
  const words = LINK_TEXT[text(data.kind)] ?? ["linked this to", "linked this to"];
  return (
    <>
      {data.direction === "incoming" ? words[1] : words[0]} {target}
    </>
  );
}

const FIELD: Record<string, string> = {
  title: "title",
  name: "name",
  key: "key",
  type: "type",
  kind: "kind",
  priority: "priority",
  severity: "severity",
  assigneeId: "assignee",
  projectId: "project",
  labelIds: "labels",
  parentId: "parent issue",
  duplicateOfId: "duplicate",
  dueDate: "due date",
  environment: "environment",
  leadId: "lead",
  description: "description",
  customerId: "customer",
  status: "status",
  identifier: "identifier",
  issueId: "issue",
  color: "colour",
  hue: "colour",
  icon: "icon",
  settings: "settings",
};
function Changes({ changes }: { changes: Record<string, Change> }) {
  const entries = Object.entries(changes);
  return entries.map(([field, change], i) => (
    <Fragment key={field}>
      {i > 0 && (i === entries.length - 1 ? " and " : ", ")}
      <ChangeText field={field} change={change} />
    </Fragment>
  ));
}
function ChangeText({ field, change: { from, to } }: { field: string; change: Change }) {
  const name =
    FIELD[field] ??
    field
      .replace(/Id$/, "")
      .replace(/([A-Z])/g, " $1")
      .toLowerCase();
  if (field === "title" || field === "name")
    return (
      <>
        renamed it to <Strong>{text(to)}</Strong>
      </>
    );
  if (field === "labelIds") return <LabelChange from={asList(from)} to={asList(to)} />;
  if (to === null || to === "" || to === undefined)
    return field === "assigneeId" ? <>removed the assignee</> : <>cleared the {name}</>;
  if (field === "assigneeId")
    return (
      <>
        assigned it to <PersonName id={text(to)} />
      </>
    );
  if (field === "leadId")
    return (
      <>
        made <PersonName id={text(to)} /> the lead
      </>
    );
  if (field === "projectId")
    return (
      <>
        moved it to <Ref type="project" id={to} />
      </>
    );
  if (field === "parentId")
    return (
      <>
        made it part of <Ref type="issue" id={to} />
      </>
    );
  if (field === "duplicateOfId")
    return (
      <>
        marked it as a duplicate of <Ref type="issue" id={to} />
      </>
    );
  if (field === "customerId")
    return (
      <>
        set the customer to <Ref type="customer" id={to} />
      </>
    );
  if (typeof to === "object") return <>changed the {name}</>;
  const value =
    field === "priority"
      ? PRIORITY_LABEL[to as Priority]
      : field === "severity"
        ? SEVERITY_LABEL[to as Severity]
        : field === "dueDate"
          ? calendarDay(text(to))
          : String(to).replaceAll("_", " ");
  if (field === "description") return <>edited the description</>;
  return (
    <>
      set the {name} to <Strong>{value}</Strong>
    </>
  );
}
const asList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
function PersonName({ id }: { id: string }) {
  const user = useRow("users", id);
  const asWords = useContext(AsWords);
  return (
    <span data-obj={asWords ? undefined : `user:${id}`} className="font-medium text-ink">
      {user?.name ?? "someone who left"}
    </span>
  );
}
function LabelChange({ from, to }: { from: string[]; to: string[] }) {
  const named = (ids: string[], without: string[]) =>
    ids.filter((id) => !without.includes(id)).map((id) => store.get("labels", id)?.name ?? "a deleted label");
  const { added, removed } = {
    added: useDerived(["labels"], () => named(to, from), [to, from]),
    removed: useDerived(["labels"], () => named(from, to), [to, from]),
  };
  return (
    <>
      {added.length > 0 && (
        <>
          added {added.length === 1 ? "the label" : "labels"} <Strong>{added.join(", ")}</Strong>
        </>
      )}
      {added.length > 0 && removed.length > 0 && " and "}
      {removed.length > 0 && (
        <>
          removed {removed.length === 1 ? "the label" : "labels"} <Strong>{removed.join(", ")}</Strong>
        </>
      )}
    </>
  );
}
