import { isWorkingExecution, type ObjectRef } from "@helix/contracts";
import { Plus, Search } from "lucide-react";
import { Component, type ReactNode, useEffect, useMemo, useState } from "react";
import { PLACES } from "@/commands/core.tsx";
import {
  commandTitle,
  getCommand,
  openCommandBar,
  runCommand,
  shortcutOf,
  useAllCommands,
} from "@/commands/registry.ts";
import {
  DashboardMenu,
  DashboardMenuContent,
  DashboardMenuItem,
  DashboardMenuSeparator,
  DashboardMenuTrigger,
  DashboardShell,
  type DashboardShellNavItem,
  type DashboardShellNavSection,
} from "@/components/obsidian/dashboard-shell.tsx";
import { Avatar, Button, CommandKeys, EmptyState, IconButton, ProjectMark, Skeleton } from "@/components/ui/basics.tsx";
import { ObjectMark } from "@/components/ui/object-link.tsx";
import { HelixMark } from "@/components/ui/strand.tsx";
import { useCan, useMe } from "@/data/access.ts";
import { useDerived, useTable } from "@/data/hooks.ts";
import { hrefFor, refKey, titleOf } from "@/data/objects.ts";
import { setPreferences, usePreference } from "@/data/preferences.ts";
import { store } from "@/data/store.ts";
import { useSession } from "@/data/sync.ts";
import { useNow } from "@/lib/clock.ts";
import { type Loadable, useLoaded } from "@/lib/loadable.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { useLocation, usePath } from "@/nav/router.ts";
import { Peek } from "./peek.tsx";
import { matchRoute, type RouteParams } from "./routes.ts";

/** What needs attention, counted from memory. Zero shows nothing. */
function useSidebarCounts() {
  // A snoozed notification comes back when its time is up, without any row changing.
  const now = useNow();
  return useDerived(["notifications", "feedback", "executions", "pullRequests"], () => {
    const runs = store.all("executions");
    return {
      inbox: store
        .all("notifications")
        .filter(
          (item) => !item.readAt && !item.archivedAt && !(item.snoozedUntil && Date.parse(item.snoozedUntil) > now),
        ).length,
      feedback: store.all("feedback").filter((item) => item.status === "new").length,
      working: runs.filter((run) => isWorkingExecution(run.state)).length,
      ready: runs.filter((run) => run.state === "ready").length,
      pulls: store.all("pullRequests").filter((pr) => pr.state === "open" && pr.review === null).length,
    };
  }, [now]);
}

function useNavigation(): DashboardShellNavSection[] {
  const counts = useSidebarCounts();
  const projects = useTable("projects");
  const favorites = usePreference("favorites");
  const shortcuts = usePreference("shortcuts");
  const commands = useAllCommands();
  const names = useDerived(
    ["issues", "projects", "documents", "executions", "customers", "feedback", "views", "pullRequests", "agents"],
    () => favorites.map((ref) => titleOf(ref) ?? "").join("\n"),
    [favorites],
  );
  const canCreate = useCan("projects.manage");
  return useMemo(() => {
    const place = (
      id: (typeof PLACES)[number]["id"],
      extra: Partial<DashboardShellNavItem> = {},
    ): DashboardShellNavItem => {
      const entry = PLACES.find((item) => item.id === id) as (typeof PLACES)[number];
      const command = commands.find((item) => item.id === `go.${id}`);
      const keys = command && shortcutOf(command, shortcuts);
      return {
        id,
        label: entry.title,
        icon: entry.icon,
        href: entry.path,
        ...(keys ? { shortcut: keys } : {}),
        ...extra,
      };
    };
    const count = (value: number) => (value > 0 ? { count: value } : {});
    const favoriteNames = names.split("\n");
    const starred = favorites.flatMap((ref: ObjectRef, i) =>
      favoriteNames[i]
        ? [
            {
              id: refKey(ref),
              label: favoriteNames[i],
              mark: <ObjectMark target={ref} />,
              href: hrefFor(ref),
              preview: refKey(ref),
            },
          ]
        : [],
    );
    return [
      { id: "top", items: [place("home"), place("inbox", count(counts.inbox))] },
      ...(starred.length > 0 ? [{ id: "favorites", title: "Favorites", items: starred }] : []),
      {
        id: "work",
        title: "Work",
        items: [
          place("issues"),
          place("feedback", count(counts.feedback)),
          place("customers"),
          place("executions", {
            ...count(counts.ready),
            ...(counts.working > 0 ? { indicator: <LiveCount count={counts.working} /> } : {}),
          }),
          place("development", count(counts.pulls)),
        ],
      },
      {
        id: "projects",
        title: "Projects",
        action: canCreate && (
          <IconButton
            label="New project"
            className="size-5 [&_svg]:size-3.5"
            onClick={() => runCommand("project.create")}
          >
            <Plus />
          </IconButton>
        ),
        items: [
          ...projects
            .filter((project) => !project.archivedAt)
            .sort((a, b) => a.name.localeCompare(b.name))
            .slice(0, 8)
            .map((project) => ({
              id: `project:${project.id}`,
              label: project.name,
              mark: <ProjectMark project={project} />,
              href: hrefFor({ type: "project", id: project.id }),
              preview: `project:${project.id}`,
            })),
          place("projects", { label: "All projects" }),
        ],
      },
      {
        id: "understand",
        title: "Workspace",
        items: [place("knowledge"), place("analytics"), place("automations"), place("integrations")],
      },
    ];
  }, [counts, projects, favorites, names, shortcuts, commands, canCreate]);
}
const LiveCount = ({ count }: { count: number }) => (
  <span
    data-tip={`${count} at work now`}
    className="flex items-center gap-1.5 text-2xs font-medium tabular-nums text-agent"
  >
    <span className="hx-live size-1.5 rounded-full bg-agent" />
    {count}
    <span className="sr-only">at work</span>
  </span>
);

