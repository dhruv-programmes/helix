import { eq, sql } from "drizzle-orm";
import Fastify, { type FastifyBaseLogger } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../src/kernel/crypto.ts";
import { createLogger, describeError } from "../src/kernel/log.ts";
import { createUser } from "../src/services/workspaces.ts";
import { schema, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
beforeAll(async () => {
  server = await testServer();
}, 60_000);
afterAll(() => server.close());

/** A log that keeps its lines. */
function memoryLog() {
  const lines: string[] = [];
  return { log: createLogger("info", { write: (line) => void lines.push(line) }), lines };
}
const failure = async (work: PromiseLike<unknown>) => {
  try {
    await work;
  } catch (error) {
    return error as Error;
  }
  throw new Error("This should have failed");
};

it("the log shows which address was asked for, without the secret in it", async () => {
  const { log, lines } = memoryLog();
  const app = Fastify({ loggerInstance: log as FastifyBaseLogger });
  app.get("/*", async () => "found");
  await app.inject({ url: "/api/v1/auth/password-links/hlx_pwd_abc-DEF_123" });
  await app.inject({ url: "/api/v1/files/fil_1?expires=1&signature=c2lnbmVk" });
  const written = lines.join("");
  expect(written).toContain("/api/v1/auth/password-links/hlx_…");
  expect(written).toContain("/api/v1/files/fil_1?…");
  expect(written).not.toMatch(/abc-DEF|c2lnbmVk/);
});

describe("a failed database statement in the log", () => {
  it("shows the statement and what it ran into, and none of its values", async () => {
    const passwordHash = await hashPassword("correct horse battery");
    const person = { email: "ann.lee@example.test", name: "Ann Lee", passwordHash };
    await createUser(server.ctx.db, person);
    const error = await failure(createUser(server.ctx.db, person));
    // The reason for all this: Drizzle's own message has everything in it.
    expect(error.message).toContain(passwordHash);

    const { log, lines } = memoryLog();
    log.error({ err: error }, "unhandled error");
    log.error({ err: error });
    log.error(error);
    log.child({ reqId: "1" }).warn({ err: new Error("a wrapper", { cause: error }) }, "job will be retried");
    log.error({ err: new AggregateError([error], "several") }, "several");
    // As Fastify's request.log does it, with serializers of its own.
    const app = Fastify({ loggerInstance: log as FastifyBaseLogger });
    app.log.error({ err: error }, error.message);
    expect(lines).toHaveLength(6);
    for (const line of lines) {
      expect(line).not.toMatch(/scrypt|ann\.lee|Ann Lee/i);
      expect(line).toContain('insert into \\"users\\"');
      expect(line).toContain("users_email_uq");
      expect(line).toContain("23505");
    }
    expect(lines[0]).toContain("workspaces.ts");
  });

  it("hides what Postgres quotes from the input, and keeps what it says about itself", async () => {
    const typed = "my secret note";
    const error = await failure(server.ctx.db.execute(sql`select ${typed}::text::int`));
    expect(JSON.stringify([error.message, String(error.cause)])).toContain(typed);
    const described = JSON.stringify(describeError(error));
    expect(described).not.toContain(typed);
    expect(described).toContain("22P02");

    const full = Object.assign(new Error('could not extend file "base/1/2": No space left on device'), {
      severity: "ERROR",
      code: "53100",
    });
    expect(JSON.stringify(describeError(full))).toContain("No space left on device");
    expect(describeError(new Error("listen EADDRINUSE"))).toMatchObject({ message: "listen EADDRINUSE" });
  });

  it("does not mistake a stack trace among the values for its own", async () => {
    const stack = "TypeError: x\n    at pay (https://shop.example/private-path.js:1:2)";
    const { users } = schema;
    const error = await failure(
      server.ctx.db
        .select()
        .from(users)
        .where(eq(users.hue, stack as never)),
    );
    expect(error.message).toContain("private-path");
    expect(JSON.stringify(describeError(error))).not.toContain("private-path");
  });
});
