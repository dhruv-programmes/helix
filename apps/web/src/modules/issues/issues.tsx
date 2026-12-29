import { DEFAULT_VIEW_DISPLAY, type SavedView } from "@helix/contracts";
import { CircleDot, Plus, Save, SearchX, Star, Trash2, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { createView, deleteView, updateView } from "@/actions/views.ts";
import { openCreateIssue } from "@/app/dialogs.ts";
import { type Command, useCommands } from "@/commands/registry.ts";
import { FilterBar } from "@/components/filter-bar.tsx";
import {
  DashboardMenu,
  DashboardMenuContent,
  DashboardMenuItem,
  DashboardMenuSeparator,
  DashboardMenuTrigger,
} from "@/components/obsidian/dashboard-shell.tsx";
import { Page, TitleNote } from "@/components/page.tsx";
import { Button, CommandKeys, EmptyState, Field, IconButton, Input, Switch } from "@/components/ui/basics.tsx";
import { confirmAction, Dialog } from "@/components/ui/dialog.tsx";
import { InlineText } from "@/components/ui/inline-text.tsx";
import { useCan, useMyId } from "@/data/access.ts";
import { useDerived, useRow, useTable } from "@/data/hooks.ts";
import { isFavorite, toggleFavorite, usePreference } from "@/data/preferences.ts";
import { store } from "@/data/store.ts";
import { cn } from "@/lib/utils.ts";
import { navigate, setQuery, useQueryParam } from "@/nav/router.ts";
import { compileFilter } from "@/search/filters.ts";
import { DisplayMenu, IssueCollection, useDisplay } from "./collection.tsx";

const TABS = [
  { value: "is:open", label: "Open" },
  { value: "is:open assignee:me", label: "Mine" },
  { value: "status:triage", label: "Triage" },
  { value: "is:closed", label: "Closed" },
  { value: "", label: "All" },
] as const;
const DEFAULT_QUERY = TABS[0].value;
const COUNTED = ["is:open", "is:open assignee:me", "status:triage"];

/** Every issue, or a saved view of them. One component for both, so moving between tabs keeps the page in place. */
export function IssuesPage({ params }: { params: Record<string, string> }) {
  const views = useTable("views");
  const view = useRow("views", params.id ?? null);
  const base = view?.query ?? DEFAULT_QUERY;
  const query = useQueryParam("q") ?? base;
  const place = view ? `view:${view.id}` : "issues";
  const { display, setDisplay, isChanged } = useDisplay(place, view?.display ?? DEFAULT_VIEW_DISPLAY);
  const [saving, setSaving] = useState(false);
  const me = useMyId();
  const canWrite = useCan("issues.write");
  const isMine = view?.ownerId === me;
  const counts = useDerived(
    ["issues"],
    () =>
      Object.fromEntries(COUNTED.map((tab) => [tab, store.all("issues").filter(compileFilter("issue", tab)).length])),
    [me],
  );
  const changed = view ? query !== view.query || isChanged : query !== DEFAULT_QUERY || isChanged;
  const isBuiltIn = !view && TABS.some((tab) => tab.value === query);

  const setFilter = (next: string) => setQuery({ q: next === base ? null : next });
  const tabs = [
    ...TABS.map((tab) => ({
      value: tab.value,
      label: tab.label,
      ...(counts[tab.value] ? { count: counts[tab.value] as number } : {}),
    })),
    ...[...views].sort((a, b) => a.name.localeCompare(b.name)).map((each) => ({ value: each.id, label: each.name })),
  ];
  const commands = useMemo(
    (): Command[] => [
      {
        id: "view.save",
        title: "Save as view",
        group: "View",
        icon: Save,
        shortcut: "mod+s",
        keywords: "saved filter",
        run: () => setSaving(true),
      },
    ],
    [],
  );
  useCommands(commands);

  if (params.id && !view)
    return (
      <Page title="View">
        <EmptyState
          title="This view does not exist"
          action={<Button onClick={() => navigate("/issues")}>Show open issues</Button>}
        >
          It was deleted, or its owner does not share it.
        </EmptyState>
      </Page>
    );
  return (
    <Page
      title={
        view && isMine ? (
          <InlineText
            key={view.id}
            value={view.name}
            label="Name of the view"
            onSave={(name) => updateView(view.id, { name })}
          />
        ) : (
          (view?.name ?? "Issues")
        )
      }
      label={view?.name ?? "Issues"}
      madeOf={["issues"]}
      target={view ? { type: "view", id: view.id } : null}
      status={view && !isMine ? <TitleNote>Shared view</TitleNote> : undefined}
      tabs={tabs}
      tab={view ? view.id : isBuiltIn ? query : "custom"}
      onTabChange={(value) => {
        if (value.startsWith("viw_") || store.get("views", value)) navigate(`/views/${value}`);
        else navigate(value === DEFAULT_QUERY ? "/issues" : `/issues?q=${encodeURIComponent(value)}`);
      }}
      headerActions={
        <>
          {view && <ViewMenu view={view} isMine={isMine} />}
          {canWrite && (
            <Button variant="primary" onClick={() => openCreateIssue()}>
              <Plus /> New issue <CommandKeys id="issue.create" className="-mr-1 text-current opacity-70" />
            </Button>
          )}
        </>
      }
      filters={<FilterBar type="issue" value={query} onChange={setFilter} noun="issues" />}
      toolbarActions={
        <>
          {changed && !isBuiltIn && (
            <>
              {view && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setDisplay(null);
                    setQuery({ q: null });
                  }}
                >
                  Reset
                </Button>
              )}
              {view && isMine ? (
                <Button
                  onClick={() => {
                    updateView(view.id, { query, display });
                    setDisplay(null);
                    setQuery({ q: null });
                  }}
                >
                  Save changes
                </Button>
              ) : (
                <Button onClick={() => setSaving(true)}>Save view</Button>
              )}
            </>
          )}
          <DisplayMenu display={display} onChange={setDisplay} />
        </>
      }
      scroll={false}
    >
      <IssueCollection
        id={place}
        query={query}
        display={display}
        empty={
          <NothingHere
            filtered={query !== DEFAULT_QUERY && query !== ""}
            clear={() => navigate("/issues?q=")}
            create={canWrite ? () => openCreateIssue() : null}
          />
        }
      />
      <SaveViewDialog
        open={saving}
        onOpenChange={setSaving}
        save={(name, shared) => createView({ name, shared, query, display })}
      />
    </Page>
  );
}
export const ViewPage = IssuesPage;

