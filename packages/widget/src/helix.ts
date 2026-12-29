import type { Chunks } from "./chunks.ts";
import { createClient } from "./client.ts";
import { type Diagnostics, startDiagnostics } from "./diagnostics/index.ts";
import { readEnvironment } from "./environment.ts";
import { cleanups, guard, type Report } from "./guard.ts";
import { optedOutOfTracking, resolvePrivacy } from "./privacy.ts";
import { createRecordingControl, type RecordingControl } from "./recording/control.ts";
import { STRINGS } from "./strings.ts";
import { contextDiagnostic } from "./submission.ts";
import type { Helix, HelixEvents, HelixOptions, HelixUser, OpenOptions, PublicConfig, Snapshot } from "./types.ts";
import { createPanel, type Panel } from "./ui/panel.ts";
import { createShell, type Shell } from "./ui/shell.ts";

/** Calls made before the configuration arrived. A page that never reaches HELIX must not collect them forever. */
const MAX_WAITING = 50;

type Emit = <E extends keyof HelixEvents>(event: E, detail: HelixEvents[E]) => void;

/** The running widget, once the server has said how it is configured. */
interface Running {
  shell: Shell;
  diagnostics: Diagnostics;
  recording: RecordingControl | null;
  config: PublicConfig;
  panel: () => Panel;
}

function createInstance(options: HelixOptions, host: string, chunks: Chunks, emit: Emit, report: Report) {
  const client = createClient(host, options.key);
  const stop = cleanups(report);
  const context: Record<string, unknown> = {};
  let user: HelixUser | null = options.user ?? null;
  let state: "loading" | "ready" | "failed" | "destroyed" = "loading";
  let running: Running | null = null;
  let waiting: ((app: Running) => void)[] = [];

  function run(config: PublicConfig): Running {
    const strings = { ...STRINGS, ...options.strings };
    const privacy = resolvePrivacy(config.privacy);
    const environment = () => readEnvironment(options, privacy.keepQueryParams);
    let panel: Panel | null = null;

    const diagnostics = startDiagnostics({
      config,
      privacy,
      client,
      environment,
      context: () => context,
      errorSampleRate: options.errorSampleRate ?? 1,
      report,
    });
    stop.add(diagnostics.stop);

    const mayRecord = config.recording !== "off" && privacy.canRecord && !optedOutOfTracking();
    const recording = mayRecord
      ? createRecordingControl({
          load: chunks.recorder,
          privacy,
          report,
          onChange: (failed) => {
            shell.setRecording(config.recording === "ask" && recording?.since() != null);
            panel?.renderRecording(failed);
          },
        })
      : null;

    const togglePanel = (byKeyboard: boolean) => {
      const current = openPanel();
      if (current.isOpen()) current.close(byKeyboard);
      else current.open({}, byKeyboard);
    };
    const shell: Shell = createShell({
      config,
      strings,
      english: !options.strings,
      hidden: options.trigger === "hidden",
      nonce: options.nonce,
      onLaunch: togglePanel,
      report,
    });
    stop.add(shell.destroy);
    if (recording) stop.add(recording.stop);

    /** Built on first use, so a page where nobody opens the widget only pays for the button. */
    const openPanel = (): Panel => {
      if (panel) return panel;
      panel = createPanel({
        shell,
        config,
        strings,
        options,
        loadCapture: chunks.capture,
        recording,
        takeSnapshot: (): Snapshot => ({
          environment: environment(),
          user,
          diagnostics: diagnostics.snapshot(),
          context: contextDiagnostic(context),
        }),
        send: client.sendFeedback,
        onOpen: (kind) => emit("open", { kind }),
        onClose: () => emit("close", {}),
        onSubmitted: (result) => emit("submitted", result),
        report,
      });
      stop.add(panel.destroy);
      return panel;
    };

    if (config.recording === "always") recording?.start();
    return { shell, diagnostics, recording, config, panel: openPanel };
  }

  async function load() {
    state = "loading";
    try {
      const { config } = await client.getConfig();
      if (state !== "loading") return;
      running = run(config);
      state = "ready";
    } catch (error) {
      if (state !== "loading") return;
      state = "failed";
      waiting = [];
      stop.run();
      console.warn(`[Helix] The widget is not available: ${(error as Error).message}`);
      report(error);
      return;
    }
    for (const call of waiting.splice(0)) guard(report, call)(running);
  }

  /** Runs now, or as soon as the configuration is known. */
  function whenReady(call: (app: Running) => void) {
    if (running) call(running);
    else if (state === "loading" && waiting.length < MAX_WAITING) waiting.push(call);
  }

  load();

  return {
    open(request?: OpenOptions) {
      // The page asked for the widget, so an earlier failure to load is worth another try.
      if (state === "failed") load();
      whenReady((app) => app.panel().open(request));
    },
    close: () => whenReady((app) => app.panel().close(false)),
    identify: (next: HelixUser | null) => {
      const before = user?.id ?? user?.email;
      user = next;
      // What the person before did must not go out with the report of the next one.
      if (before && before !== (next?.id ?? next?.email))
        whenReady(({ diagnostics, recording, config }) => {
          diagnostics.clear();
          if (recording?.since() == null) return;
          recording.stop();
          if (config.recording === "always") recording.start();
        });
    },
    captureException: (error: unknown, extra?: Record<string, unknown>) =>
      whenReady((app) => app.diagnostics.captureException(error, extra)),
    addContext: (facts: Record<string, unknown>) => {
      for (const [name, value] of Object.entries(facts)) {
        if (value === undefined) delete context[name];
        else context[name] = value;
      }
    },
    startRecording: () =>
      whenReady((app) => {
        // Only the person can agree to a recording. The page can bring up the question, not answer it.
        if (app.config.recording === "ask") app.panel().open();
        else app.recording?.start();
      }),
    stopRecording: () => whenReady((app) => app.recording?.stop()),
    destroy() {
      state = "destroyed";
      waiting = [];
      running = null;
      stop.run();
    },
  };
}

