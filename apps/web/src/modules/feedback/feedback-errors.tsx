import type { ErrorGroup } from "@helix/contracts";
import { normalize } from "@helix/search";
import { CirclePlus, EyeOff, Link2, OctagonAlert, SearchX, Unlink } from "lucide-react";
import { useMemo } from "react";
import { issueOptions } from "@/commands/core.tsx";
import { type Command, onlyType, runCommand, targetsOf, useCommands } from "@/commands/registry.ts";
import { type ListGroup, ObjectList, SelectionBar } from "@/components/list.tsx";
import { Button, EmptyState, ProjectMark, Time } from "@/components/ui/basics.tsx";
import { StatusIcon } from "@/components/ui/icons.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { iCan, useCan } from "@/data/access.ts";
import { useDerived, useRow } from "@/data/hooks.ts";
import { change, mutate } from "@/data/mutate.ts";
import { refKey } from "@/data/objects.ts";
import { store } from "@/data/store.ts";
import { compactNumber, plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { above } from "./feedback-parts.tsx";

function update(ids: readonly string[], patch: { ignored?: boolean; issueId?: string | null }, failure: string): void {
  const now = new Date().toISOString();
  for (const id of ids)
    change(
      "errorGroups.update",
      { params: { id }, body: patch },
      {
        optimistic: [
          {
            collection: "errorGroups",
            id,
            change: {
              ...(patch.ignored === undefined ? {} : { ignoredAt: patch.ignored ? now : null }),
              ...(patch.issueId === undefined ? {} : { issueId: patch.issueId }),
            },
          },
        ],
        failure,
      },
    );
}
function ignore(ids: readonly string[]): void {
  update(ids, { ignored: true }, "ignore the error");
  toast({
    message: `${plural(ids.length, "error")} ignored`,
    detail: "HELIX keeps counting, and shows them under ignored errors.",
    action: { label: "Undo", run: () => update(ids, { ignored: false }, "bring the error back") },
  });
}
function link(ids: readonly string[], issueId: string): void {
  const before = ids.map((id) => ({ id, issueId: store.get("errorGroups", id)?.issueId ?? null }));
  update(ids, { issueId }, "link the error");
  toast({
    message: `${plural(ids.length, "error")} linked to ${store.get("issues", issueId)?.identifier ?? "the issue"}`,
    action: {
      label: "Undo",
      run: () => {
        for (const each of before) update([each.id], { issueId: each.issueId }, "undo the link");
      },
    },
  });
}
/** The number of the issue comes from the server, so this says so only once it exists. */
function createIssues(ids: readonly string[]): void {
  for (const id of ids)
    mutate("errorGroups.convert", { params: { id } }, { failure: "create the issue" }).then(
      (issue) =>
        issue &&
        toast({ message: `${issue.identifier} created`, detail: issue.title, href: `/issues/${issue.identifier}` }),
      () => {},
    );
}

const group = (id: string) => store.get("errorGroups", id);
const isError = onlyType("error_group");

/** Errors of the connected applications, grouped by the server. What nobody has looked at comes first. */
export function ErrorList({ query, showIgnored }: { query: string; showIgnored: boolean }) {
  const canWrite = useCan("issues.write");
  const words = normalize(query);
  const groups = useDerived(["errorGroups", "projects"], () => {
    const found = store
      .all("errorGroups")
      .filter((each) => {
        if (!words) return true;
        const project = store.get("projects", each.projectId);
        const text = normalize(`${each.title} ${each.culprit ?? ""} ${project?.name ?? ""} ${project?.key ?? ""}`);
        return words.split(" ").every((word) => text.includes(word));
      })
      .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
    const parts: ListGroup<ErrorGroup>[] = [
      { key: "open", header: "Not on an issue", items: found.filter((each) => !each.issueId && !each.ignoredAt) },
      { key: "linked", header: "On an issue", items: found.filter((each) => each.issueId && !each.ignoredAt) },
      ...(showIgnored ? [{ key: "ignored", header: "Ignored", items: found.filter((each) => each.ignoredAt) }] : []),
    ];
    return parts.filter((part) => part.items.length > 0);
  }, [words, showIgnored]);
  const commands = useMemo(
    (): Command[] => [
      {
        id: "error.issue",
        title: "Create issue from error",
        group: "Feedback",
        icon: CirclePlus,
        shortcut: "c",
        menu: true,
        when: (context) =>
          isError(context) &&
          iCan("issues.write") &&
          targetsOf(context, "error_group").every((id) => !group(id)?.issueId),
        run: (context) => createIssues(targetsOf(context, "error_group")),
      },
      {
        id: "error.link",
        title: "Link to issue",
        group: "Feedback",
        icon: Link2,
        shortcut: "l",
        menu: true,
        when: (context) => isError(context) && iCan("issues.write"),
        options: (context) => issueOptions((issueId) => link(targetsOf(context, "error_group"), issueId)),
      },
      {
        id: "error.unlink",
        title: "Unlink issue",
        group: "Feedback",
        icon: Unlink,
        shortcut: "u",
        menu: true,
        when: (context) =>
          isError(context) &&
          iCan("issues.write") &&
          targetsOf(context, "error_group").every((id) => group(id)?.issueId),
        run: (context) => update(targetsOf(context, "error_group"), { issueId: null }, "unlink the error"),
      },
      {
        id: "error.ignore",
        title: "Ignore error",
        group: "Feedback",
        icon: EyeOff,
        shortcut: "backspace",
        menu: true,
        when: (context) =>
          isError(context) &&
          iCan("issues.write") &&
          targetsOf(context, "error_group").every((id) => !group(id)?.ignoredAt),
        run: (context) => ignore(targetsOf(context, "error_group")),
      },
      {
        id: "error.restore",
        title: "Stop ignoring",
        group: "Feedback",
        icon: OctagonAlert,
        menu: true,
        when: (context) =>
          isError(context) &&
          iCan("issues.write") &&
          targetsOf(context, "error_group").every((id) => group(id)?.ignoredAt),
        run: (context) => update(targetsOf(context, "error_group"), { ignored: false }, "bring the error back"),
      },
    ],
    [],
  );
  useCommands(commands);
  const none = useDerived(["errorGroups"], () => store.all("errorGroups").length === 0);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ObjectList
        id="feedback:errors"
        type="error_group"
        label="Application errors"
        lines={2}
        groups={groups}
        renderRow={renderError}
        selectable={canWrite}
        empty={
          none ? (
            <EmptyState icon={<OctagonAlert />} title="No errors recorded">
              Errors appear here once an application sends them. Open{" "}
              <Link href="/projects" className="text-ink underline underline-offset-2">
                a project
              </Link>{" "}
              and connect an application to start.
            </EmptyState>
          ) : (
            <EmptyState icon={<SearchX />} title="No errors match">
              {words
                ? "Search for fewer words, or look at ignored errors."
                : "Every error is ignored. Turn on ignored errors to see them."}
            </EmptyState>
          )
        }
      />
      <SelectionBar noun="error">
        <Button variant="ghost" onClick={() => runCommand("error.link")}>
          Link to issue
        </Button>
        <Button variant="ghost" onClick={() => runCommand("error.ignore")}>
          Ignore
        </Button>
      </SelectionBar>
    </div>
  );
}
const renderError = (each: ErrorGroup) => <ErrorRow error={each} />;

