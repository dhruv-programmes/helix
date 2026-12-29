import {
  CLOSED_REASONS,
  type ClosedReason,
  type Feedback,
  ISSUE_STATUS_LABEL,
  ISSUE_STATUSES,
  ISSUE_TYPES,
  type IssueStatus,
  isOpenStatus,
  isWorkingExecution,
  type ObjectRef,
  PRIORITIES,
  PRIORITY_LABEL,
  type Priority,
  SEVERITIES,
  SEVERITY_LABEL,
  type Severity,
} from "@helix/contracts";
import { dueDay } from "@helix/search";
import {
  Activity,
  AlarmClock,
  Archive,
  ArrowRightLeft,
  Ban,
  BookText,
  Bot,
  Building2,
  CalendarDays,
  ChartNoAxesCombined,
  CircleDot,
  CirclePlus,
  Copy,
  CopyCheck,
  FilePlus2,
  FolderKanban,
  GitBranch,
  GitFork,
  GitPullRequest,
  House,
  Inbox,
  Keyboard,
  Link2,
  LogOut,
  MessageSquare,
  MessageSquarePlus,
  MessageSquareReply,
  MessageSquareText,
  Moon,
  Network,
  OctagonAlert,
  PanelLeft,
  PanelRight,
  Pause,
  Pencil,
  Play,
  Plug,
  Plus,
  RefreshCcw,
  Rows3,
  Search,
  Settings,
  Share2,
  ShieldCheck,
  Star,
  Tag,
  Trash2,
  User,
  UserPlus,
  Workflow,
  Zap,
} from "lucide-react";
import { addComment, type CommentSubject, canComment } from "@/actions/comments.ts";
import { deleteIssue, linkObjects, toggleLabel, updateIssue, updateIssues } from "@/actions/issues.ts";
import {
  canCancel,
  canPause,
  canResume,
  controlExecution,
  linkFeedback,
  updateFeedback,
  updateNotifications,
} from "@/actions/other.ts";
import { canCreateWorkspace, createWorkspace, signOut, switchWorkspace } from "@/actions/session.ts";
import { openCreateIssue, openResolve, openRunAgain, togglePeek, useOverlays } from "@/app/dialogs.ts";
import { Avatar, ProjectMark } from "@/components/ui/basics.tsx";
import { confirmAction } from "@/components/ui/dialog.tsx";
import { PriorityIcon, SeverityIcon, StatusIcon } from "@/components/ui/icons.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { iCan, myId } from "@/data/access.ts";
import { hrefFor, titleOf } from "@/data/objects.ts";
import { getPreferences, isFavorite, setPreferences, toggleFavorite } from "@/data/preferences.ts";
import { store } from "@/data/store.ts";
import { useSession } from "@/data/sync.ts";
import { keepUnfinished, readUnfinished } from "@/data/unfinished.ts";
import { calendarDay, plural } from "@/lib/format.ts";
import {
  answerKey,
  canGoOn,
  continueTitle,
  continueWork,
  isWaitingForAnswer,
  sendAnswer,
} from "@/modules/executions/answer.ts";
import { convertHere } from "@/modules/feedback/feedback-actions.ts";
import { openNewDocument } from "@/modules/knowledge/documents.ts";
import { isAllowed, sectionOf } from "@/modules/settings/sections.ts";
import { goBack, navigate } from "@/nav/router.ts";
import {
  type Command,
  type CommandContext,
  type CommandOption,
  type Icon,
  onlyType,
  openCommandBar,
  runCommand,
  targetsOf,
  useTargets,
} from "./registry.ts";

const issues = onlyType("issue");
const canEditIssues = (context: CommandContext) => issues(context) && iCan("issues.write");
const oneIssue = (context: CommandContext) => canEditIssues(context) && context.targets.length === 1;
const issueIds = (context: CommandContext) => targetsOf(context, "issue");
const firstIssue = (context: CommandContext) => store.get("issues", issueIds(context)[0]);
/** The value all targeted issues share, to mark it in the list. */
const shared = <T,>(ids: string[], read: (issue: NonNullable<ReturnType<typeof firstIssue>>) => T): T | undefined => {
  const values = new Set(ids.map((id) => store.get("issues", id)).flatMap((issue) => (issue ? [read(issue)] : [])));
  return values.size === 1 ? [...values][0] : undefined;
};
const icon = (render: () => React.ReactNode): Icon => render as unknown as Icon;

/* ── Option lists, shared by the command bar, the pickers in rows and the context menus ── */

