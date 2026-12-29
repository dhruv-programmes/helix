import type { Document } from "@helix/contracts";
import { FileText, History, MoreHorizontal, SearchX, Star } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { openContextMenu } from "@/commands/context-menu.tsx";
import { Timeline } from "@/components/activity.tsx";
import { ObjectList } from "@/components/list.tsx";
import { Markdown } from "@/components/markdown.tsx";
import { Page, TitleNote } from "@/components/page.tsx";
import { EDITOR } from "@/components/rich-text.tsx";
import {
  Button,
  CommandKeys,
  EmptyState,
  IconButton,
  LoadError,
  ProjectMark,
  Skeleton,
  Time,
} from "@/components/ui/basics.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRow } from "@/data/hooks.ts";
import { hrefFor, refKey } from "@/data/objects.ts";
import { isFavorite, toggleFavorite, usePreference } from "@/data/preferences.ts";
import { prefetchApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { lazy, useLoaded } from "@/lib/loadable.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { navigate, setQuery, useQueryParam } from "@/nav/router.ts";
import "./knowledge.css";
import { graphHref } from "./commands.tsx";
import { Connections, DocumentView, LastEdit, SaveState, useDocument, Writer } from "./document-view.tsx";
import { nameOf, openNewDocument, restoreDocument, useDocumentTitle } from "./documents.ts";
import { DocumentIcon } from "./icons.tsx";
import { DocumentTree } from "./tree-view.tsx";
import { VersionsView } from "./versions.tsx";

const GRAPH = lazy(
  () => import("./graph.tsx"),
  (module) => module.GraphView,
);
const TABS = [
  { value: "documents", label: "Documents" },
  { value: "graph", label: "Graph" },
];

export function KnowledgePage({ params }: { params: Record<string, string> }) {
  const id = params.id ?? null;
  const isGraph = useQueryParam("tab") === "graph";
  const from = useQueryParam("from");
  const showArchived = useQueryParam("show") === "archived";
  const archived = useDerived(["documents"], () =>
    store
      .all("documents")
      .filter((each) => each.archivedAt)
      .sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? "")),
  );
  const canWrite = useCan("documents.write");
  // Where to return to from the graph.
  const last = useRef<string | null>(id);
  useEffect(() => {
    if (!isGraph) last.current = id;
  }, [id, isGraph]);
  // Typing should not wait for the editor when a document opens.
  useEffect(() => void EDITOR.load().catch(() => {}), []);
  const onTabChange = (tab: string) => {
    if (tab === "graph") navigate(id ? graphHref({ type: "document", id }) : "/knowledge?tab=graph");
    else {
      const [type, start] = from?.split(":") ?? [];
      const back = type === "document" ? start : last.current;
      navigate(back ? `/knowledge/${back}` : "/knowledge");
    }
  };
  const frame = { scroll: false, tabs: TABS, tab: isGraph ? "graph" : "documents", onTabChange } as const;
  if (isGraph)
    return (
      <Page
        {...frame}
        title="Knowledge"
        documentTitle="Relationship graph"
        madeOf={["issues", "feedback", "customers", "executions", "documents", "links"]}
      >
        <Graph />
      </Page>
    );
  const content = (
    <div className="@container/knowledge flex min-h-0 flex-1">
      <nav
        aria-label="Documents"
        className={cn(
          "min-h-0 w-full flex-col @2xl/knowledge:flex @2xl/knowledge:w-[264px] @2xl/knowledge:shrink-0 @2xl/knowledge:border-r @2xl/knowledge:border-line",
          id || showArchived ? "hidden" : "flex",
        )}
      >
        <DocumentTree currentId={id} archivedCount={archived.length} />
      </nav>
      <div
        className={cn("min-h-0 min-w-0 flex-1 flex-col @2xl/knowledge:flex", id || showArchived ? "flex" : "hidden")}
      >
        {id ? <OpenDocument key={id} id={id} /> : showArchived ? <ArchivedList items={archived} /> : <Recent />}
      </div>
    </div>
  );
  if (id) return <DocumentFrame id={id} frame={frame} content={content} />;
  return (
    <Page
      {...frame}
      title={showArchived ? "Archived documents" : "Knowledge"}
      madeOf={["documents"]}
      headerActions={
        canWrite && (
          <Button variant="primary" onClick={() => openNewDocument()}>
            New document
          </Button>
        )
      }
    >
      {content}
    </Page>
  );
}

