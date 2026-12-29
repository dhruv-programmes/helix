import { chmod } from "node:fs/promises";
import { build } from "esbuild";
import { bundled, writeLicenses } from "../../scripts/licenses.mjs";

const { metafile } = await build({
  entryPoints: ["src/main.ts"],
  outfile: "dist/main.js",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  banner: { js: "#!/usr/bin/env node" },
  legalComments: "none",
  metafile: true,
});
writeLicenses("dist/THIRD_PARTY_LICENSES.txt", bundled(metafile));
await chmod("dist/main.js", 0o755);
