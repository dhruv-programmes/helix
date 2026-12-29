import type { ChangedFile, Comment } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { geometry, wrap } from "./geometry.ts";
import { parsePatch } from "./patch.ts";
import { anchorOf, closedBecause, lineKey, marksOf, modelOf, rowsOf } from "./rows.ts";
import { isResolved, placeComments, rangeOf, withRange } from "./threads.ts";
import { listEntries, matchesName, sortFiles } from "./tree.ts";
import { changedRanges, pairLines, pieces } from "./words.ts";

const file = (path: string, patch: string | null = null, extra: Partial<ChangedFile> = {}): ChangedFile => ({
  path,
  oldPath: null,
  status: "modified",
  additions: 0,
  deletions: 0,
  binary: false,
  isTest: false,
  outOfScope: false,
  patch,
  truncated: false,
  ...extra,
});

describe("reading a patch", () => {
  it("numbers the lines of several hunks and counts what is between them", () => {
    const { hunks, cut } = parsePatch(
      [
        "diff --git a/a.ts b/a.ts",
        "index 1..2 100644",
        "--- a/a.ts",
        "+++ b/a.ts",
        "@@ -3,3 +3,4 @@ function first() {",
        " one",
        "-two",
        "+2",
        "+2.5",
        " three",
        "@@ -20,2 +21,1 @@",
        " twenty",
        "-gone",
        "",
      ].join("\n"),
    );
    expect(cut).toBe(false);
    expect(hunks.map((hunk) => [hunk.skipped, hunk.section, hunk.lines.length])).toEqual([
      [2, "function first() {", 5],
      [14, "", 2],
    ]);
    expect(hunks[0]?.lines.map((line) => [line.kind, line.old, line.new])).toEqual([
      ["context", 3, 3],
      ["del", 4, null],
      ["add", null, 4],
      ["add", null, 5],
      ["context", 5, 6],
    ]);
    expect(hunks[1]?.lines.map((line) => [line.old, line.new])).toEqual([
      [20, 21],
      [21, null],
    ]);
  });

  it("does not take changed lines for headers", () => {
    const { hunks } = parsePatch("@@ -1,3 +1,3 @@\n--- a/old\n-@@ -1 +1 @@\n+++ b/new\n+diff --git a b\n same");
    expect(hunks).toHaveLength(1);
    expect(hunks[0]?.lines.map((line) => line.text)).toEqual([
      "-- a/old",
      "@@ -1 +1 @@",
      "++ b/new",
      "diff --git a b",
      "same",
    ]);
  });

  it("notes a missing line break at the end, on the side that lacks it", () => {
    const { hunks } = parsePatch("@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+a\n");
    expect(hunks[0]?.lines).toEqual([
      { kind: "del", text: "a", old: 1, new: null, noNewline: true },
      { kind: "add", text: "a", old: null, new: 1 },
    ]);
  });

  it("reads new, deleted, empty, renamed and binary files, and changed permissions", () => {
    expect(parsePatch("--- /dev/null\n+++ b/a\n@@ -0,0 +1,2 @@\n+a\n+b").hunks[0]).toMatchObject({
      skipped: 0,
      lines: [{ new: 1 }, { new: 2 }],
    });
    expect(parsePatch("--- a/a\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n-b").hunks[0]?.lines.at(-1)).toMatchObject({
      old: 2,
    });
    expect(parsePatch("diff --git a/a b/a\nnew file mode 100644\nindex 0..0\n")).toMatchObject({
      hunks: [],
      cut: false,
    });
    expect(parsePatch("diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to b\n").hunks).toEqual([]);
    expect(parsePatch("index 1..2\nBinary files a/a.png and b/a.png differ\n").binary).toBe(true);
    expect(parsePatch("old mode 100644\nnew mode 100755\n").mode).toEqual({ from: "100644", to: "100755" });
    expect(parsePatch("").hunks).toEqual([]);
  });

  it("says when the text ends early, and keeps what is there", () => {
    const patch = parsePatch("@@ -1,5 +1,5 @@\n a\n-b");
    expect(patch.cut).toBe(true);
    expect(patch.hunks[0]?.lines).toHaveLength(2);
    expect(parsePatch("@@ -1,5 +1,5 @@\n a\n@@ -40 +40 @@\n-x\n+y")).toMatchObject({ cut: true, hunks: [{}, {}] });
  });

  it("accepts empty unchanged lines without their space, and keeps carriage returns", () => {
    const { hunks } = parsePatch("@@ -1,3 +1,3 @@\n a\r\n\n-b\r\n+b\n");
    expect(hunks[0]?.lines.map((line) => line.text)).toEqual(["a\r", "", "b\r", "b"]);
  });

  it("starts again for a file that turned into a link", () => {
    const patch = parsePatch("diff --git a/a b/a\n@@ -1,2 +0,0 @@\n-a\n-b\ndiff --git a/a b/a\n@@ -0,0 +1 @@\n+target");
    expect(patch.hunks.map((hunk) => hunk.skipped)).toEqual([0, 0]);
  });
});

