import { MessageSquare } from "lucide-react";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { clock } from "@/components/evidence.tsx";
import { cn } from "@/lib/utils.ts";
import type { Player } from "./player.ts";
import { type Gap, type Mark, type MarkKind, markNear } from "./timeline.ts";
import { usePlayer, useTime } from "./use-player.ts";

/** Problems are red and sit on top, so a click that caused one stays visible below it. */
const LANE: Record<MarkKind, string> = { error: "top-0", request: "top-0", navigation: "", click: "", comment: "" };
export function MarkIcon({ kind, className }: { kind: MarkKind; className?: string }) {
  if (kind === "comment") return <MessageSquare aria-hidden="true" className={cn("size-3 fill-raised", className)} />;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block shrink-0",
        kind === "error" && "size-2 rounded-full bg-bad",
        kind === "request" && "size-2 rotate-45 rounded-[1.5px] border-[1.5px] border-bad bg-canvas",
        kind === "navigation" && "h-2.5 w-0.5 rounded-full bg-muted",
        kind === "click" && "size-1.5 rounded-full bg-muted",
        className,
      )}
    />
  );
}

/**
 * The recording at a glance, and the way to move in it. For the keyboard it is one slider; the marks are reached with
 * the keys for the next and the previous step.
 */
export function Track({
  player,
  marks,
  bars,
  gaps,
}: {
  player: Player;
  marks: readonly Mark[];
  bars: readonly number[];
  gaps: readonly Gap[];
}) {
  const { duration, phase, events, complete, skipIdle } = usePlayer(player);
  const seconds = useTime(player, 1000);
  const track = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ time: number; mark: Mark | undefined } | null>(null);
  const disabled = phase === "failed";

  // The line follows every frame. That must not render anything.
  useEffect(() => {
    const move = () => {
      const { duration } = player.state();
      track.current?.style.setProperty("--at", String(Math.min(1, player.time() / duration)));
    };
    move();
    const stops = [player.subscribeTime(move), player.subscribe(move)];
    return () => {
      for (const stop of stops) stop();
    };
  }, [player]);

  /** What the pointer is over: a mark within a few pixels, or a plain moment. */
  const under = (event: PointerEvent) => {
    const box = track.current?.getBoundingClientRect();
    if (!box?.width) return { time: 0, mark: undefined };
    const time = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * duration;
    const mark = markNear(marks, time, ((event.pointerType === "touch" ? 12 : 5) / box.width) * duration);
    return { time: mark?.at ?? time, mark };
  };
  const percent = (time: number) => `${(time / duration) * 100}%`;
  const last = events.at(-1);
  const loadedTo = complete || !last ? 1 : (last.timestamp - (events[0]?.timestamp ?? 0)) / duration;

  return (
    <div className="relative">
      <div
        ref={track}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label="Position"
        aria-disabled={disabled}
        aria-valuemin={0}
        aria-valuemax={Math.floor(duration / 1000)}
        aria-valuenow={Math.min(Math.floor(seconds / 1000), Math.floor(duration / 1000))}
        aria-valuetext={`${clock(seconds)} of ${clock(duration)}`}
        onPointerDown={(event) => {
          if (disabled || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          player.seek(under(event).time);
        }}
        onPointerMove={(event) => {
          if (disabled) return;
          const now = under(event);
          setHover(now);
          if (event.currentTarget.hasPointerCapture(event.pointerId)) player.seek(now.time);
        }}
        onPointerLeave={() => setHover(null)}
        className="relative h-12 cursor-pointer touch-none rounded-sm focus-visible:outline-offset-4 aria-disabled:cursor-default aria-disabled:opacity-40"
      >
        {/* Waits. Hatched, because the bars there are empty and could be mistaken for missing data. */}
        {gaps.map((gap) => (
          <span
            key={gap.from}
            aria-hidden="true"
            className={cn(
              "absolute bottom-0 h-[22px] bg-[repeating-linear-gradient(135deg,var(--hx-line-strong)_0_1px,transparent_1px_5px)]",
              !skipIdle && "opacity-50",
            )}
            style={{ left: percent(gap.from), width: percent(gap.to - gap.from) }}
          />
        ))}
        <Bars bars={bars} className="text-line-strong" />
        <div className="absolute inset-x-0 bottom-0 h-[22px] [clip-path:inset(0_calc(100%-var(--at)*100%)_0_0)]">
          <Bars bars={bars} className="text-muted" />
        </div>
        <div className="absolute inset-x-0 bottom-0 h-px bg-line-strong" />
        {loadedTo < 1 && (
          <div
            className="absolute right-0 bottom-0 h-px bg-surface"
            style={{ left: `${Math.max(0, loadedTo) * 100}%` }}
          />
        )}
        {marks.map((mark) => (
          <span
            key={mark.id}
            className={cn(
              "absolute grid h-3 -translate-x-1/2 place-items-center",
              LANE[mark.kind] || "top-3",
              hover?.mark?.id === mark.id && "scale-140",
            )}
            style={{ left: percent(mark.at) }}
          >
            <MarkIcon kind={mark.kind} />
          </span>
        ))}
        {hover && (
          <span
            aria-hidden="true"
            className="absolute top-0 bottom-0 w-px -translate-x-1/2 bg-faint"
            style={{ left: percent(hover.time) }}
          />
        )}
        <span
          aria-hidden="true"
          className="absolute top-0 bottom-0 left-[calc(var(--at)*100%)] w-0.5 -translate-x-1/2 rounded-full bg-ink before:absolute before:-bottom-1 before:left-1/2 before:size-2.5 before:-translate-x-1/2 before:rounded-full before:bg-ink"
        />
      </div>
      {hover && <Tip at={hover.time / duration} time={hover.time} mark={hover.mark} />}
    </div>
  );
}

function Bars({ bars, className }: { bars: readonly number[]; className: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${Math.max(1, bars.length)} 1`}
      preserveAspectRatio="none"
      className={cn("pointer-events-none absolute inset-x-0 bottom-0 h-[22px] w-full", className)}
    >
      <path
        fill="currentColor"
        d={bars
          .map((value, i) => (value > 0 ? `M${i + 0.15} 1V${(1 - Math.max(0.08, value)).toFixed(3)}h.7V1z` : ""))
          .join("")}
      />
    </svg>
  );
}

/** Stays inside the track at both ends by leaning away from them. */
function Tip({ at, time, mark }: { at: number; time: number; mark: Mark | undefined }) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute bottom-full z-10 mb-1.5 max-w-[min(320px,80%)] rounded-md bg-ink px-2 py-1 text-xs text-invert shadow-layer"
      style={{ left: `${at * 100}%`, transform: `translateX(-${at * 100}%)` }}
    >
      <span className="flex items-baseline gap-2">
        <span className="shrink-0 tabular-nums opacity-70">{clock(time)}</span>
        {mark && <span className="line-clamp-3 [overflow-wrap:anywhere]">{mark.label}</span>}
      </span>
    </div>
  );
}
