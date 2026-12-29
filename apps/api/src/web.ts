import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "./kernel/context.ts";

/** The exported web app is one HTML page plus hashed assets, so the API serves it and self-hosting needs one container. */
export async function registerWeb(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { webDir, widgetDir } = ctx.config;
  if (widgetDir && existsSync(widgetDir)) {
    // Loaded by customers' sites, hence cross-origin. Short cache: an upgrade must reach embedded pages soon.
    await app.register(fastifyStatic, {
      root: widgetDir,
      prefix: "/widget/",
      decorateReply: false,
      cacheControl: false,
      setHeaders: (reply) => {
        reply.header("access-control-allow-origin", "*");
        reply.header("cross-origin-resource-policy", "cross-origin");
        reply.header("cache-control", "public, max-age=300, stale-while-revalidate=86400");
      },
    });
  }
  const notFound = { error: { code: "not_found", message: "There is nothing at this address" } };
  if (!webDir || !existsSync(join(webDir, "index.html"))) {
    if (ctx.config.env === "production")
      ctx.log.warn("The web app is not built, so there is no page to open here. Build it with: pnpm build");
    app.setNotFoundHandler((_request, reply) => reply.status(404).send(notFound));
    return;
  }
  await app.register(fastifyStatic, {
    root: webDir,
    wildcard: false,
    index: false,
    cacheControl: false,
    setHeaders: (reply, path) => {
      const hashed = /[\\/]_next[\\/]static[\\/]/.test(path);
      reply.header("cache-control", hashed ? "public, max-age=31536000, immutable" : "no-cache");
    },
  });
  const index = await readFile(join(webDir, "index.html"), "utf8");
  app.setNotFoundHandler((request, reply) => {
    const path = request.url.split("?")[0] ?? "/";
    const isPage =
      (request.method === "GET" || request.method === "HEAD") &&
      !/^\/(?:api|ingest|runner|mcp|hooks|widget|_next)(?:\/|$)/.test(path) &&
      // Monitors and link previews do not say that they want a page. A missing file must not look like one.
      ((request.headers.accept ?? "").includes("text/html") || !/\.\w+$/.test(path));
    if (!isPage) return reply.status(404).send(notFound);
    return reply.header("cache-control", "no-cache").type("text/html; charset=utf-8").send(index);
  });
}

/** A strict policy without 'unsafe-inline' for scripts: the exported page's few inline scripts are allowed by hash. */
export async function webSecurityPolicy(ctx: AppContext) {
  const hashes: string[] = [];
  const index = ctx.config.webDir ? join(ctx.config.webDir, "index.html") : null;
  if (index && existsSync(index)) {
    const html = await readFile(index, "utf8");
    for (const [, attributes = "", code = ""] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      if (code && !/\ssrc=/.test(attributes))
        hashes.push(`'sha256-${createHash("sha256").update(code).digest("base64")}'`);
    }
  }
  return {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", ...new Set(hashes)],
      // Component libraries set style attributes at runtime.
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:"],
      fontSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      workerSrc: ["'self'", "blob:"],
      // Session replay renders recorded pages in a sandboxed, scriptless frame.
      frameSrc: ["'self'", "blob:"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    },
  };
}
