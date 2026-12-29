import type { ExecutionEvent } from "@helix/contracts";
import { type Api, explainFailure, isTransient } from "./api.ts";
import type { JobControl } from "./control.ts";
import type { Logger } from "./log.ts";
import type { Redactor } from "./redact.ts";
import { capped, clip, firstLine, mapStrings, storable } from "./text.ts";

/** Kept well under the API's request limit, because a batch is sent as one body. */
const MAX_BATCH_BYTES = 1024 * 1024;
const MAX_BATCH_EVENTS = 200;
const MAX_DETAIL = 16_000;
/** Raw output streamed per job. Results keep their own tail, so nothing important depends on this. */
const MAX_STREAMED = 1024 * 1024;
/** What may wait in memory while HELIX is unreachable. */
const MAX_WAITING = 4000;

export type EventInput = Pick<ExecutionEvent, "kind" | "title"> &
  Partial<Pick<ExecutionEvent, "level" | "detail" | "data">> & {
    /** One line saying what is happening now. Always tied to an event, so it is never invented. */
    activity?: string;
  };

export interface EventStreamOptions {
  api: Api;
  jobId: string;
  leaseToken: string;
  control: JobControl;
  redactor: Redactor;
  log: Logger;
  intervalMs: number;
  /** Continues the numbering of an earlier job for the same execution. */
  firstSeq: number;
}

/** Ordered, batched and retried delivery of what happened. */
export class EventStream {
  private waiting: ExecutionEvent[] = [];
  private lines: { kind: "log" | "check"; title: string | null; data: Record<string, unknown>; text: string[] } | null =
    null;
  private streamed = 0;
  private dropped = 0;
  private activity: string | null = null;
  private sessionRef: string | null = null;
  private timer: NodeJS.Timeout | undefined;
  private sending: Promise<void> = Promise.resolve();
  nextSeq: number;

  constructor(private readonly options: EventStreamOptions) {
    this.nextSeq = options.firstSeq;
  }

  emit(input: EventInput): number {
    this.closeLines();
    return this.add(input);
  }

  /** Takes back an event that was not sent yet, when a later one says the same and more. */
  retract(seq: number): void {
    this.waiting = this.waiting.filter((event) => event.seq !== seq);
  }

  /** Raw output. Lines that arrive close together become one event. */
  output(
    line: string,
    source: { kind: "log" } | { kind: "check"; title: string; data: Record<string, unknown> },
  ): void {
    if (this.streamed > MAX_STREAMED) return;
    this.streamed += line.length + 1;
    const title = source.kind === "check" ? source.title : null;
    if (this.lines && (this.lines.kind !== source.kind || this.lines.title !== title)) this.closeLines();
    this.lines ??= { kind: source.kind, title, data: source.kind === "check" ? source.data : {}, text: [] };
    this.lines.text.push(line);
    if (this.streamed > MAX_STREAMED) {
      this.closeLines();
      this.add({ kind: "log", title: "This run printed a lot. Further raw output is not shown" });
    }
    this.schedule();
  }

  set session(id: string) {
    this.sessionRef = clip(id, 200);
  }

  private closeLines(): void {
    const lines = this.lines;
    this.lines = null;
    const text = lines?.text.join("\n").trim();
    if (!lines || !text) return;
    const title = lines.title ?? firstLine(text);
    this.add({ kind: lines.kind, title, detail: text === title ? null : text, data: lines.data });
  }

  private add(input: EventInput): number {
    const { redactor } = this.options;
    const seq = this.nextSeq++;
    this.waiting.push({
      seq,
      kind: input.kind,
      level: input.level ?? "info",
      title: clip(storable(redactor.text(input.title)), 300),
      detail: input.detail ? storable(capped(redactor.text(input.detail), MAX_DETAIL)) : null,
      data: mapStrings(input.data ?? {}, (text) => storable(clip(redactor.text(text), 2000))) as Record<
        string,
        unknown
      >,
      at: new Date().toISOString(),
    });
    if (input.activity) this.activity = clip(storable(redactor.text(input.activity)), 300);
    if (this.waiting.length > MAX_WAITING) {
      // The start says what was attempted and the end says how it went, so the middle goes first.
      const middle = Math.floor(MAX_WAITING / 2);
      this.dropped += this.waiting.splice(middle, MAX_WAITING / 4).length;
    }
    this.schedule();
    return seq;
  }

  private schedule(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      // Only a lost lease rejects, and that already stops the job.
      this.flush().catch(() => {});
    }, this.options.intervalMs);
  }

  /** Sends everything recorded so far. Batches never overlap, so order holds. Rejects only when the lease is lost. */
  flush(): Promise<void> {
    this.closeLines();
    this.sending = this.sending.then(() => this.send());
    return this.sending;
  }

  private async send(): Promise<void> {
    const { api, jobId, leaseToken, control, log } = this.options;
    if (this.dropped > 0) {
      const count = this.dropped;
      this.dropped = 0;
      this.add({ kind: "log", level: "warn", title: `${count} events were left out while HELIX was unreachable` });
    }
    while (this.waiting.length > 0) {
      const batch = this.takeBatch();
      const { activity, sessionRef } = this;
      try {
        const options = { jobId, signal: control.lost, retryForMs: 10 * 60_000 };
        const body = { leaseToken, events: batch, activity, sessionRef };
        const answer = await control.guard(api.call("events", body, options));
        control.obey(answer.control);
      } catch (error) {
        control.lost.throwIfAborted();
        log.warn(`${batch.length} events were not delivered: ${explainFailure(error)}`);
        if (!isTransient(error)) continue;
        // Sending twice is harmless, because the API ignores numbers it already has.
        this.waiting.unshift(...batch);
        return;
      }
    }
  }

  private takeBatch(): ExecutionEvent[] {
    let bytes = 0;
    let count = 0;
    for (const event of this.waiting.slice(0, MAX_BATCH_EVENTS)) {
      bytes += Buffer.byteLength(JSON.stringify(event));
      if (count > 0 && bytes > MAX_BATCH_BYTES) break;
      count++;
    }
    return this.waiting.splice(0, count);
  }

  close(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
