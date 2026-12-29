import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export * from "./client.ts";
export * as schema from "./schema.ts";

/** Folder with the SQL migrations: beside this package in the source, inside dist in a build. */
export const MIGRATIONS_FOLDER =
  ["../migrations", "./migrations"]
    .map((path) => fileURLToPath(new URL(path, import.meta.url)))
    .find((path) => existsSync(path)) ?? "migrations";
