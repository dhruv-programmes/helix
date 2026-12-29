import { cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { build } from "esbuild";
import { bundled, required, writeLicenses } from "../../scripts/licenses.mjs";

/**
 * One folder that runs with nothing but Node: `node dist/main.js`. Everything is bundled except the embedded database,
 * which reads its WebAssembly and data files from its own folder.
 */
const EMBEDDED = "@electric-sql/pglite";

await rm("dist", { recursive: true, force: true });
const { metafile } = await build({
  entryPoints: {
    main: "src/main.ts",
    migrate: "src/cli/migrate.ts",
    seed: "src/cli/seed.ts",
    "reset-password": "src/cli/reset-password.ts",
  },
  outdir: "dist",
  bundle: true,
  splitting: true,
  platform: "node",
  target: "node22",
  format: "esm",
  external: [EMBEDDED, `${EMBEDDED}/*`, "pg-native"],
  chunkNames: "chunks/[name]-[hash]",
  // Some dependencies are CommonJS and call require() for Node's own modules.
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
  legalComments: "linked",
  logLevel: "warning",
  metafile: true,
});

await cp("../../packages/db/migrations", "dist/migrations", { recursive: true });

const fromDb = createRequire(new URL("../../packages/db/package.json", import.meta.url));
const source = dirname(fromDb.resolve(EMBEDDED));
const target = join("dist/node_modules", EMBEDDED);
await mkdir(target, { recursive: true });
await cp(join(source, "../package.json"), join(target, "package.json"));
await cp(join(source, "../LICENSE"), join(target, "LICENSE"), { force: true }).catch(() => {});
for (const file of await readdir(source, { recursive: true })) {
  const path = file.replaceAll("\\", "/");
  // Only the ES module build, its data files and the one extension HELIX uses.
  const needed =
    path === "pg_trgm.tar.gz" ||
    path === "contrib/pg_trgm.js" ||
    (/\.(js|wasm|data)$/.test(path) && !path.startsWith("contrib/") && !path.includes("worker"));
  if (!needed) continue;
  await mkdir(dirname(join(target, "dist", path)), { recursive: true });
  await cp(join(source, path), join(target, "dist", path));
}
// The server also hands out the web app. The pages contain styles from Tailwind, which is otherwise only a tool.
writeLicenses("dist/THIRD_PARTY_LICENSES.txt", [
  ...bundled(metafile),
  join(source, ".."),
  ...required("../web", ["tailwindcss"]),
]);
// So that the folder also runs outside this repository.
await writeFile("dist/package.json", '{"type":"module"}\n');
