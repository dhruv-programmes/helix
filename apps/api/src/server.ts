import compress from "@fastify/compress";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import type { ApiError } from "@helix/contracts";
import { createDatabase, MIGRATIONS_FOLDER } from "@helix/db";
import Fastify, { type FastifyBaseLogger, type FastifyInstance, LogController } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import type { Config } from "./kernel/config.ts";
import type { AppContext } from "./kernel/context.ts";
import { Vault } from "./kernel/crypto.ts";
import { HelixError } from "./kernel/errors.ts";
import { SyncHub } from "./kernel/hub.ts";
import { JobQueue } from "./kernel/jobs.ts";
import { createLogger } from "./kernel/log.ts";
import { createStorage } from "./kernel/storage.ts";
import { modules } from "./modules/index.ts";
import { traceRequests } from "./telemetry.ts";
import { registerWeb, webSecurityPolicy } from "./web.ts";

export const VERSION = "0.1.0";

export async function createContext(config: Config, options: { migrationsFolder?: string } = {}): Promise<AppContext> {
  const log = createLogger(config.env === "test" ? "silent" : config.logLevel);
  const handle = await createDatabase(config.databaseUrl);
  await handle.migrate(options.migrationsFolder ?? MIGRATIONS_FOLDER);
  const jobs = new JobQueue(handle, log);
  const hub = new SyncHub(handle, log);
  return {
    config,
    handle,
    db: handle.db,
    storage: createStorage(config),
    vault: new Vault(config.secretKey),
    hub,
    jobs,
    log,
    version: VERSION,
    startedAt: Date.now(),
  };
}

export async function buildServer(ctx: AppContext): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: ctx.log as FastifyBaseLogger,
    trustProxy: ctx.config.trustProxy,
    bodyLimit: 2 * 1024 * 1024,
    logController: new LogController({ disableRequestLogging: ctx.config.env !== "development" }),
    routerOptions: { ignoreTrailingSlash: true },
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorateRequest("caller");
  if (ctx.config.otlpEndpoint) traceRequests(app);

  app.setErrorHandler((error, request, reply) => {
    const send = (status: number, body: ApiError["error"]) =>
      reply.status(status).type("application/json").serializer(JSON.stringify).send({ error: body });
    if (error instanceof HelixError)
      return send(error.status, {
        code: error.code,
        message: error.message,
        ...(error.fields ? { fields: error.fields } : {}),
      });
    if (hasZodFastifySchemaValidationErrors(error)) {
      const fields: Record<string, string> = {};
      for (const issue of error.validation)
        fields[issue.instancePath.split("/").filter(Boolean).join(".") || "body"] ??= issue.message ?? "Invalid";
      return send(400, {
        code: "bad_request",
        message: Object.values(fields)[0] ?? "Some of the input is not valid",
        fields,
      });
    }
    if (isResponseSerializationError(error))
      request.log.error({ err: error, issues: error.cause?.issues }, "response does not match its contract");
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status === 429)
      return send(429, { code: "rate_limited", message: "Too many requests. Wait a moment and try again." });
    if (status === 413) return send(413, { code: "too_large", message: "That is larger than HELIX accepts" });
    if (status >= 400 && status < 500)
      return send(status, {
        code: status === 404 ? "not_found" : "bad_request",
        message: error instanceof Error ? error.message : "Bad request",
      });
    request.log.error({ err: error }, "unhandled error");
    return send(500, { code: "internal", message: "Something went wrong on the server. The details are in its log." });
  });

  await app.register(helmet, {
    contentSecurityPolicy: await webSecurityPolicy(ctx),
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: "same-site" },
    hsts: ctx.config.publicUrl.startsWith("https://"),
  });
  await app.register(cookie);
  await app.register(compress, {
    global: true,
    threshold: 1024,
    encodings: ["br", "gzip", "identity"],
    customTypes: /^(?:application\/(?:json|javascript|manifest\+json)|text\/(?!event-stream)[\w-]+|image\/svg\+xml)/,
  });
  await app.register(multipart, { limits: { files: 8, fields: 10, parts: 20 } });
  await app.register(rateLimit, {
    global: true,
    // Opening HELIX takes over a hundred small files. An office behind one address would use up the limit with those.
    // By route and not by address, because "/%61pi" leads to the same place as "/api".
    allowList: (request) => !/^\/(?:api|ingest|runner|mcp|hooks)(?:\/|$)/.test(request.routeOptions.url ?? ""),
    max: 1200,
    timeWindow: "1 minute",
    ...(ctx.config.env === "test" ? { max: 1_000_000 } : {}),
  });
  await app.register(swagger, {
    openapi: {
      info: {
        title: "HELIX API",
        version: ctx.version,
        description: "Every capability of the HELIX interface, as an API.",
      },
      servers: [{ url: ctx.config.publicUrl }],
      components: {
        securitySchemes: {
          session: { type: "apiKey", in: "cookie", name: "helix_session" },
          token: { type: "http", scheme: "bearer" },
        },
      },
    },
    transform: jsonSchemaTransform,
  });

  await app.register(async (scope) => {
    for (const register of modules) await register(scope, ctx);
  });
  app.get("/api/openapi.json", { schema: { hide: true } }, async () => app.swagger());
  await registerWeb(app, ctx);
  await app.ready();
  return app;
}

/** Starts background delivery and jobs. Separate from buildServer so tests can drive jobs by hand. */
export async function startBackground(ctx: AppContext): Promise<void> {
  await ctx.hub.start();
  ctx.jobs.start();
}

export async function shutdown(app: FastifyInstance, ctx: AppContext): Promise<void> {
  await ctx.jobs.stop();
  await ctx.hub.stop();
  app.server.closeAllConnections();
  await app.close();
  await ctx.handle.close();
}