const REASON_LABEL: Record<ClosedReason, string> = {
  wont_fix: "Closed as won't fix",
  duplicate: "Closed as duplicate",
  cannot_reproduce: "Closed, cannot reproduce",
  not_a_bug: "Closed, not a bug",
};
export function statusOptions(ids: string[]): CommandOption[] {
  const current = shared(ids, (issue) => issue.status);
  const option = (status: IssueStatus, extra: Partial<CommandOption> = {}): CommandOption => ({
    id: status,
    title: ISSUE_STATUS_LABEL[status],
    icon: icon(() => <StatusIcon status={status} />),
    selected: current === status,
    run: () => updateIssues(ids, { status }),
    ...extra,
  });
  return [
    ...ISSUE_STATUSES.filter((status) => status !== "closed").map((status) => option(status)),
    ...CLOSED_REASONS.filter((reason) => reason !== "duplicate").map((reason) =>
      option("closed", {
        id: reason,
        title: REASON_LABEL[reason],
        keywords: "close",
        selected: current === "closed" && shared(ids, (issue) => issue.closedReason) === reason,
        run: () => updateIssues(ids, { status: "closed", closedReason: reason }),
      }),
    ),
  ];
}
export function priorityOptions(ids: string[]): CommandOption[] {
  const current = shared(ids, (issue) => issue.priority);
  return PRIORITIES.map((priority: Priority) => ({
    id: priority,
    title: PRIORITY_LABEL[priority],
    icon: icon(() => <PriorityIcon priority={priority} />),
    selected: current === priority,
    run: () => updateIssues(ids, { priority }),
  }));
}
export function severityOptions(ids: string[]): CommandOption[] {
  const current = shared(ids, (issue) => issue.severity);
  return [
    ...SEVERITIES.map((severity: Severity) => ({
      id: severity,
      title: SEVERITY_LABEL[severity],
      icon: icon(() => <SeverityIcon severity={severity} />),
      selected: current === severity,
      run: () => updateIssues(ids, { severity }),
    })),
    { id: "none", title: "No severity", selected: current === null, run: () => updateIssues(ids, { severity: null }) },
  ];
}
const DUE_DAYS = [
  ["Today", "today"],
  ["Tomorrow", "tomorrow"],
  ["Friday", "friday"],
  ["In a week", "1w"],
  ["In two weeks", "2w"],
  ["In a month", "1m"],
] as const;
/** The days people pick most, the one it has now, and whatever day is typed, in the words a filter knows as well. */
export function dueDateOptions(ids: string[], typed: string): CommandOption[] {
  const now = Date.now();
  const current = shared(ids, (issue) => issue.dueDate);
  const set = (dueDate: string | null) => () => updateIssues(ids, { dueDate });
  // By day, because today can be a Friday.
  const days = new Map<string, CommandOption>();
  const add = (day: string | null, name: string | null, keywords: string) => {
    if (!day) return;
    const date = `${day}T00:00:00.000Z`;
    const known = days.get(day);
    if (known) known.keywords += ` ${keywords}`;
    else
      days.set(day, {
        id: day,
        title: name ?? calendarDay(date),
        ...(name ? { hint: calendarDay(date) } : {}),
        keywords,
        icon: CalendarDays,
        selected: current ? dayOf(current) === day : false,
        run: set(date),
      });
  };
  for (const [name, words] of DUE_DAYS) add(dueDay(words, now), name, `${name} ${words}`);
  if (current) add(dayOf(current), null, "");
  // The year 20 is a date too, on the way to 2026.
  const day = dueDay(typed, now);
  if (day && day >= "2000") add(day, null, typed);
  return [
    ...days.values(),
    { id: "none", title: "No due date", keywords: "remove clear", selected: current === null, run: set(null) },
  ];
}
const dayOf = (dueDate: string) => dueDate.slice(0, 10);
export function peopleOptions(
  choose: (userId: string | null) => void,
  current: string | null | undefined,
  none = "Nobody",
): CommandOption[] {
  const me = myId();
  const users = store
    .all("users")
    .filter((user) => user.active)
    .sort((a, b) => Number(b.id === me) - Number(a.id === me) || a.name.localeCompare(b.name));
  return [
    ...users.map((user) => ({
      id: user.id,
      title: user.id === me ? `${user.name} (you)` : user.name,
      keywords: user.email,
      icon: icon(() => <Avatar user={user} size={16} />),
      selected: current === user.id,
      run: () => choose(user.id),
    })),
    { id: "none", title: none, icon: User, selected: current === null, run: () => choose(null) },
  ];
}
export const assigneeOptions = (ids: string[]) =>
  peopleOptions(
    (assigneeId) => updateIssues(ids, { assigneeId }),
    shared(ids, (issue) => issue.assigneeId),
    "Unassigned",
  );
export function labelOptions(ids: string[]): CommandOption[] {
  return [...store.all("labels")]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((label) => ({
      id: label.id,
      title: label.name,
      icon: icon(() => <LabelDot hue={label.hue} />),
      selected: ids.length > 0 && ids.every((id) => store.get("issues", id)?.labelIds.includes(label.id)),
      keepOpen: true,
      run: () => toggleLabel(ids, label.id),
    }));
}
const LabelDot = ({ hue }: { hue: number }) => (
  <span className="size-2.5 rounded-full" style={{ background: `oklch(0.65 0.15 ${hue})` }} />
);
export function projectOptions(choose: (projectId: string) => void, current?: string | null): CommandOption[] {
  return store
    .all("projects")
    .filter((project) => !project.archivedAt)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((project) => ({
      id: project.id,
      title: project.name,
      keywords: project.key,
      hint: project.key,
      icon: icon(() => <ProjectMark project={project} />),
      selected: current === project.id,
      run: () => choose(project.id),
    }));
}
export function issueOptions(choose: (issueId: string) => void, exclude: string[] = []): CommandOption[] {
  return [...store.all("issues")]
    .filter((issue) => !exclude.includes(issue.id))
    .sort(
      (a, b) =>
        Number(isOpenStatus(b.status)) - Number(isOpenStatus(a.status)) || b.updatedAt.localeCompare(a.updatedAt),
    )
    .slice(0, 400)
    .map((issue) => ({
      id: issue.id,
      title: issue.title,
      hint: issue.identifier,
      keywords: issue.identifier,
      icon: icon(() => <StatusIcon status={issue.status} />),
      run: () => choose(issue.id),
    }));
}