describe("changes inside a line", () => {
  const marked = (text: string, ranges: readonly (readonly [number, number])[]) =>
    ranges.map(([a, b]) => text.slice(a, b));

  it("marks the words that differ", () => {
    const [before, after] = ["const total = price * count;", "const total = price * quantity;"];
    const ranges = changedRanges(before, after);
    expect(marked(before, ranges?.old ?? [])).toEqual(["count"]);
    expect(marked(after, ranges?.new ?? [])).toEqual(["quantity"]);
  });
  it("joins words that changed together, and marks an insertion on one side only", () => {
    const ranges = changedRanges("return store;", "return cached store value;");
    expect(ranges?.old).toEqual([]);
    expect(marked("return cached store value;", ranges?.new ?? [])).toEqual(["cached ", " value"]);
  });
  it("gives up on lines that have nothing in common", () => {
    expect(changedRanges("import { a } from 'b';", "throw new Error(message)")).toBeNull();
  });
  it("marks indentation only when nothing else changed", () => {
    expect(changedRanges("  return a;", "    return a;")).toEqual({ old: [[0, 2]], new: [[0, 4]] });
    expect(changedRanges("  return a;", "    return b;")).toEqual({ old: [[9, 10]], new: [[11, 12]] });
  });
  it("finds a changed line ending", () => {
    expect(changedRanges("same text\r", "same text")).toEqual({ old: [[9, 10]], new: [] });
  });
  it("copes with very long lines", () => {
    const long = Array.from({ length: 5000 }, (_, i) => `word${i}`).join(" ");
    const ranges = changedRanges(`${long} end`, `${long} fin`);
    expect(ranges?.old).toEqual([[long.length + 1, long.length + 4]]);
  });

  it("pairs lines by likeness, in order", () => {
    expect(pairLines(["const a = 1;", "return a;"], ["// new", "const a = 2;", "log(a);", "return a + 1;"])).toEqual([
      [0, 1],
      [1, 3],
    ]);
    expect(pairLines(["abc"], [])).toEqual([]);
  });

  it("cuts a line by colour and change without losing a character", () => {
    const text = "let x = 10;";
    const colors = [
      { content: "let", color: "red" },
      { content: " x = " },
      { content: "10", color: "blue" },
      { content: ";" },
    ];
    const result = pieces(text, colors, [[8, 11]]);
    expect(result.map((piece) => piece.text).join("")).toBe(text);
    expect(result.filter((piece) => piece.changed).map((piece) => piece.text)).toEqual(["10", ";"]);
    // Colours of another text are ignored.
    expect(pieces("abc", [{ content: "xyz", color: "red" }], [])).toEqual([{ text: "abc", changed: false }]);
    expect(pieces("", undefined, [])).toEqual([]);
  });
});