export function Shell() {
  const { width, collapsed } = usePreference("sidebar");
  const path = usePath();
  const navigation = useNavigation();
  const match = matchRoute(path);
  const projectKey = match?.route.pattern === "/projects/:key" ? match.params.key : undefined;
  const project = useDerived(
    ["projects"],
    () => (projectKey ? store.by("projects", "key", projectKey.toUpperCase())[0]?.id : undefined),
    [projectKey],
  );
  const settings = PLACES.find((place) => place.id === "settings") as (typeof PLACES)[number];
  return (
    <DashboardShell
      brand={<Brand />}
      navigation={navigation}
      secondaryNavigation={[
        { id: "settings", label: "Settings", icon: settings.icon, href: "/settings", shortcut: settings.keys },
      ]}
      sidebarFooter={<Account />}
      activeItemId={project ? `project:${project}` : (match?.route.section ?? "")}
      sidebarWidth={width}
      onSidebarWidthChange={(next) => setPreferences({ sidebar: { width: Math.round(next), collapsed } })}
      collapsed={collapsed}
      onCollapsedChange={(next) => setPreferences({ sidebar: { width, collapsed: next } })}
      linkComponent={Link}
      className="h-dvh"
    >
      <div className="flex min-h-0 min-w-0 flex-1">
        <main id="content" className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <Offline />
          <Screen />
        </main>
        <Peek />
      </div>
    </DashboardShell>
  );
}

function Brand() {
  const name = useSession((session) => session.workspace?.name ?? "HELIX");
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <DashboardMenu>
        <DashboardMenuTrigger asChild>
          <button
            type="button"
            className="flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-md px-1 text-left font-semibold hover:bg-hover data-[state=open]:bg-active"
          >
            <HelixMark />
            <span className="truncate">{name}</span>
          </button>
        </DashboardMenuTrigger>
        <DashboardMenuContent align="start" className="min-w-52">
          <MenuCommand id="workspace.switch" />
          <MenuCommand id="workspace.create" />
          <MenuCommand id="settings.workspace" />
          <MenuCommand id="member.invite" />
          <DashboardMenuSeparator />
          <MenuCommand id="help.shortcuts" />
          <MenuCommand id="session.signOut" />
        </DashboardMenuContent>
      </DashboardMenu>
      <IconButton
        label="Search"
        shortcut="mod+k"
        onClick={() => openCommandBar({ context: { targets: [], path: window.location.pathname } })}
      >
        <Search />
      </IconButton>
      <IconButton label="Create issue" shortcut="c" onClick={() => runCommand("issue.create")}>
        <Plus />
      </IconButton>
    </div>
  );
}
/** The menus of the shell are about the workspace, not about a row. */
const NOWHERE = { targets: [], path: "/" };
function MenuCommand({ id }: { id: string }) {
  const command = getCommand(id);
  if (!command || command.when?.(NOWHERE) === false) return null;
  const { icon: Icon } = command;
  return (
    <DashboardMenuItem onSelect={() => setTimeout(() => runCommand(id))}>
      {Icon && <Icon className="size-3.5" />}
      <span className="flex-1">
        {commandTitle(command, NOWHERE).replace("Settings: General", "Workspace settings").replace("Settings: ", "")}
      </span>
      <CommandKeys id={id} />
    </DashboardMenuItem>
  );
}

