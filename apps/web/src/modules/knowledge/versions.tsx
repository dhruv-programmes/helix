import type { ResponseOf } from "@helix/contracts";
import { useMemo, useState } from "react";
import { type Command, useCommands } from "@/commands/registry.ts";
import { ActorMark } from "@/components/activity.tsx";
import { Markdown } from "@/components/markdown.tsx";
import { Parts, Segmented } from "@/components/obsidian/analytics/parts.tsx";
import { Button, EmptyState, LoadError, Skeleton } from "@/components/ui/basics.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useCan } from "@/data/access.ts";
import { useRow } from "@/data/hooks.ts";
import { useApi } from "@/data/queries.ts";
import { dateTime, plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { navigate, setQuery, useScrollMemory } from "@/nav/router.ts";
import { type BlockStyle, compareTexts, hasChanges, type Part } from "./compare.ts";
import { getSession, nameOf, useOpenSession } from "./documents.ts";

type Version = ResponseOf<"documents.versions">[number];
type Mode = "changes" | "text";
const MODES = [
  { id: "changes", label: "What changed since" },
  { id: "text", label: "The text then" },
] as const;

/** Earlier versions of a document: what each said, what changed since, and a way back that can itself be undone. */
export function VersionsView({ id, chosen }: { id: string; chosen: string }) {
  const versions = useApi("documents.versions", { params: { id } });
  const open = useOpenSession(id);
  const row = useRow("documents", id);
  const canWrite = useCan("documents.write") && row?.archivedAt === null;
  const [mode, setMode] = useState<Mode>("changes");
  const list = versions.data;
  const version = list?.find((each) => String(each.version) === chosen) ?? list?.[0];
  const now = open?.state;
  const remember = useScrollMemory(`versions:${id}`);

  const commands = useMemo((): Command[] => {
    const at = list && version ? list.indexOf(version) : -1;
    const step = (key: string, title: string, by: 1 | -1): Command => ({
      id: `version.${by}`,
      title,
      group: "Document",
      shortcut: key,
      when: () => Boolean(list?.[at + by]),
      run: () => setQuery({ versions: String(list?.[at + by]?.version) }),
    });
    return [
      step("j", "Earlier version", 1),
      step("k", "Later version", -1),
      {
        id: "version.close",
        title: "Back to document",
        group: "Document",
        shortcut: "esc",
        run: () => navigate(`/knowledge/${id}`, { replace: true }),
      },
    ];
  }, [id, list, version]);
  useCommands(commands);

  if (versions.error && !list)
    return <LoadError what="the earlier versions" error={versions.error} retry={() => void versions.refetch()} />;
  if (!list) return <Skeleton lines={8} className="mx-auto w-full max-w-[680px] p-10" />;
  if (!version)
    return (
      <EmptyState
        title="No earlier versions"
        action={
          <Button asChild>
            <Link href={`/knowledge/${id}`}>Back to document</Link>
          </Button>
        }
      >
        When someone changes this document, the text before the change is kept here.
      </EmptyState>
    );
  const isSame = now?.title === version.title && now.body === version.body;
  return (
    <div className="@container/document flex min-h-0 min-w-0 flex-1 flex-col @4xl/knowledge:flex-row">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-5 py-2">
          <p className="min-w-0 flex-1 basis-48 text-sm text-muted">
            <span className="font-medium text-ink">{dateTime(version.createdAt)}</span>, as {version.actor.name} left it
          </p>
          <Parts className="w-fit! shrink-0">
            <Segmented label="Show" options={MODES} value={mode} onChange={setMode} />
          </Parts>
          {canWrite && now && (
            <Button size="sm" disabled={isSame} onClick={() => restore(id, version)}>
              Restore this text
            </Button>
          )}
        </div>
        <div ref={remember} className="obsidian-dashboard-shell-scroll min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[760px] px-5 pt-6 pb-20 @2xl/document:px-10">
            {mode === "text" ? (
              <>
                <h2 className="mb-4 text-2xl font-semibold tracking-[-0.015em]">{nameOf(version.title)}</h2>
                {version.body.trim() ? (
                  <Markdown source={version.body} className="text-base" />
                ) : (
                  <p className="text-subtle">The document was empty.</p>
                )}
              </>
            ) : now ? (
              <Comparison before={version} after={now} />
            ) : (
              <Skeleton lines={8} />
            )}
          </div>
        </div>
      </div>
      <nav
        aria-label="Versions"
        className="obsidian-dashboard-shell-scroll order-first max-h-40 shrink-0 overflow-y-auto border-b border-line p-1.5 @4xl/knowledge:order-none @4xl/knowledge:max-h-none @4xl/knowledge:w-[232px] @4xl/knowledge:border-b-0 @4xl/knowledge:border-l"
      >
        <ol>
          <li>
            <Link
              href={`/knowledge/${id}`}
              className="flex h-8 items-center rounded-md px-2 text-sm text-muted transition-colors hover:bg-hover hover:text-ink pointer-coarse:h-10"
            >
              Current text
            </Link>
          </li>
          {list.map((each) => (
            <li key={each.version}>
              <a
                href={`/knowledge/${id}?versions=${each.version}`}
                aria-current={each === version ? "true" : undefined}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                  event.preventDefault();
                  setQuery({ versions: String(each.version) });
                }}
                className={cn(
                  "flex items-center gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-hover",
                  each === version && "bg-active hover:bg-active",
                )}
              >
                <ActorMark actor={each.actor} />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm">{dateTime(each.createdAt)}</span>
                  <span className="truncate text-xs text-subtle">{each.actor.name}</span>
                </span>
              </a>
            </li>
          ))}
        </ol>
      </nav>
    </div>
  );
}

