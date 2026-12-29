import { describe, expect, it } from "vitest";
import { foldLibraries, librariesOf, readTrace, splitTitle } from "./error-stack.ts";

const V8 = `TypeError: Cannot read properties of undefined (reading 'id')
    at submitPayment (https://shop.test/assets/checkout/submit-payment.js:48:31)
    at async onClick (https://shop.test/assets/checkout/pay-button.js?v=3:22:7)
    at new Basket (app:///src/basket.ts:9:1)
    at https://shop.test/assets/main.js:1:2
    at HTMLButtonElement.dispatch (https://shop.test/assets/vendor/react-dom.js:8214:16)
    at Array.map (<anonymous>)
    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)`;

describe("reading a trace", () => {
  it("knows the format of Chrome and Node.js", () => {
    const { head, frames } = readTrace(V8);
    expect(head).toBe("TypeError: Cannot read properties of undefined (reading 'id')");
    expect(frames.map(({ name, path, line, column, own }) => [name, path, line, column, own])).toEqual([
      ["submitPayment", "/assets/checkout/submit-payment.js", 48, 31, true],
      ["onClick", "/assets/checkout/pay-button.js", 22, 7, true],
      ["new Basket", "/src/basket.ts", 9, 1, true],
      [null, "/assets/main.js", 1, 2, true],
      ["HTMLButtonElement.dispatch", "/assets/vendor/react-dom.js", 8214, 16, false],
      ["Array.map", null, null, null, false],
      ["process.processTicksAndRejections", "node:internal/process/task_queues", 105, 5, false],
    ]);
  });
  it("knows the format of Firefox and Safari", () => {
    const { head, frames } = readTrace(
      "stopLabel@https://shop.test/src/stop.js:18:31\n@https://shop.test/a.js:1:2\nmap@[native code]",
    );
    expect(head).toBe("");
    expect(frames.map(({ name, path, line, own }) => [name, path, line, own])).toEqual([
      ["stopLabel", "/src/stop.js", 18, true],
      [null, "/a.js", 1, true],
      ["map", null, null, false],
    ]);
  });
  it("keeps messages of several lines, and lines it does not know", () => {
    const { head, frames } = readTrace("Error: first\nsecond line\n    at a (/x.js:1:1)\nCaused by: Error: inner");
    expect(head).toBe("Error: first\nsecond line");
    expect(frames.map((frame) => frame.name)).toEqual(["a", "Caused by: Error: inner"]);
  });
  it("does not make up frames", () => {
    expect(readTrace("Script error.")).toEqual({ head: "Script error.", frames: [] });
    expect(readTrace("Error: write to me@example.test").frames).toEqual([]);
  });
});

describe("library frames", () => {
  it("are folded into one line each time", () => {
    const sections = foldLibraries(readTrace(V8).frames);
    expect(sections.map((section) => (section.own ? section.frame.name : section.frames.length))).toEqual([
      "submitPayment",
      "onClick",
      "new Basket",
      null,
      3,
    ]);
    const last = sections.at(-1);
    expect(last && !last.own && librariesOf(last.frames)).toBe("react-dom, the browser and others");
  });
  it("are shown when there is nothing else", () => {
    const { frames } = readTrace(
      "Error: x\n    at connect (/srv/node_modules/.pnpm/pg@8/node_modules/pg/lib/pool.js:4:1)",
    );
    expect(foldLibraries(frames)).toEqual([{ own: true, frame: frames[0] }]);
    expect(librariesOf(frames)).toBe("pg");
  });
});

it("tells the type from the message", () => {
  expect(splitTitle("TypeError: x is not a function")).toEqual({ type: "TypeError", message: "x is not a function" });
  expect(splitTitle("DB.QueryError: a: b")).toEqual({ type: "DB.QueryError", message: "a: b" });
  expect(splitTitle("Script error.")).toEqual({ type: null, message: "Script error." });
  expect(splitTitle("could not load: x")).toEqual({ type: null, message: "could not load: x" });
});