function Account() {
  const me = useMe();
  const connection = useSession((session) => session.connection);
  const label = { live: "Live", connecting: "Connecting", offline: "Offline. Changes are kept and sent later." }[
    connection
  ];
  return (
    <div className="flex h-9 items-center gap-2 px-1.5">
      <DashboardMenu>
        <DashboardMenuTrigger asChild>
          <button
            type="button"
            className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-1 text-left pointer-coarse:h-10 hover:bg-hover data-[state=open]:bg-active"
          >
            <Avatar user={me} />
            <span className="truncate">{me?.name}</span>
          </button>
        </DashboardMenuTrigger>
        <DashboardMenuContent align="start" className="min-w-52">
          <MenuCommand id="go.mine" />
          <MenuCommand id="settings.profile" />
          <MenuCommand id="settings.appearance" />
          <DashboardMenuSeparator />
          <MenuCommand id="view.toggleTheme" />
          <MenuCommand id="session.signOut" />
        </DashboardMenuContent>
      </DashboardMenu>
      <span role="status" aria-label={label} data-tip={label} className="grid size-5 shrink-0 place-items-center">
        <span
          className={cn(
            "size-1.5 rounded-full",
            connection === "live" ? "bg-good" : connection === "offline" ? "bg-warn" : "bg-faint",
          )}
        />
      </span>
    </div>
  );
}
/** Only after a while: a short reconnect is nothing to worry anyone about. */
function Offline() {
  const offline = useSession((session) => session.connection === "offline");
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!offline) return setShown(false);
    const timer = setTimeout(() => setShown(true), 2500);
    return () => clearTimeout(timer);
  }, [offline]);
  if (!shown) return null;
  return (
    <div
      role="status"
      className="flex h-8 shrink-0 items-center justify-center gap-2 border-b border-line bg-sunken text-xs text-muted"
    >
      HELIX is not reachable. You can keep working; changes are sent when the connection is back.
    </div>
  );
}

/* ── The current screen ── */

function Screen() {
  const { path } = useLocation();
  const match = matchRoute(path);
  if (!match) return <NotFound path={path} />;
  return (
    // Only another kind of screen starts fresh. Moving from issue to issue keeps the screen and changes its content.
    <Guard key={match.route.keep ?? match.route.pattern}>
      <Loaded screen={match.route.screen} params={match.params} />
    </Guard>
  );
}
function Loaded({
  screen,
  params,
}: {
  screen: Loadable<React.ComponentType<{ params: RouteParams }>>;
  params: RouteParams;
}) {
  const Ready = useLoaded(screen);
  return Ready ? <Ready params={params} /> : <Skeleton lines={8} className="p-6" />;
}
function NotFound({ path }: { path: string }) {
  return (
    <EmptyState
      className="my-auto"
      title="There is nothing at this address"
      action={
        <>
          <Button variant="primary" asChild>
            <Link href="/">Go to Command Center</Link>
          </Button>
          <Button
            variant="secondary"
            onClick={() =>
              openCommandBar({
                initialQuery: path.split("/").filter(Boolean).at(-1) ?? "",
                context: { targets: [], path: "/" },
              })
            }
          >
            Search for it
          </Button>
        </>
      }
    >
      <code className="break-all font-mono text-xs">{path}</code> may have been moved or deleted.
    </EmptyState>
  );
}

/** The code of a screen did not arrive: there is no connection, or an update replaced the file. */
const isMissingCode = ({ name, message }: Error) =>
  /ChunkLoad|Failed to load chunk|Loading chunk|dynamically imported|Failed to fetch/i.test(`${name} ${message}`);

/** A failure in one screen leaves the rest of HELIX working. */
export class Guard extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override componentDidMount() {
    window.addEventListener("online", this.retry);
  }
  override componentWillUnmount() {
    window.removeEventListener("online", this.retry);
  }
  private retry = () => this.state.error && isMissingCode(this.state.error) && this.setState({ error: null });
  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const missing = isMissingCode(error);
    const offline = missing && !navigator.onLine;
    return (
      <EmptyState
        className="my-auto"
        title={
          offline
            ? "This screen was not loaded before the connection dropped"
            : missing
              ? "HELIX was updated, or the connection dropped"
              : "This screen stopped working"
        }
        action={
          <>
            {!offline && (
              <Button
                variant="primary"
                onClick={() => (missing ? window.location.reload() : this.setState({ error: null }))}
              >
                {missing ? "Reload" : "Try again"}
              </Button>
            )}
            <Button variant="secondary" asChild>
              <Link href="/">Go to Command Center</Link>
            </Button>
          </>
        }
      >
        {offline ? (
          "It opens by itself when you are connected again."
        ) : missing ? (
          "Reload to load this screen."
        ) : (
          <span className="break-words font-mono text-xs">{error.message}</span>
        )}
      </EmptyState>
    );
  }
}
