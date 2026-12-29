import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { loadConfig } from "../src/kernel/config.ts";
import { startTelemetry } from "../src/telemetry.ts";
import { testServer } from "./helpers.ts";

interface SentSpan {
  name: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
}

it("sends spans to the configured collector, without anything people wrote", async () => {
  const received: string[] = [];
  const collector = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      received.push(`${request.method} ${request.url}\n${body}`);
      response.setHeader("content-type", "application/json");
      response.end("{}");
    });
  });
  await new Promise<void>((done) => collector.listen(0, "127.0.0.1", done));
  const env = { OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${(collector.address() as AddressInfo).port}/` };
  const stop = await startTelemetry(loadConfig({ NODE_ENV: "test", HELIX_SECRET_KEY: "0".repeat(64), ...env }));
  const server = await testServer(env);
  const owner = await server.workspace();
  const project = await owner.call("projects.create", { body: { key: "HEL", name: "Customer words" } });
  await owner.call("search.query", { query: { q: "customer words" } as never });
  await owner.raw("projects.get" as never, { params: { id: project.id } }).catch(() => undefined);
  await server.close();
  await stop();
  await new Promise((done) => collector.close(done));

  expect(received.length).toBeGreaterThan(0);
  expect(received.every((entry) => entry.startsWith("POST /v1/traces\n"))).toBe(true);
  const spans: SentSpan[] = received.flatMap((entry) =>
    JSON.parse(entry.slice(entry.indexOf("\n"))).resourceSpans.flatMap(
      (resource: { scopeSpans: { spans: SentSpan[] }[] }) => resource.scopeSpans.flatMap((scope) => scope.spans),
    ),
  );
  const request = spans.find((span) => span.name === "POST /api/v1/projects");
  const change = spans.find((span) => span.name === "write" && span.parentSpanId === request?.spanId);
  expect(change?.traceId, "the change belongs to the request that caused it").toBe(request?.traceId);
  expect(spans.map((span) => span.name)).toContain("GET /api/v1/search");
  const all = received.join("\n");
  for (const secret of ["ustomer words", project.id, owner.workspaceId]) expect(all).not.toContain(secret);
}, 60_000);
