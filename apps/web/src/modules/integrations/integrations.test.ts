import { type Integration, integrationSchema, WEBHOOK_EVENTS } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api.ts";
import {
  accountOf,
  configOf,
  formOf,
  isLocalAddress,
  newWebhookSecret,
  permissionParts,
  problemsOf,
  refusalOf,
  targetChanged,
  withEncryption,
} from "./connection.ts";
import { deploySnippet, mcpSnippet, VERIFY_SNIPPET } from "./snippets.ts";
import { deliveryText, EVENT_TEXT, eventList, gaveUp, isFailing, shortUrl, urlProblem } from "./webhook-text.ts";

const stored = (kind: Integration["kind"], config: Record<string, unknown>, patch: Partial<Integration> = {}) =>
  integrationSchema.parse({
    id: "int_1",
    kind,
    name: "GitHub (octo)",
    status: "connected",
    config,
    hasSecret: true,
    permissions: [],
    lastCheckedAt: null,
    lastError: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...patch,
  });

describe("a connection's form", () => {
  it("leaves out what was not filled in, so the server's defaults apply", () => {
    expect(configOf("github", formOf(undefined))).toEqual({});
    expect(configOf("ai", formOf(undefined))).toEqual({ provider: "anthropic" });
    expect(configOf("email", { ...formOf(undefined), host: " smtp.test ", from: "a@b.test" })).toEqual({
      host: "smtp.test",
      from: "a@b.test",
      port: 465,
      secure: true,
    });
  });
  it("comes back the same after saving", () => {
    const config = { host: "smtp.test", port: 587, secure: false, username: "me", from: "a@b.test" };
    expect(configOf("email", formOf(stored("email", config)))).toEqual(config);
  });
  it("asks for a secret only where one is needed", () => {
    expect(problemsOf("github", formOf(undefined), undefined)).toHaveProperty("secret");
    expect(problemsOf("github", formOf(undefined), stored("github", {}))).toEqual({});
    const compatible = { ...formOf(undefined), provider: "openai_compatible" as const, baseUrl: "https://x.test/v1" };
    expect(problemsOf("ai", { ...compatible, model: "m" }, undefined)).toEqual({});
    expect(problemsOf("ai", compatible, undefined)).toEqual({ model: expect.any(String) });
  });
  it("asks for the secret again when the address changes, and only then", () => {
    const row = stored("github", { apiUrl: "https://api.github.com" });
    expect(targetChanged("github", { ...formOf(row), apiUrl: "https://api.github.com/" }, row)).toBe(false);
    const moved = { ...formOf(row), apiUrl: "https://git.test/api/v3" };
    expect(problemsOf("github", moved, row)).toHaveProperty("secret");
    expect(problemsOf("github", { ...moved, secret: "x" }, row)).toEqual({});
  });
  it("does not remove a secret the connection needs", () => {
    const row = stored("ai", { provider: "anthropic", baseUrl: "https://api.anthropic.com", model: "m" });
    expect(problemsOf("ai", formOf(row), row, true)).toHaveProperty("secret");
  });
  it("moves the port with the encryption, unless someone chose another", () => {
    const form = formOf(undefined);
    expect(withEncryption(form, false).port).toBe("587");
    expect(withEncryption({ ...form, port: "2525" }, false).port).toBe("2525");
  });
});

describe("what the server answers", () => {
  it("puts a refusal at its field, in a full sentence", () => {
    const refused = new ApiError(400, "bad_request", "GitHub did not accept this token.", { secret: "Not accepted" });
    expect(refusalOf(refused)).toEqual({ secret: "GitHub did not accept this token." });
    const format = new ApiError(400, "bad_request", "host: Fill this in", { "config.host": "Fill this in" });
    expect(refusalOf(format)).toEqual({ host: "Fill this in" });
    expect(refusalOf(new ApiError(400, "bad_request", "No answer."))).toEqual({ form: "No answer." });
  });
  it("splits a permission from the remark about it", () => {
    expect(permissionParts("Push branches")).toEqual({ what: "Push branches", note: null });
    expect(permissionParts("Push branches: it does not say")).toEqual({
      what: "Push branches",
      note: "It does not say",
    });
  });
  it("finds the account", () => {
    expect(accountOf(stored("github", {}))).toBe("octo");
    expect(accountOf(stored("github", {}, { name: "Our GitHub" }))).toBeNull();
  });
});

it("knows which addresses GitHub cannot reach", () => {
  for (const origin of ["http://localhost:3000", "http://127.0.0.1", "http://192.168.1.4", "http://helix.local"])
    expect(isLocalAddress(origin)).toBe(true);
  for (const origin of ["https://helix.example.com", "https://172.32.0.1", "https://localhost.example.com"])
    expect(isLocalAddress(origin)).toBe(false);
});
it("makes secrets the server accepts, and no two alike", () => {
  expect(newWebhookSecret()).toMatch(/^hlx_ghk_[\w-]{43}$/);
  expect(newWebhookSecret()).not.toBe(newWebhookSecret());
});

