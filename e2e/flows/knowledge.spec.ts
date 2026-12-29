import { expect, open, test, unique } from "../helix.ts";

test("a document is written from the keyboard, saves by itself, and others see it", async ({ page, context }) => {
  const title = `Kiln notes ${unique()}`;
  await open(page, "/issues");
  await page.keyboard.press("Shift+D");
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toBeFocused();
  // Typed straight on, the way people do: nothing may be lost between the title and the text.
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Fire at 1200 degrees.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Let it cool for a day.");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  const colleague = await context.newPage();
  await open(colleague, new URL(page.url()).pathname);
  await expect(colleague.getByRole("textbox", { name: "Text" })).toContainText("Let it cool for a day.");

  // Both write, in different places. Neither may lose a word, or their caret.
  await colleague.getByText("Fire at 1200 degrees.").click();
  await colleague.keyboard.press("End");
  await colleague.keyboard.type(" Slowly.");
  await expect(page.getByRole("textbox", { name: "Text" })).toContainText("Fire at 1200 degrees. Slowly.");
  await page.keyboard.type(" Then open it.");
  await expect(colleague.getByRole("textbox", { name: "Text" })).toContainText("Let it cool for a day. Then open it.");
  await expect(colleague.getByRole("textbox", { name: "Text" })).toContainText("Fire at 1200 degrees. Slowly.");

  await page.reload();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(title);
  await expect(page.getByRole("textbox", { name: "Text" })).toContainText("Then open it.");
});

test("the boxes of a checklist stand on the line of their text", async ({ page }) => {
  await open(page, "/knowledge");
  await page.getByText("Accessibility checklist").first().click();
  const items = page.locator('ul[data-type="taskList"] > li');
  await expect(items).toHaveCount(6);
  for (const item of await items.all()) {
    const [box, text] = await Promise.all([item.locator("input").boundingBox(), item.locator("p").boundingBox()]);
    if (!box || !text) throw new Error("A task without a box or text");
    expect(Math.abs(box.y + box.height / 2 - (text.y + text.height / 2))).toBeLessThan(1.5);
  }
});