/** Restoring is an edit like any other, so the text it replaces is one click away. */
function restore(id: string, version: Version): void {
  const session = getSession(id);
  if (!session) return;
  const { title, body } = session.getState();
  session.edit({ title: version.title, body: version.body });
  void session.flush();
  navigate(`/knowledge/${id}`, { replace: true });
  toast({
    message: `The text of ${dateTime(version.createdAt)} is back`,
    action: {
      label: "Undo",
      run: () => {
        const current = getSession(id);
        current?.edit({ title, body });
        void current?.flush();
      },
    },
  });
}

/* ── What changed ── */

function Comparison({
  before,
  after,
}: {
  before: { title: string; body: string };
  after: { title: string; body: string };
}) {
  const parts = useMemo(() => compareTexts(before.body, after.body), [before.body, after.body]);
  const isRenamed = before.title !== after.title;
  if (!isRenamed && !hasChanges(parts)) return <p className="text-sm text-muted">This is the current text.</p>;
  return (
    <div className="text-base">
      <h2 className="mb-5 text-2xl font-semibold tracking-[-0.015em]">
        {isRenamed && (
          <>
            <del className={REMOVED}>{nameOf(before.title)}</del>{" "}
          </>
        )}
        {isRenamed ? <ins className={ADDED}>{nameOf(after.title)}</ins> : nameOf(after.title)}
      </h2>
      <div className="flex flex-col gap-1">
        {parts.map((part, i) => (
          <PartView key={i} part={part} isFirst={i === 0} isLast={i === parts.length - 1} />
        ))}
      </div>
    </div>
  );
}
const ADDED = "rounded-[3px] bg-good/14 text-ink no-underline decoration-good";
const REMOVED = "rounded-[3px] bg-bad/12 text-muted line-through decoration-bad/70";
const STYLE: Record<BlockStyle, string> = {
  heading: "mt-4 mb-1 text-lg font-semibold",
  item: "relative pl-6 before:absolute before:left-2 before:content-['•'] before:text-subtle",
  quote: "pl-4 text-muted",
  code: "font-mono text-sm whitespace-pre-wrap rounded-md bg-sunken p-3",
  text: "my-1",
};

function PartView({ part, isFirst, isLast }: { part: Part; isFirst: boolean; isLast: boolean }) {
  switch (part.kind) {
    case "same":
      return <Unchanged blocks={part.blocks} isFirst={isFirst} isLast={isLast} />;
    case "added":
      return (
        <ins className="block rounded-md bg-good/10 px-3 py-1.5 no-underline">
          <span className="sr-only">Added: </span>
          <Markdown source={part.block} />
        </ins>
      );
    case "removed":
      return (
        <del className="block rounded-md bg-bad/8 px-3 py-1.5 text-muted line-through decoration-bad/50">
          <span className="sr-only">Removed: </span>
          <Markdown source={part.block} />
        </del>
      );
    case "restyled":
      return (
        <div>
          <p className="mt-2 text-xs text-subtle">Only the formatting changed here</p>
          <Markdown source={part.block} />
        </div>
      );
    case "changed":
      return (
        <p className={cn("leading-[1.6] wrap-anywhere", STYLE[part.style])}>
          {part.words.map((word, i) =>
            word.change === "same" ? (
              word.text
            ) : word.change === "added" ? (
              <ins key={i} className={ADDED}>
                {word.text}
              </ins>
            ) : (
              <del key={i} className={REMOVED}>
                {word.text}
              </del>
            ),
          )}
        </p>
      );
  }
}
/** The paragraph next to a change says where it is. The rest waits behind a button. */
const FOLD_FROM = 4;
function Unchanged({ blocks, isFirst, isLast }: { blocks: string[]; isFirst: boolean; isLast: boolean }) {
  const [isOpen, setOpen] = useState(false);
  const above = isFirst ? 0 : 1;
  const below = isLast ? 0 : 1;
  const hidden = blocks.length - above - below;
  if (isOpen || hidden < FOLD_FROM) return <Markdown source={blocks.join("")} className="text-muted" />;
  return (
    <>
      {above > 0 && <Markdown source={blocks[0] ?? ""} className="text-muted" />}
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="my-2 flex h-7 w-full items-center justify-center rounded-md border border-dashed border-line text-xs text-subtle transition-colors hover:border-line-strong hover:text-ink"
      >
        Show {plural(hidden, "unchanged paragraph")}
      </button>
      {below > 0 && <Markdown source={blocks.at(-1) ?? ""} className="text-muted" />}
    </>
  );
}
