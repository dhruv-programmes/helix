import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppContext } from "../src/kernel/context.ts";
import { isPrivateAddress, outbound, parseOutboundUrl } from "../src/services/outbound.ts";

const ctx = (allowPrivateNetwork: boolean) =>
  ({ version: "test", config: { allowPrivateNetwork } }) as unknown as AppContext;
const server = createServer((request, response) => {
  if (request.url === "/redirect") response.writeHead(302, { location: "http://169.254.169.254/latest" }).end();
  else response.end("x".repeat(request.url === "/big" ? 5000 : 2));
});
let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

describe("outbound requests", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "169.254.169.254",
    "192.168.0.1",
    "172.31.0.1",
    "100.64.0.1",
    "::1",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::7f00:1",
    "0.0.0.0",
  ])("treats %s as private", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });
  it.each(["1.1.1.1", "140.82.112.3", "2606:4700::1111"])("treats %s as public", (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });
  it.each([
    "http://localhost/x",
    "http://127.1/x",
    "http://2130706433/",
    "http://0x7f.1/",
    "http://[::ffff:127.0.0.1]/",
    "file:///etc/passwd",
    "http://user:pass@example.com/",
  ])("refuses %s", (url) => {
    expect(() => parseOutboundUrl(ctx(false), url)).toThrow();
  });
  it("checks the resolved address, not only the name", async () => {
    // This name resolves to loopback without looking private.
    await expect(outbound(ctx(false), base.replace("localhost", "localhost."))).rejects.toThrow(/private network/i);
  });
  it("reaches private addresses only when allowed, caps size and never follows redirects", async () => {
    expect((await outbound(ctx(true), base)).text).toBe("xx");
    await expect(outbound(ctx(true), `${base}/big`, { maxBytes: 1000 })).rejects.toThrow(/more than/);
    expect((await outbound(ctx(true), `${base}/redirect`)).status).toBe(302);
  });
});
