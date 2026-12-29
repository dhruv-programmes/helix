import type { CustomSeriesRenderItemAPI, CustomSeriesRenderItemParams, CustomSeriesRenderItemReturn } from "echarts";
import { CustomChart, LineChart } from "echarts/charts";
import { GridComponent } from "echarts/components";
import { type EChartsCoreOption, type EChartsType, init, use } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { resolveColor } from "./colors.ts";
import type { PlotArea, PlotShape } from "./plot.tsx";

/* This file is loaded on demand: importing it brings in the chart library, and only the parts named here. */
use([LineChart, CustomChart, GridComponent, SVGRenderer]);

/** The theme is a class on the page. Colours are read again whenever it changes. */
function useThemeVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const observer = new MutationObserver(() => setVersion((n) => n + 1));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-accent"],
    });
    return () => observer.disconnect();
  }, []);
  return version;
}

const TOP = 10;
const BOTTOM = 24;
export function EchartsCanvas({
  shape,
  width,
  height,
  onLayout,
}: {
  shape: PlotShape;
  width: number;
  height: number;
  onLayout: (area: PlotArea) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsType | null>(null);
  const theme = useThemeVersion();

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    // The size is always given, so the library never has to measure an element that is not laid out yet.
    chart.current = init(element, null, { renderer: "svg", width: 1, height: 1 });
    return () => {
      chart.current?.dispose();
      chart.current = null;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the theme decides what the colours resolve to
  useLayoutEffect(() => {
    const view = chart.current;
    const element = host.current;
    if (!view || !element) return;
    view.resize({ width, height, silent: true });
    view.setOption(optionOf(shape, element, width), { notMerge: true });
    const at = (value: number) => view.convertToPixel({ yAxisIndex: 0 }, value) as unknown as number;
    onLayout({ left: shape.labelWidth, width: width - shape.labelWidth, top: TOP, height: height - TOP - BOTTOM, at });
  }, [shape, width, height, theme, onLayout]);

  return <div ref={host} aria-hidden="true" className="absolute inset-0 overflow-hidden" />;
}

function optionOf(shape: PlotShape, element: HTMLElement, width: number): EChartsCoreOption {
  const colour = (css: string) => resolveColor(css, element);
  const [mark, line, text, surface] = [
    colour(shape.color),
    colour("var(--hx-line)"),
    colour("var(--hx-subtle)"),
    colour("var(--hx-surface)"),
  ];
  const top = Math.max(1, ...shape.values.map((v) => v ?? 0), ...(shape.upper ?? []).map((v) => v ?? 0));
  // At most four steps, from a list of round ones, so "0, 2 d, 4 d" and never "0, 37 h, 74 h".
  const interval = shape.steps?.find((step) => top / step <= 4) ?? undefined;
  const wide = Math.max(1, Math.ceil(shape.buckets.length / Math.max(2, Math.floor((width - shape.labelWidth) / 72))));
  return {
    animation: false,
    textStyle: { fontFamily: getComputedStyle(element).fontFamily },
    grid: { left: shape.labelWidth, right: 0, top: TOP, bottom: BOTTOM, containLabel: false },
    xAxis: {
      type: "category",
      data: shape.buckets.map((bucket) => bucket.label),
      boundaryGap: true,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: line } },
      axisLabel: { color: text, fontSize: 11, interval: wide - 1, margin: 9 },
    },
    yAxis: {
      type: "value",
      min: 0,
      ...(interval ? { interval, max: Math.ceil(top / interval) * interval } : { splitNumber: 3, minInterval: 1 }),
      axisLabel: { color: text, fontSize: 11, align: "left", margin: shape.labelWidth, formatter: shape.format },
      splitLine: { lineStyle: { color: line } },
    },
    series: [
      shape.kind === "line"
        ? {
            type: "line",
            data: [...shape.values],
            showSymbol: false,
            connectNulls: false,
            silent: true,
            lineStyle: { color: mark, width: 2 },
            itemStyle: { color: mark },
          }
        : {
            type: "custom",
            silent: true,
            data: shape.values.map((value, i) => [i, value, shape.upper?.[i] ?? value]),
            encode: { x: 0, y: [1, 2] },
            renderItem: (_params: CustomSeriesRenderItemParams, api: CustomSeriesRenderItemAPI) =>
              stem(api, mark, surface),
          },
    ],
  };
}
/** A dot with a stem above it. A day with one record has no spread, so it has no stem. */
function stem(api: CustomSeriesRenderItemAPI, mark: string, surface: string): CustomSeriesRenderItemReturn {
  const [index, low, high] = [api.value(0), api.value(1) as number, api.value(2) as number];
  if (Number.isNaN(low)) return null;
  const [x = 0, y = 0] = api.coord([index, low]);
  const [, end = 0] = api.coord([index, high]);
  return {
    type: "group",
    children: [
      ...(y - end > 5
        ? ([
            {
              type: "line",
              shape: { x1: x, y1: y, x2: x, y2: end },
              style: { stroke: mark, lineWidth: 2, opacity: 0.4 },
            },
            {
              type: "line",
              shape: { x1: x - 3, y1: end, x2: x + 3, y2: end },
              style: { stroke: mark, lineWidth: 2, opacity: 0.4 },
            },
          ] as const)
        : []),
      { type: "circle", shape: { cx: x, cy: y, r: 4 }, style: { fill: mark, stroke: surface, lineWidth: 1.5 } },
    ],
  };
}