describe("rows", () => {
  const model = modelOf(
    file(
      "a.ts",
      "@@ -1,4 +1,5 @@\n head\n-const a = 1;\n-drop();\n+const a = 2;\n+first();\n+second();\n tail\n@@ -30 +31 @@ fn\n-x\n+y",
    ),
  );

  it("puts the two versions of a line side by side", () => {
    const rows = rowsOf(model, "split").map((row) => (row.type === "pair" ? [row.old?.text, row.new?.text] : row.type));
    expect(rows).toEqual([
      ["head", "head"],
      ["const a = 1;", "const a = 2;"],
      ["drop();", "first();"],
      [undefined, "second();"],
      ["tail", "tail"],
      "hunk",
      ["x", "y"],
    ]);
  });
  it("keeps every line once in both layouts, under unique keys", () => {
    for (const layout of ["unified", "split"] as const) {
      const rows = rowsOf(model, layout);
      expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
    }
    expect(rowsOf(model, "unified").filter((row) => row.type === "line")).toHaveLength(9);
  });
  it("knows where each change begins, and what differs in it", () => {
    expect([...model.changes].map((line) => line.text)).toEqual(["const a = 1;", "x"]);
    expect(marksOf(model, model.byOld.get(2)!)).toEqual([[10, 11]]);
    expect(marksOf(model, model.byNew.get(1)!)).toEqual([]);
  });
  it("finds the place for a comment about several rows", () => {
    const unified = rowsOf(model, "unified");
    expect(anchorOf(unified.slice(0, 5))).toEqual({ side: "new", line: 3, from: 1 });
    // A removed line at the end means the old version.
    expect(anchorOf(unified.slice(0, 3))).toEqual({ side: "old", line: 3, from: 1 });
    expect(anchorOf(rowsOf(model, "split").slice(1, 4), "old")).toEqual({ side: "old", line: 3, from: 2 });
    expect(anchorOf([])).toBeNull();
  });
  it("shows a missing line break only where it is part of the change", () => {
    const end = modelOf(file("e.ts", "@@ -1,2 +1,2 @@\n a\n-b\n+b\n\\ No newline at end of file"));
    expect(rowsOf(end, "unified").map((row) => row.type)).toEqual(["line", "line", "line", "end"]);
    expect(rowsOf(end, "split").map((row) => row.type)).toEqual(["pair", "pair", "end"]);
    const same = modelOf(file("s.ts", "@@ -1,2 +1,2 @@\n-a\n+b\n c\n\\ No newline at end of file"));
    expect(rowsOf(same, "unified").map((row) => row.type)).toEqual(["line", "line", "line"]);
  });
  it("closes long and generated files", () => {
    const added = (count: number) => `@@ -0,0 +1,${count} @@\n${"+a\n".repeat(count)}`;
    expect(closedBecause(modelOf(file("a.ts", added(20))))).toBeNull();
    expect(closedBecause(modelOf(file("a.ts", added(1200))))).toBe("large");
    expect(closedBecause(modelOf(file("web/pnpm-lock.yaml", added(60))))).toBe("generated");
    expect(closedBecause(modelOf(file("a.png", null, { binary: true })))).toBeNull();
  });
});

describe("the height of a line", () => {
  it("follows from its length", () => {
    expect(wrap("", 80)).toEqual({ lines: 1, certain: true });
    expect(wrap("x".repeat(80), 80)).toEqual({ lines: 1, certain: true });
    expect(wrap(`${"x".repeat(80)}\r`, 80).lines).toBe(1);
    expect(wrap("x".repeat(161), 80)).toEqual({ lines: 3, certain: true });
  });
  it("is measured where characters differ in width", () => {
    expect(wrap("\t\treturn x;", 80)).toEqual({ lines: 1, certain: true });
    expect(wrap(`\t${"x".repeat(80)}`, 80)).toEqual({ lines: 2, certain: false });
    expect(wrap("// naïve", 80).certain).toBe(true);
    expect(wrap("漢".repeat(60), 80)).toEqual({ lines: 2, certain: false });
    expect(wrap("x".repeat(9000), 100)).toEqual({ lines: 21, certain: false });
  });
  it("leaves room for the numbers", () => {
    expect(geometry(800, 7, 3, "unified")).toEqual({ gutter: 37, bothNumbers: true, columns: 99 });
    expect(geometry(400, 7, 3, "unified")).toEqual({ gutter: 37, bothNumbers: false, columns: 47 });
    expect(geometry(1001, 7, 3, "split")).toEqual({ gutter: 37, bothNumbers: false, columns: 61 });
  });
});

