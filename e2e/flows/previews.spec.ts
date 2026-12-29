import { expect, open, test } from "../helix.ts";

const card = (page: import("@playwright/test").Page) => page.getByRole("tooltip");

test("a preview opens on hover, stays while the pointer moves into it, and leaves", async ({ page, newIssue }) => {
  const { title } = await newIssue("Previewed");
  await open(page, "/issues");
  // By its title: other tests add rows above it meanwhile.
  const row = page.locator("[data-row]", { hasText: title });
  await row.hover({ position: { x: 300, y: 12 } });
  await expect(card(page)).toContainText(title);
  const box = await card(page).boundingBox();
  if (!box) throw new Error("The card has no size");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
  await page.waitForTimeout(500);
  await expect(card(page)).toContainText(title);
  await page.mouse.move(2, 2);
  await expect(card(page)).toBeHidden();
});

test("commits and changed files have previews, for the pointer and for the arrow keys", async ({ page, api }) => {
  const { tables } = await api.call("sync.bootstrap");
  const run = tables.executions.find(({ headSha, filesChanged, state }) =>
    Boolean(headSha && filesChanged > 1 && state === "ready"),
  );
  const sha = run?.headSha as string;
  const files = await api.call("executions.files", { params: { id: run?.id as string } });
  await open(page, `/executions/${run?.id}?tab=changes&commit=${sha}`);
  await page.getByRole("region", { name: "Commits" }).getByRole("listitem").first().hover();
  await expect(card(page)).toContainText(sha.slice(0, 7));

  const list = page.getByRole("list", { name: "Changed files" });
  await list.locator("[data-obj^='file:']").first().hover();
  await expect(card(page)).toContainText(/\+\d/);
  await page.mouse.move(2, 2);
  await expect(card(page)).toBeHidden();

  // Clicking first: the keys count from the first arrow on, not only after another key.
  await page.getByRole("textbox", { name: "Find a changed file" }).click();
  const shown = () => page.evaluate(() => document.activeElement?.getAttribute("data-obj"));
  for (let i = 0; i < 2 * files.length && !(await shown())?.startsWith("file:"); i++)
    await page.keyboard.press("ArrowDown");
  const name = (await shown())?.split("/").at(-1) as string;
  await expect(card(page)).toContainText(name);
  await page.keyboard.press("Escape");
  await expect(card(page)).toBeHidden();
});

test("moving across a list does not flash previews", async ({ page }) => {
  await open(page, "/issues");
  const box = await page.locator("[data-row]").nth(1).boundingBox();
  if (!box) throw new Error("The row has no size");
  // The page's own clock, so a busy machine cannot turn passing over a row into resting on it.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1000);
  await page.mouse.move(box.x + 300, box.y + 5);
  for (let y = 35; y <= 305; y += 30) {
    await page.clock.runFor(16);
    await page.mouse.move(box.x + 300, box.y + y);
    await expect(card(page)).toHaveCount(0);
  }
  await page.mouse.move(2, 2);
  await page.clock.runFor(1000);
  await expect(card(page)).toHaveCount(0);

  // Resting on a row does show one, or the lines above would prove nothing.
  await page.mouse.move(box.x + 300, box.y + 5);
  await page.clock.runFor(400);
  await expect(card(page)).toBeVisible();
});
