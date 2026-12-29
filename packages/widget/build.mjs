// Builds the four files a page may load and fails when one grows past its budget. Beside them go the licences of the
// code in them, which has to travel with every copy.
// Usage: node build.mjs [output directory]
import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build, transform } from "esbuild";
import { bundled, writeLicenses } from "../../scripts/licenses.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const outdir = resolve(process.argv[2] ?? join(root, "dist"));
const src = (name) => join(root, "src", name);

/** Gzip limits in bytes. widget.js is what every visitor of a customer's site downloads. */
const KB = 1024;
const BUDGETS = { "widget.js": 18 * KB, "index.js": 18 * KB, "capture.js": 6 * KB, "recorder.js": 32 * KB };

/** Style templates marked with a css comment are minified like a stylesheet. */
const minifyCss = {
  name: "minify-css",
  setup({ onLoad }) {
    onLoad({ filter: /styles\.ts$/ }, async ({ path }) => {
      const source = await readFile(path, "utf8");
      const [, css] = /\/\* css \*\/ `([^`]*)`/.exec(source) ?? [];
      if (!css) throw new Error(`${path} has no css template`);
      const { code } = await transform(css, { loader: "css", minify: true, target: "safari15" });
      return { contents: source.replace(`\`${css}\``, () => JSON.stringify(code.trim())), loader: "ts" };
    });
  },
};

/** Keeps import("./capture.ts") a separate file for the bundler of the site that installs the package. */
const externalChunks = {
  name: "external-chunks",
  setup({ onResolve }) {
    onResolve({ filter: /^\.\/(capture|recorder)\.ts$/ }, ({ kind, path }) =>
      kind === "dynamic-import" ? { path: path.replace(/\.ts$/, ".js"), external: true } : undefined,
    );
  },
};

const packages = new Set();

async function bundle(entry, outfile, options) {
  const { metafile } = await build({
    entryPoints: [src(entry)],
    outfile: join(outdir, outfile),
    bundle: true,
    minify: true,
    target: "es2022",
    legalComments: "none",
    metafile: true,
    logLevel: "warning",
    plugins: [minifyCss, externalChunks],
    ...options,
  });
  const forbidden = Object.keys(metafile.inputs).filter((input) =>
    /node_modules\/.*zod|packages\/contracts\//.test(input),
  );
  if (forbidden.length > 0) throw new Error(`${outfile} must not include ${forbidden[0]}: import only types from it`);
  for (const folder of bundled(metafile)) packages.add(folder);
  return readFile(join(outdir, outfile));
}

await rm(outdir, { recursive: true, force: true });
const files = {
  "capture.js": await bundle("capture.ts", "capture.js", { format: "esm" }),
  "recorder.js": await bundle("recorder.ts", "recorder.js", { format: "esm" }),
};
const version = createHash("sha256")
  .update(files["capture.js"])
  .update(files["recorder.js"])
  .digest("hex")
  .slice(0, 10);
files["index.js"] = await bundle("index.ts", "index.js", { format: "esm" });
files["widget.js"] = await bundle("loader.ts", "widget.js", {
  format: "iife",
  define: { __CHUNK_VERSION__: JSON.stringify(version) },
});

writeLicenses(join(outdir, "THIRD_PARTY_LICENSES.txt"), packages);

let over = false;
for (const [name, budget] of Object.entries(BUDGETS)) {
  const size = gzipSync(files[name], { level: 9 }).length;
  const verdict = size > budget ? "OVER BUDGET" : "ok";
  over ||= size > budget;
  console.log(`${name.padEnd(12)} ${String(size).padStart(6)} B gzip of ${budget} B  ${verdict}`);
}
if (over) process.exitCode = 1;
