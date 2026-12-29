import { afterEach, expect, it, vi } from "vitest";
import { api } from "../src/lib/api.ts";

const answer = (status: number, body: object) => vi.stubGlobal("fetch", async () => Response.json(body, { status }));
afterEach(() => vi.unstubAllGlobals());

it("shows what is down when the health check says so, and still fails on every other refusal", async () => {
  const health = { status: "degraded", database: false, storage: true, details: null };
  answer(503, health);
  expect(await api("system.health")).toEqual(health);
  answer(503, { error: { code: "internal", message: "Try again later" } });
  await expect(api("system.health")).rejects.toMatchObject({ status: 503, message: "Try again later" });
});
