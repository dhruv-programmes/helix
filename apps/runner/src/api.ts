import { setTimeout as delay } from "node:timers/promises";
import {
  apiErrorSchema,
  RUNNER_PREFIX,
  type RunnerBody,
  type RunnerResponse,
  type RunnerRouteName,
  runnerFileRoute,
  runnerRoutes,
} from "@helix/contracts";
import { VERSION } from "./version.ts";

/** The lease is gone: another runner may own the job now, so nothing more may be written to it. */
export class StaleLease extends Error {
  constructor() {
    super("The lease on this job is no longer valid");
    this.name = "StaleLease";
  }
}

/** The server speaks a different version of the protocol, so asking again cannot help. */
const MISMATCH = "version_mismatch";

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiFailure";
  }
}

export interface CallOptions {
  jobId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** How long to keep trying while HELIX is unreachable or answers with a server error. */
  retryForMs?: number;
}

const MAX_BACKOFF_MS = 15_000;

/** Growing pauses with some randomness, so that many runners do not come back at the same moment. */
export const backoff = (attempt: number, baseMs: number): number =>
  Math.min(MAX_BACKOFF_MS, baseMs * 2 ** attempt) * (0.75 + Math.random() / 2);

export class Api {
  constructor(private readonly options: { url: string; token: string; retryMs: number }) {}

  async call<N extends RunnerRouteName>(
    name: N,
    body: RunnerBody<N>,
    options: CallOptions = {},
  ): Promise<RunnerResponse<N>> {
    const path = runnerRoutes[name].path.replace(":jobId", encodeURIComponent(options.jobId ?? ""));
    return this.retrying(options, async () => readAnswer(name, await (await this.post(path, body, options)).text()));
  }

  /** One of the files that belong to a job. */
  async file(jobId: string, fileId: string, leaseToken: string, options: CallOptions = {}): Promise<Buffer> {
    const path = runnerFileRoute.path
      .replace(":jobId", encodeURIComponent(jobId))
      .replace(":fileId", encodeURIComponent(fileId));
    return this.retrying(options, async () =>
      Buffer.from(await (await this.post(path, { leaseToken }, options)).arrayBuffer()),
    );
  }

  private async retrying<T>(options: CallOptions, once: () => Promise<T>): Promise<T> {
    const deadline = performance.now() + (options.retryForMs ?? 0);
    for (let attempt = 0; ; attempt++) {
      try {
        return await once();
      } catch (error) {
        options.signal?.throwIfAborted();
        const wait = backoff(attempt, this.options.retryMs);
        if (!isTransient(error) || performance.now() + wait > deadline) throw error;
        await delay(wait, undefined, options.signal ? { signal: options.signal } : {});
      }
    }
  }

  /** The answer when it is a good one. Its body still has to arrive, within the same time. */
  private async post(
    path: string,
    body: unknown,
    { jobId, signal, timeoutMs = 30_000 }: CallOptions,
  ): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetch(`${this.options.url}${RUNNER_PREFIX}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.options.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      // Following a redirect would carry the token to an address nobody configured.
      redirect: "manual",
    });
    if (response.ok) return response;
    const text = await response.text();
    if (response.status >= 300 && response.status < 400) {
      const target = response.headers.get("location") ?? "another address";
      throw new ApiFailure(
        response.status,
        "redirect",
        `${this.options.url} sends the runner on to ${target}. Set --url to the address HELIX really has`,
      );
    }
    const failure = describeFailure(response.status, text);
    if (failure.code === "stale" || (failure.status === 404 && jobId !== undefined)) throw new StaleLease();
    throw failure;
  }
}

function readAnswer<N extends RunnerRouteName>(name: N, text: string): RunnerResponse<N> {
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    // A proxy or a login page. Reported as a bad gateway, because that is what it is.
    throw new ApiFailure(502, "unknown", "Something other than HELIX answered at this address");
  }
  const parsed = runnerRoutes[name].response.safeParse(answer);
  if (parsed.success) return parsed.data as RunnerResponse<N>;
  throw new ApiFailure(
    200,
    MISMATCH,
    `Runner ${VERSION} does not understand this HELIX server. Install the runner that belongs to the server's version`,
  );
}

function describeFailure(status: number, text: string): ApiFailure {
  try {
    const { error } = apiErrorSchema.parse(JSON.parse(text));
    return new ApiFailure(status, error.code, error.message);
  } catch {
    // A proxy in front of HELIX answers in its own words.
    return new ApiFailure(status, "unknown", `HELIX answered with status ${status}`);
  }
}

/** Worth trying again: no answer at all, or an answer that says "not now". */
export function isTransient(error: unknown): boolean {
  if (error instanceof ApiFailure) return error.status === 429 || error.status >= 500;
  return error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError");
}

/** HELIX does not want this runner, or the two do not understand each other. A person has to do something first. */
export const isRefusal = (error: unknown): boolean =>
  error instanceof ApiFailure && (error.status === 401 || error.status === 403 || error.code === MISMATCH);

/**
 * The token itself is no longer good, because the runner was removed or its token was revoked. Only 401 says so: a 403
 * can come from a proxy that dislikes a single request.
 */
export const isRunnerRefused = (error: unknown): boolean => error instanceof ApiFailure && error.status === 401;

/** What a failed connection means, in words that help. */
export function explainFailure(error: unknown): string {
  if (error instanceof ApiFailure) return error.message;
  if (error instanceof DOMException && error.name === "TimeoutError") return "HELIX did not answer in time";
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return cause instanceof Error
    ? cause.message || String((cause as NodeJS.ErrnoException).code ?? cause.name)
    : String(cause);
}
