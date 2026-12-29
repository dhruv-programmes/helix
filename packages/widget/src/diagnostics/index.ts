import type { CapturedDiagnostic, EnvironmentInfo } from "@helix/contracts";
import type { Client } from "../client.ts";
import { INGEST_LIMITS } from "../constants.ts";
import { cleanups, guard, type Report } from "../guard.ts";
import type { Privacy } from "../privacy.ts";
import type { PublicConfig } from "../types.ts";
import { startActivity } from "./activity.ts";
import { startConsole } from "./console.ts";
import { startExceptions } from "./exceptions.ts";
import { startNetwork } from "./network.ts";
import { createRing } from "./ring.ts";

interface DiagnosticsOptions {
  config: PublicConfig;
  privacy: Privacy;
  client: Client;
  environment: () => EnvironmentInfo;
  context: () => Record<string, unknown>;
  errorSampleRate: number;
  report: Report;
}

/** Starts only what the application's configuration allows. Nothing leaves the page here except errors. */
export function startDiagnostics(options: DiagnosticsOptions) {
  const { config, privacy, client, environment, context, errorSampleRate, report } = options;
  const logs = createRing<CapturedDiagnostic>(200);
  const requests = createRing<CapturedDiagnostic>(100);
  const activity = createRing<CapturedDiagnostic>(50);
  const errors = createRing<CapturedDiagnostic>(20);
  const rings = [logs, requests, activity, errors];
  const clear = () => {
    for (const ring of rings) ring.clear();
  };
  const stop = cleanups(report);
  // Runs last, when nothing writes any more.
  stop.add(clear);
  let captureException: ((error: unknown, handled: boolean, extra?: Record<string, unknown>) => void) | null = null;

  // Each one starts on its own: a page that freezes `console`, say, still gets the others.
  const start = (enabled: boolean, begin: () => () => void) => {
    if (enabled) guard(report, () => stop.add(begin()))();
  };
  start(config.captureConsole, () => startConsole(logs, report));
  start(config.captureNetwork, () =>
    startNetwork({
      ring: requests,
      isOwnRequest: client.isOwnRequest,
      keepQueryParams: privacy.keepQueryParams,
      report,
    }),
  );
  start(config.captureExceptions, () => {
    const exceptions = startExceptions({
      ring: errors,
      environment,
      context,
      send: client.sendErrors,
      sampled: Math.random() < errorSampleRate,
      report,
    });
    captureException = exceptions.capture;
    return exceptions.stop;
  });
  // There is no separate switch for clicks: an application that turned everything else off gets none.
  start(config.captureConsole || config.captureNetwork || config.captureExceptions, () =>
    startActivity({ ring: activity, privacy, report }),
  );

  return {
    /** Oldest first, copied, so what a person reviews is exactly what is sent. */
    snapshot: (): CapturedDiagnostic[] =>
      rings
        .flatMap((ring) => ring.items().map((item) => ({ ...item })))
        .sort((a, b) => a.at - b.at)
        .slice(-INGEST_LIMITS.diagnostics),
    captureException: (error: unknown, extra?: Record<string, unknown>) => captureException?.(error, true, extra),
    clear,
    stop: stop.run,
  };
}
export type Diagnostics = ReturnType<typeof startDiagnostics>;
