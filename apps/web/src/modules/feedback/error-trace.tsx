import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { CopyButton } from "@/components/code.tsx";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { type Frame, foldLibraries, librariesOf, readTrace } from "./error-stack.ts";

/** A stack trace to read from the top: the application's own code stands out, libraries are one line. */
export function TraceView({ stack, className }: { stack: string; className?: string }) {
  const { frames, head } = readTrace(stack);
  const sections = foldLibraries(frames);
  const first = sections.findIndex((section) => section.own);
  return (
    <div className={cn("relative overflow-hidden rounded-[10px] bg-raised shadow-control", className)}>
      <CopyButton text={stack} label="Copy the stack trace" className="absolute top-1 right-1 z-[1] bg-raised" />
      {frames.length === 0 ? (
        <pre className="hx-scroll overflow-x-auto py-2.5 pr-10 pl-3 font-mono text-xs leading-[1.6] text-muted">
          {head}
        </pre>
      ) : (
        <ol className="py-1.5 font-mono text-xs">
          {sections.map((section, i) =>
            section.own ? (
              <FrameLine key={i} frame={section.frame} first={i === first} />
            ) : (
              <Library key={i} frames={section.frames} />
            ),
          )}
        </ol>
      )}
    </div>
  );
}

const LINE = "flex min-h-7 flex-wrap items-baseline gap-x-3 px-3 py-1 leading-5 first:pr-10";

function FrameLine({ frame, first = false, quiet = false }: { frame: Frame; first?: boolean; quiet?: boolean }) {
  const { name, path, line, column } = frame;
  const at = (path?.lastIndexOf("/") ?? -1) + 1;
  return (
    <li title={frame.raw} className={cn(LINE, quiet && "pl-[30px] text-subtle")}>
      <span className={cn("[overflow-wrap:anywhere]", !quiet && (first ? "font-semibold text-bad" : "text-ink"))}>
        {name ?? (path === null ? frame.raw : "anonymous function")}
      </span>
      {path !== null && (
        <span className="min-w-0 text-subtle [overflow-wrap:anywhere]">
          {path.slice(0, at)}
          <span className={cn(!quiet && "text-muted")}>{path.slice(at)}</span>
          {line !== null && (
            <span className={cn("tabular-nums", !quiet && "text-muted")}>
              :{line}
              {column !== null && <span className="text-subtle">:{column}</span>}
            </span>
          )}
        </span>
      )}
    </li>
  );
}

function Library({ frames }: { frames: readonly Frame[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <li>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cn(
            LINE,
            "w-full cursor-pointer gap-x-1.5 pl-2.5 text-left font-sans text-subtle transition-colors hover:bg-hover hover:text-muted",
          )}
        >
          <ChevronRight className={cn("size-3 shrink-0 self-center transition-transform", open && "rotate-90")} />
          {plural(frames.length, "line")} in {librariesOf(frames)}
        </button>
      </li>
      {open && frames.map((frame, i) => <FrameLine key={i} frame={frame} quiet />)}
    </>
  );
}