function ErrorRow({ error }: { error: ErrorGroup }) {
  const project = useRow("projects", error.projectId);
  const issue = useRow("issues", error.issueId);
  return (
    <span className="min-w-0 flex-1">
      <span className={cn("block truncate font-mono text-xs leading-[18px]", error.ignoredAt && "text-muted")}>
        {error.title}
      </span>
      {/* The facts share the second line, so the message has the whole width on a phone too. */}
      <span className="flex min-w-0 items-center gap-3 text-xs text-subtle">
        <span className="min-w-0 flex-1 truncate">{error.culprit ?? "Where it started is not known"}</span>
        {issue && (
          <span
            data-obj={refKey({ type: "issue", id: issue.id })}
            className={cn(above, "flex shrink-0 items-center gap-1 tabular-nums text-muted")}
          >
            <StatusIcon status={issue.status} />
            {issue.identifier}
          </span>
        )}
        <span
          data-tip={plural(error.count, "occurrence")}
          className={cn(above, "min-w-9 shrink-0 text-right tabular-nums text-muted")}
        >
          {compactNumber(error.count)}×<span className="sr-only"> occurrences</span>
        </span>
        <span className="min-w-8 shrink-0 text-right">
          <Time iso={error.lastSeenAt} />
        </span>
        <span data-tip={project?.name} className={cn(above, "shrink-0")}>
          <ProjectMark project={project} size={14} />
        </span>
      </span>
    </span>
  );
}
