import { CHECK_INTERRUPTED, type Execution, type Verification } from "@helix/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NextStep } from "../src/modules/executions/review-bar.tsx";

vi.mock("../src/data/queries.ts", async (original) => ({
  ...(await original<object>()),
  useApi: () => ({ data: [], isFetching: false }),
}));
vi.mock("../src/data/access.ts", async (original) => ({ ...(await original<object>()), useCan: () => true }));
afterEach(cleanup);

const run = (change: Partial<Execution> = {}) =>
  ({
    id: "exe_1",
    state: "ready",
    headSha: "abcdef1234",
    filesChanged: 1,
    flags: [],
    evidence: { automated_tests: "skipped", independent: "passed" },
    ...change,
  }) as unknown as Execution;
const records = [
  { level: "automated_tests", source: "runner", status: "skipped", summary: CHECK_INTERRUPTED, headSha: "abcdef1234" },
  {
    level: "independent",
    source: "runner",
    status: "passed",
    summary: "",
    headSha: "abcdef1234",
    checks: [{ status: "passed", exitCode: 0 }],
  },
] as Verification[];
const show = (shown: Execution, proof: Verification[]) =>
  render(<NextStep run={shown} detail={undefined} records={proof} />);
const approve = () => fireEvent.click(screen.getByRole("button", { name: /^Approve/ }));

it("asks for no exception when the clean checkout made up for a check that was cut short", () => {
  show(run(), records);
  expect(screen.getByText(/HELIX's checks passed on/)).toBeTruthy();
  approve();
  expect(screen.queryByRole("checkbox")).toBeNull();
});

it("asks for one when nothing shows why the tests were skipped", () => {
  show(run(), []);
  expect(screen.getByText("Automated tests were skipped.")).toBeTruthy();
  approve();
  expect(screen.getByRole("checkbox", { name: "Approve although this is open" })).toBeTruthy();
});

it("says next to passed checks, and in the form, that a script they run was changed", () => {
  const warning = /A script that HELIX's checks run was changed\./;
  show(run({ flags: ["check_script_changed", "large_diff"] }), records);
  expect(screen.getByText(warning)).toBeTruthy();
  approve();
  expect(screen.getByText(warning).textContent).toContain("before you rely on the checks");
  expect(screen.queryByText(/large change/)).toBeNull();
});
