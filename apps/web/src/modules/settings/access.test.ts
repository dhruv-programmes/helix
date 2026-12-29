import { CAPABILITIES, type Role } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { CAPABILITY_TEXT, grantableScopes, memberRules, whoCan } from "./access.ts";

const person = (id: string, role: Role, active = true) => ({ id, role, active });
const maya = person("maya", "owner");
const otto = person("otto", "owner");
const tomas = person("tomas", "admin");
const priya = person("priya", "member");

describe("changing members", () => {
  it("protects the last active owner, also from themselves", () => {
    const rules = memberRules(maya, maya, [maya, tomas, person("gone", "owner", false)]);
    expect(rules).toMatchObject({ roles: [], canDeactivate: false });
    expect(rules.reason).toContain("only owner");
  });
  it("lets an owner change another owner, and an admin not", () => {
    expect(memberRules(maya, otto, [maya, otto, tomas]).roles).toContain("owner");
    expect(memberRules(tomas, otto, [maya, otto, tomas])).toMatchObject({ roles: [], canDeactivate: false });
  });
  it("lets an admin give every role except owner", () => {
    expect(memberRules(tomas, priya, [maya, tomas, priya]).roles).toEqual(["admin", "member", "viewer"]);
  });
  it("never offers people their own role", () => {
    expect(memberRules(tomas, tomas, [maya, tomas]).roles).toEqual([]);
  });
  it("offers members and viewers nothing, without a reason to puzzle over", () => {
    expect(memberRules(priya, tomas, [maya, tomas, priya])).toEqual({
      roles: [],
      canDeactivate: false,
      canReactivate: false,
      reason: null,
    });
  });
  it("only lets a deactivated person back in", () => {
    const gone = person("gone", "member", false);
    expect(memberRules(tomas, gone, [maya, tomas, gone])).toMatchObject({ canReactivate: true, roles: [] });
  });
});

it("says who to ask", () => {
  expect(whoCan("workspace.manage")).toBe("Owners");
  expect(whoCan("members.manage")).toBe("Admins and owners");
  expect(whoCan("issues.write")).toBe("Members, admins and owners");
});

it("describes every capability, and offers a token no more than its maker has", () => {
  expect(Object.keys(CAPABILITY_TEXT).sort()).toEqual([...CAPABILITIES].sort());
  expect(grantableScopes("admin")).not.toContain("workspace.manage");
  expect(grantableScopes(undefined)).toEqual([]);
});