describe("webhooks", () => {
  it("has words for every event", () => {
    expect(Object.keys(EVENT_TEXT).sort()).toEqual([...WEBHOOK_EVENTS].sort());
  });
  it("says where a delivery stands and what comes next", () => {
    const base = { event: "issue.created", responseStatus: null, error: null };
    expect(deliveryText({ ...base, status: "delivered", attempts: 1, responseStatus: 204 })).toBe(
      "Delivered with status 204",
    );
    expect(deliveryText({ ...base, status: "delivered", attempts: 3, responseStatus: 200 })).toBe(
      "Delivered with status 200 on try 3",
    );
    expect(deliveryText({ ...base, status: "pending", attempts: 0 })).toBe("Waiting to be sent.");
    expect(deliveryText({ ...base, status: "pending", attempts: 2, responseStatus: 500 })).toBe(
      "Answered with status 500. Tried 2 of 6 times. The next try is 1 minute after the last one.",
    );
    expect(deliveryText({ ...base, status: "failed", attempts: 6 })).toBe("No answer. Gave up after 6 tries.");
    expect(deliveryText({ ...base, event: "test", status: "failed", attempts: 1, error: "Refused." })).toBe(
      "Refused. A test is tried once.",
    );
  });
  it("tells a hook HELIX turned off from one a person turned off", () => {
    expect(gaveUp({ enabled: false, failureCount: 50 })).toBe(true);
    expect(gaveUp({ enabled: false, failureCount: 3 })).toBe(false);
    expect(gaveUp({ enabled: true, failureCount: 50 })).toBe(false);
  });
  it("counts a hook as failing from its last answer, before HELIX gives up", () => {
    const at = "2026-01-01T00:00:00.000Z";
    expect(isFailing({ lastDeliveryAt: null, lastStatus: null, failureCount: 0 })).toBe(false);
    expect(isFailing({ lastDeliveryAt: at, lastStatus: 204, failureCount: 0 })).toBe(false);
    expect(isFailing({ lastDeliveryAt: at, lastStatus: 500, failureCount: 0 })).toBe(true);
    expect(isFailing({ lastDeliveryAt: at, lastStatus: null, failureCount: 0 })).toBe(true);
  });
  it("lists events as one line", () => {
    expect(eventList(["issue.created", "issue.updated"])).toBe("An issue is created, an issue changes");
    expect(eventList([...WEBHOOK_EVENTS])).toBe("Everything");
  });
  it("reads addresses", () => {
    expect(shortUrl("https://example.com/hooks?x=1")).toEqual({ host: "example.com", path: "/hooks?x=1" });
    expect(urlProblem("https://example.com")).toBeNull();
    for (const bad of ["", "example.com/hook", "ftp://example.com"]) expect(urlProblem(bad)).not.toBeNull();
  });
});

describe("snippets", () => {
  it("names this server and never a real token", () => {
    for (const client of ["claude", "codex", "cursor"] as const) {
      const { code } = mcpSnippet(client, "https://helix.test");
      expect(code).toContain("https://helix.test/mcp");
      expect(code).toContain("HELIX_TOKEN");
    }
    expect(mcpSnippet("claude", "https://helix.test", true).code).toContain('"Authorization: Bearer $env:HELIX_TOKEN"');
    expect(JSON.parse(mcpSnippet("cursor", "https://helix.test").code)).toHaveProperty("mcpServers.helix.url");
  });
  it("sends the body the deployment hook expects", () => {
    const { code } = deploySnippet("curl", "https://helix.test");
    const body = /-d "(.*)"$/.exec(code)?.[1]?.replaceAll('\\"', '"').replace("$(git rev-parse HEAD)", "a".repeat(40));
    expect(JSON.parse(body ?? "")).toEqual({ sha: "a".repeat(40), environment: "production", status: "success" });
  });
  it("shows a signature check that accepts what HELIX sends", async () => {
    const { createHmac } = await import("node:crypto");
    const source = VERIFY_SNIPPET.replace(/^import .*\n/, "").replace("export function", "return function");
    const crypto = await import("node:crypto");
    const isFromHelix = new Function("createHmac", "timingSafeEqual", "process", "Buffer", source)(
      crypto.createHmac,
      crypto.timingSafeEqual,
      { env: { HELIX_WEBHOOK_SECRET: "s" } },
      Buffer,
    ) as (headers: Record<string, string>, body: string) => boolean;
    const signature = `sha256=${createHmac("sha256", "s").update("123.{}").digest("hex")}`;
    const headers = { "x-helix-timestamp": "123", "x-helix-signature": signature };
    expect(isFromHelix(headers, "{}")).toBe(true);
    expect(isFromHelix(headers, "{ }")).toBe(false);
    expect(isFromHelix({}, "{}")).toBe(false);
  });
});
