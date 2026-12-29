import type { Attachment, Diagnostic, DiagnosticKind, EnvironmentInfo, Recording } from "@helix/contracts";
import { ChevronRight, Play } from "lucide-react";
import { useState } from "react";
import { useRow } from "@/data/hooks.ts";
import { isPicture } from "@/lib/files.ts";
import { bytes, dateTime, duration, plural, timeOfDay } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { CopyButton } from "./code.tsx";
import { FILE_GRID, FileCard } from "./files.tsx";
import { openPictures } from "./lightbox.tsx";
import { Facts } from "./obsidian/analytics/details.tsx";
import { Parts, Segmented } from "./obsidian/analytics/parts.tsx";
import { Time } from "./ui/basics.tsx";

/** What was captured when something went wrong: pictures, replays, files and what the browser recorded. */
export function Evidence({
  attachments = [],
  recordings = [],
  diagnostics = [],
}: {
  attachments?: readonly Attachment[];
  recordings?: readonly Recording[];
  diagnostics?: readonly Diagnostic[];
}) {
  const pictures = attachments.filter((file) => isPicture(file.mime));
  const files = attachments.filter((file) => !isPicture(file.mime));
  const shown = pictures.map(({ url, filename: name, width, height }) => ({
    url,
    name,
    width: width ?? undefined,
    height: height ?? undefined,
  }));
  if (attachments.length + recordings.length + diagnostics.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      {(pictures.length > 0 || recordings.length > 0) && (
        <div className="flex flex-wrap gap-2">
          {recordings.map((recording) => (
            <Replay key={recording.id} recording={recording} />
          ))}
          {pictures.map((file, i) => (
            <button
              key={file.id}
              type="button"
              aria-label={`Open ${file.filename}`}
              onClick={() => openPictures(shown, i)}
              className="h-24 cursor-zoom-in overflow-hidden rounded-lg bg-sunken shadow-control transition-[scale] active:scale-[0.98]"
              style={{ width: Math.min(240, Math.max(72, 96 * ((file.width ?? 16) / (file.height ?? 9)))) }}
            >
              <img src={file.url} alt="" loading="lazy" className="size-full object-cover object-top" />
            </button>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <ul className={FILE_GRID}>
          {files.map((file) => (
            <li key={file.id} className="min-w-0">
              <FileCard href={file.url} name={file.filename} note={bytes(file.size)} />
            </li>
          ))}
        </ul>
      )}
      {diagnostics.length > 0 && <Diagnostics items={diagnostics} />}
    </div>
  );
}

/** Whose session it was and when, because an issue often has several. */
function Replay({ recording }: { recording: Recording }) {
  const customer = useRow("customers", recording.customerId);
  return (
    <Link
      href={`/recordings/${recording.id}`}
      className="group flex h-24 w-40 flex-col justify-between rounded-lg bg-sunken p-2.5 text-xs shadow-control transition-colors hover:bg-hover"
    >
      <span className="grid size-7 place-items-center rounded-full bg-ink text-invert">
        <Play className="size-3 translate-x-px fill-current" />
      </span>
      <span>
        <span className="sr-only">Session replay: </span>
        <span className="block truncate font-medium">{customer?.name ?? "Visitor"}</span>
        <span className="flex justify-between gap-2 text-subtle tabular-nums">
          {duration(recording.durationMs)} <Time iso={recording.startedAt} />
        </span>
      </span>
    </Link>
  );
}

const TABS: { id: string; label: string; kinds: DiagnosticKind[] }[] = [
  { id: "errors", label: "Errors", kinds: ["exception"] },
  { id: "console", label: "Console", kinds: ["console"] },
  { id: "network", label: "Network", kinds: ["network"] },
  { id: "steps", label: "Steps", kinds: ["interaction", "navigation"] },
];
const isProblem = (item: Diagnostic) =>
  item.kind === "exception" || item.level === "error" || Number(statusOf(item)) >= 400;
const statusOf = (item: Diagnostic) => (item.data as { status?: number | null } | null)?.status ?? null;

/** What the browser recorded, in the order it happened. `onSeek` makes the times jump to that moment of a replay. */
export function Diagnostics({
  items,
  onSeek,
  current,
  className,
}: {
  items: readonly Diagnostic[];
  onSeek?: (offsetMs: number) => void;
  /** Position of the replay, to mark what has just happened. */
  current?: number;
  className?: string;
}) {
  const tabs = TABS.map((tab) => ({ ...tab, items: items.filter((item) => tab.kinds.includes(item.kind)) })).filter(
    (tab) => tab.items.length > 0,
  );
  const [chosen, setChosen] = useState<string | null>(null);
  const tab = tabs.find((each) => each.id === chosen) ?? tabs[0];
  if (!tab) return null;
  return (
    <div className={cn("overflow-hidden rounded-[10px] bg-raised shadow-control", className)}>
      <div className="flex items-center border-b border-line p-1.5">
        <Parts className="w-auto">
          <Segmented
            label="What was recorded"
            value={tab.id}
            options={tabs.map((each) => ({ id: each.id, label: each.label, count: each.items.length }))}
            onChange={setChosen}
          />
        </Parts>
      </div>
      <ol className="hx-scroll max-h-72 overflow-y-auto py-1 font-mono text-2xs leading-[1.6]">
        {foldRepeats(tab.items).map(({ item, times }) => (
          <DiagnosticRow
            key={item.id}
            item={item}
            times={times}
            {...(onSeek ? { onSeek } : {})}
            past={current !== undefined && item.offsetMs !== null && item.offsetMs <= current}
          />
        ))}
      </ol>
    </div>
  );
}
/** The same message over and over is one line with a count, as in a browser's console. It shows the latest time. */
function foldRepeats(items: readonly Diagnostic[]): { item: Diagnostic; times: number }[] {
  const folded: { item: Diagnostic; times: number }[] = [];
  for (const item of items) {
    const last = folded.at(-1);
    const same =
      last?.item.message === item.message && last.item.level === item.level && statusOf(last.item) === statusOf(item);
    if (last && same) folded[folded.length - 1] = { item, times: last.times + 1 };
    else folded.push({ item, times: 1 });
  }
  return folded;
}
function DiagnosticRow({
  item,
  times,
  onSeek,
  past,
}: {
  item: Diagnostic;
  times: number;
  onSeek?: (offsetMs: number) => void;
  past: boolean;
}) {
  const data = (item.data ?? {}) as Record<string, unknown>;
  const stack = typeof data.stack === "string" ? data.stack : null;
  const extra =
    stack ?? (item.kind === "console" && Object.keys(data).length > 0 ? JSON.stringify(data, null, 2) : null);
  const status = statusOf(item);
  const at = item.offsetMs === null ? timeOfDay(item.at) : clock(item.offsetMs);
  return (
    <li className={cn("flex gap-2.5 px-3 py-0.5 hover:bg-hover", past && "bg-hover")}>
      {onSeek && item.offsetMs !== null ? (
        <button
          type="button"
          onClick={() => onSeek(item.offsetMs ?? 0)}
          className="shrink-0 text-subtle tabular-nums underline-offset-2 hover:text-ink hover:underline"
        >
          {at}
        </button>
      ) : (
        <span className="shrink-0 text-subtle tabular-nums" title={dateTime(item.at)}>
          {at}
        </span>
      )}
      {item.kind === "network" && (
        <span
          className={cn(
            "w-7 shrink-0 tabular-nums",
            status === null || status >= 400 || status === 0 ? "text-bad" : "text-muted",
          )}
        >
          {status || "ERR"}
        </span>
      )}
      <div className="min-w-0 flex-1">
        {extra ? (
          <details className="group/details">
            <summary
              className={cn(
                "cursor-pointer list-none [overflow-wrap:anywhere]",
                isProblem(item) ? "text-bad" : item.level === "warn" ? "text-warn" : "",
              )}
            >
              {item.message}
              <ChevronRight className="ml-1 inline size-3 text-subtle transition-transform group-open/details:rotate-90" />
            </summary>
            <div className="relative mt-1 mb-1.5 rounded-md bg-sunken p-2">
              <CopyButton text={`${item.message}\n${extra}`} className="absolute top-0.5 right-0.5 size-6" />
              <pre className="hx-scroll overflow-x-auto pr-6 text-muted">{extra}</pre>
            </div>
          </details>
        ) : (
          <span
            className={cn(
              "[overflow-wrap:anywhere]",
              isProblem(item) ? "text-bad" : item.level === "warn" ? "text-warn" : "",
            )}
          >
            {item.message}
          </span>
        )}
      </div>
      {times > 1 && (
        <span className="shrink-0 text-subtle tabular-nums">
          {times}
          <span aria-hidden="true">×</span>
          <span className="sr-only"> times</span>
        </span>
      )}
      {typeof data.durationMs === "number" && (
        <span className="shrink-0 text-subtle tabular-nums">{duration(data.durationMs)}</span>
      )}
    </li>
  );
}
/** "1:07", a position in a replay. */
export const clock = (ms: number) => {
  const seconds = Math.floor(Math.abs(ms) / 1000);
  return `${ms <= -1000 ? "−" : ""}${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** Where it happened. Leaves out what is not known. */
export function EnvironmentFacts({ info }: { info: EnvironmentInfo }) {
  const items = [
    { label: "Page", value: info.url },
    { label: "Browser", value: info.browser },
    { label: "System", value: info.os },
    { label: "Device", value: info.device },
    { label: "Window", value: info.viewport },
    { label: "Release", value: info.release },
    { label: "Environment", value: info.environment },
    { label: "Language", value: info.locale },
  ].filter((item): item is { label: string; value: string } => Boolean(item.value));
  if (items.length === 0) return null;
  return (
    <Parts>
      <Facts
        items={items.map(({ label, value }) => ({
          label,
          value: (
            <span className="truncate" title={value}>
              {value}
            </span>
          ),
        }))}
      />
    </Parts>
  );
}
export const evidenceSummary = (
  attachments: readonly Attachment[],
  recordings: readonly Recording[],
  diagnostics: readonly Diagnostic[],
) =>
  [
    attachments.length > 0 && plural(attachments.length, "file"),
    recordings.length > 0 && plural(recordings.length, "replay"),
    diagnostics.length > 0 && plural(diagnostics.length, "recorded event"),
  ]
    .filter(Boolean)
    .join(", ");