async function copy(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast({ message: `${what} copied`, detail: text.length < 80 ? text : undefined });
  } catch {
    toast({
      message: "The browser did not allow copying",
      detail: "Allow clipboard access for this site and try again.",
      tone: "error",
    });
  }
}
const slug = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

/* ── Going somewhere ── */

export const PLACES = [
  { id: "home", title: "Command Center", path: "/", icon: House, keys: "g h", keywords: "home dashboard overview" },
  { id: "inbox", title: "Inbox", path: "/inbox", icon: Inbox, keys: "g i", keywords: "notifications" },
  { id: "projects", title: "Projects", path: "/projects", icon: FolderKanban, keys: "g p", keywords: "" },
  { id: "issues", title: "Issues", path: "/issues", icon: CircleDot, keys: "g s", keywords: "bugs tasks tickets" },
  {
    id: "feedback",
    title: "Feedback",
    path: "/feedback",
    icon: MessageSquareText,
    keys: "g f",
    keywords: "customers reports requests",
  },
  {
    id: "customers",
    title: "Customers",
    path: "/customers",
    icon: Building2,
    keys: "g c",
    keywords: "accounts companies",
  },
  { id: "executions", title: "Agent executions", path: "/executions", icon: Zap, keys: "g e", keywords: "runs agents" },
  {
    id: "agents",
    title: "Agents and runners",
    path: "/agents",
    icon: Bot,
    keys: "g a",
    keywords: "claude codex cursor machines",
  },
  {
    id: "development",
    title: "Development",
    path: "/development",
    icon: GitPullRequest,
    keys: "g d",
    keywords: "pull requests repositories code review",
  },
  {
    id: "errors",
    title: "Application errors",
    path: "/feedback?tab=errors",
    icon: OctagonAlert,
    keys: "g x",
    keywords: "exceptions crashes",
  },
  {
    id: "knowledge",
    title: "Knowledge",
    path: "/knowledge",
    icon: BookText,
    keys: "g k",
    keywords: "documents docs wiki",
  },
  {
    id: "graph",
    title: "Relationship graph",
    path: "/knowledge?tab=graph",
    icon: Network,
    keys: "g r",
    keywords: "links backlinks",
  },
  {
    id: "automations",
    title: "Automations",
    path: "/automations",
    icon: Workflow,
    keys: "g u",
    keywords: "rules triggers",
  },
  {
    id: "analytics",
    title: "Analytics",
    path: "/analytics",
    icon: ChartNoAxesCombined,
    keys: "g y",
    keywords: "metrics reports charts",
  },
  {
    id: "integrations",
    title: "Integrations",
    path: "/integrations",
    icon: Plug,
    keys: "g n",
    keywords: "github email webhooks mcp ai",
  },
  {
    id: "settings",
    title: "Settings",
    path: "/settings",
    icon: Settings,
    keys: "g comma",
    keywords: "preferences members",
  },
] as const;
const SETTINGS = [
  ["appearance", "Appearance", "theme dark light accent density"],
  ["shortcuts", "Keyboard shortcuts", "keys customize"],
  ["profile", "Profile", "account email password"],
  ["workspace", "General", "workspace name verification status sync"],
  ["members", "Members", "people roles invitations"],
  ["tokens", "API tokens", "keys mcp"],
  ["data", "Data and privacy", "retention export delete backup"],
  ["audit", "Audit log", "history security"],
  ["notifications", "Notifications", "inbox email alerts"],
  ["labels", "Labels", "tags colour color"],
  ["about", "About HELIX", "version licence license"],
] as const;

