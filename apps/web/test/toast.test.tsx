import { act, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { Toaster, toast } from "../src/components/ui/toast.tsx";

const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 20))));

it("moves a message above a bar that appears after it, and back", async () => {
  render(<Toaster />);
  act(() => void toast({ message: "Sent" }));
  const list = screen.getByRole("list", { name: "Notifications" });
  expect(list.style.bottom).toBe("12px");

  const bar = document.createElement("div");
  bar.dataset.bottomBar = "";
  Object.defineProperty(bar, "offsetHeight", { value: 48 });
  document.body.append(bar);
  await frame();
  expect(list.style.bottom).toBe("60px");

  bar.remove();
  await frame();
  expect(list.style.bottom).toBe("12px");
});
