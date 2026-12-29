// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import * as contracts from "@helix/contracts";
import { afterAll, beforeAll, expect, it } from "vitest";
import * as constants from "../src/constants.ts";

const outdir = mkdtempSync(join(tmpdir(), "helix-widget-"));
const read = (name: string) => readFileSync(join(outdir, name), "utf8");

beforeAll(() => {
  const script = join(import.meta.dirname, "..", "build.mjs");
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, outdir], { encoding: "utf8" });
  if (status !== 0) throw new Error(`The build failed:\n${stdout}\n${stderr}`);
}, 60_000);
afterAll(() => rmSync(outdir, { recursive: true, force: true }));

it("builds the script tag, the module, the two lazy files and the licences of what is in them", () => {
  const files = ["THIRD_PARTY_LICENSES.txt", "capture.js", "index.js", "recorder.js", "widget.js"];
  expect(readdirSync(outdir).sort()).toEqual(files);
  for (const name of ["@rrweb/record", "fflate"]) expect(read("THIRD_PARTY_LICENSES.txt")).toContain(name);
  expect(read("THIRD_PARTY_LICENSES.txt")).toMatch(/Copyright \(c\) .*rrweb/);
  expect(gzipSync(read("widget.js"), { level: 9 }).length).toBeLessThan(18 * 1024);
  expect(read("index.js")).toContain('import("./recorder.js")');
  expect(read("widget.js")).toMatch(/\.js\?v=/);
});

it("ships neither zod nor code that a strict Content Security Policy forbids", () => {
  for (const name of readdirSync(outdir)) {
    const code = read(name);
    expect(code, name).not.toMatch(/ZodError|invalid_type|safeParse/);
    expect(code, name).not.toMatch(/\beval\(|new Function\(|\.innerHTML\s*=|insertAdjacentHTML|setAttribute\("style"/);
  }
  // rrweb is only in the file that loads on demand.
  expect(read("widget.js")).not.toContain("rrweb");
});

it("repeats the contract's constants correctly", () => {
  expect(constants.INGEST_LIMITS).toEqual(contracts.INGEST_LIMITS);
  expect(constants.INGEST_PREFIX).toBe(contracts.INGEST_PREFIX);
  expect(constants.INGEST_KEY_HEADER).toBe(contracts.INGEST_KEY_HEADER);
});

it("does not build with a package whose licence asks for more than its text", async () => {
  // Shared by all builds of HELIX, and a plain script, so it has no types.
  const { writeLicenses } = await import(new URL("../../../scripts/licenses.mjs", import.meta.url).href);
  const folder = mkdtempSync(join(tmpdir(), "helix-licences-"));
  const add = (name: string, license: string) => {
    mkdirSync(join(folder, name));
    writeFileSync(join(folder, name, "package.json"), JSON.stringify({ name, version: "1.0.0", license }));
    return join(folder, name);
  };
  const file = join(folder, "licences.txt");
  try {
    writeLicenses(file, [add("either", "(MIT OR GPL-3.0-only)")]);
    expect(readFileSync(file, "utf8")).toContain("either 1.0.0");
    expect(() => writeLicenses(file, [add("both", "MIT AND GPL-3.0-only")])).toThrow(/both 1\.0\.0/);
    expect(() => writeLicenses(file, [add("none", "")])).toThrow(/none 1\.0\.0/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
