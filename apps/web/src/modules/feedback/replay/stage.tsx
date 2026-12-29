import { Play, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { clock } from "@/components/evidence.tsx";
import { Button } from "@/components/ui/basics.tsx";
import { duration } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import type { Player } from "./player.ts";
import styles from "./replay.module.css";
import { usePlayer } from "./use-player.ts";

/** The recorded page, as large as there is room for. */
export function Stage({
  player,
  expected,
  fullScreen,
  onRetry,
}: {
  player: Player;
  /** Size of the window when it was recorded, to hold the place before the recording has arrived. */
  expected: { width: number; height: number };
  fullScreen: boolean;
  onRetry: () => void;
}) {
  const { phase, playing, waiting, ended, size, error, skipped, duration: length } = usePlayer(player);
  const room = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState<{ width: number; height: number } | null>(null);
  // Someone who opens a link to a moment came to see it, not a button on top of it.
  const [started, setStarted] = useState(() => player.time() > 0);
  if (playing && !started) setStarted(true);

  useEffect(() => (page.current ? player.start(page.current) : undefined), [player]);
  useEffect(() => {
    const element = room.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const box = entry?.contentRect;
      if (box) setSpace({ width: box.width, height: box.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const { width, height } = size ?? expected;
  // A page is not shown larger than it was, except when the whole screen is given to it.
  const fit = space ? Math.min(space.width / width, space.height / height, fullScreen ? 2 : 1) : 0;
  const scale = Math.max(0.05, fit);
  return (
    <div ref={room} className="relative min-h-0 flex-1 overflow-hidden">
      <div
        className={cn("absolute top-1/2 left-1/2 -translate-1/2", phase !== "failed" && "bg-white shadow-control")}
        style={{ width: width * scale, height: height * scale, visibility: space ? "visible" : "hidden" }}
      >
        {/* Nothing in a recording can be focused, clicked or read out as if it were a part of HELIX. */}
        <div
          ref={page}
          inert
          className={cn(styles.page, phase !== "ready" && "invisible")}
          style={{
            width,
            height,
            transform: `translate(-50%, -50%) scale(${scale})`,
            ["--replay-scale" as string]: scale,
          }}
        />
        {phase === "loading" && <PagePlaceholder />}
      </div>
      {phase === "failed" ? (
        <div role="alert" className="absolute inset-0 grid place-items-center p-6 text-center">
          <div className="flex max-w-sm flex-col items-center gap-2">
            <p className="text-base font-medium">This recording cannot be played</p>
            <p className="text-sm text-muted">{error}</p>
            <Button onClick={onRetry} className="mt-1">
              <RotateCcw className="size-3.5" />
              Try again
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          tabIndex={-1}
          aria-label={playing ? "Pause" : ended ? "Play again" : "Play"}
          onClick={player.toggle}
          className="group absolute inset-0 grid cursor-default place-items-center focus-visible:outline-none"
        >
          {!playing && phase === "ready" && (!started || ended) && (
            <span className="grid size-14 animate-fade-in place-items-center rounded-full bg-black/75 text-white shadow-layer transition-transform duration-150 group-hover:scale-105 group-active:scale-95">
              {ended ? <RotateCcw className="size-6" /> : <Play className="size-6 translate-x-0.5 fill-current" />}
            </span>
          )}
        </button>
      )}
      <p
        aria-live="polite"
        className="pointer-events-none absolute inset-x-0 top-3 flex justify-center text-xs font-medium"
      >
        {(waiting || skipped !== null) && phase !== "failed" && (
          <span className="animate-fade-in rounded-full bg-black/75 px-2.5 py-1 text-white">
            {waiting ? "Loading this part" : `Skipped ${duration(skipped ?? 0)} without activity`}
          </span>
        )}
      </p>
      {phase === "ready" && error && (
        <div
          role="alert"
          className="absolute inset-x-0 bottom-3 mx-auto flex w-max max-w-[92%] items-center gap-2.5 rounded-lg bg-raised py-1.5 pr-1.5 pl-3 text-xs shadow-layer"
        >
          <span>
            Only the first {clock(length)} could be loaded. <span className="text-muted">{error}</span>
          </span>
          <Button onClick={onRetry}>Try again</Button>
        </div>
      )}
      {phase === "loading" && (
        <p role="status" className="sr-only">
          Loading the recording
        </p>
      )}
    </div>
  );
}

/** Lines in the shape of some page, on the white of the page that is about to replace them. */
const PagePlaceholder = () => (
  <div aria-hidden="true" className="absolute inset-0 flex flex-col gap-[4%] overflow-hidden bg-white p-[8%]">
    {[40, 90, 78, 84, 30].map((width) => (
      <div key={width} className="hx-skeleton h-[3%] bg-black/8" style={{ width: `${width}%` }} />
    ))}
  </div>
);