export const CORE_COMMANDS: Command[] = [
  {
    id: "search.open",
    title: "Search",
    group: "Help",
    icon: Search,
    shortcut: "mod+k",
    global: true,
    run: () => openCommandBar({ context: { targets: [], path: window.location.pathname } }),
  },
  {
    // The same as above for those who reach for this key. With one name, the list of shortcuts shows them as one.
    id: "search.slash",
    title: "Search",
    group: "Help",
    icon: Search,
    shortcut: "/",
    run: () => openCommandBar({ context: { targets: [], path: window.location.pathname } }),
  },
  {
    id: "actions.open",
    title: (context) =>
      context.targets.length > 1 ? `Actions for ${plural(context.targets.length, "item")}` : "Actions",
    group: "Help",
    shortcut: "mod+j",
    global: true,
    when: (context) => context.targets.length > 0,
    run: (context) => openCommandBar({ context }),
  },

  /* Create */
  {
    id: "issue.create",
    title: "Create issue",
    group: "Create",
    icon: CirclePlus,
    shortcut: "c",
    keywords: "new bug task ticket report",
    when: () => iCan("issues.write"),
    run: (context) => {
      if (areOpenReports(context)) issueFromReports(context);
      else openCreateIssue(defaultsFrom(context));
    },
  },
  {
    id: "document.create",
    title: "Create document",
    group: "Create",
    icon: FilePlus2,
    shortcut: "shift+d",
    keywords: "new page note wiki",
    when: () => iCan("documents.write"),
    run: () => openNewDocument(),
  },
  {
    id: "feedback.create",
    title: "Record feedback",
    group: "Create",
    icon: MessageSquarePlus,
    keywords: "new customer request",
    when: () => iCan("feedback.write"),
    run: () => navigate("/feedback?new=1"),
  },
  {
    id: "project.create",
    title: "Create project",
    group: "Create",
    icon: FolderKanban,
    keywords: "new",
    when: () => iCan("projects.manage"),
    run: () => navigate("/projects?new=1"),
  },
  {
    id: "automation.create",
    title: "Create automation",
    group: "Create",
    icon: Workflow,
    keywords: "new rule",
    when: () => iCan("automations.manage"),
    run: () => navigate("/automations/new"),
  },
  {
    id: "member.invite",
    title: "Invite someone",
    group: "Create",
    icon: UserPlus,
    keywords: "add member teammate",
    when: () => iCan("members.manage"),
    run: () => navigate("/settings/members?new=1"),
  },

  /* Issues */
  {
    id: "issue.resolve",
    title: "Resolve now",
    group: "Issue",
    icon: Zap,
    shortcut: "r",
    menu: true,
    keywords: "agent fix start execution dispatch run",
    when: (context) => issues(context) && context.targets.length === 1 && iCan("executions.dispatch"),
    run: (context) => openResolve(issueIds(context)[0] as string),
  },
  {
    id: "issue.status",
    title: "Change status",
    group: "Issue",
    icon: Activity,
    shortcut: "s",
    menu: true,
    keywords: "move close resolve reopen",
    when: canEditIssues,
    options: (context) => statusOptions(issueIds(context)),
  },
  {
    id: "issue.priority",
    title: "Change priority",
    group: "Issue",
    icon: ArrowRightLeft,
    shortcut: "p",
    menu: true,
    keywords: "urgent",
    when: canEditIssues,
    options: (context) => priorityOptions(issueIds(context)),
  },
  {
    id: "issue.assign",
    title: "Assign to",
    group: "Issue",
    icon: User,
    shortcut: "a",
    menu: true,
    keywords: "owner assignee",
    when: canEditIssues,
    options: (context) => assigneeOptions(issueIds(context)),
  },
  {
    id: "issue.assignMe",
    title: "Assign to me",
    group: "Issue",
    icon: User,
    shortcut: "i",
    menu: true,
    keywords: "take mine",
    when: (context) =>
      canEditIssues(context) && issueIds(context).some((id) => store.get("issues", id)?.assigneeId !== myId()),
    run: (context) => updateIssues(issueIds(context), { assigneeId: myId() }),
  },
  {
    id: "issue.labels",
    title: "Change labels",
    group: "Issue",
    icon: Tag,
    shortcut: "l",
    menu: true,
    keywords: "tag",
    when: canEditIssues,
    options: (context) => labelOptions(issueIds(context)),
  },
  {
    id: "issue.severity",
    title: "Set severity",
    group: "Issue",
    icon: OctagonAlert,
    shortcut: "shift+s",
    menu: true,
    keywords: "critical major minor",
    when: canEditIssues,
    options: (context) => severityOptions(issueIds(context)),
  },
  {
    id: "issue.dueDate",
    title: "Set due date",
    group: "Issue",
    icon: CalendarDays,
    menu: true,
    keywords: "deadline change remove due date",
    placeholder: "A day, such as 2026-05-01, friday or 3 weeks",
    when: canEditIssues,
    options: (context, typed) => dueDateOptions(issueIds(context), typed),
  },
  {
    id: "issue.type",
    title: "Change type",
    group: "Issue",
    icon: CopyCheck,
    menu: true,
    keywords: "bug feature task",
    when: canEditIssues,
    options: (context) =>
      ISSUE_TYPES.map((type) => ({
        id: type,
        title: { bug: "Bug", feature: "Feature", task: "Task" }[type],
        selected: shared(issueIds(context), (issue) => issue.type) === type,
        run: () => updateIssues(issueIds(context), { type }),
      })),
  },
  {
    id: "issue.project",
    title: "Move to project",
    group: "Issue",
    icon: FolderKanban,
    shortcut: "shift+p",
    menu: true,
    when: canEditIssues,
    options: (context) =>
      projectOptions(
        (projectId) => updateIssues(issueIds(context), { projectId }),
        shared(issueIds(context), (issue) => issue.projectId),
      ),
  },
  {
    id: "issue.comment",
    title: "Add a comment",
    group: "Issue",
    icon: MessageSquare,
    shortcut: "m",
    menu: true,
    keywords: "reply note",
    when: (context) =>
      iCan("issues.write") && context.targets.length === 1 && canComment(context.targets[0] as ObjectRef),
    run: (context) => {
      const subject = context.targets[0] as CommentSubject;
      // On the object's own page the comment field is right there.
      const { page } = useTargets.getState();
      const field = document.querySelector<HTMLElement>("[data-composer] :is([contenteditable=true], textarea)");
      if (field && page?.id === subject.id) {
        field.scrollIntoView({ block: "nearest" });
        return field.focus();
      }
      openCommandBar({ context, commandId: "issue.comment.write" });
    },
  },
  {
    id: "issue.comment.write",
    title: "Comment",
    group: "Issue",
    icon: MessageSquare,
    when: () => false,
    input: {
      placeholder: "Write a comment",
      initial: (context) => readUnfinished(keptComment(context)),
      submit: (text, context) => {
        const subject = context.targets[0] as CommentSubject;
        const key = keptComment(context);
        keepUnfinished(key, "");
        void addComment(subject, text, null, {
          label: "Open again",
          run: () => openCommandBar({ commandId: "issue.comment.write", context }),
        }).then(
          () => toast({ message: `Comment added to ${titleOf(subject) ?? "it"}` }),
          () => keepUnfinished(key, text),
        );
      },
    },
  },
  {
    id: "issue.rename",
    title: "Rename",
    group: "Issue",
    icon: Pencil,
    shortcut: "e",
    menu: true,
    keywords: "title edit",
    when: oneIssue,
    input: {
      placeholder: "Issue title",
      initial: (context) => firstIssue(context)?.title ?? "",
      submit: (title, context) => {
        const again = () => openCommandBar({ commandId: "issue.rename", context, initialQuery: title });
        updateIssue(issueIds(context)[0] as string, { title }, { label: "Open again", run: again }).catch(() => {});
      },
    },
  },
  {
    id: "issue.parent",
    title: "Set parent issue",
    group: "Issue",
    icon: GitFork,
    shortcut: "shift+m",
    menu: true,
    keywords: "sub-issue child hierarchy epic",
    when: canEditIssues,
    options: (context) => [
      ...(shared(issueIds(context), (issue) => issue.parentId)
        ? [{ id: "none", title: "No parent", run: () => updateIssues(issueIds(context), { parentId: null }) }]
        : []),
      ...issueOptions((parentId) => updateIssues(issueIds(context), { parentId }), issueIds(context)),
    ],
  },
  {
    id: "issue.sub",
    title: "Create sub-issue",
    group: "Issue",
    icon: GitBranch,
    menu: true,
    keywords: "child",
    when: oneIssue,
    run: (context) =>
      openCreateIssue({
        parentId: issueIds(context)[0] as string,
        ...(firstIssue(context) ? { projectId: firstIssue(context)?.projectId as string } : {}),
      }),
  },
  {
    id: "issue.relate",
    title: "Relate to issue",
    group: "Issue",
    icon: Share2,
    menu: true,
    keywords: "link",
    when: oneIssue,
    options: (context) =>
      issueOptions(
        (id) => linkObjects({ type: "issue", id: issueIds(context)[0] as string }, { type: "issue", id }, "relates"),
        issueIds(context),
      ),
  },
  {
    id: "issue.block",
    title: "Mark as blocking",
    group: "Issue",
    icon: Ban,
    menu: true,
    keywords: "blocks dependency",
    when: oneIssue,
    options: (context) =>
      issueOptions(
        (id) => linkObjects({ type: "issue", id: issueIds(context)[0] as string }, { type: "issue", id }, "blocks"),
        issueIds(context),
      ),
  },
  {
    id: "issue.duplicate",
    title: "Mark as duplicate of",
    group: "Issue",
    icon: Copy,
    shortcut: "shift+x",
    menu: true,
    keywords: "merge same",
    when: canEditIssues,
    options: (context) =>
      issueOptions(
        (duplicateOfId) =>
          updateIssues(issueIds(context), { status: "closed", closedReason: "duplicate", duplicateOfId }),
        issueIds(context),
      ),
  },
  {
    id: "issue.pull",
    title: "Open pull request",
    group: "Issue",
    icon: GitPullRequest,
    menu: true,
    keywords: "github merge code",
    when: (context) => pullOf(context) !== undefined,
    run: openPull,
  },
  {
    id: "issue.copyId",
    title: "Copy issue number",
    group: "Issue",
    icon: Copy,
    shortcut: "mod+shift+c",
    menu: true,
    when: (context) => issues(context) && context.targets.length === 1,
    run: (context) => void copy(firstIssue(context)?.identifier ?? "", "Issue number"),
  },
  {
    id: "issue.copyBranch",
    title: "Copy branch name",
    group: "Issue",
    icon: GitBranch,
    shortcut: "mod+shift+b",
    menu: true,
    keywords: "git",
    when: (context) => issues(context) && context.targets.length === 1,
    run: (context) =>
      void copy(
        `${firstIssue(context)?.identifier.toLowerCase()}-${slug(firstIssue(context)?.title ?? "")}`,
        "Branch name",
      ),
  },
  {
    id: "issue.delete",
    title: "Delete issue",
    group: "Issue",
    icon: Trash2,
    danger: true,
    menu: true,
    when: (context) => issues(context) && context.targets.length === 1 && iCan("projects.manage"),
    run: (context) => {
      const issue = firstIssue(context);
      if (!issue) return;
      confirmAction({
        title: `Delete ${issue.identifier}?`,
        description:
          "Its comments, history and runs are deleted too. This cannot be undone. To keep the record, close the issue instead.",
        confirmLabel: "Delete issue",
        tone: "danger",
        onConfirm: () => {
          if (context.path === hrefFor({ type: "issue", id: issue.id })) goBack("/issues");
          deleteIssue(issue.id);
        },
      });
    },
  },

  /* Runs */
  {
    id: "execution.pause",
    title: "Pause run",
    group: "Execution",
    icon: Pause,
    shortcut: "shift+space",
    menu: true,
    when: (context) => runs(context).some(canPause) && iCan("executions.dispatch"),
    run: (context) =>
      runs(context)
        .filter(canPause)
        .forEach((run) => {
          controlExecution(run.id, "pause");
        }),
  },
  {
    id: "execution.resume",
    title: "Resume run",
    group: "Execution",
    icon: Play,
    shortcut: "shift+space",
    menu: true,
    when: (context) => runs(context).some(canResume) && iCan("executions.dispatch"),
    run: (context) =>
      runs(context)
        .filter(canResume)
        .forEach((run) => {
          controlExecution(run.id, "resume");
        }),
  },
  {
    id: "execution.cancel",
    title: (context) => (areOnlyChecked(runs(context).filter(canCancel)) ? "Stop the checks" : "Cancel run"),
    group: "Execution",
    icon: Ban,
    danger: true,
    menu: true,
    keywords: "stop abort",
    when: (context) => runs(context).some(canCancel) && iCan("executions.dispatch"),
    run: (context) => {
      const active = runs(context).filter(canCancel);
      const which = active.length === 1 ? `run ${active[0]?.number}` : plural(active.length, "run");
      if (areOnlyChecked(active))
        return confirmAction({
          title: `Stop the checks of ${which}?`,
          description: `The finished ${active.length === 1 ? "proposal stays" : "proposals stay"}. You can review the changes without the checks, or run the checks again.`,
          confirmLabel: "Stop the checks",
          onConfirm: () =>
            active.forEach((run) => {
              // Checks that ended meanwhile need no stopping, and work that goes on is not what was asked about.
              if (store.get("executions", run.id)?.state === "verifying") controlExecution(run.id, "cancel");
            }),
        });
      const isSomeChecked = active.some((run) => run.state === "verifying");
      confirmAction({
        title: `Cancel ${which}?`,
        description: `The agent stops and its unfinished work is discarded. What it did so far stays in the log.${isSomeChecked ? " Where the work is finished and only being checked, the proposal stays and the checks stop." : ""}`,
        confirmLabel: active.length === 1 ? "Cancel run" : "Cancel runs",
        cancelLabel: active.some((run) => isWorkingExecution(run.state))
          ? "Keep running"
          : active.length === 1
            ? "Keep run"
            : "Keep runs",
        tone: "danger",
        onConfirm: () =>
          active.forEach((run) => {
            controlExecution(run.id, "cancel");
          }),
      });
    },
  },
  {
    id: "execution.answer",
    title: "Answer the agent",
    group: "Execution",
    icon: MessageSquareReply,
    menu: true,
    keywords: "reply question",
    // On the page of the run the field is right there, with a command of its own.
    when: (context) => {
      const [run, ...more] = runs(context);
      return (
        run !== undefined &&
        more.length === 0 &&
        context.path !== hrefFor({ type: "execution", id: run.id }) &&
        isWaitingForAnswer(run, store.by("executions", "issueId", run.issueId)) &&
        store.get("agents", run.agentId)?.enabled === true &&
        iCan("executions.dispatch")
      );
    },
    input: {
      placeholder: "Your answer, which starts a new run",
      initial: (context) => readUnfinished(answerKey(runs(context)[0]?.id ?? "")),
      submit: (text, context) =>
        runs(context).forEach((run) => {
          void sendAnswer(run, text);
        }),
    },
  },
  {
    id: "execution.continue",
    title: (context) => continueTitle(runs(context)[0]),
    group: "Execution",
    icon: Play,
    menu: true,
    keywords: "go on unfinished kept retry",
    when: (context) => {
      const [run, ...more] = runs(context);
      return run !== undefined && more.length === 0 && canGoOn(run) && iCan("executions.dispatch");
    },
    run: (context) =>
      runs(context).forEach((run) => {
        void continueWork(run);
      }),
  },
  {
    id: "execution.retry",
    title: "Run again",
    group: "Execution",
    icon: RefreshCcw,
    menu: true,
    keywords: "retry",
    when: (context) =>
      runs(context).length === 1 &&
      ["failed", "canceled", "completed"].includes(runs(context)[0]?.state ?? "") &&
      iCan("executions.dispatch"),
    run: (context) =>
      runs(context).forEach((run) => {
        openRunAgain(run);
      }),
  },
  {
    id: "execution.review",
    title: "Review changes",
    group: "Execution",
    icon: ShieldCheck,
    menu: true,
    keywords: "approve reject diff",
    when: (context) => runs(context).length === 1 && runs(context)[0]?.state === "ready",
    run: (context) =>
      runs(context).forEach((run) => {
        navigate(`/executions/${run.id}?tab=changes`);
      }),
  },
  {
    id: "execution.pull",
    title: "Open pull request",
    group: "Execution",
    icon: GitPullRequest,
    menu: true,
    keywords: "github merge code",
    when: (context) => pullOf(context) !== undefined,
    run: openPull,
  },
  {
    id: "execution.issue",
    title: "Open the issue",
    group: "Execution",
    icon: CircleDot,
    menu: true,
    when: (context) => runs(context).length === 1,
    run: (context) =>
      runs(context).forEach((run) => {
        navigate(hrefFor({ type: "issue", id: run.issueId }));
      }),
  },

  /* Feedback */
  {
    id: "feedback.link",
    title: "Link to issue",
    group: "Feedback",
    icon: Link2,
    shortcut: "shift+l",
    menu: true,
    when: (context) => onlyType("feedback")(context) && iCan("feedback.write"),
    options: (context) => issueOptions((issueId) => linkFeedback(targetsOf(context, "feedback"), issueId)),
  },
  {
    id: "feedback.issue",
    title: "Create issue from this",
    group: "Feedback",
    icon: CirclePlus,
    menu: true,
    keywords: "convert",
    when: (context) => areOpenReports(context) && iCan("issues.write"),
    run: issueFromReports,
  },
  {
    id: "feedback.dismiss",
    title: "Dismiss",
    group: "Feedback",
    icon: Archive,
    shortcut: "backspace",
    menu: true,
    keywords: "ignore",
    // A report that belongs to an issue is not waiting for anyone. The server refuses to dismiss it.
    when: (context) => areReports(context, (item) => item.status === "new") && iCan("feedback.write"),
    run: (context) => void updateFeedback(targetsOf(context, "feedback"), { status: "dismissed" }),
  },

  /* Any object */
  {
    id: "object.peek",
    title: "Open to the side",
    group: "View",
    icon: PanelRight,
    shortcut: "space",
    menu: true,
    keywords: "peek preview side",
    when: (context) => context.targets.length === 1 && hrefFor(context.targets[0] as never) !== context.path,
    run: (context) => context.targets[0] && togglePeek(context.targets[0]),
  },
  {
    id: "object.favorite",
    title: ({ targets: [first] }) =>
      first && isFavorite(getPreferences().favorites, first) ? "Remove from favorites" : "Add to favorites",
    group: "View",
    icon: Star,
    shortcut: "shift+f",
    menu: true,
    keywords: "star pin",
    when: (context) => context.targets.length === 1,
    run: ({ targets: [first] }) => {
      if (first) toast({ message: toggleFavorite(first) ? "Added to favorites" : "Removed from favorites" });
    },
  },
  {
    id: "object.copyLink",
    title: "Copy link",
    group: "View",
    icon: Link2,
    shortcut: "mod+shift+l",
    menu: true,
    keywords: "url share",
    when: (context) => context.targets.length === 1,
    run: ({ targets: [first] }) => first && void copy(new URL(hrefFor(first), window.location.origin).href, "Link"),
  },

  /* Places */
  ...PLACES.map(
    (place): Command => ({
      id: `go.${place.id}`,
      title: place.title,
      group: "Go to",
      icon: place.icon,
      shortcut: place.keys,
      keywords: `go open ${place.keywords}`,
      run: () => navigate(place.path),
    }),
  ),
  {
    id: "go.mine",
    title: "My issues",
    group: "Go to",
    icon: CircleDot,
    shortcut: "g m",
    keywords: "assigned to me",
    run: () => navigate(`/issues?q=${encodeURIComponent("is:open assignee:me")}`),
  },
  { id: "go.back", title: "Back", group: "Go to", shortcut: "[", run: () => goBack("/") },
  { id: "go.forward", title: "Forward", group: "Go to", shortcut: "]", run: () => history.forward() },
  ...SETTINGS.map(
    ([id, title, keywords]): Command => ({
      id: `settings.${id}`,
      title: `Settings: ${title}`,
      group: "Workspace",
      icon: Settings,
      keywords: `settings ${keywords}`,
      when: () => {
        const section = sectionOf(id);
        return !section || isAllowed(section, iCan);
      },
      run: () => navigate(`/settings/${id}`),
    }),
  ),

  /* This workspace */
  {
    id: "view.sidebar",
    title: () => (getPreferences().sidebar.collapsed ? "Show sidebar" : "Hide sidebar"),
    group: "View",
    icon: PanelLeft,
    shortcut: "mod+b",
    global: true,
    keywords: "navigation collapse",
    run: () =>
      setPreferences({ sidebar: { ...getPreferences().sidebar, collapsed: !getPreferences().sidebar.collapsed } }),
  },
  {
    id: "view.theme",
    title: "Change theme",
    group: "View",
    icon: Moon,
    keywords: "dark light mode appearance",
    options: () =>
      (["system", "light", "dark"] as const).map((theme) => ({
        id: theme,
        title: { system: "Follow the system", light: "Light", dark: "Dark" }[theme],
        selected: getPreferences().theme === theme,
        run: () => setPreferences({ theme }),
      })),
  },
  {
    id: "view.toggleTheme",
    title: () => (document.documentElement.classList.contains("dark") ? "Light theme" : "Dark theme"),
    group: "View",
    icon: Moon,
    shortcut: "mod+shift+d",
    global: true,
    keywords: "switch to toggle mode",
    run: () => setPreferences({ theme: document.documentElement.classList.contains("dark") ? "light" : "dark" }),
  },
  {
    id: "view.density",
    title: () => (getPreferences().density === "compact" ? "Comfortable rows" : "Compact rows"),
    group: "View",
    icon: Rows3,
    keywords: "density spacing",
    run: () => setPreferences({ density: getPreferences().density === "compact" ? "comfortable" : "compact" }),
  },
  {
    id: "inbox.readAll",
    title: "Mark all as read",
    group: "Workspace",
    icon: AlarmClock,
    when: () => store.all("notifications").some((item) => !item.readAt && !item.archivedAt),
    run: () =>
      updateNotifications(
        store
          .all("notifications")
          .filter((item) => !item.readAt && !item.archivedAt)
          .map((item) => item.id),
        { read: true },
      ),
  },
  {
    id: "workspace.switch",
    title: "Switch workspace",
    group: "Workspace",
    icon: ArrowRightLeft,
    keywords: "change organization",
    when: () => useSession.getState().workspaces.length > 1,
    options: () => {
      const { workspaces, workspace: current } = useSession.getState();
      return [
        ...workspaces.map((workspace) => ({
          id: workspace.id,
          title: workspace.name,
          hint: workspace.role,
          selected: workspace.id === current?.id,
          run: () => void switchWorkspace(workspace.id),
        })),
        ...(canCreateWorkspace()
          ? [{ id: "new", title: "Create workspace", icon: Plus, run: () => void runCommand("workspace.create") }]
          : []),
      ];
    },
  },
  {
    id: "workspace.create",
    title: "Create workspace",
    group: "Workspace",
    icon: Plus,
    keywords: "new organization team",
    when: canCreateWorkspace,
    input: { placeholder: "Name of the workspace", submit: (name) => void createWorkspace(name) },
  },
  {
    id: "help.shortcuts",
    title: "Keyboard shortcuts",
    group: "Help",
    icon: Keyboard,
    shortcut: "?",
    keywords: "keys help reference",
    run: () => useOverlays.setState({ shortcuts: true }),
  },
  {
    id: "session.signOut",
    title: "Sign out",
    group: "Workspace",
    icon: LogOut,
    keywords: "log out leave",
    run: () => void signOut(),
  },
];

