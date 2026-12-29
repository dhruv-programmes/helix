import { ChevronFirst, ChevronLast, Maximize, Minimize, Pause, Play, RotateCcw } from "lucide-react";
import { clock } from "@/components/evidence.tsx";
import { Button, IconButton } from "@/components/ui/basics.tsx";
import { cn } from "@/lib/utils.ts";
import { type Player, SPEEDS } from "./player.ts";
import { type Gap, isProblem, type Mark, type MarkKind, neighbourMark } from "./timeline.ts";
import { MarkIcon } from "./track.tsx";
import { usePlayer, useTime } from "./use-player.ts";

export const speedLabel = (speed: number) => `${speed}×`;
/** One step faster or slower, or round to the slowest when there is no faster one. */
export function changeSpeed(player: Player, step: 1 | -1, round = false): void {
  const at = SPEEDS.indexOf(player.state().speed as (typeof SPEEDS)[number]);
  const next = SPEEDS[at + step] ?? (round ? SPEEDS[0] : undefined);
  if (next) player.setSpeed(next);
}

export function Controls({
  player,
  marks,
  gaps,
  fullScreen,
  onFullScreen,
}: {
  player: Player;
  marks: readonly Mark[];
  gaps: readonly Gap[];
  fullScreen: boolean;
  /** Null where the browser cannot do it, such as on an iPhone. */
  onFullScreen: (() => void) | null;
}) {
  const { phase, playing, ended, speed, skipIdle, duration } = usePlayer(player);
  const disabled = phase === "failed";
  const jump = (step: 1 | -1) => () => {
    const mark = neighbourMark(marks, player.time(), step);
    if (mark) player.seek(mark.at);
  };
  return (
    // A mouse click leaves the focus where it is. Otherwise the space bar would press the same button again instead of
    // playing.
    <fieldset
      aria-label="Playback"
      onMouseDown={(event) => event.preventDefault()}
      className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1.5 pointer-coarse:[&_button]:min-h-10 pointer-coarse:[&_button]:min-w-10"
    >
      <Button
        size="icon"
        variant="primary"
        disabled={disabled}
        aria-label={playing ? "Pause" : ended ? "Play again" : "Play"}
        data-tip={playing ? "Pause" : ended ? "Play again" : "Play"}
        data-shortcut="space"
        onClick={player.toggle}
      >
        {playing ? (
          <Pause className="size-3.5 fill-current" />
        ) : ended ? (
          <RotateCcw className="size-3.5" />
        ) : (
          <Play className="size-3.5 translate-x-px fill-current" />
        )}
      </Button>
      <IconButton label="Previous step" shortcut="comma" disabled={disabled} onClick={jump(-1)}>
        <ChevronFirst />
      </IconButton>
      <IconButton label="Next step" shortcut="." disabled={disabled} onClick={jump(1)}>
        <ChevronLast />
      </IconButton>
      <Clock player={player} duration={duration} />
      <Legend player={player} marks={marks} />
      <div className="ml-auto flex items-center gap-1">
        {gaps.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={skipIdle}
            data-tip="Skip over the parts in which nothing happens"
            onClick={() => player.setSkipIdle(!skipIdle)}
            className="aria-pressed:bg-active aria-pressed:text-ink"
          >
            Skip waits
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Speed ${speedLabel(speed)}`}
          data-tip="Change the speed"
          data-shortcut=">"
          onClick={() => changeSpeed(player, 1, true)}
          className="min-w-10 justify-center tabular-nums"
        >
          {speedLabel(speed)}
        </Button>
        {onFullScreen && (
          <IconButton
            label={fullScreen ? "Leave full screen" : "Full screen"}
            shortcut="f"
            disabled={disabled}
            onClick={onFullScreen}
          >
            {fullScreen ? <Minimize /> : <Maximize />}
          </IconButton>
        )}
      </div>
    </fieldset>
  );
}

function Clock({ player, duration }: { player: Player; duration: number }) {
  const time = useTime(player, 1000);
  return (
    <span className="mx-1.5 shrink-0 text-xs text-subtle tabular-nums">
      <span className="text-ink">{clock(time)}</span> / {clock(duration)}
    </span>
  );
}

const KINDS: { kind: MarkKind; one: string; many: string }[] = [
  { kind: "error", one: "error", many: "errors" },
  { kind: "request", one: "failed request", many: "failed requests" },
  { kind: "navigation", one: "page", many: "pages" },
  { kind: "click", one: "click", many: "clicks" },
  { kind: "comment", one: "comment", many: "comments" },
];
/** Says what the marks mean, and goes to the next one of a kind, round to the first. */
function Legend({ player, marks }: { player: Player; marks: readonly Mark[] }) {
  return (
    <ul
      aria-label="What happened"
      className="order-last flex w-full flex-wrap items-center @2xl/player:order-none @2xl/player:w-auto"
    >
      {KINDS.map(({ kind, one, many }) => {
        const list = marks.filter((mark) => mark.kind === kind);
        if (list.length === 0) return null;
        return (
          <li key={kind}>
            <button
              type="button"
              data-tip={list.length === 1 ? "Go there" : "Go to the next one"}
              onClick={() => {
                const next = neighbourMark(list, player.time(), 1) ?? list[0];
                if (next) player.seek(next.at);
              }}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted transition-colors hover:bg-hover hover:text-ink",
                list.some(isProblem) && "text-ink",
              )}
            >
              <MarkIcon kind={kind} />
              <span>
                <span className="tabular-nums">{list.length}</span> {list.length === 1 ? one : many}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
