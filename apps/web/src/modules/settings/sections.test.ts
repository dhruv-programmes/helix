import { type Capability, can, type Role } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { SETTINGS, searchSettings, sectionOf } from "./sections.ts";

const as = (role: Role) => (capability: Capability) => can(role, capability);
const ids = (query: string, role: Role = "owner") => searchSettings(query, as(role)).map((entry) => entry.id);

describe("searching settings", () => {
  it("finds a setting by its name before one that only mentions it", () => {
    expect(ids("password")[0]).toBe("password");
    expect(ids("labels")[0]).toBe("labels");
    expect(ids("theme")[0]).toBe("theme");
  });
  it("finds a setting by words people use for it", () => {
    expect(ids("dark")).toContain("theme");
    expect(ids("gdpr")).toEqual(["erase"]);
    expect(ids("permissions")).toEqual(["roles"]);
  });
  it("needs every word", () => {
    expect(ids("keep recordings")).toEqual(["recordings"]);
    expect(ids("keep zebra")).toEqual([]);
    expect(ids("  ")).toEqual([]);
  });
  it("leaves out what the person cannot open", () => {
    expect(ids("revoke", "viewer")).toEqual([]);
    expect(ids("audit", "member")).toEqual(["audit-days"]);
    expect(ids("invite", "member")).toEqual([]);
    expect(ids("export", "admin")).toEqual([]);
  });
  it("points only at sections that exist, with ids that are not repeated", () => {
    expect(SETTINGS.every((entry) => sectionOf(entry.section))).toBe(true);
    expect(new Set(SETTINGS.map((entry) => entry.id)).size).toBe(SETTINGS.length);
  });
});
