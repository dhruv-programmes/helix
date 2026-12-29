import { type CapturedDiagnostic, feedbackSubmissionSchema, INGEST_LIMITS } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import { parseBrowser, parseSystem, readEnvironment } from "../src/environment.ts";
import { buildSubmission, contextDiagnostic, createSubmissionId, type SubmissionInput } from "../src/submission.ts";
import { textOn } from "../src/ui/theme.ts";

const input = (changes: Partial<SubmissionInput> = {}): SubmissionInput => ({
  submissionId: createSubmissionId(),
  kind: "bug",
  message: "  It broke  ",
  user: null,
  email: "",
  environment: readEnvironment({ environment: "production", release: "1.0" }, []),
  customFields: {},
  diagnostics: [],
  recording: null,
  ...changes,
});
const entry = (at: number, message = "m"): CapturedDiagnostic => ({
  kind: "console",
  level: "info",
  message,
  data: {},
  at,
});

describe("buildSubmission", () => {
  it("produces what the contract accepts, with and without a person", () => {
    const anonymous = feedbackSubmissionSchema.strict().parse(buildSubmission(input()));
    expect(anonymous).toMatchObject({ message: "It broke", user: null, recording: null, recordingConsent: false });
    const known = buildSubmission(
      input({
        user: { id: "u_1", name: "n".repeat(500), email: "site@shop.test", plan: "" },
        email: " typed@shop.test ",
        recording: { startedAt: 1, durationMs: 2 },
        customFields: { area: "Cart", urgent: true },
      }),
    );
    const { user, recordingConsent } = feedbackSubmissionSchema.strict().parse(known);
    expect(user).toMatchObject({ externalId: "u_1", email: "typed@shop.test", plan: null, company: null });
    expect(user?.name).toHaveLength(200);
    expect(recordingConsent).toBe(true);
  });

  it("stays below the size limit by dropping the oldest diagnostics", () => {
    // Three bytes per character: counting characters instead of bytes would let this through.
    const diagnostics = Array.from({ length: 480 }, (_, at) => entry(at, "你".repeat(2_000)));
    const payload = buildSubmission(input({ diagnostics }));
    const bytes = new TextEncoder().encode(JSON.stringify(payload)).length;
    expect(bytes).toBeLessThan(INGEST_LIMITS.payloadBytes);
    expect(payload.diagnostics.length).toBeGreaterThan(50);
    expect(payload.diagnostics.at(-1)?.at).toBe(479);
  });

  it("carries facts from the site as one entry, redacted", () => {
    expect(contextDiagnostic({})).toBeNull();
    expect(contextDiagnostic({ cart: 1, token: "x" })?.data).toEqual({ cart: 1, token: "[redacted]" });
  });
});

describe("environment", () => {
  const CHROME =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
  it.each([
    [CHROME, "Chrome 140", "Windows", "Computer"],
    [`${CHROME} Edg/140.0.0.0`, "Edge 140", "Windows", "Computer"],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
      "Safari 18.1",
      "macOS",
      "Computer",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1",
      "Chrome 140",
      "iOS 18.2",
      "iPhone",
    ],
    [
      "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
      "Chrome 140",
      "Android 15",
      "Phone",
    ],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0", "Firefox 145", "Linux", "Computer"],
    ["curl/8.1", null, null, "Computer"],
  ])("reads %s", (userAgent, browser, os, device) => {
    expect(parseBrowser(userAgent)).toBe(browser);
    expect(parseSystem(userAgent)).toEqual({ os, device });
  });
  it("recognises an iPad that claims to be a Mac", () => {
    expect(parseSystem("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", undefined, 5).device).toBe("iPad");
  });
});

describe("textOn", () => {
  const luminance = (hex: string) => {
    const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  it("is readable on every colour", () => {
    const steps = ["00", "33", "66", "80", "99", "cc", "ff"];
    for (const r of steps)
      for (const g of steps)
        for (const b of steps) {
          const background = `#${r}${g}${b}`;
          const [light, dark] = [luminance(background), luminance(textOn(background))].sort((x, y) => y - x) as [
            number,
            number,
          ];
          expect((light + 0.05) / (dark + 0.05), background).toBeGreaterThanOrEqual(4.5);
        }
    expect(textOn("#2563eb")).toBe("#ffffff");
    expect(textOn("#ffd400")).toBe("#000000");
  });
});
