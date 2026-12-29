import type { CSSProperties } from "react";
import { plural } from "@/lib/format.ts";
import { FILL } from "./colors.ts";
import { useRoving } from "./roving.ts";
import type { Bucket } from "./time.ts";

export const FLOW_SERIES = [
  { id: "opened", label: "Opened", color: FILL.quiet },
  { id: "resolved", label: "Resolved", color: FILL.good },
] as const;

/**
 * Issues opened, above the line, against issues resolved, below it, on one scale. Two directions, because the sum of
 * the two means nothing. Drawn with CSS so that a page shows it without loading a chart library.
 */
export function FlowBars({
  buckets,
  opened,
  resolved,
  open,
  height = 168,
  onSelect,
}: {
  buckets: readonly Bucket[];
  opened: readonly number[];
  resolved: readonly number[];
  /** How many were open at the end of each bucket. Part of the tooltip. */
  open?: readonly number[];
  height?: number;
  onSelect?: (index: number) => void;
}) {
  const roving = useRoving(buckets.length);
  const up = Math.max(1, ...opened);
  const down = Math.max(1, ...resolved);
  const above = (up / (up + down)) * 100;
  const every = Math.max(1, Math.ceil(buckets.length / 7));
  const describe = (i: number) =>
    `${buckets[i]?.name}: ${opened[i] ?? 0} opened, ${resolved[i] ?? 0} resolved${open ? `, ${plural(open[i] ?? 0, "issue")} open at the end` : ""}`;
  return (
    <figure className="flex" style={{ height }} aria-label="Issues opened and resolved over time">
      <div aria-hidden="true" className="relative mb-6 w-6 shrink-0 text-2xs leading-none tabular-nums text-subtle">
        <span className="absolute top-0 left-0">{up}</span>
        <span className="absolute left-0 -translate-y-1/2" style={{ top: `${above}%` }}>
          0
        </span>
        <span className="absolute bottom-0 left-0">{down}</span>
      </div>
      <div className="relative min-w-0 flex-1">
        <span
          aria-hidden="true"
          className="absolute inset-x-0 h-px bg-line-strong"
          style={{ top: `calc((100% - 24px) * ${above / 100})` }}
        />
        <ol
          onKeyDown={roving.onKeyDown}
          className="grid h-full"
          style={
            {
              gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))`,
            } as CSSProperties
          }
        >
          {buckets.map((bucket, i) => (
            <li key={bucket.from} className="grid min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_24px]">
              <button
                type="button"
                {...roving.item(i)}
                aria-label={describe(i)}
                data-tip={describe(i)}
                onClick={() => onSelect?.(i)}
                className="group flex min-w-0 flex-col rounded-[3px] px-[max(1px,14%)] transition-colors hover:bg-hover"
              >
                <span className="flex items-end justify-center pb-px" style={{ height: `${above}%` }}>
                  <span
                    className="w-full max-w-6 rounded-t-[3px]"
                    style={{ height: `${((opened[i] ?? 0) / up) * 100}%`, background: FILL.quiet }}
                  />
                </span>
                <span className="flex flex-1 items-start justify-center pt-0.5">
                  <span
                    className="w-full max-w-6 rounded-b-[3px]"
                    style={{ height: `${((resolved[i] ?? 0) / down) * 100}%`, background: FILL.good }}
                  />
                </span>
              </button>
              <span aria-hidden="true" className="justify-self-center self-end text-2xs whitespace-nowrap text-subtle">
                {i % every === 0 && i + every / 2 < buckets.length ? bucket.label : ""}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </figure>
  );
}
