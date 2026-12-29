import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useSession } from "../src/data/sync.ts";
import { setSetupHidden, useSetupHidden } from "../src/modules/home/setup-list.ts";
import { Start } from "../src/modules/home/start.tsx";

const enter = (id: string) => useSession.setState({ workspace: { id } } as never);
function Home() {
  return useSetupHidden() ? <p>No list</p> : <Start started onHide={() => setSetupHidden(true)} />;
}

beforeEach(() => {
  localStorage.clear();
  enter("ws_1");
});
afterEach(cleanup);

it("is put away on this device for this workspace only, and can come back", () => {
  render(<Home />);
  fireEvent.click(screen.getByRole("button", { name: "Hide the setup list" }));
  expect(screen.getByText("No list")).toBeTruthy();
  expect(localStorage.getItem("helix:setup-hidden:ws_1")).toBe("1");

  act(() => enter("ws_2"));
  expect(screen.queryByText("No list")).toBeNull();
  act(() => enter("ws_1"));
  expect(screen.getByText("No list")).toBeTruthy();
  act(() => setSetupHidden(false));
  expect(screen.queryByText("No list")).toBeNull();
  expect(localStorage.getItem("helix:setup-hidden:ws_1")).toBeNull();
});

it("remembers what an earlier visit chose", () => {
  localStorage.setItem("helix:setup-hidden:ws_3", "1");
  enter("ws_3");
  render(<Home />);
  expect(screen.getByText("No list")).toBeTruthy();
});

it("offers no button before the first issue", () => {
  render(<Start started={false} onHide={() => undefined} />);
  expect(screen.queryByRole("button", { name: "Hide the setup list" })).toBeNull();
});
