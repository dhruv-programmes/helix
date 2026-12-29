// Collects the licence texts of the packages whose code HELIX hands on: in the server image, to browsers with the web app,
// and to other people's sites with the widget. The builds call this. They fail when a licence is not on the list.
import { readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

/** Licences that allow use, change and distribution under any terms as long as their text stays with the code. */
const ALLOWED = new Set(
  "MIT MIT-0 ISC 0BSD BSD-2-Clause BSD-3-Clause Apache-2.0 BlueOak-1.0.0 Unlicense CC0-1.0 CC-BY-4.0 OFL-1.1 Zlib".split(
    " ",
  ),
);
/** Of "A OR B" one is enough, of "A AND B" all are needed. */
const isAllowed = (licence) =>
  licence
    .replace(/[()]/g, "")
    .split(" OR ")
    .some((option) => option.split(" AND ").every((each) => ALLOWED.has(each.trim())));

/** Some packages name their licence and leave the text out. */
const standardText = (licence, from) =>
  licence === "MIT"
    ? `The package comes without a licence file and says that it is under the MIT License.

Copyright (c) the contributors of ${from}

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`
    : `The package comes without a licence file and says that it is under ${licence}. Source: ${from}`;

const manifestOf = (folder) => {
  try {
    return JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  } catch {
    return null;
  }
};
const parents = (folder) => {
  const all = [folder];
  while (dirname(all[0]) !== all[0]) all.unshift(dirname(all[0]));
  return all.reverse();
};

/** Folders of the packages that ended up in a bundle, from esbuild's metafile. */
export function bundled({ inputs }, cwd = process.cwd()) {
  const folders = new Set();
  for (const input of Object.keys(inputs)) {
    if (!input.includes("node_modules/")) continue;
    const file = resolve(cwd, input);
    // Some packages have a package.json without a name in their folders for one module format.
    const folder = parents(dirname(file)).find((each) => manifestOf(each)?.version);
    if (folder) folders.add(realpathSync(folder));
  }
  return folders;
}

/** Folders of everything a package needs to run, and of `more`. For what is not built with esbuild. */
export function required(packageFolder, more = []) {
  const folders = new Set();
  const visit = (folder, names) => {
    for (const name of names) {
      const place = parents(folder)
        .map((each) => join(each, "node_modules", name))
        .find((each) => manifestOf(each));
      // Not installed, because another system needs it.
      if (!place) continue;
      const found = realpathSync(place);
      if (folders.has(found)) continue;
      folders.add(found);
      visit(found, Object.keys(manifestOf(found).dependencies ?? {}));
    }
  };
  const start = realpathSync(packageFolder);
  visit(start, [...Object.keys(manifestOf(start).dependencies ?? {}), ...more]);
  // Our own packages are only on the way to others.
  return new Set([...folders].filter((folder) => folder.includes(`${sep}node_modules${sep}`)));
}

function describe(folder) {
  const { name, version, license, licenses, repository } = manifestOf(folder);
  const licence = license?.type ?? license ?? licenses?.map((each) => each.type).join(" OR ") ?? "none";
  const texts = readdirSync(folder)
    .filter((file) => /^(?:licen[cs]e|notice|copying)(?:[.-]|$)/i.test(file))
    .map((file) => readFileSync(join(folder, file), "utf8").replaceAll("\r\n", "\n").trim());
  const source = repository?.url ?? repository;
  const from = source?.replace(/^git\+|\.git$/g, "") ?? `${name}, https://www.npmjs.com/package/${name}`;
  return { name, version, licence, texts, from };
}

/** Writes one file with all texts. The same text of several packages, for example from one author, is written once. */
export function writeLicenses(file, folders) {
  const packages = new Map([...folders].map(describe).map((each) => [`${each.name} ${each.version}`, each]));
  const refused = [...packages.values()].filter(({ licence }) => !isAllowed(licence));
  if (refused.length > 0)
    throw new Error(
      `HELIX cannot hand on these packages under their licence, or scripts/licenses.mjs does not know it:\n${refused
        .map(({ name, version, licence }) => `  ${name} ${version}: ${licence}`)
        .join("\n")}`,
    );
  const groups = new Map();
  for (const [title, { licence, texts, from }] of [...packages].sort(([a], [b]) => a.localeCompare(b, "en"))) {
    const text = texts.join("\n\n") || standardText(licence, from);
    groups.set(text, [...(groups.get(text) ?? []), `${title} (${licence})`]);
  }
  const line = "-".repeat(80);
  const parts = [...groups].map(([text, titles]) => `${line}\n${titles.join("\n")}\n${line}\n\n${text}\n`);
  writeFileSync(file, `HELIX contains code from these packages, under their own licences.\n\n${parts.join("\n")}`);
  return packages;
}