/** Where a comment from the bar waits when the server refused it. Commenting on the same thing again starts with it. */
const keptComment = ({ targets: [subject] }: CommandContext) => `helix.draft.bar.${subject?.type}.${subject?.id}`;

const runs = (context: CommandContext) =>
  onlyType("execution")(context)
    ? targetsOf(context, "execution").flatMap((id) => store.get("executions", id) ?? [])
    : [];

const areOnlyChecked = (list: ReturnType<typeof runs>) =>
  list.length > 0 && list.every((run) => run.state === "verifying");

/** The pull request of one run, or of one issue: the open one, else the last that changed. */
function pullOf({ targets }: CommandContext) {
  const [target, ...others] = targets;
  if (!target || others.length > 0) return undefined;
  if (target.type === "execution") return store.get("pullRequests", store.get("executions", target.id)?.pullRequestId);
  if (target.type !== "issue") return undefined;
  return [...store.by("pullRequests", "issueId", target.id)].sort(
    (a, b) => Number(b.state === "open") - Number(a.state === "open") || b.updatedAt.localeCompare(a.updatedAt),
  )[0];
}
function openPull(context: CommandContext): void {
  const pull = pullOf(context);
  if (pull) navigate(hrefFor({ type: "pull_request", id: pull.id }));
}