function Graph() {
  const View = useLoaded(GRAPH);
  return View ? <View /> : <Skeleton lines={5} className="max-w-lg p-6" />;
}

type Frame = Pick<React.ComponentProps<typeof Page>, "scroll" | "tabs" | "tab" | "onTabChange">;

/** The header of a document. The tree stays as it is while documents change beside it. */
function DocumentFrame({ id, frame, content }: { id: string; frame: Frame; content: React.ReactNode }) {
  const row = useRow("documents", id);
  const title = useDocumentTitle(id, row?.title ?? "");
  const project = useRow("projects", row?.projectId);
  const target = useMemo(() => ({ type: "document", id }) as const, [id]);
  const starred = isFavorite(usePreference("favorites"), target);
  const name = nameOf(title);
  const parents = useDerived(["documents"], () => parentsOf(row), [row]);
  const isHistory = useQueryParam("versions") !== null;
  return (
    <Page
      {...frame}
      target={row ? target : null}
      documentTitle={row ? name : "Document"}
      label={row ? name : "Document"}
      title={
        <span className="flex min-w-0 items-center gap-1.5 font-normal">
          {row && (
            <span className="hidden min-w-0 items-center gap-1.5 text-muted @4xl/dashboard-shell:flex">
              {project ? (
                <Link
                  href={hrefFor({ type: "project", id: project.id })}
                  data-obj={refKey({ type: "project", id: project.id })}
                  className="flex min-w-0 items-center gap-1.5 hover:text-ink"
                >
                  <ProjectMark project={project} />
                  <span className="truncate">{project.name}</span>
                </Link>
              ) : (
                <Link href="/knowledge" className="hover:text-ink">
                  Workspace
                </Link>
              )}
              <span className="text-faint">/</span>
              {parents.map((parent) => (
                <span key={parent.id} className="flex min-w-0 items-center gap-1.5">
                  <Link
                    href={`/knowledge/${parent.id}`}
                    data-obj={refKey({ type: "document", id: parent.id })}
                    className="max-w-40 truncate hover:text-ink"
                  >
                    {nameOf(parent.title)}
                  </Link>
                  <span className="text-faint">/</span>
                </span>
              ))}
            </span>
          )}
          <span className="truncate font-semibold">{row ? name : "Document"}</span>
        </span>
      }
      status={<SaveState key={id} id={id} />}
      headerActions={
        row && (
          <>
            <IconButton
              label={starred ? "Remove from favorites" : "Add to favorites"}
              shortcut="shift+f"
              onClick={() => toggleFavorite(target)}
            >
              <Star className={cn(starred && "fill-current")} />
            </IconButton>
            <IconButton
              label={isHistory ? "Back to document" : "Earlier versions"}
              aria-pressed={isHistory}
              onClick={() => setQuery({ versions: isHistory ? null : "all" }, { replace: isHistory })}
              className={cn(isHistory && "bg-active text-ink")}
            >
              <History />
            </IconButton>
            <IconButton label="More actions" onClick={(event) => openContextMenu(target, event.currentTarget)}>
              <MoreHorizontal />
            </IconButton>
          </>
        )
      }
    >
      {content}
    </Page>
  );
}
function parentsOf(row: Document | undefined): Document[] {
  const parents: Document[] = [];
  let next = store.get("documents", row?.parentId);
  while (next && !parents.includes(next) && parents.length < 12) {
    parents.unshift(next);
    next = store.get("documents", next.parentId);
  }
  // The nearest ones say the most.
  return parents.slice(-2);
}