export function createHelix(chunks: Chunks): Helix {
  const listeners = new Map<string, Set<(detail: never) => void>>();
  let instance: ReturnType<typeof createInstance> | null = null;
  /** True while listeners hear about an error, so one that fails itself cannot start a loop. */
  let reporting = false;

  const emit: Emit = (event, detail) => {
    for (const listener of [...(listeners.get(event) ?? [])]) {
      guard(report, listener as (value: typeof detail) => void)(detail);
    }
  };
  const report: Report = (error) => {
    if (reporting) return;
    reporting = true;
    emit("error", { error });
    reporting = false;
  };
  const call = guard.bind(null, report) as <A extends unknown[]>(fn: (...args: A) => unknown) => (...args: A) => void;

  return {
    init: call((options: HelixOptions) => {
      // Importing and calling this on a server does nothing.
      if (typeof window === "undefined" || instance) return;
      if (!options?.key || !options.host) {
        console.warn("[Helix] init needs a key and a host");
        return;
      }
      instance = createInstance(options, options.host, chunks, emit, report);
    }),
    open: call((options?: OpenOptions) => instance?.open(options)),
    close: call(() => instance?.close()),
    identify: call((user: HelixUser | null) => instance?.identify(user)),
    captureException: call((error: unknown, options?: { extra?: Record<string, unknown> }) =>
      instance?.captureException(error, options?.extra),
    ),
    addContext: call((context: Record<string, unknown>) => instance?.addContext(context)),
    startRecording: call(() => instance?.startRecording()),
    stopRecording: call(() => instance?.stopRecording()),
    on(event, listener) {
      const set = listeners.get(event) ?? new Set();
      listeners.set(event, set.add(listener));
      return () => set.delete(listener);
    },
    destroy: call(() => {
      instance?.destroy();
      instance = null;
    }),
  };
}
