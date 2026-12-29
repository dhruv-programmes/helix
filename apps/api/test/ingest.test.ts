import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import type { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  type CapturedDiagnostic,
  createId,
  DEFAULT_WIDGET_CONFIG,
  type EnvironmentInfo,
  type FeedbackSubmission,
  INGEST_LIMITS,
  type WidgetConfig,
} from "@helix/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addressGroup,
  cleanData,
  cleanUrl,
  cleanUrlsIn,
  DAILY_FILE_BYTES,
  originAllowed,
  redact,
  uploadBudget,
} from "../src/modules/ingest.ts";
import { schema, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
beforeAll(async () => {
  server = await testServer();
}, 60_000);
afterAll(() => server.close());

const ENVIRONMENT: EnvironmentInfo = {
  environment: null,
  release: "1.4.0",
  url: "https://shop.test/cart",
  browser: "Firefox 140",
  os: "Windows 11",
  device: null,
  viewport: "1280x800",
  locale: "en",
};
const PNG = Buffer.concat([
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
  Buffer.from([0, 0, 5, 0, 0, 0, 3, 32]),
  Buffer.from("0802000000", "hex"),
]);

/** An application of its own per test, so rate limits and counts never carry over. */
async function setup(widget: Partial<WidgetConfig> = {}) {
  const owner = await server.workspace();
  const { workspaceId } = owner;
  const projectId = createId("project");
  const id = createId("application");
  const key = `hlx_pub_${id}`;
  await server.ctx.db.insert(schema.projects).values({ id: projectId, workspaceId, key: "HEL", name: "Shop", hue: 1 });
  await server.ctx.db.insert(schema.applications).values({
    id,
    workspaceId,
    projectId,
    name: "Shop",
    environment: "production",
    ingestKey: key,
    widget: { ...DEFAULT_WIDGET_CONFIG, ...widget },
  });
  return { owner, workspaceId, projectId, applicationId: id, key };
}

type Part = [name: string, data: Buffer | string, filename?: string, type?: string];

async function encode(parts: Part[]) {
  const form = new FormData();
  for (const [name, data, filename, type] of parts) {
    if (typeof data === "string") form.append(name, data);
    else form.append(name, new Blob([new Uint8Array(data)], { type: type ?? "" }), filename ?? name);
  }
  const encoded = new Response(form);
  return {
    payload: Buffer.from(await encoded.arrayBuffer()),
    type: encoded.headers.get("content-type") as string,
  };
}

let submissions = 0;
const submission = (over: Partial<FeedbackSubmission> = {}): FeedbackSubmission => ({
  submissionId: `submission-${++submissions}`,
  kind: "bug",
  message: "The cart is empty. I added two lamps.",
  user: null,
  environment: ENVIRONMENT,
  customFields: {},
  diagnostics: [],
  recording: null,
  recordingConsent: false,
  ...over,
});

async function send(key: string, body: unknown, parts: Part[] = [], headers: Record<string, string> = {}) {
  const { payload, type } = await encode([["payload", JSON.stringify(body)], ...parts]);
  return server.app.inject({
    method: "POST",
    url: "/ingest/v1/feedback",
    headers: { "x-helix-key": key, "content-type": type, ...headers },
    payload,
  });
}
async function accepted(key: string, body: unknown, parts: Part[] = []): Promise<string> {
  const response = await send(key, body, parts);
  expect(response.body).toContain('"id"');
  return response.json().id;
}
const sendErrors = (key: string, exceptions: object[]) =>
  server.app.inject({
    method: "POST",
    url: "/ingest/v1/errors",
    headers: { "x-helix-key": key },
    payload: { exceptions },
  });
const exception = (over: object = {}) => ({
  type: "TypeError",
  message: "x is undefined",
  stack: null,
  at: Date.now(),
  handled: false,
  environment: ENVIRONMENT,
  extra: {},
  ...over,
});
const diagnostic = (over: Partial<CapturedDiagnostic> = {}): CapturedDiagnostic => ({
  kind: "console",
  level: "info",
  message: "hello",
  data: {},
  at: Date.now(),
  ...over,
});
const feedbackOf = (workspaceId: string) =>
  server.ctx.db.select().from(schema.feedback).where(eq(schema.feedback.workspaceId, workspaceId));
const diagnosticsOf = (feedbackId: string) =>
  server.ctx.db.select().from(schema.diagnostics).where(eq(schema.diagnostics.feedbackId, feedbackId));

describe("access", () => {
  it("answers unknown keys with 401 and nothing else", async () => {
    const { key } = await setup();
    for (const headers of [{}, { "x-helix-key": "nope" }, { "x-helix-key": `${key}x` }]) {
      const response = await server.app.inject({
        method: "GET",
        url: "/ingest/v1/config",
        headers: { origin: "https://shop.test", ...headers } as Record<string, string>,
      });
      expect(response.statusCode).toBe(401);
      expect(response.json().error.message).toBe("This key is not valid");
      // The site's own console may read why it was refused, and nothing else.
      expect(response.headers["access-control-allow-origin"]).toBe("https://shop.test");
      expect(response.headers["access-control-allow-credentials"]).toBeUndefined();
    }
  });

  it("matches origins exactly, with wildcards for subdomains only", () => {
    const allowed = ["https://shop.test", "https://*.example.com"];
    const cases: [string, boolean][] = [
      ["https://shop.test", true],
      ["HTTPS://Shop.test", true],
      ["https://a.example.com", true],
      ["https://a.b.example.com", true],
      ["http://shop.test", false],
      ["https://shop.test:8443", false],
      ["https://shop.test.evil.test", false],
      ["https://example.com", false],
      ["https://evilexample.com", false],
      ["https://evil.test/.example.com", false],
      ["https://evil.test#.example.com", false],
      ["http://a.example.com", false],
      ["null", false],
    ];
    expect(cases.map(([origin]) => [origin, originAllowed(origin, allowed)])).toEqual(cases);
    expect(originAllowed("https://anything.test", [])).toBe(true);
  });

  it("lets allowed sites in, refuses others, and never allows credentials", async () => {
    const { key } = await setup({ allowedOrigins: ["https://shop.test"] });
    const config = (origin?: string) =>
      server.app.inject({
        method: "GET",
        url: "/ingest/v1/config",
        headers: { "x-helix-key": key, ...(origin ? { origin } : {}) },
      });
    const good = await config("https://shop.test");
    expect(good.statusCode).toBe(200);
    expect(good.headers["access-control-allow-origin"]).toBe("https://shop.test");
    expect(good.headers["access-control-allow-credentials"]).toBeUndefined();
    expect(good.headers.vary).toContain("Origin");
    expect(good.json().application).toBe("Shop");
    expect(good.json().config).not.toHaveProperty("allowedOrigins");

    const bad = await config("https://evil.test");
    expect(bad.statusCode).toBe(403);
    expect(bad.headers["access-control-allow-origin"]).toBe("https://evil.test");
    expect(bad.headers["access-control-allow-credentials"]).toBeUndefined();
    expect(Object.keys(bad.json())).toEqual(["error"]);
    expect((await config()).statusCode).toBe(200);

    const preflight = await server.app.inject({
      method: "OPTIONS",
      url: "/ingest/v1/feedback",
      headers: {
        origin: "https://shop.test",
        "access-control-request-method": "POST",
        "access-control-request-headers": "x-helix-key",
      },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers["access-control-allow-headers"]).toContain("x-helix-key");
    expect(preflight.headers["access-control-allow-credentials"]).toBeUndefined();
  });

  it("gives other routes no cross-origin access", async () => {
    const response = await server.app.inject({
      method: "GET",
      url: "/api/v1/auth/session",
      headers: { origin: "https://shop.test" },
    });
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("limits each key on its own, and says when to come back", async () => {
    const [busy, quiet] = [await setup(), await setup()];
    const config = (key: string) =>
      server.app.inject({ method: "GET", url: "/ingest/v1/config", headers: { "x-helix-key": key } });
    const statuses = [];
    for (let i = 0; i < 121; i++) statuses.push((await config(busy.key)).statusCode);
    expect(statuses.filter((status) => status === 200)).toHaveLength(120);
    const refused = await config(busy.key);
    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    expect((await config(quiet.key)).statusCode).toBe(200);
  });

  it("limits feedback and errors more tightly", async () => {
    const { key } = await setup();
    const feedback = [];
    for (let i = 0; i < 21; i++) feedback.push((await send(key, {})).statusCode);
    expect([feedback[19], feedback[20]]).toEqual([400, 429]);
    const errors = [];
    for (let i = 0; i < 61; i++) errors.push((await sendErrors(key, [])).statusCode);
    expect([errors[59], errors[60]]).toEqual([400, 429]);
  });
});

describe("reports", () => {
  it("stores a report with its customer, screenshot, files, recording and diagnostics", async () => {
    const { owner, workspaceId, key, applicationId } = await setup();
    const start = Date.now() - 10_000;
    const events = [
      { type: 4, timestamp: start, data: { href: "https://shop.test/cart?token=abc#x", width: 1, height: 1 } },
      { type: 3, timestamp: start + 4000, data: { text: 'a "quoted" } bracket' } },
    ];
    const id = await accepted(
      key,
      submission({
        user: { externalId: "u-1", name: "Maya", email: "maya@shop.test", company: null, plan: "pro" },
        diagnostics: [
          diagnostic({ message: "clicked", kind: "interaction", at: start + 1500 }),
          diagnostic({
            kind: "exception",
            level: "error",
            message: "TypeError: x is undefined",
            data: { type: "TypeError", stack: "at pay (https://shop.test/app.js:1:2)" },
            at: start + 2500,
          }),
        ],
        recording: { startedAt: start, durationMs: 4000 },
        recordingConsent: true,
      }),
      [
        ["screenshot", PNG, "s.png", "image/png"],
        ["file", Buffer.from("log line"), "../../etc/notes.txt", "text/plain"],
        ["recording", gzipSync(JSON.stringify(events)), "r.gz"],
      ],
    );

    const detail = await owner.call("feedback.get", { params: { id } });
    expect(detail).toMatchObject({
      title: "The cart is empty",
      source: "widget",
      status: "new",
      attachmentCount: 2,
      errorCount: 1,
      environmentInfo: { environment: "production", url: "https://shop.test/cart" },
    });
    expect(detail.attachments.map((a) => [a.kind, a.filename, a.mime, a.width, a.height])).toEqual(
      expect.arrayContaining([
        ["screenshot", "screenshot.png", "image/png", 1280, 800],
        ["file", "notes.txt", "text/plain", null, null],
      ]),
    );
    const [customer] = await server.ctx.db
      .select()
      .from(schema.customers)
      .where(eq(schema.customers.workspaceId, workspaceId));
    expect(customer).toMatchObject({ id: detail.customerId, externalId: "u-1", name: "Maya", feedbackCount: 1 });

    const context = await owner.call("feedback.context", { params: { id } });
    expect(context.diagnostics.map((d) => d.offsetMs)).toEqual([1500, 2500]);
    expect(context.recording).toMatchObject({ durationMs: 4000, chunkCount: 1 });
    const [chunk] = await server.ctx.db
      .select()
      .from(schema.recordingChunks)
      .where(eq(schema.recordingChunks.recordingId, detail.recordingId as string));
    const stored = await server.ctx.storage.get(chunk?.blobKey as string);
    const bytes = await buffer(stored?.stream as Readable);
    const replay = JSON.parse(gunzipSync(bytes).toString());
    expect(replay[0].data.href).toBe("https://shop.test/cart");
    expect(replay[1]).toEqual(events[1]);

    const [application] = await server.ctx.db
      .select()
      .from(schema.applications)
      .where(eq(schema.applications.id, applicationId));
    expect(application?.lastEventAt).toBeInstanceOf(Date);
  });

  it("stores a submission once, also when it is sent twice at the same moment", async () => {
    const { workspaceId, key } = await setup();
    const body = submission({
      user: { externalId: null, name: null, email: "maya@shop.test", company: null, plan: null },
    });
    const parts: Part[] = [["screenshot", PNG, "s.png", "image/png"]];
    const answers = await Promise.all([send(key, body, parts), send(key, body, parts), send(key, body, parts)]);
    answers.push(await send(key, body, parts));
    expect(new Set(answers.map((a) => a.json().id)).size).toBe(1);
    expect(await feedbackOf(workspaceId)).toHaveLength(1);
    const customers = await server.ctx.db
      .select()
      .from(schema.customers)
      .where(eq(schema.customers.workspaceId, workspaceId));
    expect(customers.map((c) => c.feedbackCount)).toEqual([1]);
    expect(
      await server.ctx.db.select().from(schema.attachments).where(eq(schema.attachments.workspaceId, workspaceId)),
    ).toHaveLength(1);
  });

  it("treats an identity from the widget as a claim that fills gaps but changes nothing", async () => {
    const { owner, workspaceId, key } = await setup();
    const known = await owner.call("customers.create", {
      body: { name: "Maya", email: "maya@shop.test", plan: "pro" },
    });
    const claim = (user: Partial<NonNullable<FeedbackSubmission["user"]>>) =>
      accepted(
        key,
        submission({ user: { externalId: null, name: null, email: null, company: null, plan: null, ...user } }),
      );
    await claim({ email: "MAYA@shop.test", externalId: "u-1", name: "Mallory", plan: "free", company: "Lamps" });
    // The id decides from now on, whatever address comes with it.
    await claim({ externalId: "u-1", email: "mallory@evil.test" });
    await claim({ name: "Nobody in particular" });
    // Replies go to the address on record, so a guessed id must not be able to add one.
    const grace = await owner.call("customers.create", { body: { name: "Grace", externalId: "1042" } });
    await claim({ externalId: "1042", email: "mallory@evil.test", company: "Mills" });
    const [stored] = await server.ctx.db.select().from(schema.customers).where(eq(schema.customers.id, grace.id));
    expect(stored).toMatchObject({ email: null, company: "Mills" });
    await owner.call("customers.delete", { params: { id: grace.id } });
    const rows = await server.ctx.db
      .select()
      .from(schema.customers)
      .where(eq(schema.customers.workspaceId, workspaceId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: known.id,
      name: "Maya",
      email: "maya@shop.test",
      plan: "pro",
      company: "Lamps",
      externalId: "u-1",
      feedbackCount: 2,
    });
  });

  it("drops what the application has switched off, whatever the client sends", async () => {
    const { owner, workspaceId, key } = await setup({
      recording: "off",
      attachments: false,
      screenshots: false,
      captureConsole: false,
      captureNetwork: false,
      captureExceptions: false,
    });
    const id = await accepted(
      key,
      submission({
        recordingConsent: true,
        diagnostics: [
          diagnostic({ kind: "console" }),
          diagnostic({ kind: "network" }),
          diagnostic({ kind: "exception", level: "error" }),
          diagnostic({ kind: "navigation" }),
        ],
      }),
      [
        ["screenshot", PNG, "s.png", "image/png"],
        ["file", Buffer.from("x"), "x.txt", "text/plain"],
        ["recording", gzipSync(JSON.stringify([{ type: 3, timestamp: Date.now() }])), "r.gz"],
      ],
    );
    expect(await owner.call("feedback.get", { params: { id } })).toMatchObject({
      attachments: [],
      attachmentCount: 0,
      errorCount: 0,
      recordingId: null,
    });
    expect((await diagnosticsOf(id)).map((d) => d.kind)).toEqual(["navigation"]);
    expect((await sendErrors(key, [exception()])).json()).toEqual({ accepted: 0 });
    expect(
      await server.ctx.db.select().from(schema.errorGroups).where(eq(schema.errorGroups.workspaceId, workspaceId)),
    ).toHaveLength(0);
  });

  it("drops a recording without consent", async () => {
    const { owner, key } = await setup({ recording: "always" });
    const recording = gzipSync(JSON.stringify([{ type: 3, timestamp: Date.now() }]));
    const id = await accepted(key, submission({ recordingConsent: false }), [["recording", recording, "r.gz"]]);
    expect(await owner.call("feedback.get", { params: { id } })).toMatchObject({ recordingId: null });
  });

  it("asks for required answers by name, and ignores questions the application does not ask", async () => {
    const { owner, key } = await setup({
      askEmail: "required",
      customFields: [
        { key: "order", label: "Order number", type: "text", options: [], required: true },
        { key: "area", label: "Area", type: "select", options: ["Cart", "Search"], required: true },
        { key: "terms", label: "Terms", type: "checkbox", options: [], required: true },
      ],
    });
    const incomplete = await send(key, submission({ customFields: { order: " ", area: "Elsewhere", terms: false } }));
    expect(incomplete.statusCode).toBe(400);
    expect(Object.keys(incomplete.json().error.fields).sort()).toEqual([
      "customFields.area",
      "customFields.order",
      "customFields.terms",
      "user.email",
    ]);
    const id = await accepted(
      key,
      submission({
        user: { externalId: null, name: null, email: "maya@shop.test", company: null, plan: null },
        customFields: { order: "A-1", area: "Cart", terms: true, admin: "yes" },
      }),
    );
    expect((await owner.call("feedback.get", { params: { id } })).customFields).toEqual({
      order: "A-1",
      area: "Cart",
      terms: true,
    });
  });

  it("refuses malformed reports and leaves nothing behind", async () => {
    const { workspaceId, key } = await setup();
    const html = Buffer.from("<html><script>alert(1)</script></html>");
    const huge = Buffer.from(PNG);
    huge.writeUInt32BE(100_000, 16);
    const refused: [number, unknown, Part[]][] = [
      [400, { ...submission(), message: "  " }, []],
      [400, submission(), [["screenshot", html, "s.png", "image/png"]]],
      [400, submission(), [["screenshot", huge, "s.png", "image/png"]]],
      [400, submission({ recordingConsent: true }), [["recording", Buffer.from("not gzip"), "r.gz"]]],
      [400, submission({ recordingConsent: true }), [["recording", gzipSync('{"a":1}'), "r.gz"]]],
      [400, submission({ recordingConsent: true }), [["recording", gzipSync('[{"timestamp":"1"}]'), "r.gz"]]],
      [413, submission({ recordingConsent: true }), [["recording", gzipSync(Buffer.alloc(61 * 1024 * 1024)), "r.gz"]]],
      [413, submission(), [["screenshot", Buffer.alloc(INGEST_LIMITS.screenshotBytes + 1), "s.png", "image/png"]]],
      [413, submission(), [["file", Buffer.alloc(INGEST_LIMITS.fileBytes + 1), "f.bin"]]],
      [413, submission(), Array.from({ length: 6 }, (_, i): Part => ["file", Buffer.from("x"), `${i}.txt`])],
      [413, { ...submission(), padding: "x".repeat(INGEST_LIMITS.payloadBytes) }, []],
    ];
    for (const [i, [status, body, parts]] of refused.entries())
      expect({ i, status: (await send(key, body, parts)).statusCode }).toEqual({ i, status });
    expect(await feedbackOf(workspaceId)).toHaveLength(0);
    expect(
      await server.ctx.db.select().from(schema.attachments).where(eq(schema.attachments.workspaceId, workspaceId)),
    ).toHaveLength(0);
  });

  it("counts the addresses of one IPv6 network as one", () => {
    expect(addressGroup("2001:db8:1:2:aaaa::1")).toBe(addressGroup("2001:0db8:0001:0002:bbbb:cccc:dddd:eeee"));
    expect(addressGroup("2001:db8:1:2::1")).not.toBe(addressGroup("2001:db8:1:3::1"));
    expect([addressGroup("::1"), addressGroup("203.0.113.7"), addressGroup("::ffff:203.0.113.7")]).toEqual([
      "0:0:0:0::/64",
      "203.0.113.7",
      "::ffff:203.0.113.7",
    ]);
  });

  it("holds only so many bytes of reports at once, for one application and for all", () => {
    const reserve = uploadBudget(100, 150);
    const first = reserve("a", 60);
    expect([first, reserve("a", 60)]).toEqual([expect.any(Function), null]);
    const other = reserve("b", 80);
    expect([other, reserve("c", 20)]).toEqual([expect.any(Function), null]);
    first?.();
    expect(reserve("a", 60)).toEqual(expect.any(Function));
    // Without a length it could be the largest report there is.
    expect(uploadBudget(100, 150)("a", null)).toBeNull();
  });

  it("stops taking files when an application got too many in a day, and still takes the words", async () => {
    const { workspaceId, projectId, applicationId, key } = await setup({ attachments: true });
    await server.ctx.db.insert(schema.recordings).values({
      id: createId("recording"),
      workspaceId,
      projectId,
      applicationId,
      startedAt: new Date(),
      expiresAt: new Date(Date.now() + 1000_000),
      sizeBytes: DAILY_FILE_BYTES - 1,
    });
    const refused = await send(key, submission(), [["file", Buffer.from("a log"), "log.txt", "text/plain"]]);
    expect([refused.statusCode, refused.json().error.message]).toEqual([429, expect.stringContaining("without files")]);
    expect((await send(key, submission())).statusCode).toBe(200);
  });

  it("refuses an oversized part while it is still arriving", async () => {
    const { key } = await setup();
    if (!server.app.server.listening) await server.app.listen({ port: 0, host: "127.0.0.1" });
    const { port } = server.app.server.address() as AddressInfo;
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest({
        port,
        host: "127.0.0.1",
        method: "POST",
        path: "/ingest/v1/feedback",
        headers: { "x-helix-key": key, "content-type": "multipart/form-data; boundary=cut" },
      });
      request.on("error", reject);
      request.on("response", (response) => {
        resolve(response.statusCode);
        request.destroy();
      });
      // The part never ends: only a limit applied while reading can answer this.
      request.write(
        '--cut\r\ncontent-disposition: form-data; name="screenshot"; filename="s.png"\r\ncontent-type: image/png\r\n\r\n',
      );
      request.write(Buffer.alloc(INGEST_LIMITS.screenshotBytes + 64 * 1024));
    });
    expect(status).toBe(413);
  });

  it("splits a long recording into chunks that play in order", async () => {
    const { owner, key } = await setup();
    const start = Date.now() - 60_000;
    // Text that hardly compresses, the same on every run.
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed.toString(36);
    };
    const events = Array.from({ length: 60 }, (_, i) => ({
      type: 3,
      timestamp: start + i * 1000,
      data: { text: Array.from({ length: 12_000 }, random).join("") },
    }));
    const compressed = gzipSync(JSON.stringify(events));
    expect(compressed.length).toBeGreaterThan(2 * 1024 * 1024);
    const id = await accepted(key, submission({ recordingConsent: true }), [["recording", compressed, "r.gz"]]);
    const { recordingId } = await owner.call("feedback.get", { params: { id } });
    const { chunks, recording } = await owner.call("recordings.get", { params: { id: recordingId as string } });
    expect(chunks.length).toBeGreaterThan(1);
    expect(recording).toMatchObject({ durationMs: 59_000, chunkCount: chunks.length });
    expect(chunks.map((c) => c.seq)).toEqual(chunks.map((_, i) => i));
    for (const [i, chunk] of chunks.entries())
      if (i > 0) expect(chunk.startMs).toBeGreaterThan(chunks[i - 1]?.endMs as number);
  });

  it("does not believe a clock that runs ahead", async () => {
    const { key } = await setup();
    const day = 24 * 3600_000;
    const id = await accepted(
      key,
      submission({
        diagnostics: [diagnostic({ at: Date.now() + day }), diagnostic({ at: Date.now() + day - 5000 })],
      }),
    );
    const times = (await diagnosticsOf(id)).map((d) => d.at.getTime()).sort((a, b) => a - b) as [number, number];
    expect(times[1]).toBeLessThanOrEqual(Date.now());
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(4900);
    expect(times[1] - times[0]).toBeLessThanOrEqual(5100);
  });
});

describe("privacy", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";

  it("strips queries, fragments and user names from addresses", () => {
    expect(cleanUrl("https://a.test/x?token=1&tab=2#frag", ["tab"])).toBe("https://a.test/x?tab=2");
    expect(cleanUrl("https://me:pw@a.test/x", [])).toBe("https://a.test/x");
    expect(cleanUrlsIn("see https://a.test/x?q=1. And /cart?id=3#top)", [])).toBe("see https://a.test/x. And /cart)");
    expect(cleanUrlsIn("at pay (https://a.test/app.js?v=3:10:20)", [])).toBe("at pay (https://a.test/app.js:10:20)");
    expect(cleanUrlsIn("What? Is 3/4 enough? #1 fan", [])).toBe("What? Is 3/4 enough? #1 fan");
  });

  it("reads hostile text in one go", () => {
    // Each of these made a pattern start over at every character. The whole report is up to 2 MB of them.
    const hostile = [
      " /",
      "/a",
      "=/",
      "(/",
      "a/",
      "https://",
      'token="',
      "cookie",
      "sk_live_",
      "data:a/",
      "4 ",
      "-----",
    ];
    for (const piece of hostile) {
      const strings = Array.from({ length: 100 }, () => piece.repeat(20_000 / piece.length));
      const start = performance.now();
      cleanData(strings, []);
      expect(performance.now() - start, piece).toBeLessThan(1_000);
    }
  });

  it("redacts what looks like a credential", () => {
    const secrets = [
      "Bearer abcdef1234567890",
      jwt,
      "password=hunter2",
      '{"accessToken":"s3cr3t"}',
      "api_key: 12345",
      "Authorization: Basic dXNlcjpwYXNz",
      "Cookie: session=abc; other=def",
      "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      "card 4242 4242 4242 4242 12/29",
      "card 5555-5555-5555-4444",
      "amex 378282246310005 12/29",
    ];
    const values = /abcdef1234567890|dozjg|hunter2|s3cr3t|12345|dXNl|abc|def|9f86d|4242|5555|3782/;
    for (const secret of secrets) {
      expect(redact(secret)).toContain("[redacted]");
      expect(redact(secret)).not.toMatch(values);
    }
  });

  it("leaves ordinary text alone", () => {
    for (const plain of [
      "Unexpected token: } in JSON at position 12",
      "The bearer of bad news",
      "Order 4242 4242 4242 4243 failed",
      "1766650000000 ms",
      "ChunkLoadError: Loading chunk 412 failed",
      "Forgot my password again",
    ])
      expect(redact(plain)).toBe(plain);
  });

  it("copies captured data without headers, bodies or secrets, at any depth", () => {
    const hostile = JSON.parse(
      '{"url":"/api/pay?card=1","status":500,"headers":{"x":1},"request":{"body":"b","method":"POST"},"responseBody":"r","session_id":"s","__proto__":{"admin":true}}',
    );
    const cleaned = cleanData(hostile, []) as Record<string, unknown>;
    expect(cleaned).toMatchObject({
      url: "/api/pay",
      status: 500,
      request: { method: "POST" },
      session_id: "[redacted]",
    });
    expect(cleaned).not.toHaveProperty("headers");
    expect(cleaned).not.toHaveProperty("responseBody");
    expect((cleaned as { admin?: boolean }).admin).toBeUndefined();
  });

  it("handles hostile text quickly", () => {
    const started = performance.now();
    for (const unit of ["a", "password", "bearer ", "://a", "/?", "eyJ.", "1 ", "A1a", ":1", '"', "a:"])
      cleanData({ text: unit.repeat(20_000 / unit.length) }, []);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("applies all of it to stored reports and exceptions", async () => {
    const { workspaceId, key } = await setup({
      privacy: { ...DEFAULT_WIDGET_CONFIG.privacy, keepQueryParams: ["tab"] },
    });
    const id = await accepted(
      key,
      submission({
        message: "Broken at https://shop.test/cart?tab=2&secret=zzz9 \0 for me",
        environment: { ...ENVIRONMENT, url: "https://shop.test/cart?tab=2&auth=zzz9#zzz9" },
        diagnostics: [
          diagnostic({
            kind: "network",
            message: "GET https://shop.test/api?key=zzz9",
            data: { headers: { authorization: "zzz9" }, requestBody: "zzz9", status: 500 },
          }),
        ],
      }),
    );
    await sendErrors(key, [exception({ message: "password=zzz9", extra: { token: "zzz9", body: "zzz9" } })]);
    const [feedback] = await feedbackOf(workspaceId);
    expect(feedback?.body).toBe("Broken at https://shop.test/cart?tab=2  for me");
    expect(feedback?.environmentInfo?.url).toBe("https://shop.test/cart?tab=2");
    const stored = await server.ctx.db
      .select()
      .from(schema.diagnostics)
      .where(eq(schema.diagnostics.workspaceId, workspaceId));
    expect(stored.find((d) => d.feedbackId === id)?.data).toEqual({ status: 500 });
    expect(JSON.stringify([feedback, stored])).not.toContain("zzz9");
  });
});

describe("exceptions", () => {
  it("groups what is sent and connects it to reports of the same error without counting twice", async () => {
    const { owner, workspaceId, applicationId, key } = await setup();
    const stack = "Checkout.Expired: basket is old\n    at pay (https://shop.test/app.js:1:2)";
    const sent = exception({ type: "Checkout.Expired", message: "basket is old", stack });
    expect((await sendErrors(key, [sent, sent])).json()).toEqual({ accepted: 2 });
    const id = await accepted(
      key,
      submission({
        diagnostics: [
          diagnostic({
            kind: "exception",
            level: "error",
            // The shape the widget sends: the type is only in the message.
            message: "Checkout.Expired: basket is old",
            data: { stack, handled: false },
          }),
        ],
      }),
    );
    const groups = await server.ctx.db
      .select()
      .from(schema.errorGroups)
      .where(and(eq(schema.errorGroups.workspaceId, workspaceId), eq(schema.errorGroups.applicationId, applicationId)));
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ count: 2, title: "Checkout.Expired: basket is old", culprit: "pay (/app.js)" });
    expect((await diagnosticsOf(id))[0]?.errorGroupId).toBe(groups[0]?.id);
    const { occurrences } = await owner.call("errorGroups.get", { params: { id: groups[0]?.id as string } });
    expect(occurrences).toHaveLength(3);
  });
});