function OpenDocument({ id }: { id: string }) {
  const versions = useQueryParam("versions");
  const { row, detail } = useDocument(id);
  if (!row)
    return detail.isPending ? (
      <Skeleton lines={8} className="mx-auto w-full max-w-[680px] p-10" />
    ) : detail.error && "status" in detail.error && detail.error.status !== 404 ? (
      <LoadError what="this document" error={detail.error} retry={() => void detail.refetch()} />
    ) : (
      <EmptyState
        icon={<SearchX />}
        title="This document does not exist"
        action={
          <Button asChild>
            <Link href="/knowledge">Show all documents</Link>
          </Button>
        }
      >
        It was deleted, or the address is wrong.
      </EmptyState>
    );
  if (versions !== null) return <VersionsView id={id} chosen={versions} />;
  return <DocumentView id={id} />;
}

/* ── Without a document ── */

const RECENT = 40;
function Recent() {
  const canWrite = useCan("documents.write");
  const items = useDerived(["documents"], () =>
    store
      .all("documents")
      .filter((each) => !each.archivedAt)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, RECENT),
  );
  const groups = useMemo(() => [{ key: "recent", items }], [items]);
  if (items.length === 0)
    return (
      <EmptyState
        icon={<FileText />}
        title="No documents yet"
        action={
          canWrite && (
            <Button variant="primary" onClick={() => openNewDocument()}>
              New document <CommandKeys id="document.create" />
            </Button>
          )
        }
      >
        Write down what the team should know: decisions, how things work, how to release. Agents can read it too.
      </EmptyState>
    );
  return (
    <>
      <h2 className="flex h-9 shrink-0 items-center px-4 text-xs font-medium text-subtle">Recently edited</h2>
      <ObjectList
        id="knowledge-recent"
        type="document"
        label="Recently edited documents"
        groups={groups}
        renderRow={renderDocument}
        selectable={false}
        lines={2}
        className="border-t border-line"
      />
    </>
  );
}
const renderDocument = (document: Document) => <DocumentLine document={document} />;
function DocumentLine({ document }: { document: Document }) {
  const project = useRow("projects", document.projectId);
  return (
    <>
      <DocumentIcon icon={document.icon} />
      <span
        className="flex min-w-0 flex-1 flex-col"
        onPointerEnter={() => prefetchApi("documents.get", { params: { id: document.id } })}
      >
        <span className="truncate font-medium">{nameOf(document.title)}</span>
        <span className="truncate text-xs text-muted">{document.excerpt || "Empty"}</span>
      </span>
      <span className="hidden w-32 shrink-0 items-center gap-1.5 text-xs text-muted @4xl/knowledge:flex">
        {project && <ProjectMark project={project} size={14} />}
        <span className="truncate">{project?.name ?? "Workspace"}</span>
      </span>
      <span className="hidden w-28 shrink-0 truncate text-xs text-subtle @4xl/knowledge:block">
        {document.updatedBy.name}
      </span>
      <Time iso={document.updatedAt} className="w-10 shrink-0 text-right text-xs text-subtle" />
    </>
  );
}

function ArchivedList({ items }: { items: readonly Document[] }) {
  const groups = useMemo(() => [{ key: "archived", items }], [items]);
  return (
    <>
      <div className="flex h-9 shrink-0 items-center border-b border-line px-4 @2xl/knowledge:hidden">
        <Link href="/knowledge" className="text-xs text-muted hover:text-ink">
          Back to all documents
        </Link>
      </div>
      <ObjectList
        id="knowledge-archived"
        type="document"
        label="Archived documents"
        groups={groups}
        renderRow={renderArchived}
        selectable={false}
        lines={2}
        empty={
          <EmptyState title="Nothing is archived">
            Archived documents are kept here. They can be read and restored at any time.
          </EmptyState>
        }
      />
    </>
  );
}
const renderArchived = (document: Document) => <ArchivedLine document={document} />;
function ArchivedLine({ document }: { document: Document }) {
  const canWrite = useCan("documents.write");
  return (
    <>
      <DocumentIcon icon={document.icon} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium">{nameOf(document.title)}</span>
        <span className="truncate text-xs text-muted">{document.excerpt || "Empty"}</span>
      </span>
      <TitleNote>
        <span className="text-xs">
          Archived <Time iso={document.archivedAt} />
        </span>
      </TitleNote>
      {canWrite && (
        <Button size="sm" className="z-[1] shrink-0" onClick={() => restoreDocument(document.id)}>
          Restore
        </Button>
      )}
    </>
  );
}

