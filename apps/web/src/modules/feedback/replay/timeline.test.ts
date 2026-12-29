import type { Diagnostic } from "@helix/contracts";
import { describe, expect, it } from "vitest";
import type { ReplayEvent } from "./events.ts";
import {
  density,
  gapAt,
  gapsOf,
  type Mark,
  markNear,
  marksOf,
  momentComment,
  momentHash,
  momentIn,
  neighbourMark,
  readMomentComment,
  shapeOf,
} from "./timeline.ts";

let n = 0;
const diagnostic = (part: Partial<Diagnostic>): Diagnostic => ({
  id: `dgn_${n++}`,
  kind: "console",
  level: "info",
  message: "",
  data: {},
  at: "2026-01-01T00:00:00.000Z",
  offsetMs: 0,
  ...part,
});
const mark = (kind: Mark["kind"], at: number): Mark => ({ id: `${kind}${at}`, kind, at, label: "" });

describe("marks", () => {
  it("come from what the browser reported", () => {
    const marks = marksOf(
      [
        diagnostic({ kind: "navigation", offsetMs: 0, message: "Opened /checkout" }),
        diagnostic({ kind: "network", offsetMs: 100, data: { status: 200 } }),
        diagnostic({ kind: "network", offsetMs: 200, data: { status: 502 }, message: "GET /a" }),
        diagnostic({ kind: "network", offsetMs: 300, data: { status: null }, message: "GET /b" }),
        diagnostic({ kind: "interaction", offsetMs: 400, data: { type: "change" } }),
        diagnostic({ kind: "interaction", offsetMs: 500, data: { type: "click" } }),
        diagnostic({ kind: "exception", level: "error", offsetMs: 501, message: "TypeError" }),
        diagnostic({ kind: "console", level: "warn", offsetMs: 600 }),
      ],
      [],
      1000,
    );
    expect(marks.map((each) => `${each.kind} ${each.at}`)).toEqual([
      "navigation 0",
      "request 200",
      "request 300",
      "click 500",
      "error 501",
    ]);
    expect(marks[1]?.label).toBe("502 GET /a");
    expect(marks[2]?.label).toBe("No answer GET /b");
  });
  it("show an exception that was also written to the console once", () => {
    const marks = marksOf(
      [
        diagnostic({ kind: "exception", level: "error", offsetMs: 500 }),
        diagnostic({ kind: "console", level: "error", offsetMs: 501 }),
        diagnostic({ kind: "console", level: "error", offsetMs: 900 }),
      ],
      [],
      1000,
    );
    expect(marks.map((each) => each.at)).toEqual([500, 900]);
  });
  it("leave out what happened before the recording and without a position", () => {
    const items = [-4000, null, 90_000].map((offsetMs) => diagnostic({ kind: "exception", level: "error", offsetMs }));
    expect(marksOf(items, [], 1000)).toEqual([]);
  });
  it("take clicks from the recording when nothing reported them", () => {
    const events: ReplayEvent[] = [
      { type: 4, timestamp: 1000, data: {} },
      { type: 3, timestamp: 1500, data: { source: 2, type: 2 } },
      { type: 3, timestamp: 1600, data: { source: 2, type: 1 } },
    ];
    expect(marksOf([], events, 1000)).toMatchObject([{ kind: "click", at: 500 }]);
  });
});

describe("waits", () => {
  it("are long stretches without anything", () => {
    expect(gapsOf([500, 1000, 12_000], [], 13_000)).toEqual([{ from: 1800, to: 11_200 }]);
    expect(gapsOf([10_000], [mark("error", 5000)], 20_000)).toEqual([
      { from: 0, to: 4200 },
      { from: 5800, to: 9200 },
      { from: 10_800, to: 20_000 },
    ]);
    expect(gapsOf([1000, 3000, 6000], [], 8000)).toEqual([]);
  });
  it("end where the action goes on", () => {
    const gaps = [{ from: 1800, to: 11_200 }];
    expect(gapAt(gaps, 1800)).toBe(gaps[0]);
    expect(gapAt(gaps, 11_200)).toBeUndefined();
  });
});

it("measures how busy each part is", () => {
  const events: ReplayEvent[] = [
    { type: 4, timestamp: 0, data: {} },
    { type: 3, timestamp: 100, data: { source: 1 } },
    { type: 3, timestamp: 110, data: { source: 0 } },
    { type: 3, timestamp: 1000, data: { source: 5 } },
  ];
  const shape = shapeOf(events);
  expect(shape).toEqual({ actions: [100, 1000], changes: [110] });
  const bars = density(shape, 1000, 4);
  expect(bars[0]).toBe(1);
  expect(bars[1]).toBe(0);
  expect(bars[3]).toBeGreaterThan(0.5);
});

describe("moving around", () => {
  const marks = [mark("click", 1000), mark("error", 1001), mark("click", 5000)];
  it("goes from step to step", () => {
    expect(neighbourMark(marks, 0, 1)?.at).toBe(1000);
    // The click and the error it caused are one step.
    expect(neighbourMark(marks, 1000, 1)?.at).toBe(5000);
    expect(neighbourMark(marks, 5000, 1)).toBeUndefined();
    expect(neighbourMark(marks, 5000, -1)?.at).toBe(1001);
  });
  it("catches the mark the pointer is near, problems first", () => {
    expect(markNear(marks, 990, 50)?.kind).toBe("error");
    expect(markNear(marks, 4980, 50)?.at).toBe(5000);
    expect(markNear(marks, 3000, 50)).toBeUndefined();
  });
});

describe("a moment in the address", () => {
  it("is read in seconds and in minutes", () => {
    expect(momentIn("#t=42")).toBe(42_000);
    expect(momentIn("#t=42.5")).toBe(42_500);
    expect(momentIn("#t=1:07")).toBe(67_000);
    for (const wrong of ["", "#t=", "#t=-3", "#t=soon", "#t=1:2:3", "#cmt_1"]) expect(momentIn(wrong)).toBeNull();
  });
  it("comes back as it was written", () => {
    expect(momentHash(12_345)).toBe("#t=12.3");
    expect(momentHash(12_000)).toBe("#t=12");
    expect(momentIn(momentHash(67_890))).toBe(67_800);
  });
});

describe("comments at a moment", () => {
  it("start with a link to it", () => {
    const body = momentComment("rec_1", 67_890, "  The button stays grey.\n\nTwice.");
    expect(body).toBe("[1:07](/recordings/rec_1#t=67.8) The button stays grey.\n\nTwice.");
    expect(readMomentComment(body, "rec_1")).toEqual({ at: 67_800, text: "The button stays grey.\n\nTwice." });
  });
  it("are found with a full address, and only for their own recording", () => {
    expect(readMomentComment("[0:03](https://helix.test/recordings/rec_1#t=3) x", "rec_1")).toEqual({
      at: 3000,
      text: "x",
    });
    expect(readMomentComment("[0:03](/recordings/rec_2#t=3) x", "rec_1")).toBeNull();
    expect(readMomentComment("See [0:03](/recordings/rec_1#t=3)", "rec_1")).toBeNull();
  });
});
