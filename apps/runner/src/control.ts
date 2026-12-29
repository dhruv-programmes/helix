import type { FailureReason } from "@helix/contracts";
import { isRunnerRefused, StaleLease } from "./api.ts";

/**
 * cancel: a person stopped the run. stale: the lease is gone. refused: HELIX no longer accepts this runner.
 * shutdown: this runner is closing. All of them end the job whatever it is doing. A pause only stops the agent.
 */
export type HaltReason = "cancel" | "stale" | "refused" | "shutdown";

export class Halted extends Error {
  constructor(readonly reason: HaltReason) {
    super(`The job was stopped: ${reason}`);
    this.name = "Halted";
  }
}

/** Ends a job as failed, with a reason people can act on. */
export class JobFailure extends Error {
  constructor(
    readonly reason: FailureReason,
    message: string,
    /** Nothing was started, and a runner on another machine may be able to do it. */
    readonly elsewhere = false,
  ) {
    super(message);
    this.name = "JobFailure";
  }
}

export class JobControl {
  private readonly halted = new AbortController();
  private readonly pausing = new AbortController();
  private readonly losing = new AbortController();
  /** Ends whatever the job is doing. */
  readonly signal = this.halted.signal;
  /** Set once nothing may be reported any more. A canceled job still says how it ended. */
  readonly lost = this.losing.signal;
  readonly pauseSignal = this.pausing.signal;

  /** `onRefused` hears of a refused token, which concerns the whole runner and not only this job. */
  constructor(private readonly onRefused: (error: unknown) => void = () => {}) {}

  halt(reason: HaltReason): void {
    this.halted.abort(new Halted(reason));
    if (reason === "stale" || reason === "refused") this.losing.abort(new Halted(reason));
  }

  pause(): void {
    this.pausing.abort();
  }

  /** What a person asked for, as HELIX passes it on with an answer. */
  obey(control: "continue" | "pause" | "cancel"): void {
    if (control === "pause") this.pause();
    if (control === "cancel") this.halt("cancel");
  }

  get haltReason(): HaltReason | null {
    return this.signal.aborted ? (this.signal.reason as Halted).reason : null;
  }

  /** Turns a refusal by the API into a halt, so every part of the job stops for the same reason. */
  async guard<T>(call: Promise<T>): Promise<T> {
    try {
      return await call;
    } catch (error) {
      if (this.isOver(error)) this.lost.throwIfAborted();
      throw error;
    }
  }

  /** Whether this answer means that the job is no longer this runner's to do. If so, everything it does is stopped. */
  isOver(error: unknown): boolean {
    if (isRunnerRefused(error)) {
      this.halt("refused");
      this.onRefused(error);
      return true;
    }
    if (!(error instanceof StaleLease)) return false;
    this.halt("stale");
    return true;
  }
}
