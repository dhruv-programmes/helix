import { describe, expect, it } from "vitest";
import {
  fieldKey,
  freeHue,
  HUES,
  projectFacts,
  readLines,
  readOrigin,
  suggestKey,
  textOn,
  widgetSnippet,
} from "./facts.ts";

const none = { issues: [], feedback: [], executions: [], pullRequests: [], documents: [] };

describe("projectFacts", () => {
  it("counts what is open, critical, unread, active and worked on, and finds the last change", () => {
    const facts = projectFacts({
      ...none,
      issues: [
        { status: "todo", severity: "critical", updatedAt: "2026-01-02" },
        { status: "resolved", severity: "critical", updatedAt: "2026-01-04" },
        { status: "triage", severity: null, updatedAt: "2026-01-01" },
      ],
      feedback: [{ status: "new", updatedAt: "2026-01-03" }],
      executions: [
        { state: "running", updatedAt: "2026-01-01" },
        { state: "queued", updatedAt: "2026-01-01" },
        { state: "paused", updatedAt: "2026-01-01" },
        { state: "ready", updatedAt: "2026-01-05" },
        { state: "completed", updatedAt: "2026-01-01" },
      ],
      pullRequests: [
        { state: "open", updatedAt: "2026-01-01" },
        { state: "merged", updatedAt: "2026-01-01" },
      ],
    } as never);
    expect(facts).toEqual({
      open: 2,
      critical: 1,
      feedback: 1,
      active: 3,
      working: 1,
      ready: 1,
      openPullRequests: 1,
      lastChange: "2026-01-05",
    });
  });
  it("does not invent a date for an empty project", () => {
    expect(projectFacts(none).lastChange).toBeNull();
  });
});

describe("suggestKey", () => {
  const suggest = (name: string, ...taken: string[]) => suggestKey(name, new Set(taken));
  it("uses initials, or the start of a single word", () => {
    expect(suggest("Payments API")).toBe("PA");
    expect(suggest("Storefront")).toBe("STOR");
    expect(suggest("Électricité")).toBe("ELEC");
    expect(suggest("42 days")).toBe("DAYS");
  });
  it("avoids keys in use, and gives nothing when there is no letter", () => {
    expect(suggest("Storefront", "STOR")).toBe("STO");
    expect(suggest("Payments API", "PA")).toBe("PAYM");
    expect(suggest("Go", "GO")).toBe("GO2");
    expect(suggest("X")).toBe("X2");
    expect(suggest("123")).toBe("");
    expect(suggest("")).toBe("");
  });
});

it("freeHue picks the colour furthest from the others", () => {
  expect(HUES).toContain(freeHue([]));
  expect(freeHue([28, 158, 212])).toBe(290);
});

describe("readOrigin", () => {
  const origin = (text: string) => {
    const result = readOrigin(text);
    return "origin" in result ? result.origin : null;
  };
  it("shortens an address to what the browser sends", () => {
    expect(origin("https://Shop.example.com/cart?x=1")).toBe("https://shop.example.com");
    expect(origin("shop.example.com")).toBe("https://shop.example.com");
    expect(origin("https://shop.example.com:443")).toBe("https://shop.example.com");
    expect(origin("localhost:3000")).toBe("http://localhost:3000");
    expect(origin("https://*.example.com/")).toBe("https://*.example.com");
    expect(origin("capacitor://localhost")).toBe("capacitor://localhost");
  });
  it("refuses what could never match", () => {
    for (const text of [
      "*",
      "https://",
      "https://a.*.com",
      "not a site",
      "https://user@example.com",
      "ftp://example.com",
    ])
      expect(origin(text)).toBeNull();
  });
});

it("readLines drops blanks and repeats", () => {
  expect(readLines(" a \n\nb\na\n")).toEqual(["a", "b"]);
});

it("widgetSnippet names the environment only when it is not production", () => {
  const app = { ingestKey: "hlx_pub_x", environment: "production" };
  expect(widgetSnippet("https://helix.test", app)).toBe(
    '<script src="https://helix.test/widget/widget.js" data-key="hlx_pub_x" async></script>',
  );
  expect(widgetSnippet("https://helix.test", { ...app, environment: 'a"b' })).toContain(
    'data-environment="a&quot;b" async',
  );
});

it("fieldKey makes a stable name that is not taken", () => {
  expect(fieldKey("Order number", [])).toBe("order_number");
  expect(fieldKey("Order number", ["order_number"])).toBe("order_number_2");
  expect(fieldKey("2nd phone", [])).toBe("nd_phone");
  expect(fieldKey("???", [])).toBe("field");
});

it("textOn picks the colour that reads better on the accent", () => {
  expect(textOn("#2563eb")).toBe("#ffffff");
  expect(textOn("#ffd400")).toBe("#000000");
  expect(textOn("#000000")).toBe("#ffffff");
});
