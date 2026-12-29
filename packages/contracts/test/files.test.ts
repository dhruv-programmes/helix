import { describe, expect, it } from "vitest";
import { fileLinks, formatFile, joinFiles, plainText, splitFiles } from "../src/index.ts";

const id = (n: number) => `att_${String(n).padStart(22, "0")}`;
const picture = { id: id(1), name: "login.png", isImage: true, note: "1280 × 720, 182 KB" };
const file = { id: id(2), name: "trace (1).har", isImage: false, note: "2.1 MB" };

describe("files in markdown", () => {
  it("are written as pictures and links, and read back", () => {
    expect(formatFile(picture)).toBe(`![login.png](/api/v1/files/${id(1)} "1280 × 720, 182 KB")`);
    expect(fileLinks(`See ${formatFile(picture)} and ${formatFile(file)}.`)).toEqual([picture, file]);
    expect(formatFile({ ...file, name: "a]\n[b", note: "" })).toBe(`[a   b](/api/v1/files/${id(2)})`);
    expect(plainText(formatFile(file))).toBe("trace (1).har");
  });
  it("ignore addresses that are not files of this HELIX", () => {
    expect(fileLinks(`[a](https://x.test/api/v1/files/${id(1)}) [b](/api/v1/files/../secret)`)).toEqual([]);
  });
  it("come off the end of a text and go back on unchanged", () => {
    for (const text of ["", "One line", "Two\n\nparagraphs"]) {
      const joined = joinFiles(text, [picture, file]);
      expect(splitFiles(joined)).toEqual({ text, files: [picture, file] });
    }
    expect(splitFiles("No files\n\n")).toEqual({ text: "No files", files: [] });
    expect(joinFiles("No files", [])).toBe("No files");
  });
  it("stay where somebody put them between words", () => {
    for (const text of [`Look at this:\n${formatFile(picture)}`, `${formatFile(picture)}\n\nThat was it`])
      expect(splitFiles(text)).toEqual({ text, files: [] });
  });
});

it("closes a block of code that was left open, so the files below it are shown", () => {
  const file = { id: `att_${"0".repeat(22)}`, name: "a.png", isImage: true, note: "" };
  const link = formatFile(file);
  expect(joinFiles("Log:\n```\nboom", [file])).toBe(`Log:\n\`\`\`\nboom\n\`\`\`\n\n${link}`);
  expect(joinFiles("~~~~ts\n```\nboom", [file])).toBe(`~~~~ts\n\`\`\`\nboom\n~~~~\n\n${link}`);
  for (const text of ["```\nboom\n```", "1. ```js\n   a\n   ```", "- ```\n  a\n\nAfter", "Use ``` here", "```a``` b"])
    expect(joinFiles(text, [file])).toBe(`${text}\n\n${link}`);
});
