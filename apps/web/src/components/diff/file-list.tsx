import type { ObjectRef } from "@helix/contracts";
import { Check, ChevronDown, FolderTree, List, MessageSquare, Search, X } from "lucide-react";
import { type KeyboardEvent, type Ref, useEffect, useRef, useState } from "react";
import { refKey } from "@/data/objects.ts";
import { cn } from "@/lib/utils.ts";
import { IconButton } from "../ui/basics.tsx";
import { Counts, OutsideIcon, StatusMark, TestIcon } from "./file-marks.tsx";
import type { FileModel } from "./rows.ts";
import { changeDiffSettings, useDiffSettings } from "./settings.ts";
import { folderOf, listEntries, matchesName } from "./tree.ts";

/** Moves between the entries with the arrow keys. */
function onArrow(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-entry]")];
  const at = buttons.indexOf(document.activeElement as HTMLElement);
  const next = buttons[at + (event.key === "ArrowDown" ? 1 : -1)];
  event.preventDefault();
  event.stopPropagation();
  if (next) next.focus();
  else if (event.key === "ArrowUp") event.currentTarget.querySelector("input")?.focus();
}

export function FileList({
  subject,
  models,
  viewed,
  current,
  threadsIn,
  onPick,
  filterRef,
  className,
}: {
  /** The run or pull request that changes them. */
  subject: ObjectRef | null;
  models: readonly FileModel[];
  viewed: ReadonlySet<string>;
  /** The file at the top of the screen. */
  current: string | null;
  /** Open discussions by path. */
  threadsIn: ReadonlyMap<string, number>;
  onPick: (path: string) => void;
  filterRef: Ref<HTMLInputElement>;
  className?: string;
}) {
  const asTree = useDiffSettings((state) => state.asTree);
  const [filter, setFilter] = useState("");
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const list = useRef<HTMLUListElement>(null);
  const files = models.map((model) => model.file).filter((file) => matchesName(file, filter));
  const entries = listEntries(files, { asTree, closed: filter ? new Set() : closed });
  // The list follows the reading, but never moves the page itself.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the marked entry is found in the page, after it changed
  useEffect(() => {
    const element = list.current;
    const entry = element?.querySelector<HTMLElement>("[data-entry][aria-current]");
    if (!element || !entry || element.contains(document.activeElement)) return;
    const [box, item] = [element.getBoundingClientRect(), entry.getBoundingClientRect()];
    if (item.top < box.top) element.scrollTop -= box.top - item.top + 8;
    else if (item.bottom > box.bottom) element.scrollTop += item.bottom - box.bottom + 8;
  }, [current]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: arrow keys are an addition, every entry is a button
    <div data-preview-side="right" className={cn("flex min-h-0 flex-col", className)} onKeyDown={onArrow}>
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-line pr-1 pl-3">
        <Search className="size-3.5 shrink-0 text-faint" aria-hidden />
        <input
          ref={filterRef}
          type="text"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && files[0]) {
              event.preventDefault();
              onPick(files[0].path);
              event.currentTarget.blur();
            } else if (event.key === "Escape") {
              event.stopPropagation();
              if (filter) setFilter("");
              else event.currentTarget.blur();
            }
          }}
          placeholder="Find a file"
          aria-label="Find a changed file"
          className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none"
        />
        {filter && (
          <IconButton label="Clear" className="size-7" onClick={() => setFilter("")}>
            <X className="size-3.5!" />
          </IconButton>
        )}
        <IconButton
          label={asTree ? "Show as a flat list" : "Show as folders"}
          className="size-7"
          onClick={() => changeDiffSettings({ asTree: !asTree })}
        >
          {asTree ? <List className="size-3.5!" /> : <FolderTree className="size-3.5!" />}
        </IconButton>
      </div>
      <ul ref={list} aria-label="Changed files" className="hx-scroll min-h-0 flex-1 overflow-y-auto py-1">
        {entries.map((entry) => {
          const indent = { paddingLeft: 12 + entry.depth * 12 };
          if (entry.type === "folder")
            return (
              <li key={`folder:${entry.path}`}>
                <button
                  type="button"
                  data-entry=""
                  aria-expanded={!closed.has(entry.path)}
                  onClick={() =>
                    setClosed((before) => {
                      const next = new Set(before);
                      if (!next.delete(entry.path)) next.add(entry.path);
                      return next;
                    })
                  }
                  style={indent}
                  className="flex h-7 w-full items-center gap-1.5 pr-3 text-left text-xs text-muted -outline-offset-2 hover:bg-hover hover:text-ink pointer-coarse:h-10"
                >
                  <ChevronDown
                    aria-hidden
                    className={cn("size-3 shrink-0 text-faint", closed.has(entry.path) && "-rotate-90")}
                  />
                  <span className="truncate" data-tip={entry.path}>
                    {entry.name}
                  </span>
                </button>
              </li>
            );
          const { file } = entry;
          const isViewed = viewed.has(file.path);
          const threads = threadsIn.get(file.path) ?? 0;
          return (
            <li key={file.path} className="[contain-intrinsic-size:auto_28px] [content-visibility:auto]">
              <button
                type="button"
                data-entry=""
                data-obj={subject ? refKey({ type: "file", id: `${subject.id}/${file.path}` }) : undefined}
                aria-current={current === file.path || undefined}
                onClick={() => onPick(file.path)}
                style={indent}
                className="flex h-7 w-full items-center gap-1.5 pr-3 text-left text-xs -outline-offset-2 hover:bg-hover aria-[current]:bg-active pointer-coarse:h-10"
              >
                <StatusMark status={file.status} />
                <span
                  className={cn("min-w-0 flex-1 truncate", isViewed && "text-subtle")}
                  // The preview says the whole path too.
                  data-tip={subject ? undefined : file.path}
                >
                  {entry.name}
                  {!asTree && folderOf(file.path) && (
                    <span className="ml-1.5 text-subtle">{folderOf(file.path).slice(0, -1)}</span>
                  )}
                </span>
                {file.outOfScope && <OutsideIcon />}
                {file.isTest && <TestIcon />}
                {threads > 0 && (
                  <span
                    className="flex shrink-0 items-center gap-0.5 text-2xs tabular-nums text-muted"
                    data-tip={threads === 1 ? "One open discussion" : `${threads} open discussions`}
                  >
                    <MessageSquare className="size-3" aria-hidden />
                    {threads}
                    <span className="sr-only"> open discussions</span>
                  </span>
                )}
                {isViewed ? (
                  <span role="img" aria-label="Viewed" data-tip="Viewed" className="shrink-0 text-subtle">
                    <Check className="size-3.5" />
                  </span>
                ) : (
                  <Counts additions={file.additions} deletions={file.deletions} className="text-2xs" />
                )}
              </button>
            </li>
          );
        })}
        {entries.length === 0 && <li className="px-3 py-2 text-xs text-muted">No changed file has this name.</li>}
      </ul>
    </div>
  );
}