function NothingHere({
  filtered,
  clear,
  create,
}: {
  filtered: boolean;
  clear: () => void;
  create: (() => void) | null;
}) {
  const isEmpty = useDerived(["issues"], () => store.all("issues").length === 0);
  if (filtered && !isEmpty)
    return (
      <EmptyState icon={<SearchX />} title="No issues match" action={<Button onClick={clear}>Show all issues</Button>}>
        Remove a filter, or look at all issues.
      </EmptyState>
    );
  return (
    <EmptyState
      icon={<CircleDot />}
      title={isEmpty ? "No issues yet" : "Nothing open"}
      action={
        create && (
          <Button variant="primary" onClick={create}>
            <Plus /> New issue
          </Button>
        )
      }
    >
      {isEmpty
        ? "An issue is a problem to fix or a thing to build. Write one yourself, or turn customer feedback into one."
        : "Everything is resolved or closed. New issues appear here."}
    </EmptyState>
  );
}

function ViewMenu({ view, isMine }: { view: SavedView; isMine: boolean }) {
  const starred = isFavorite(usePreference("favorites"), { type: "view", id: view.id });
  return (
    <>
      <IconButton
        label={starred ? "Remove from favorites" : "Add to favorites"}
        shortcut="shift+f"
        onClick={() => toggleFavorite({ type: "view", id: view.id })}
      >
        <Star className={cn(starred && "fill-current")} />
      </IconButton>
      {isMine && (
        <DashboardMenu>
          <DashboardMenuTrigger asChild>
            <Button>{view.shared ? "Shared" : "Only you"}</Button>
          </DashboardMenuTrigger>
          <DashboardMenuContent align="end">
            <DashboardMenuItem onSelect={() => updateView(view.id, { shared: !view.shared })}>
              <Users /> {view.shared ? "Stop sharing" : "Share with the workspace"}
            </DashboardMenuItem>
            <DashboardMenuSeparator />
            <DashboardMenuItem
              onSelect={() =>
                confirmAction({
                  title: `Delete the view "${view.name}"?`,
                  description: "The issues in it stay as they are.",
                  confirmLabel: "Delete view",
                  tone: "danger",
                  onConfirm: () => {
                    navigate("/issues");
                    deleteView(view.id);
                  },
                })
              }
            >
              <Trash2 /> Delete view
            </DashboardMenuItem>
          </DashboardMenuContent>
        </DashboardMenu>
      )}
    </>
  );
}

function SaveViewDialog({
  open,
  onOpenChange,
  save,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  save: (name: string, shared: boolean) => void;
}) {
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const submit = () => {
    if (!name.trim()) return;
    save(name.trim(), shared);
    onOpenChange(false);
    setName("");
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Save view"
      description="Keeps these filters and this layout as a tab."
      className="max-w-md"
      footer={
        <>
          <span className="flex flex-1 items-center gap-2 text-sm text-muted">
            <Switch checked={shared} label="Share with the workspace" onChange={setShared} /> Share with the workspace
          </span>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!name.trim()} onClick={submit}>
            Save view
          </Button>
        </>
      }
    >
      <form
        noValidate
        className="px-4 pb-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field label="Name" htmlFor="view-name">
          <Input
            id="view-name"
            value={name}
            maxLength={80}
            placeholder="Checkout bugs"
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
      </form>
    </Dialog>
  );
}
