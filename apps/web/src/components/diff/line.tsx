import { type CSSProperties, Fragment, memo, type ReactNode } from "react";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { useColors } from "./colors.ts";
import { HUNK_HEIGHT, LINE_HEIGHT, LONG_LINE } from "./geometry.ts";
import type { Line, LineKind } from "./patch.ts";
import { type FileModel, lineOf, marksOf, type Row } from "./rows.ts";
import { pieces } from "./words.ts";

/**
 * Characters that change how code reads without being seen: direction overrides, zero-width and other invisible ones.
 * Code can be written to look harmless with them, so they are always drawn.
 */
const HIDDEN = /([\u00ad\u061c\u115f\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff])/;
const codePoint = (character: string) =>
  `U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
const Revealed = ({ children }: { children: string }) => (
  <span
    data-tip={`Invisible character ${codePoint(children)}`}
    className="mx-px rounded-[3px] bg-warn/20 px-0.5 text-warn"
  >
    {codePoint(children)}
  </span>
);
const reveal = (text: string): ReactNode =>
  HIDDEN.test(text)
    ? text.split(HIDDEN).map((part, i) => (i % 2 === 1 ? <Revealed key={i}>{part}</Revealed> : part))
    : text;

const TINT: Record<LineKind, string> = { context: "", add: "bg-good/8", del: "bg-bad/8" };
const GUTTER_TINT: Record<LineKind, string> = {
  context: "text-subtle",
  add: "bg-good/14 text-ink/75",
  del: "bg-bad/14 text-ink/75",
};
const WORD_TINT: Record<LineKind, string> = { context: "", add: "bg-good/26", del: "bg-bad/26" };
const SIGN: Record<LineKind, string> = { context: "", add: "+", del: "−" };

function Code({
  model,
  line,
  side,
  whole,
  onShowWhole,
}: {
  model: FileModel;
  line: Line;
  side: "old" | "new";
  whole: boolean;
  onShowWhole: (line: Line) => void;
}) {
  const colors = useColors(model, line);
  const ranges = marksOf(model, line);
  const returns = line.text.endsWith("\r");
  const text = returns ? line.text.slice(0, -1) : line.text;
  const cut = !whole && text.length > LONG_LINE;
  return (
    <code
      data-side={side}
      // The sign is drawn beside the text and not part of it, so copied code can be used as it is.
      data-sign={SIGN[line.kind]}
      className={cn(
        "relative block min-w-0 flex-1 cursor-text pr-2.5 pl-[22px] before:absolute before:left-1.5 before:select-none before:content-[attr(data-sign)]",
        TINT[line.kind],
        line.kind === "add" ? "before:text-good" : "before:text-bad",
      )}
    >
      {pieces(cut ? text.slice(0, LONG_LINE) : text, colors, ranges).map((piece, i) =>
        piece.changed || piece.color ? (
          <span
            key={i}
            className={cn(piece.changed && [WORD_TINT[line.kind], "rounded-[2px] forced-colors:underline"])}
            style={piece.color ? { color: piece.color } : undefined}
          >
            {reveal(piece.text)}
          </span>
        ) : (
          <Fragment key={i}>{reveal(piece.text)}</Fragment>
        ),
      )}
      {/* A changed line ending is invisible in the text, yet it is the whole change. */}
      {returns && ranges.some(([, end]) => end === line.text.length) && (
        <span data-tip="Windows line ending (CR LF)" className={cn("select-none rounded-[3px]", WORD_TINT[line.kind])}>
          CR
        </span>
      )}
      {cut && (
        <button
          type="button"
          onClick={() => onShowWhole(line)}
          className="ml-1 select-none rounded bg-active px-1 font-sans text-2xs leading-4 hover:bg-selected"
        >
          Show {(text.length - LONG_LINE).toLocaleString("en")} more characters
        </button>
      )}
    </code>
  );
}

function Gutter({
  line,
  side,
  width,
  hasButton,
}: {
  line: Line | null;
  side: "old" | "new";
  width: number;
  hasButton: boolean;
}) {
  const number = line?.[side] ?? undefined;
  return (
    <span
      data-gutter={side}
      data-number={number}
      aria-hidden="true"
      style={{ width }}
      className={cn(
        "relative shrink-0 select-none pr-2 text-right tabular-nums before:content-[attr(data-number)]",
        GUTTER_TINT[line?.kind ?? "context"],
        hasButton && number !== undefined && ["cursor-pointer hover:text-ink", BUTTON],
      )}
    />
  );
}
/** Appears beside the number under the pointer. The whole number is the target, so it need not be hit exactly. */
const BUTTON =
  "after:absolute after:top-px after:-right-[9px] after:z-1 after:hidden after:size-[18px] after:place-items-center after:rounded-[5px] after:bg-ink after:font-sans after:text-sm after:leading-none after:text-invert after:content-['+'] group-hover/line:after:grid";

export interface RowProps {
  model: FileModel;
  row: Row;
  index: number;
  top: number;
  height: number;
  /** Its height is not certain, so it is measured. */
  measure: ((element: HTMLElement | null) => void) | null;
  gutter: number;
  bothNumbers: boolean;
  split: boolean;
  canComment: boolean;
  /** The line the keyboard is on, or part of the lines about to be commented on. */
  mark: "current" | "range" | null;
  whole: boolean;
  onShowWhole: (line: Line) => void;
}
export const DiffRow = memo(function DiffRow(props: RowProps) {
  const { row, index, top, height, measure, split, mark } = props;
  const style: CSSProperties = {
    transform: `translateY(${top}px)`,
    ...(measure ? { minHeight: LINE_HEIGHT } : { height }),
  };
  if (row.type === "hunk")
    return (
      <div
        className="absolute inset-x-0 top-0 flex select-none items-center gap-3 border-y border-line bg-sunken px-3 text-2xs text-muted"
        style={{ ...style, height: HUNK_HEIGHT }}
      >
        <span className="shrink-0">{plural(row.hunk.skipped, "unchanged line")}</span>
        {row.hunk.section && <span className="truncate font-mono text-subtle">{row.hunk.section}</span>}
      </div>
    );
  if (row.type === "end")
    return (
      <div
        className={cn(
          "absolute inset-x-0 top-0 flex select-none items-center px-3 text-2xs text-muted",
          split && row.line.kind === "add" && "left-1/2",
        )}
        style={{ ...style, height: LINE_HEIGHT }}
      >
        {row.line.kind === "add" ? "The new version ends" : "The old version ended"} without a line break
      </div>
    );
  return (
    <div
      ref={measure ?? undefined}
      data-index={index}
      data-row={index}
      data-kind={lineOf(row)?.kind}
      aria-current={mark === "current" || undefined}
      style={style}
      className={cn(
        "group/line absolute inset-x-0 top-0 flex font-mono text-xs leading-[20px] [font-variant-ligatures:none] [line-break:anywhere] [tab-size:4] [unicode-bidi:isolate] whitespace-break-spaces",
        mark === "range" && "after:pointer-events-none after:absolute after:inset-0 after:bg-info/12",
        mark === "current" &&
          "after:pointer-events-none after:absolute after:inset-0 after:bg-info/12 after:shadow-[inset_0_0_0_1px_var(--hx-info)]",
      )}
    >
      {row.type === "line" ? <Unified {...props} line={row.line} /> : <Split {...props} old={row.old} new={row.new} />}
      {split && <span aria-hidden="true" className="absolute inset-y-0 left-1/2 w-px bg-line" />}
    </div>
  );
});

function Unified({ model, line, gutter, bothNumbers, canComment, whole, onShowWhole }: RowProps & { line: Line }) {
  const side = line.new === null ? "old" : "new";
  return (
    <>
      {bothNumbers && <Gutter line={line} side="old" width={gutter} hasButton={canComment && side === "old"} />}
      {bothNumbers ? (
        <Gutter line={line} side="new" width={gutter} hasButton={canComment && side === "new"} />
      ) : (
        <Gutter line={line} side={side} width={gutter} hasButton={canComment} />
      )}
      <Code model={model} line={line} side={side} whole={whole} onShowWhole={onShowWhole} />
    </>
  );
}

function Split(props: RowProps & { old: Line | null; new: Line | null }) {
  const { model, gutter, canComment, whole, onShowWhole } = props;
  return (["old", "new"] as const).map((side) => {
    const line = props[side];
    return (
      <span key={side} className="flex min-w-0 flex-1 basis-0">
        <Gutter line={line} side={side} width={gutter} hasButton={canComment} />
        {line ? (
          <Code model={model} line={line} side={side} whole={whole} onShowWhole={onShowWhole} />
        ) : (
          <span data-side={side} className="flex-1 select-none bg-sunken" />
        )}
      </span>
    );
  });
}
