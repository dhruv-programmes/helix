/*
 * ObsidianUI Analytics Dashboard, adapted for HELIX. https://www.obsidianui.dev/docs/analytics-dashboard (MIT)
 *
 * The original is one block with demo pull requests. Here its pieces (metric cards, segmented control, sparkline,
 * stacked activity chart, leaderboard, repository card, review row, status pill) take data as props, so the Command
 * Center, Analytics, Development and project pages share them. Numbers roll only when a live value changes.
 */
import { type CSSProperties, type KeyboardEvent, type ReactNode, type Ref, useId } from "react";
import { useRoving } from "@/components/charts/roving.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { DraftIcon, GlobeIcon, LockIcon, MergeIcon, PullRequestIcon, TrendIcon } from "./icons.tsx";
import { NumberAnimation } from "./number-animation.tsx";

/** Wraps a page that uses these parts. `details` docks beside the page, and slides over it when there is little room. */
export function AnalyticsSurface({
  children,
  details,
  className,
  scrollRef,
}: {
  children: ReactNode;
  details?: ReactNode;
  className?: string;
  scrollRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div className={cn("obsidian-analytics-dashboard", className)} data-details={details ? "open" : "closed"}>
      <div
        ref={scrollRef}
        className="obsidian-dashboard-shell-scroll min-h-0 min-w-0 overflow-y-auto overscroll-contain"
      >
        <div className="page-content">{children}</div>
      </div>
      {details}
    </div>
  );
}

/** A number that rolls to its new value when it changes while on screen. It never plays on load. */
export function Digits({
  value,
  className,
  format,
}: {
  value: string | number;
  className?: string;
  format?: (value: number) => string;
}) {
  return (
    <NumberAnimation
      value={value}
      {...(format ? { format } : {})}
      align="end"
      duration={0.35}
      stagger={0.02}
      spins={0}
      className={cn("slot-num", className)}
    />
  );
}

/** Gives these parts their look inside any other page, without the page frame. */
export const Parts = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={cn("obsidian-analytics-dashboard is-inline", className)}>{children}</div>
);