/* ── Beside another page ── */

/** The same document in the side panel. It opens for reading; a click on the text starts editing. */
export function DocumentDetail({ id }: { id: string }) {
  const { row, detail, open } = useDocument(id);
  const canWrite = useCan("documents.write") && row?.archivedAt === null;
  const [isEditing, setEditing] = useState(false);
  if (!row)
    return detail.isPending ? (
      <Skeleton lines={8} className="p-5" />
    ) : (
      <EmptyState title="This document is not available">It was deleted, or you cannot see it.</EmptyState>
    );
  const body = open?.state.body ?? "";
  const title = open?.state.title ?? row.title;
  const { state } = open ?? {};
  const needsPage = state?.phase === "conflict" || state?.phase === "refused";
  return (
    <div className="@container/document flex flex-col gap-6 px-5 pt-5 pb-16">
      <div>
        <div className="mb-1.5 flex min-h-7 items-center gap-2 text-xs text-subtle">
          <DocumentIcon icon={row.icon} />
          <span className="truncate">
            <LastEdit row={row} />
          </span>
          <SaveState id={id} />
          {open && canWrite && (
            <Button
              size="sm"
              variant="secondary"
              className="ml-auto shrink-0"
              onPointerEnter={() => void EDITOR.load().catch(() => {})}
              onClick={() => setEditing(!isEditing)}
            >
              {isEditing ? "Done" : "Edit"}
            </Button>
          )}
        </div>
        {isEditing && open ? (
          <input
            aria-label="Title"
            placeholder="Untitled"
            maxLength={300}
            value={title}
            onChange={(event) => open.session.edit({ title: event.target.value })}
            className="block w-full bg-transparent text-xl font-semibold tracking-[-0.01em] outline-none"
          />
        ) : (
          <h2 className="text-xl font-semibold tracking-[-0.01em] text-balance">{nameOf(title)}</h2>
        )}
        {needsPage && (
          <p role="alert" className="mt-3 text-sm text-warn">
            {state.phase === "conflict"
              ? `${state.theirs?.by.name ?? "Someone"} changed the same lines. `
              : `Your last changes are not saved. ${state.problem ?? ""} `}
            <Link href={`/knowledge/${id}`} className="font-medium underline underline-offset-2">
              Open the document to decide
            </Link>
          </p>
        )}
        <div className="mt-3">
          {!open ? (
            detail.error ? (
              <LoadError what="the text" error={detail.error} retry={() => void detail.refetch()} />
            ) : (
              <Skeleton lines={6} />
            )
          ) : isEditing ? (
            <Writer
              key={id}
              id={id}
              open={open}
              autoFocus="end"
              onSubmit={() => setEditing(false)}
              onEscape={() => setEditing(false)}
              className="min-h-40"
            />
          ) : body.trim() ? (
            // biome-ignore lint/a11y/noStaticElementInteractions: a shortcut for the mouse; the button above is the control
            // biome-ignore lint/a11y/useKeyWithClickEvents: the button above handles the keyboard
            <div
              className={cn(canWrite && "cursor-text")}
              onClick={(event) => {
                if (!canWrite || event.defaultPrevented || window.getSelection()?.toString()) return;
                if (!(event.target as Element).closest("a, button, [data-obj], img, pre")) setEditing(true);
              }}
            >
              <Markdown
                source={body}
                {...(canWrite ? { onToggleTask: (next: string) => open.session.edit({ body: next }) } : {})}
              />
            </div>
          ) : (
            <p className="text-sm text-subtle">This document is empty.</p>
          )}
        </div>
      </div>
      <Connections id={id} />
      <Timeline subject={{ type: "document", id }} />
    </div>
  );
}
