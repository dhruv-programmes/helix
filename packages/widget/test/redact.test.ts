import { describe, expect, it, vi } from "vitest";
import { formatConsole, redactText, stripUrl, toPlain } from "../src/redact.ts";

describe("stripUrl", () => {
  it("drops the query, the fragment and credentials", () => {
    expect(stripUrl("https://ann:pw@shop.test/cart?token=abc&step=2#top")).toBe("https://shop.test/cart");
  });
  it("keeps only the listed parameters", () => {
    expect(stripUrl("https://shop.test/p?id=7&email=a%40b.c", ["id"])).toBe("https://shop.test/p?id=7");
  });
  it("resolves relative addresses and hides the content of data and blob addresses", () => {
    expect(stripUrl("/api/x?y=1", [], "https://shop.test/a/b")).toBe("https://shop.test/api/x");
    expect(stripUrl("data:text/plain,secret")).toBe("data:…");
    expect(stripUrl("http://[broken")).toBe("(invalid address)");
  });
  it("removes tokens that sit in the path", () => {
    const token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVP";
    expect(stripUrl(`https://shop.test/reset/${token}`)).toBe("https://shop.test/reset/[redacted]");
  });
});

describe("redactText", () => {
  it.each([
    ["Authorization: Bearer abcdef123456", "abcdef123456"],
    ['{"password":"hunter2, with spaces"}', "hunter2"],
    [String.raw`{"body":"{\"api_key\":\"k-123\"}"}`, "k-123"],
    ["login failed password=hunter2&user=ann", "hunter2"],
    ["Set-Cookie: sid=s3cret; Path=/", "s3cret"],
    ["key sk_live_abcdefghijklmnop1234", "abcdefghijklmnop"],
    ["push failed for ghp_abcdefghijklmnopqrstuvwxyz0123", "ghp_abc"],
    ["card 4242 4242 4242 4242 declined", "4242 4242"],
    ["GET https://api.test/x?email=ann@example.com failed", "ann@example.com"],
  ])("removes the secret from %s", (text, secret) => {
    const out = redactText(text);
    expect(out).not.toContain(secret);
    // Redacting twice changes nothing, because console text passes through more than once.
    expect(redactText(out)).toBe(out);
  });

  it("leaves ordinary text, order numbers and stack positions alone", () => {
    const text = "Unexpected token < in JSON at order 1734999999999, basket total: 45.10";
    expect(redactText(text)).toBe(text);
    expect(redactText("at pay (https://shop.test/app.js?v=9:12:34)")).toBe("at pay (https://shop.test/app.js:12:34)");
  });

  it("stays fast on hostile input", () => {
    const started = performance.now();
    for (const text of ["https://a?".repeat(50_000), `${"password".repeat(20_000)}=`, "4 ".repeat(200_000)]) {
      redactText(text, 4_000);
    }
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("toPlain", () => {
  it("survives cycles, throwing getters and hostile proxies without running page code", () => {
    const getter = vi.fn(() => {
      throw new Error("boom");
    });
    const value: Record<string, unknown> = { name: "cart" };
    value.self = value;
    Object.defineProperty(value, "total", { get: getter, enumerable: true });
    value.proxy = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("no");
        },
      },
    );
    expect(toPlain(value)).toEqual({ name: "cart", self: "[Circular]", total: "[Getter]", proxy: "[Unreadable]" });
    expect(getter).not.toHaveBeenCalled();
  });

  it("allows the same object twice when it is not a cycle", () => {
    const shared = { a: 1 };
    expect(toPlain([shared, shared])).toEqual([{ a: 1 }, { a: 1 }]);
  });

  it("describes elements without their text and redacts by key", () => {
    const button = document.createElement("button");
    button.id = "pay";
    button.className = "big red";
    button.textContent = "Pay 45.10";
    expect(toPlain({ button, apiKey: "abc", nested: { password: 1 } })).toEqual({
      button: "<button#pay.big.red>",
      apiKey: "[redacted]",
      nested: { password: "[redacted]" },
    });
  });

  it("always produces bounded JSON", () => {
    const wide = Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`k${i}`, "x".repeat(500)]));
    let deep: unknown = "end";
    for (let i = 0; i < 5_000; i++) deep = { deep };
    const mixed = { wide, deep, big: 10n, nan: Number.NaN, sym: Symbol("s"), none: undefined, map: new Map([[1, 2]]) };
    expect(JSON.stringify(toPlain(mixed, 4_000)).length).toBeLessThan(8_000);
    expect(toPlain({ big: 10n, nan: Number.NaN, map: new Map([[1, 2]]) })).toEqual({
      big: "10",
      nan: "NaN",
      map: "[Map 1]",
    });
  });
});

describe("formatConsole", () => {
  it("fills placeholders like the console and drops styling", () => {
    expect(formatConsole(["%cShop%c %s has %d items", "color:red", "", "cart", 3])).toBe("Shop cart has 3 items");
    expect(formatConsole(["100% sure", { a: 1 }])).toBe('100% sure {"a":1}');
  });
  it("sees secrets that are split over arguments", () => {
    expect(formatConsole(["password:", "hunter2"])).toBe("password: [redacted]");
  });
});
