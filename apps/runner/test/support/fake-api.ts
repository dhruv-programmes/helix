import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  type ExecutionEvent,
  RUNNER_PREFIX,
  type RunnerJob,
  type RunnerRouteName,
  type RunnerRoutes,
  runnerJobSchema,
  runnerRoutes,
} from "@helix/contracts";
import type { z } from "zod";

type Body<N extends RunnerRouteName> = z.output<RunnerRoutes[N]["body"]>;

export interface JobRecord {
  job: RunnerJob;
  control: "continue" | "pause" | "cancel";
  /** The lease went to someone else, so every call is answered with 409. */
  stale: boolean;
  started: string[];
  events: ExecutionEvent[];
  activities: (string | null)[];
  sessionRef: string | null;
  proposals: Body<"proposal">[];
  checks: Body<"checks">[];
  finish: Body<"finish"> | null;
  calls: RunnerRouteName[];
}

/** The API side of the runner protocol, written from the contract. Every body has to pass the contract's schema. */
export class FakeApi {
  readonly token = "hlx_run_test-token-0123456789abcdef";
  readonly jobs = new Map<string, JobRecord>();
  readonly hellos: Body<"hello">[] = [];
  readonly problems: string[] = [];
  /** What the server has stored, by id. Anything else is not found. */
  readonly files = new Map<string, Buffer>();
  /** Answers with this status instead of doing anything, for as long as the function returns one. */
  intercept: (route: RunnerRouteName, body: unknown) => number | null = () => null;
  private readonly queue: RunnerJob[] = [];
  private readonly watchers = new Set<() => void>();
  private server!: Server;
  url = "";

  async start(): Promise<this> {
    this.server = createServer((request, response) => {
      this.answer(request, response).catch((error: unknown) => {
        this.problems.push(String(error));
        response.destroy();
      });
    });
    await new Promise<void>((done) => this.server.listen(0, "127.0.0.1", done));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((done) => this.server.close(done));
  }

  add(job: RunnerJob): JobRecord {
    const record: JobRecord = {
      job: runnerJobSchema.parse(job),
      control: "continue",
      stale: false,
      started: [],
      events: [],
      activities: [],
      sessionRef: null,
      proposals: [],
      checks: [],
      finish: null,
      calls: [],
    };
    this.jobs.set(job.jobId, record);
    this.queue.push(job);
    this.changed();
    return record;
  }

  /** Resolves as soon as the runner has reported something that makes `read` return a value. */
  until<T>(read: () => T | null | undefined | false): Promise<T> {
    return new Promise((done) => {
      const look = () => {
        const value = read();
        if (!value) return;
        this.watchers.delete(look);
        done(value);
      };
      this.watchers.add(look);
      look();
    });
  }

  finished(record: JobRecord): Promise<Body<"finish">> {
    return this.until(() => record.finish);
  }

  /** Waits for an event whose title or detail contains the text. */
  event(record: JobRecord, text: string): Promise<ExecutionEvent> {
    return this.until(() => record.events.find((event) => `${event.title}\n${event.detail ?? ""}`.includes(text)));
  }

  private changed(): void {
    for (const look of [...this.watchers]) look();
  }

  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const send = (status: number, body: unknown) => {
      if (response.destroyed) return;
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    };
    const refuse = (status: number, code: string) => send(status, { error: { code, message: `Refused: ${code}` } });
    if (request.headers.authorization !== `Bearer ${this.token}`) return refuse(401, "unauthorized");

    const path = request.url?.replace(RUNNER_PREFIX, "") ?? "";
    const jobId = /^\/jobs\/([^/]+)\//.exec(path)?.[1];
    const fileId = /^\/jobs\/[^/]+\/files\/([^/]+)$/.exec(path)?.[1];
    if (fileId) {
      const { leaseToken } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { leaseToken: string };
      if (this.jobs.get(jobId ?? "")?.job.leaseToken !== leaseToken) return refuse(409, "stale");
      const file = this.files.get(fileId);
      if (!file) return refuse(404, "not_found");
      return void response.writeHead(200, { "content-type": "application/octet-stream" }).end(file);
    }
    const name = (Object.keys(runnerRoutes) as RunnerRouteName[]).find(
      (key) => runnerRoutes[key].path.replace(":jobId", jobId ?? "") === path,
    );
    if (!name) {
      this.problems.push(`Unknown route ${request.url}`);
      return refuse(404, "not_found");
    }
    const parsed = runnerRoutes[name].body.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (!parsed.success) {
      this.problems.push(`${name}: ${parsed.error.message}`);
      return refuse(400, "bad_request");
    }
    const intercepted = this.intercept(name, parsed.data);
    if (intercepted !== null) {
      this.changed();
      return refuse(intercepted, intercepted === 413 ? "too_large" : "unavailable");
    }

    if (name === "hello") {
      this.hellos.push(parsed.data as Body<"hello">);
      this.changed();
      return send(200, { runnerId: "run_1", name: "Test runner", environment: "local", leaseSeconds: 60 });
    }
    if (name === "claim") {
      const { kinds } = parsed.data as Body<"claim">;
      const next = () => this.queue.findIndex((job) => !kinds || kinds.includes(job.kind));
      await Promise.race([this.until(() => next() >= 0), new Promise((done) => response.once("close", done))]);
      if (response.destroyed) return;
      const at = next();
      return send(200, { job: at < 0 ? null : (this.queue.splice(at, 1)[0] ?? null) });
    }

    const record = this.jobs.get(jobId ?? "");
    if (!record) return refuse(404, "not_found");
    record.calls.push(name);
    if (record.finish) this.problems.push(`${name} arrived after the job was finished`);
    if (record.finish || record.stale || (parsed.data as { leaseToken: string }).leaseToken !== record.job.leaseToken) {
      this.changed();
      return refuse(409, "stale");
    }
    this.record(record, name, parsed.data);
    send(200, { ok: true, control: record.control });
    this.changed();
  }

  private record(record: JobRecord, name: RunnerRouteName, body: unknown): void {
    if (name === "started") record.started.push((body as Body<"started">).baseSha);
    if (name === "proposal") record.proposals.push(body as Body<"proposal">);
    if (name === "checks") record.checks.push(body as Body<"checks">);
    if (name === "finish") record.finish = body as Body<"finish">;
    if (name === "events") {
      const { events, activity, sessionRef } = body as Body<"events">;
      for (const event of events) {
        const last = record.events.at(-1)?.seq ?? -1;
        if (event.seq <= last) this.problems.push(`Event ${event.seq} came after ${last}`);
        record.events.push(event);
      }
      record.activities.push(activity);
      record.sessionRef = sessionRef;
    }
  }
}
