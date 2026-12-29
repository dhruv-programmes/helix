import type { Replayer } from "@rrweb/replay";
import type { Hidden, ReplayEvent } from "./events.ts";
import { EVENT } from "./events.ts";
import { loadRecording } from "./load.ts";
import { type Gap, gapAt } from "./timeline.ts";

/*
 * Plays a recording with rrweb. The state lives here, outside React: the position changes with every frame, and only
 * what draws it should follow.
 *
 * What is shown is a stranger's page, so there are three layers between it and HELIX:
 *  1. events.ts removes handlers, addresses, remote styles and scripts from the recording.
 *  2. rrweb rebuilds it in a frame with sandbox="allow-same-origin" and nothing else: no scripts, no forms, no
 *     pop-ups, no navigation of HELIX. rrweb needs the same origin to write into the frame.
 *  3. The frame gets its own Content Security Policy that forbids every request, see LOCKED.
 * It also cannot be reached: no pointer, no focus. The unit tests and a hostile recording in a browser check this.
 */
const LOCKED =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";

export const SPEEDS = [0.5, 1, 2, 4, 8] as const;

export interface PlayerState {
  phase: "loading" | "ready" | "failed";
  /** Why nothing can be played, or, while something can, why the rest of the recording is missing. */
  error: string | null;
  playing: boolean;
  /** At a point that has not arrived yet. Goes on by itself. */
  waiting: boolean;
  ended: boolean;
  duration: number;
  /** True when all of the recording has arrived. */
  complete: boolean;
  speed: number;
  skipIdle: boolean;
  /** Size of the recorded window at this moment. */
  size: { width: number; height: number } | null;
  hidden: Hidden;
  /** Everything that has arrived. A new list when it grows. */
  events: readonly ReplayEvent[];
  /** How much was just skipped, for as long as it is worth saying. */
  skipped: number | null;
}
export type Player = ReturnType<typeof createPlayer>;

const REMEMBERED = "helix.replay";
function remembered(): Pick<PlayerState, "speed" | "skipIdle"> {
  try {
    const { speed, skipIdle } = JSON.parse(localStorage.getItem(REMEMBERED) ?? "{}");
    return { speed: SPEEDS.find((each) => each === speed) ?? 1, skipIdle: skipIdle !== false };
  } catch {
    return { speed: 1, skipIdle: true };
  }
}
function remember({ speed, skipIdle }: PlayerState): void {
  try {
    localStorage.setItem(REMEMBERED, JSON.stringify({ speed, skipIdle }));
  } catch {
    // Storage is blocked. The choice holds until the page closes.
  }
}