export type SegOption<T extends string> = { id: T; label: ReactNode; count?: number; icon?: ReactNode };
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string;
  options: readonly SegOption<T>[];
  value: T;
  onChange: (next: T) => void;
  className?: string;
}) {
  const index = Math.max(
    0,
    options.findIndex((option) => option.id === value),
  );
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    const next = options[(index + step + options.length) % options.length];
    if (!step || !next) return;
    event.preventDefault();
    onChange(next.id);
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]")[options.indexOf(next)]?.focus();
  }
  return (
    <div
      className={cn("seg", className)}
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      style={{ "--n": options.length, "--idx": index } as CSSProperties}
    >
      <span className="seg-thumb" aria-hidden="true" />
      {options.map((option) => {
        const checked = option.id === value;
        return (
          // biome-ignore lint/a11y/useSemanticElements: a segmented control is one radio group with roving focus
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className="seg-btn"
            onClick={() => onChange(option.id)}
          >
            {option.icon}
            {option.label}
            {option.count !== undefined && <span className="seg-count">{option.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Gaps (null) are left out of the line rather than drawn as zero. */
export function Sparkline({
  data,
  tone = "good",
  width = 132,
  height = 34,
}: {
  data: readonly (number | null)[];
  tone?: "good" | "bad" | "neutral";
  width?: number;
  height?: number;
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const values = data.flatMap((value, i) => (value === null ? [] : [{ value, i }]));
  if (values.length < 2) return <div className="spark" aria-hidden="true" />;
  const min = Math.min(...values.map((point) => point.value));
  const max = Math.max(...values.map((point) => point.value));
  const points = values.map(
    ({ value, i }) =>
      [(i / (data.length - 1)) * width, height - 3 - ((value - min) / (max - min || 1)) * (height - 8)] as const,
  );
  const at = (point: readonly [number, number]) => `${point[0].toFixed(1)} ${point[1].toFixed(1)}`;
  const first = points[0] as readonly [number, number];
  const last = points[points.length - 1] as readonly [number, number];
  const line = `M ${at(first)} ${points
    .slice(1)
    .map((point) => `L ${at(point)}`)
    .join(" ")}`;
  return (
    <svg
      className="spark"
      data-tone={tone}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`g${id}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0.16" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path
        d={`${line} L ${last[0].toFixed(1)} ${height} L ${first[0].toFixed(1)} ${height} Z`}
        fill={`url(#g${id})`}
      />
      <path
        d={line}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export interface Kpi {
  id: string;
  label: string;
  /** Already formatted. "–" when there is nothing to report. */
  value: string | number;
  icon?: ReactNode;
  /** Change against the previous period in percent. Null when there is nothing to compare with. */
  delta?: number | null;
  /** Written instead of the percentage, such as "12 points" for a rate. */
  deltaText?: string;
  lowerIsBetter?: boolean;
  /** More is neither good nor bad, such as issues opened. The change is shown without a colour. */
  neutral?: boolean;
  /** The label is known and the number is on its way: keeps the size of the finished card. */
  loading?: boolean;
  spark?: readonly (number | null)[];
  /** One quiet line under the value: what it means, or how few records it rests on. */
  note?: ReactNode;
}
export function StatGrid({
  children,
  columns = 4,
  label = "Key metrics",
}: {
  children: ReactNode;
  columns?: number;
  label?: string;
}) {
  return (
    <ul className="stats" aria-label={label} style={{ "--stats": columns } as CSSProperties}>
      {children}
    </ul>
  );
}
/** With `onOpen` the whole card leads to the records behind the number. */
export function KpiCard({ kpi, onOpen, href }: { kpi: Kpi; onOpen?: () => void; href?: string }) {
  const { delta } = kpi;
  const good =
    delta === null || delta === undefined || delta === 0 || kpi.neutral
      ? null
      : kpi.lowerIsBetter
        ? delta < 0
        : delta > 0;
  const body = (
    <>
      <span className="stat-label">
        {kpi.icon && <span className="stat-icon [&_svg]:size-3.5">{kpi.icon}</span>}
        {kpi.label}
      </span>
      <span className="stat-row">
        {kpi.loading ? (
          <span className="stat-value flex items-center">
            <span className="hx-skeleton h-4 w-12" />
            <span className="sr-only">Loading</span>
          </span>
        ) : (
          <Digits value={kpi.value} className="stat-value" />
        )}
        {delta !== null && delta !== undefined && (
          <span className="delta" data-good={good ?? undefined} title="Compared with the period before">
            {delta !== 0 && <TrendIcon size={12} strokeWidth={2} down={delta < 0} />}
            {delta === 0 ? "No change" : (kpi.deltaText ?? `${Math.abs(Math.round(delta))}%`)}
          </span>
        )}
      </span>
      {kpi.spark && <Sparkline data={kpi.spark} tone={good === false ? "bad" : good === null ? "neutral" : "good"} />}
      {kpi.note && <span className={cn("block truncate text-2xs text-subtle", kpi.spark && "mt-1.5")}>{kpi.note}</span>}
    </>
  );
  return (
    <li className="flex min-w-0">
      {href ? (
        <Link href={href} className="stat w-full min-w-0">
          {body}
        </Link>
      ) : onOpen ? (
        <button type="button" className="stat w-full min-w-0" onClick={onOpen}>
          {body}
        </button>
      ) : (
        <div className="stat w-full min-w-0">{body}</div>
      )}
    </li>
  );
}

export interface ChartSeries {
  id: string;
  label: string;
  /** Any CSS colour. Use the state tokens. */
  color: string;
  values: readonly number[];
}
function niceCeil(n: number) {
  const step = n <= 10 ? 2 : n <= 40 ? 10 : n <= 120 ? 20 : n <= 400 ? 50 : 10 ** Math.floor(Math.log10(n));
  return Math.max(step, Math.ceil(n / step) * step);
}
/** Stacked bars over time. Every bar is a stop for the arrow keys through `onSelect`. */
export function ActivityChart({
  labels,
  series,
  unit,
  onSelect,
}: {
  labels: readonly string[];
  series: readonly ChartSeries[];
  unit: string;
  onSelect?: (index: number) => void;
}) {
  const totals = labels.map((_, i) => series.reduce((sum, item) => sum + (item.values[i] ?? 0), 0));
  const ceil = niceCeil(Math.max(0, ...totals));
  // Enough labels to read the axis, never so many that they collide.
  const every = Math.max(1, Math.ceil(labels.length / 8));
  const roving = useRoving(labels.length);
  return (
    <figure
      className="chart"
      aria-label={`${unit} per period: ${labels.map((label, i) => `${label} ${totals[i]}`).join(", ")}`}
    >
      <div className="chart-grid" aria-hidden="true">
        {[1, 0.5, 0].map((fraction) => (
          <span key={fraction} data-value={Math.round(ceil * fraction)} />
        ))}
      </div>
      <ol
        className="chart-cols"
        onKeyDown={onSelect && roving.onKeyDown}
        style={
          {
            "--cols": Math.max(1, labels.length),
            gap: labels.length > 20 ? 3 : labels.length > 10 ? 6 : 12,
          } as CSSProperties
        }
      >
        {labels.map((label, i) => (
          <li key={label} className="chart-col" style={{ "--col": i } as CSSProperties}>
            <button
              type="button"
              {...(onSelect ? roving.item(i) : { tabIndex: -1 })}
              disabled={!onSelect}
              onClick={() => onSelect?.(i)}
              className="bar-wrap flex flex-col justify-end self-stretch!"
              data-tip={`${label}: ${
                series
                  .filter((item) => item.values[i])
                  .map((item) => `${item.values[i]} ${item.label.toLowerCase()}`)
                  .join(", ") || `no ${unit.toLowerCase()}`
              }`}
            >
              {/* The whole column is the target, so days with little or nothing can be pointed at too. */}
              <span className="bar" style={{ height: `${((totals[i] ?? 0) / ceil) * 100}%` }}>
                {series.map((item) =>
                  item.values[i] ? (
                    <span
                      key={item.id}
                      className="bar-seg"
                      style={{ flexGrow: item.values[i], "--c": item.color } as CSSProperties}
                    />
                  ) : null,
                )}
              </span>
            </button>
            <span className="chart-label" aria-hidden="true">
              {i % every === 0 ? label : ""}
            </span>
          </li>
        ))}
      </ol>
    </figure>
  );
}
export function Legend({ series }: { series: readonly Pick<ChartSeries, "id" | "label" | "color">[] }) {
  return (
    <ul className="legend">
      {series.map((item) => (
        <li key={item.id}>
          <i style={{ "--c": item.color } as CSSProperties} aria-hidden="true" />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

export interface LeaderRow {
  id: string;
  name: ReactNode;
  mark?: ReactNode;
  color: string;
  /** Drives the bar. */
  value: number;
  valueLabel: ReactNode;
  meta?: ReactNode;
}
export function Leaderboard({ rows }: { rows: readonly LeaderRow[] }) {
  const top = Math.max(1, ...rows.map((row) => row.value));
  return (
    <ol className="leaders">
      {rows.map((row, i) => (
        <li key={row.id} className="leader" style={{ "--row": i, "--c": row.color } as CSSProperties}>
          {row.mark}
          <div className="leader-main">
            <div className="leader-line">
              <span className="leader-name truncate">{row.name}</span>
              <span className="leader-count shrink-0">{row.valueLabel}</span>
            </div>
            <div className="share" aria-hidden="true">
              <span className="share-fill" style={{ "--share": row.value / top } as CSSProperties} />
            </div>
            {row.meta && <div className="leader-meta">{row.meta}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** A titled panel. The one level of boxes on a page; do not nest them. */
export function Card({
  title,
  action,
  children,
  className,
}: {
  title: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <section className={cn("card px-4 pb-3 pt-3.5", className)} aria-labelledby={id}>
      <header className="card-head">
        <h2 id={id} className="card-title">
          {title}
        </h2>
        {action}
      </header>
      {children}
    </section>
  );
}

export type PrKind = "merged" | "review" | "open" | "closed";
const PR_TEXT: Record<PrKind, string> = { merged: "Merged", review: "In review", open: "Open", closed: "Closed" };
const PR_ICON = { merged: MergeIcon, review: DraftIcon, open: PullRequestIcon, closed: PullRequestIcon } as const;
export function StatusPill({ kind, label }: { kind: PrKind; label?: string }) {
  const Icon = PR_ICON[kind];
  return (
    <span className="pill" data-kind={kind}>
      <Icon size={13} strokeWidth={2} />
      {label ?? PR_TEXT[kind]}
    </span>
  );
}
export function DiffStat({ additions, deletions }: { additions: number; deletions: number }) {
  const total = additions + deletions || 1;
  const green = Math.round((additions / total) * 5);
  return (
    <span className="diffstat">
      <span className="diff-add">+{additions}</span>
      <span className="diff-del">−{deletions}</span>
      <span className="diff-blocks" aria-hidden="true">
        {Array.from({ length: 5 }, (_, i) => (
          <i key={i} data-kind={i < green ? "add" : "del"} />
        ))}
      </span>
    </span>
  );
}

export function ReviewRow({
  kind,
  label,
  title,
  meta,
  additions,
  deletions,
  selected,
  preview,
  onOpen,
  action,
}: {
  kind: PrKind;
  /** Says it more exactly than the kind does, such as "Approved". */
  label?: string;
  title: ReactNode;
  meta: ReactNode;
  additions: number;
  deletions: number;
  selected: boolean;
  /** Hover preview key, "pull_request:pul_…". */
  preview?: string;
  onOpen: () => void;
  action?: ReactNode;
}) {
  return (
    <li className="review-row relative" data-selected={selected}>
      <div className="review-main">
        <button
          type="button"
          className="pr-title block max-w-full text-left after:absolute after:inset-0"
          data-obj={preview}
          aria-pressed={selected}
          onClick={onOpen}
        >
          {title}
        </button>
        <div className="review-meta">{meta}</div>
      </div>
      <DiffStat additions={additions} deletions={deletions} />
      <StatusPill kind={kind} {...(label ? { label } : {})} />
      {action && <span className="relative">{action}</span>}
    </li>
  );
}

export function RepoCard({
  name,
  icon,
  isPrivate,
  description,
  activity,
  activityLabel,
  foot,
  preview,
  onOpen,
}: {
  name: string;
  /** Replaces the lock or globe when it is not known who can see the repository. */
  icon?: ReactNode;
  isPrivate: boolean;
  description: ReactNode;
  activity: readonly number[];
  activityLabel: string;
  foot: ReactNode;
  preview?: string;
  onOpen: () => void;
}) {
  const slash = name.indexOf("/");
  const peak = Math.max(1, ...activity);
  const Visibility = isPrivate ? LockIcon : GlobeIcon;
  return (
    <li className="card repo relative">
      <div className="repo-head">
        {icon ?? <Visibility size={14} strokeWidth={1.8} className="repo-vis-icon" />}
        <h2 className="repo-name">
          <button type="button" className="after:absolute after:inset-0" data-obj={preview} onClick={onOpen}>
            {slash >= 0 && <span className="repo-org">{name.slice(0, slash + 1)}</span>}
            {name.slice(slash + 1)}
          </button>
        </h2>
      </div>
      <div className="repo-desc min-h-0!">{description}</div>
      <div className="mini-bars" role="img" aria-label={activityLabel}>
        {activity.map((value, i) => (
          <span key={i} style={{ "--h": value / peak, "--bar": i } as CSSProperties} />
        ))}
      </div>
      <div className="repo-foot">{foot}</div>
    </li>
  );
}
