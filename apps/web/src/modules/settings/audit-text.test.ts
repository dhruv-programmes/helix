import type { AuditEntry } from "@helix/contracts";
import { DEFAULT_WORKSPACE_SETTINGS } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { auditDetails, auditTarget, describeAudit, inTopic, matchesAudit } from "./audit-text.ts";

const say = (action: string, data: Record<string, unknown> = {}) => {
  const { before, object, after } = describeAudit({ action, data });
  return [before, object, after].filter(Boolean).join(" ");
};
const settings = DEFAULT_WORKSPACE_SETTINGS;

describe("the audit log in words", () => {
  it("says what changed about a member", () => {
    expect(say("member.updated", { changes: { role: { from: "member", to: "admin" } } })).toBe(
      "made a member an admin",
    );
    expect(say("member.updated", { changes: { active: { from: true, to: false } } })).toBe("deactivated a member");
  });
  it("names only the workspace settings that differ", () => {
    const to = {
      ...settings,
      syncIssueStatus: true,
      retention: { ...settings.retention, recordingsDays: 1 },
    };
    expect(say("workspace.updated", { changes: { settings: { from: settings, to } } })).toBe(
      "let runs move their issues and set session recordings to be kept for 1 day instead of 30",
    );
    expect(say("workspace.updated", { changes: { name: { from: "A", to: "B" } } })).toBe("renamed the workspace to B");
  });
  it("does not hide that failing checks were overridden", () => {
    expect(say("execution.reviewed", { decision: "approved", overrodeFailingChecks: true })).toBe(
      "approved a run although its checks had not passed",
    );
    expect(say("execution.reviewed", { decision: "changes_requested" })).toBe("asked for changes in a run");
  });
  it("tells a new password chosen with a link from a changed one, and who made the link", () => {
    expect(say("auth.password_reset")).toBe("chose a new password with a link");
    expect(say("member.password_link_created", { onServer: true })).toBe(
      "made a link to choose a new password for a member with the command on the server",
    );
  });
  it("shows an action it does not know, and survives missing data", () => {
    expect(say("vault.key_replaced")).toBe("key replaced vault");
    for (const action of [
      "member.updated",
      "workspace.updated",
      "customer.erased",
      "execution.evidence",
      "label.deleted",
    ])
      expect(say(action)).not.toMatch(/undefined|NaN|\[object/);
  });
});

describe("filtering", () => {
  const entry = (patch: Partial<AuditEntry>): AuditEntry => ({
    id: "aud_1",
    actor: { type: "user", id: "usr_1", name: "Priya Nair" },
    action: "token.created",
    targetType: "token",
    targetId: "tok_1",
    ip: "10.0.0.7",
    data: { name: "Nightly sync", scopes: ["workspace.read"] },
    createdAt: "2026-12-25T00:00:00.000Z",
    ...patch,
  });
  const all = { who: null, topic: null, query: "" } as const;
  it("matches people, words and addresses", () => {
    expect(matchesAudit(entry({}), { ...all, query: "priya nightly" })).toBe(true);
    expect(matchesAudit(entry({}), { ...all, query: "10.0.0" })).toBe(true);
    expect(matchesAudit(entry({}), { ...all, query: "priya weekly" })).toBe(false);
    expect(matchesAudit(entry({}), { ...all, who: "usr_2" })).toBe(false);
  });
  it("sorts actions into topics", () => {
    expect(inTopic("token.revoked", "access")).toBe(true);
    expect(inTopic("token.revoked", "removed")).toBe(true);
    expect(inTopic("workspace.exported", "removed")).toBe(true);
    expect(inTopic("execution.reviewed", "setup")).toBe(false);
  });
  it("links only what HELIX can open", () => {
    expect(auditTarget(entry({}))).toBeNull();
    expect(auditTarget(entry({ targetType: "execution", targetId: "exe_1" }))).toEqual({
      type: "execution",
      id: "exe_1",
    });
  });
});

it("lists what was recorded, and only the parts of a change that differ", () => {
  const to = { ...settings, requirePassingChecks: false };
  expect(auditDetails({ changes: { settings: { from: settings, to } } })).toEqual([
    ["settings, require passing checks", "yes → no"],
  ]);
  expect(auditDetails({ limits: { maxCostUsd: null }, scopes: ["a", "b"] })).toEqual([
    ["limits, max cost usd", "none"],
    ["scopes", "a, b"],
  ]);
});
