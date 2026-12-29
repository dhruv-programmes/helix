import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AUTHOR } from "@/preview/author.tsx";
import { closePreview, HoverLayer } from "@/preview/layer.tsx";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  act(closePreview);
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("hovering the author's name shows their GitHub card, without asking GitHub", () => {
  render(
    <>
      <a href={AUTHOR.url} data-card="author">
        {AUTHOR.name}
      </a>
      <p>Elsewhere</p>
      <HoverLayer />
    </>,
  );
  const over = (element: Element) => fireEvent.pointerOver(element, { pointerType: "mouse" });
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  const card = () => screen.queryByRole("tooltip");

  over(screen.getByRole("link"));
  wait(150);
  const shown = within(card() as HTMLElement);
  expect(shown.getByText(`@${AUTHOR.login}`).closest("a")?.getAttribute("href")).toBe(AUTHOR.url);
  expect(shown.getByRole("link", { name: "Follow Dhruv on GitHub" }).getAttribute("href")).toBe(AUTHOR.url);
  expect(shown.getByText(AUTHOR.site).getAttribute("href")).toBe(`https://${AUTHOR.site}`);

  // The pointer can move into the card to use its links.
  over(shown.getByText(AUTHOR.site));
  wait(1000);
  expect(card()).not.toBeNull();
  over(screen.getByText("Elsewhere"));
  wait(1000);
  expect(card()).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
