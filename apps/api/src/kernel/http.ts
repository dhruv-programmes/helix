import { API_PREFIX, type EndpointName, type Endpoints, endpoints } from "@helix/contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { z } from "zod";
import { authenticate } from "./auth.ts";
import { type AppContext, type Caller, requireCapability } from "./context.ts";
import { unauthorized } from "./errors.ts";

type CallerFor<N extends EndpointName> = Endpoints[N]["auth"] extends "public" ? null : Caller;

export interface HandlerInput<N extends EndpointName> {
  params: z.output<Endpoints[N]["params"]>;
  query: z.output<Endpoints[N]["query"]>;
  body: z.output<Endpoints[N]["body"]>;
  /** Null only for public endpoints. */
  caller: CallerFor<N>;
  request: FastifyRequest;
  reply: FastifyReply;
}

/** Postgres cannot store the NUL character. Nobody types it, but copied text and scripts contain it. */
function withoutNul(value: unknown): unknown {
  if (typeof value === "string") return value.includes("\0") ? value.replaceAll("\0", "") : value;
  if (Array.isArray(value)) return value.map(withoutNul);
  if (value === null || typeof value !== "object" || Buffer.isBuffer(value)) return value;
  for (const [key, inner] of Object.entries(value)) (value as Record<string, unknown>)[key] = withoutNul(inner);
  return value;
}

/** Registered endpoint names, so a test can prove none is missing. */
export const registered = new WeakMap<FastifyInstance, Set<EndpointName>>();

/**
 * Binds a handler to a contract endpoint. Validation, authentication and the capability check happen before the
 * handler runs, and the response is checked against the contract, so an unexpected field can never leak out.
 */
export function endpoint<N extends EndpointName>(
  app: FastifyInstance,
  ctx: AppContext,
  name: N,
  handler: (input: HandlerInput<N>) => Promise<z.input<Endpoints[N]["response"]>>,
  options: {
    rateLimit?: { max: number; timeWindow: string };
    bodyLimit?: number /** Skip response validation for large payloads built only from serialize.ts. Covered by tests instead. */;
    trusted?: boolean;
  } = {},
): void {
  const def = endpoints[name];
  const hasBody = def.method !== "GET" && def.method !== "DELETE";
  const names = registered.get(app) ?? new Set<EndpointName>();
  names.add(name);
  registered.set(app, names);

  app.route({
    method: def.method,
    url: `${API_PREFIX}${def.path}`,
    ...(options.bodyLimit ? { bodyLimit: options.bodyLimit } : {}),
    ...(options.rateLimit ? { config: { rateLimit: options.rateLimit } } : {}),
    schema: {
      operationId: name,
      summary: def.summary,
      tags: [def.tag],
      params: def.params,
      querystring: def.query,
      ...(hasBody && def.body.type !== "undefined" ? { body: def.body } : {}),
      ...(options.trusted ? {} : { response: { 200: def.response } }),
      ...(def.auth === "public" ? {} : { security: [{ session: [] }, { token: [] }] }),
    },
    // Runs before validation, so an anonymous caller learns nothing about an endpoint's input.
    onRequest: async (request) => {
      const auth: string = def.auth;
      if (auth === "public") return;
      const caller = await authenticate(ctx, request);
      if (!caller) throw unauthorized();
      if (auth === "session") {
        if (!caller.userId) throw unauthorized("This needs a signed-in person, not a token");
      } else requireCapability(caller, def.auth as Parameters<typeof requireCapability>[1]);
      request.caller = caller;
    },
    preValidation: async (request) => {
      request.params = withoutNul(request.params);
      request.query = withoutNul(request.query);
      request.body = withoutNul(request.body);
    },
    handler: async (request, reply) =>
      handler({
        params: request.params as HandlerInput<N>["params"],
        query: request.query as HandlerInput<N>["query"],
        body: (request.body ?? undefined) as HandlerInput<N>["body"],
        caller: (request.caller ?? null) as CallerFor<N>,
        request,
        reply,
      }),
  });
}

declare module "fastify" {
  interface FastifyRequest {
    caller?: Caller;
  }
}