const areReports = (context: CommandContext, test: (item: Feedback) => boolean) =>
  onlyType("feedback")(context) &&
  context.targets.every((ref) => {
    const item = store.get("feedback", ref.id);
    return item !== undefined && test(item);
  });
/** Reports without an issue. Creating another issue from one that has an issue would take it away from there. */
const areOpenReports = (context: CommandContext) => areReports(context, (item) => item.status !== "linked");

/**
 * One report has a form of its own, which has the server copy everything it holds. Several become one issue in the
 * usual form, and the server copies their texts below what is written there.
 */
function issueFromReports(context: CommandContext): void {
  const items = targetsOf(context, "feedback").flatMap((id) => store.get("feedback", id) ?? []);
  const [first, ...others] = items;
  if (!first) return;
  if (others.length === 0) convertHere(first.id);
  else
    openCreateIssue({
      projectId: first.projectId,
      title: first.title,
      type: first.kind === "feature" ? "feature" : "bug",
      feedbackIds: items.map((item) => item.id),
    });
}
/** Creating from a project page, or from anything in a project, starts in that project. */
function defaultsFrom({ targets, path }: CommandContext) {
  const [first] = targets;
  if (first?.type === "feedback") {
    const item = store.get("feedback", first.id);
    return item ? { projectId: item.projectId } : {};
  }
  if (first?.type === "project") return { projectId: first.id };
  if (first?.type === "issue") {
    const issue = store.get("issues", first.id);
    return issue ? { projectId: issue.projectId } : {};
  }
  const key = /^\/projects\/([^/]+)/.exec(path)?.[1];
  const project = key ? store.by("projects", "key", key.toUpperCase())[0] : undefined;
  return project ? { projectId: project.id } : {};
}
