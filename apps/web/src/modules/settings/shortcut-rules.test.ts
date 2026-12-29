import { describe, expect, it } from "vitest";
import { assignKeys, canContinue, refuseKeys } from "./shortcut-rules.ts";

describe("choosing keys", () => {
  it("keeps list and browser keys out", () => {
    expect(refuseKeys("j", {})).toContain("next row");
    expect(refuseKeys("mod+w", {})).toContain("browser");
    expect(refuseKeys("g mod+t", {})).toContain("browser");
    expect(refuseKeys("g j", {})).toBeNull();
    expect(refuseKeys("shift+k", {})).toBeNull();
  });
  it("does not let a command that works while typing take a letter", () => {
    expect(refuseKeys("b", { global: true })).toContain("while you type");
    expect(refuseKeys("shift+b", { global: true })).toContain("while you type");
    expect(refuseKeys("mod+b", { global: true })).toBeNull();
    expect(refuseKeys("alt+b", { global: true })).toBeNull();
    expect(refuseKeys("f2", { global: true })).toBeNull();
    // Pairs never start while typing, so they are safe.
    expect(refuseKeys("g b", { global: true })).toBeNull();
  });
  it("waits for a second key only after a plain one", () => {
    expect(canContinue("g")).toBe(true);
    expect(canContinue("shift+g")).toBe(true);
    expect(canContinue("mod+g")).toBe(false);
    expect(canContinue("g i")).toBe(false);
  });
});

describe("storing keys", () => {
  const create = { id: "issue.create", shortcut: "c" };
  const plain = { id: "view.theme" };
  it("stores only what differs from the default", () => {
    expect(assignKeys({}, create, "n")).toEqual({ "issue.create": "n" });
    expect(assignKeys({ "issue.create": "n" }, create, "c")).toEqual({});
    expect(assignKeys({ "view.theme": "t" }, plain, "")).toEqual({});
    expect(assignKeys({}, create, "")).toEqual({ "issue.create": "" });
  });
  it("takes the keys from whoever had them", () => {
    expect(assignKeys({}, plain, "c", [create])).toEqual({ "view.theme": "c", "issue.create": "" });
    // Without keys of its own the loser goes back to none, which is its default.
    expect(assignKeys({ "view.theme": "n" }, create, "n", [plain])).toEqual({ "issue.create": "n" });
  });
});
