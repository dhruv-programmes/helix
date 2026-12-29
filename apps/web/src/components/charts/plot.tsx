import { type KeyboardEvent, type PointerEvent, type ReactNode, useState } from "react";
import { lazy, useLoaded } from "@/lib/loadable.ts";
import { cn } from "@/lib/utils.ts";
import type { Bucket } from "./time.ts";
import { useWidth } from "./use-width.ts";

/** Where the drawing area ended up inside the picture, in pixels. Known once the axes are laid out. */
export interface PlotArea {
  left: number;
  width: number;
  top: number;
  height: number;
  /** The heights of the marks of each column, for the points shown under the pointer. */
  at: (value: number) => number;
}
export interface PlotShape {
  /** line: one value over time. range: a dot for the first value and a stem up to the second one. */
  kind: "line" | "range";
  buckets: readonly Bucket[];
  values: readonly (number | null)[];
  upper?: readonly (number | null)[];
  color: string;
  format: (value: number) => string;
  /** Room for the longest label of the vertical axis. */
  labelWidth: number;
  /** Steps of the vertical axis that read well for this unit. */
  steps?: readonly number[];
}

// The chart library is only fetched when a page has a chart that needs it.
const canvas = lazy(
  () => import("./echarts-canvas.tsx"),
  (module) => module.EchartsCanvas,
);

/**
 * A chart over time with one crosshair and one tooltip. The library draws; pointing, keys and words are ours, so the
 * values are reachable with the arrow keys and read out like those of every other control.
 */
export function Plot({
  shape,
  label,
  describe,
  tooltip,
  height = 196,
  onSelect,
}: {
  shape: PlotShape;
  label: string;
  /** One column as a sentence. */
  describe: (index: number) => string;
  tooltip: (index: number) => ReactNode;
  height?: number;
  onSelect?: (index: number) => void;
}) {
  const Canvas = useLoaded(canvas);
  const [measure, width] = useWidth();
  const [area, setArea] = useState<PlotArea | null>(null);
  const [pointed, setPointed] = useState<number | null>(null);
  const count = shape.buckets.length;
  const last = shape.values.findLastIndex((value) => value !== null);
  const [current, setCurrent] = useState<number | null>(null);
  const active = Math.min(current ?? Math.max(0, last), count - 1);
  const shown = pointed !== null && pointed < count ? pointed : null;
  const step = area ? area.width / count : 0;
  const center = (index: number) => (area ? area.left + step * (index + 0.5) : 0);

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    if (!area) return;
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left - area.left;
    setPointed(Math.max(0, Math.min(count - 1, Math.floor(x / step))));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const next = {
      ArrowRight: active + 1,
      ArrowUp: active + 1,
      ArrowLeft: active - 1,
      ArrowDown: active - 1,
      PageUp: active + 7,
      PageDown: active - 7,
      Home: 0,
      End: count - 1,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      const index = Math.max(0, Math.min(count - 1, next));
      setCurrent(index);
      setPointed(index);
    } else if (event.key === "Enter" && onSelect) {
      event.preventDefault();
      onSelect(active);
    }
  };
  return (
    <div
      ref={measure}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemin={1}
      aria-valuemax={count}
      aria-valuenow={active + 1}
      aria-valuetext={describe(active)}
      onKeyDown={onKeyDown}
      onFocus={() => document.documentElement.dataset.input === "keyboard" && setPointed(active)}
      onBlur={() => setPointed(null)}
      onPointerMove={onPointerMove}
      onPointerDown={onPointerMove}
      onPointerLeave={() => setPointed(null)}
      onClick={() => shown !== null && onSelect?.(shown)}
      className={cn("relative w-full touch-pan-y rounded-md", onSelect && "cursor-pointer")}
      style={{ height }}
    >
      {Canvas && width > 0 ? (
        <Canvas shape={shape} width={width} height={height} onLayout={setArea} />
      ) : (
        <div className="hx-skeleton size-full" />
      )}
      {area && shown !== null && (
        <>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute w-px bg-line-strong"
            style={{ left: center(shown), top: area.top, height: area.height }}
          />
          {shape.kind === "line" && typeof shape.values[shown] === "number" && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute size-2.5 -translate-1/2 rounded-full border-2 border-surface"
              style={{ left: center(shown), top: area.at(shape.values[shown]), background: shape.color }}
            />
          )}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 z-10 min-w-32 rounded-md bg-raised px-2.5 py-2 text-xs whitespace-nowrap shadow-layer"
            style={center(shown) > width / 2 ? { right: width - center(shown) + 10 } : { left: center(shown) + 10 }}
          >
            {tooltip(shown)}
          </div>
        </>
      )}
    </div>
  );
}

/** The date, then the values with their names. Values first in weight, because the names are known by then. */
export function TooltipRows({ title, rows }: { title: string; rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <>
      <p className="text-muted">{title}</p>
      <dl className="mt-1 flex flex-col gap-0.5">
        {rows.map(([name, value]) => (
          <div key={name} className="flex justify-between gap-4">
            <dt className="text-muted">{name}</dt>
            <dd className="font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}