describe("the file list", () => {
  const files = ["src/b/deep/one.ts", "src/b/deep/two.ts", "readme.md", "src/a.ts", "src/A10.ts", "src/A9.ts"].map(
    (path) => file(path),
  );
  it("orders folders first and joins folders that hold only a folder", () => {
    const sorted = sortFiles(files);
    expect(sorted.map((each) => each.path)).toEqual([
      "src/b/deep/one.ts",
      "src/b/deep/two.ts",
      "src/a.ts",
      "src/A9.ts",
      "src/A10.ts",
      "readme.md",
    ]);
    const entries = listEntries(sorted, { asTree: true, closed: new Set() });
    expect(entries.map((entry) => `${" ".repeat(entry.depth)}${entry.name}`)).toEqual([
      "src",
      " b/deep",
      "  one.ts",
      "  two.ts",
      " a.ts",
      " A9.ts",
      " A10.ts",
      "readme.md",
    ]);
    // The list and the differences are in the same order.
    expect(entries.flatMap((entry) => (entry.type === "file" ? [entry.path] : []))).toEqual(
      sorted.map((each) => each.path),
    );
    expect(listEntries(sorted, { asTree: true, closed: new Set(["src"]) })).toHaveLength(2);
  });
  it("filters by any part of the path, also the old one", () => {
    expect(matchesName(files[0]!, "deep ONE")).toBe(true);
    expect(matchesName(files[0]!, "deep three")).toBe(false);
    expect(matchesName(file("new.ts", null, { oldPath: "legacy/old.ts" }), "legacy")).toBe(true);
  });
});

describe("comments on lines", () => {
  const models = [
    modelOf(file("a.ts", "@@ -1,2 +1,2 @@\n-one\n+uno\n two")),
    modelOf(file("new.ts", null, { oldPath: "old.ts", status: "renamed" })),
  ];
  const comment = (id: string, anchor: Comment["anchor"], resolvedAt: string | null = null) =>
    ({ id, anchor, resolvedAt, body: "" }) as Comment;
  const at = (path: string, line: number, side: "old" | "new" = "new", sha = "head") => ({ path, line, side, sha });

  it("finds the line, and never guesses for another commit", () => {
    const placed = placeComments(
      [
        comment("1", at("a.ts", 1)),
        comment("2", at("a.ts", 1, "old")),
        comment("3", at("a.ts", 1), "2026-01-01"),
        comment("4", at("a.ts", 1, "new", "before")),
        comment("5", at("a.ts", 90)),
        comment("6", at("other.ts", 1)),
        comment("7", at("old.ts", 1)),
        comment("8", null),
      ],
      models,
      "head",
    );
    const line = (key: string) =>
      placed.onLine
        .get("a.ts")
        ?.get(key)
        ?.map((thread) => thread.comments.map(({ id }) => id));
    expect(line("n1")).toEqual([["1", "3"]]);
    expect(line("o1")).toEqual([["2"]]);
    expect(placed.lost.get("a.ts")?.map((thread) => thread.comments[0]?.id)).toEqual(["4", "5"]);
    expect(placed.lost.get("new.ts")?.map((thread) => thread.comments[0]?.id)).toEqual(["7"]);
    expect(placed.gone.map((thread) => thread.comments[0]?.id)).toEqual(["6"]);
  });
  it("counts a thread as resolved only when all of it is", () => {
    const anchor = at("a.ts", 1);
    const [open, done] = [comment("1", anchor), comment("2", anchor, "2026-01-01")];
    expect(isResolved({ key: "", anchor, comments: [done] })).toBe(true);
    expect(isResolved({ key: "", anchor, comments: [done, open] })).toBe(false);
  });
  it("writes a range so that it can be read back", () => {
    expect(rangeOf(withRange("Why?", 18, 12))).toEqual({ from: 12, to: 18 });
    expect(withRange("Why?", 4, 4)).toBe("Why?");
    expect(rangeOf("Lines 1 to 2 are odd")).toBeNull();
  });
  it("gives every line a key of its own", () => {
    const lines = models[0]!.patch.hunks[0]!.lines;
    expect(lines.map(lineKey)).toEqual(["o1", "n1", "n2"]);
  });
});
