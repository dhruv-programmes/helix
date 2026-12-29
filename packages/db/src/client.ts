import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import type { SQL } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import * as schema from "./schema.ts";

/** Works for both drivers. A transaction handle has the same type, so services accept either. */
export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface DatabaseHandle {
  /**
   * Never use this inside a transaction callback: use the transaction's own handle. The embedded driver has a
   * single connection, so touching `db` while a transaction is open waits for itself forever.
   */
  db: Database;
  kind: "postgres" | "embedded";
  /** Runs raw SQL and returns rows in the same shape for both drivers. */
  rows<T extends Record<string, unknown>>(query: SQL, on?: Database): Promise<T[]>;
  /**
   * `onListening` runs each time listening begins: now, and again after every lost connection. What was sent in between
   * never arrives, so that is the moment to look for it.
   */
  listen(channel: string, handler: (payload: string) => void, onListening?: () => void): Promise<() => Promise<void>>;
  migrate(migrationsFolder: string): Promise<void>;
  close(): Promise<void>;
}

/**
 * `postgres://…` connects to a server.
 * `embedded:./path` runs Postgres in-process and stores data in that folder: no database server needed.
 * `memory:` is the same but gone on exit. Used by tests.
 */
export async function createDatabase(url: string, options: { maxConnections?: number } = {}): Promise<DatabaseHandle> {
  if (url.startsWith("embedded:") || url.startsWith("memory:")) return createEmbedded(url);
  if (url.startsWith("postgres://") || url.startsWith("postgresql://"))
    return createServer(url, options.maxConnections ?? 10);
  throw new Error(`Unsupported DATABASE_URL. Use postgres://…, embedded:<folder> or memory:`);
}

function toRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return (result as { rows: T[] }).rows;
}

function createServer(url: string, max: number): DatabaseHandle {
  const client = postgres(url, { max, idle_timeout: 60, connect_timeout: 10, onnotice: () => {} });
  const db = drizzlePostgres(client, { schema }) as unknown as Database;
  return {
    db,
    kind: "postgres",
    rows: async (query, on = db) => toRows(await on.execute(query)),
    async listen(channel, handler, onListening) {
      // postgres.js keeps a dedicated connection for this and re-subscribes after a reconnect.
      const subscription = await client.listen(channel, handler, onListening);
      return () => subscription.unlisten();
    },
    async migrate(migrationsFolder) {
      const single = postgres(url, { max: 1, onnotice: () => {} });
      try {
        // Several API instances may start together; only one migrates at a time.
        await single`select pg_advisory_lock(4895001)`;
        await migratePostgres(drizzlePostgres(single), { migrationsFolder });
      } finally {
        await single.end({ timeout: 5 });
      }
    },
    close: () => client.end({ timeout: 5 }),
  };
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const BEAT_MS = 2000;
/** Longer than a busy process may take to get to its next beat. */
const SILENCE_MS = 10_000;

const readOwner = (file: string) => {
  try {
    const text = readFileSync(file, "utf8");
    const [pid = "", host = hostname()] = text.trim().split(" ");
    return { text, pid: Number(pid), host };
  } catch (error) {
    // Its owner closed the database just now.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
};

/**
 * The embedded database has no server in between, so two processes on one folder would destroy each other's work.
 *
 * The lock file names its owner and is written again every two seconds. On the same machine the process number says
 * whether the owner still lives. A container cannot look up the processes of another one, and in each of them HELIX
 * has the same number, so there the file is watched until it changes or has been left alone for long enough.
 */
async function claimFolder(path: string): Promise<() => void> {
  const file = `${path}.lock`;
  const inUse = (who: string) =>
    new Error(
      `Another HELIX ${who} is using the database in ${path}. Stop it first. If it is not HELIX, delete ${file}.`,
    );
  const mine = () => `${process.pid} ${hostname()} ${Date.now()}`;
  for (;;) {
    try {
      writeFileSync(file, mine(), { flag: "wx" });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const owner = readOwner(file);
    if (!owner) continue;
    if (owner.host === hostname() && owner.pid > 0 && owner.pid !== process.pid) {
      if (isRunning(owner.pid)) throw inUse(`process (number ${owner.pid})`);
    } else {
      const end = Date.now() + SILENCE_MS;
      let now: ReturnType<typeof readOwner> = owner;
      while (now?.text === owner.text && Date.now() < end) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        now = readOwner(file);
      }
      if (now?.text !== owner.text) {
        // An empty file is being written at this moment. The next round reads who does it.
        if (now?.text) throw inUse(`(on ${now.host})`);
        continue;
      }
    }
    // Left behind by a process that did not get to close its database.
    if (readOwner(file)?.text === owner.text) rmSync(file, { force: true });
  }
  const beat = setInterval(() => {
    try {
      writeFileSync(file, mine());
    } catch {
      // A full disk. The database will say so itself.
    }
  }, BEAT_MS);
  beat.unref();
  return () => {
    clearInterval(beat);
    rmSync(file, { force: true });
  };
}

async function createEmbedded(url: string): Promise<DatabaseHandle> {
  const path = url.startsWith("embedded:") ? resolve(url.slice("embedded:".length) || ".helix/db") : undefined;
  if (path) mkdirSync(path, { recursive: true });
  const release = path ? await claimFolder(path) : () => {};
  const client = await PGlite.create({
    ...(path ? { dataDir: path } : {}),
    extensions: { pg_trgm },
    relaxedDurability: path === undefined,
  });
  const inner = drizzlePglite(client, { schema });
  const db = inner as unknown as Database;
  return {
    db,
    kind: "embedded",
    rows: async (query, on = db) => toRows(await on.execute(query)),
    async listen(channel, handler, onListening) {
      const stop = await client.listen(channel, handler);
      onListening?.();
      return stop;
    },
    migrate: (migrationsFolder) => migratePglite(inner, { migrationsFolder }),
    close: async () => {
      await client.close();
      release();
    },
  };
}
