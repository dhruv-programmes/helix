import { expect, it } from "vitest";
import { partialText } from "./partial.tsx";

it("says nothing while everything is in the browser", () => {
  expect(partialText(["issues", "feedback"], [])).toBeNull();
  expect(partialText(["issues"], ["customers"])).toBeNull();
});

it("names what is incomplete on this page, and only that", () => {
  expect(partialText(["issues", "feedback"], ["issues", "notifications"])).toMatch(
    /^Not every issue is in the browser/,
  );
  expect(partialText(["issues", "feedback", "executions"], ["feedback", "issues", "executions"])).toMatch(
    /^Not every issue, report and run is/,
  );
});
