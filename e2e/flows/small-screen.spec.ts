import type { Locator, Page } from "@playwright/test";
import { expect, open, test } from "../helix.ts";

/** What a narrow window, a phone and a finger get. Reads the demo company and changes nothing. */

const PHONE = { width: 390, height: 844 };

test("an issue shows the same facts in a narrow window", async ({ page }) => {
  await page.setViewportSize({ width: 860, height: 900 });
  await open(page, "/issues/SHOP-35");
  const properties = page.getByRole("main");
  await expect(properties.getByLabel("Due date"), "a date that is set is never hidden").toBeVisible();
  await expect(properties.getByRole("heading", { name: "Relations" })).toBeVisible();
  await expect(properties.getByRole("heading", { name: "Where it happened" })).toBeVisible();

  await expect(properties.getByText("Reporter", { exact: true })).toBeHidden();
  await properties.getByRole("button", { name: "More properties" }).click();
  for (const name of ["Type", "Parent", "Reporter", "Created"])
    await expect(properties.getByText(name, { exact: true }), name).toBeVisible();
});

test("the keyboard focus can be seen on the main button of a page", async ({ page }) => {
  await open(page, "/issues");
  const button = page.getByRole("button", { name: /^New issue/ });
  const ring = () => button.evaluate((element) => getComputedStyle(element).boxShadow);
  const before = await ring();
  await page.keyboard.press("Tab");
  await button.focus();
  expect(await button.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  expect(await ring()).not.toBe(before);
});

test.describe("on a phone", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  test("the graph starts as a list, and the picture is one tap away", async ({ page }) => {
    await open(page, "/knowledge?tab=graph");
    const list = page.getByRole("radio", { name: "List" });
    await expect(list).toBeChecked();
    await page.getByRole("radio", { name: "Graph" }).tap();
    await expect(page).toHaveURL(/view=graph/);
    await expect(list).not.toBeChecked();
  });

  test("small controls in a row can be hit with a finger", async ({ page }) => {
    await open(page, "/issues");
    const row = page.getByRole("button", { name: /^Priority of / }).first();
    await expect(row).toBeVisible();
    const names = [/^Priority of /, /^Status of /, /^Assign |is assigned to/];
    for (const name of names) {
      const { width, height } = await reach(page.getByRole("button", { name }).first());
      expect(height, `${name} from top to bottom`).toBeGreaterThanOrEqual(40);
      expect(width, `${name} from side to side`).toBeGreaterThanOrEqual(32);
    }
  });

  test("nothing sticks out of a very small window", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    for (const path of ["/", "/issues", "/issues/SHOP-35", "/executions", "/feedback", "/analytics"]) {
      await open(page, path);
      expect(await sticksOut(page), path).toEqual([]);
    }
  });
});

/** How far a tap may land from the middle of a control and still hit it, asked of the page itself. */
const reach = (control: Locator) =>
  control.evaluate((element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    const [x, y] = [left + width / 2, top + height / 2];
    const hits = (dx: number, dy: number) => element.contains(document.elementFromPoint(x + dx, y + dy));
    const far = (dx: number, dy: number) => {
      let steps = 0;
      while (steps < 60 && hits(dx * (steps + 1), dy * (steps + 1))) steps++;
      return steps;
    };
    return { width: far(-1, 0) + far(1, 0) + 1, height: far(0, -1) + far(0, 1) + 1 };
  });

/** Buttons whose right end is outside the window without anything to scroll them into it. */
const sticksOut = (page: Page) =>
  page.evaluate(() => {
    const scrolls = (element: Element | null): boolean =>
      element !== null &&
      (["auto", "scroll"].includes(getComputedStyle(element).overflowX) || scrolls(element.parentElement));
    return [...document.querySelectorAll("main button, main a")]
      .filter((element) => {
        const { right, width } = element.getBoundingClientRect();
        return width > 1 && right > window.innerWidth + 1 && !scrolls(element.parentElement);
      })
      .map((element) => element.getAttribute("aria-label") ?? element.textContent);
  });