export function createPlayer(recording: { durationMs: number; sizeBytes: number; urls: string[] }, startAt: number) {
  let state: PlayerState = {
    phase: "loading",
    error: null,
    playing: false,
    waiting: false,
    ended: false,
    duration: Math.max(1, recording.durationMs),
    complete: false,
    ...remembered(),
    size: null,
    hidden: { masked: false, blocked: false, pictures: false },
    events: [],
    skipped: null,
  };
  let replayer: Replayer | null = null;
  let events: ReplayEvent[] = [];
  let position = startAt;
  /** The first full picture of the page. Before it there is nothing to show. */
  let firstPicture = 0;
  let moved = false;
  let frame = 0;
  let gaps: readonly Gap[] = [];
  /** A wait the person jumped into on purpose. */
  let wanted: Gap | undefined;
  let skipTimer: ReturnType<typeof setTimeout> | undefined;
  const stateListeners = new Set<() => void>();
  const timeListeners = new Set<() => void>();

  const set = (patch: Partial<PlayerState>) => {
    state = { ...state, ...patch };
    for (const listener of stateListeners) listener();
  };
  const tellTime = () => {
    for (const listener of timeListeners) listener();
  };
  const offsetOf = (event: ReplayEvent | undefined) => (event ? event.timestamp - (events[0]?.timestamp ?? 0) : 0);
  const loaded = () => (state.complete ? state.duration : offsetOf(events.at(-1)));
  const schedule = () => {
    frame ||= requestAnimationFrame(tick);
  };

  /** Shows the page as it was at the current position, and goes on from there if it is playing. */
  function render(): void {
    moved = false;
    if (!replayer) return;
    const waiting = !state.complete && position > loaded();
    if (waiting !== state.waiting) set({ waiting });
    const at = Math.max(firstPicture + 1, Math.min(position, loaded()));
    if (state.playing && !waiting) replayer.play(at);
    else replayer.pause(at);
  }

  function tick(): void {
    frame = 0;
    if (moved) render();
    if (!replayer || !state.playing || state.waiting) return;
    position = Math.max(position, Math.min(replayer.getCurrentTime(), state.duration));
    if (state.complete && position >= state.duration) {
      replayer.pause();
      set({ playing: false, ended: true });
    } else if (!state.complete && position >= loaded()) {
      replayer.pause();
      set({ waiting: true });
    } else {
      const gap = state.skipIdle ? gapAt(gaps, position) : undefined;
      if (gap && gap !== wanted && gap.to - position > 600 && gap.to <= loaded()) {
        clearTimeout(skipTimer);
        skipTimer = setTimeout(() => set({ skipped: null }), 1600);
        set({ skipped: gap.to - position });
        position = gap.to;
        moved = true;
      }
      schedule();
    }
    tellTime();
  }

  function seek(to: number): void {
    position = Math.min(Math.max(0, to), state.duration);
    wanted = gapAt(gaps, position);
    moved = true;
    const ended = state.complete && position >= state.duration;
    if (ended !== state.ended || (ended && state.playing)) set({ ended, playing: state.playing && !ended });
    tellTime();
    // Dragging along the timeline asks far more often than there are frames.
    schedule();
  }
  function play(): void {
    if (state.playing || state.phase === "failed") return;
    if (state.ended) position = 0;
    wanted = gapAt(gaps, position);
    moved = true;
    set({ playing: true, ended: false });
    tellTime();
    schedule();
  }
  function pause(): void {
    if (!state.playing) return;
    replayer?.pause();
    set({ playing: false, waiting: false });
    moved = false;
    tellTime();
  }

  function build(module: typeof import("@rrweb/replay"), host: HTMLElement): void {
    const picture = events.find((event) => event.type === EVENT.fullSnapshot);
    if (replayer || !picture || events.length < 2) return;
    firstPicture = offsetOf(picture);
    replayer = new module.Replayer(events as unknown as ConstructorParameters<typeof Replayer>[0], {
      root: host,
      speed: state.speed,
      mouseTail: false,
      // A replayed page may not take the keyboard away from the controls.
      triggerFocus: false,
      showWarning: false,
      showDebug: false,
    });
    const { iframe } = replayer;
    iframe.tabIndex = -1;
    iframe.title = "Recorded page";
    // Belongs to the document, which stays the same one when rrweb rewrites its content.
    const policy = iframe.contentDocument?.createElement("meta");
    if (policy) {
      policy.httpEquiv = "Content-Security-Policy";
      policy.content = LOCKED;
      iframe.contentDocument?.head.append(policy);
    }
    replayer.on("resize", (size) => {
      const { width, height } = size as { width: number; height: number };
      if (width > 0 && height > 0 && (state.size?.width !== width || state.size.height !== height))
        set({ size: { width, height } });
    });
    set({ phase: "ready" });
    moved = true;
    schedule();
  }

  /** Starts loading into an element. Call the result to stop everything. */
  function start(host: HTMLElement): () => void {
    const abort = new AbortController();
    const { signal } = abort;
    events = [];
    let shownAt = 0;
    const module = import("@rrweb/replay");
    // Reported below, together with the recording.
    module.catch(() => {});
    set({ phase: "loading", error: null, playing: false, complete: false, events: [], size: null });

    /** What has arrived is shown a few times a second at most. */
    const show = (hidden: Hidden) => {
      const now = performance.now();
      if (shownAt > 0 && now - shownAt < 400) return;
      shownAt = now;
      set({ events: [...events], hidden, duration: Math.max(state.duration, offsetOf(events.at(-1))) });
    };
    const load = async () => {
      let hidden = state.hidden;
      const loading = loadRecording(
        recording,
        (part) => {
          if (signal.aborted) return;
          hidden = part.hidden;
          for (const event of part.events) {
            events.push(event);
            replayer?.addEvent(event as unknown as Parameters<Replayer["addEvent"]>[0]);
          }
          show(hidden);
          if (state.waiting && offsetOf(events.at(-1)) > position) {
            moved = true;
            schedule();
          }
          if (!replayer) void module.then((ready) => !signal.aborted && build(ready, host));
        },
        signal,
      );
      // Waited for below. Until then a failure would count as one nobody handles.
      loading.catch(() => {});
      const ready = await module.catch(() => {
        throw new Error("The player could not be loaded. Check your connection.");
      });
      await loading;
      if (signal.aborted) return;
      build(ready, host);
      if (!replayer) throw new Error("This recording holds no picture of the page, so there is nothing to show.");
      const duration = Math.max(1, offsetOf(events.at(-1)));
      position = Math.min(position, duration);
      moved = true;
      set({ events: [...events], hidden, duration, complete: true, waiting: false });
      tellTime();
      schedule();
    };
    load().catch((failure: unknown) => {
      if (signal.aborted) return;
      const error = failure instanceof Error ? failure.message : String(failure);
      if (!replayer) return set({ phase: "failed", playing: false, error });
      // What did arrive can still be watched.
      const duration = Math.max(1, offsetOf(events.at(-1)));
      position = Math.min(position, duration);
      moved = true;
      set({ events: [...events], duration, complete: true, waiting: false, error });
      tellTime();
      schedule();
    });
    return () => {
      abort.abort(new DOMException("Closed", "AbortError"));
      cancelAnimationFrame(frame);
      clearTimeout(skipTimer);
      frame = 0;
      replayer?.destroy();
      replayer = null;
    };
  }

  return {
    start,
    play,
    pause,
    toggle: () => (state.playing ? pause() : play()),
    seek,
    setSpeed(speed: number) {
      replayer?.setConfig({ speed });
      set({ speed });
      remember(state);
    },
    setSkipIdle(skipIdle: boolean) {
      wanted = undefined;
      set({ skipIdle });
      remember(state);
    },
    setGaps(next: readonly Gap[]) {
      gaps = next;
    },
    /** Position in milliseconds. Changes with every frame while it plays. */
    time: () => position,
    state: () => state,
    subscribe(listener: () => void) {
      stateListeners.add(listener);
      return () => void stateListeners.delete(listener);
    },
    subscribeTime(listener: () => void) {
      timeListeners.add(listener);
      return () => void timeListeners.delete(listener);
    },
  };
}
