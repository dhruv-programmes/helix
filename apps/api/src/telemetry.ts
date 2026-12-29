import { type Attributes, context, propagation, type Span, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Config } from "./kernel/config.ts";

/**
 * Traces go to your own collector, and only when OTEL_EXPORTER_OTLP_ENDPOINT is set. HELIX never phones home.
 *
 * Spans are made by hand: instrumentation that patches modules while they load finds nothing in a bundled server.
 * They carry route patterns and names, never ids, search words or anything a customer wrote.
 */
const tracer = trace.getTracer("helix");

export async function startTelemetry(config: Config): Promise<() => Promise<void>> {
  if (!config.otlpEndpoint) return async () => {};
  const [{ NodeSDK }, { OTLPTraceExporter }] = await Promise.all([
    import("@opentelemetry/sdk-node"),
    import("@opentelemetry/exporter-trace-otlp-http"),
  ]);
  const sdk = new NodeSDK({
    serviceName: "helix-api",
    traceExporter: new OTLPTraceExporter({ url: `${config.otlpEndpoint.replace(/\/+$/, "")}/v1/traces` }),
    instrumentations: [],
  });
  sdk.start();
  return () => sdk.shutdown();
}

function fail(span: Span, error: unknown): void {
  // The kind of error only. Messages can quote what someone typed.
  span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.name : "Error" });
}

/** Runs `work` in a span of its own. Costs next to nothing when tracing is off. */
export function traced<T>(
  name: string,
  work: () => Promise<T>,
  kind: SpanKind = SpanKind.INTERNAL,
  attributes: Attributes = {},
): Promise<T> {
  return tracer.startActiveSpan(name, { kind, attributes }, async (span) => {
    try {
      return await work();
    } catch (error) {
      fail(span, error);
      throw error;
    } finally {
      span.end();
    }
  });
}

/** One span for every request, which everything done for that request belongs to. */
export function traceRequests(app: FastifyInstance): void {
  const spans = new WeakMap<FastifyRequest, Span>();
  app.addHook("onRequest", (request, _reply, done) => {
    const route = request.routeOptions.url ?? "unknown route";
    const parent = propagation.extract(context.active(), request.headers);
    const span = tracer.startSpan(
      `${request.method} ${route}`,
      { kind: SpanKind.SERVER, attributes: { "http.request.method": request.method, "http.route": route } },
      parent,
    );
    spans.set(request, span);
    context.with(trace.setSpan(parent, span), done);
  });
  app.addHook("onResponse", async (request, reply) => {
    const span = spans.get(request);
    span?.setAttribute("http.response.status_code", reply.statusCode);
    if (reply.statusCode >= 500) span?.setStatus({ code: SpanStatusCode.ERROR });
    span?.end();
  });
  app.addHook("onRequestAbort", async (request) => {
    spans.get(request)?.end();
  });
}
