import { commandBar, expect, open, search, test } from "../helix.ts";

/** Where the keyboard is after something opened and closed again. Only a real browser moves the focus like this. */

test("a bar opened right after moving in a list keeps the keyboard", async ({ page, newIssue }) => {
  await newIssue("Moved over");
  await newIssue("Moved over");
  await open(page, "/issues?q=Moved");
  await page.locator("[data-row]").nth(1).waitFor();
  await page.keyboard.press("j");
  for (const key of ["s", "p", "s"]) {
    // Within one frame, as somebody does who knows the keys.
    await page.evaluate((next) => {
      for (const pressed of ["j", "k", next])
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent("keydown", { key: pressed, bubbles: true, cancelable: true }),
        );
    }, key);
    const bar = page.getByRole("dialog").getByRole("combobox");
    await expect(bar).toBeVisible();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await expect(bar).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
    await expect(page.locator("[data-row] a:focus")).toHaveCount(1);
  }
});

test("a comment is written on after a look at the command bar", async ({ page, newIssue }) => {
  const issue = await newIssue("Commented");
  await open(page, `/issues/${issue.identifier}`);
  await page.keyboard.press("m");
  const comment = page.getByRole("textbox", { name: /comment/i }).first();
  await expect(comment).toBeFocused();
  await page.keyboard.type("Seen on");
  await search(page, "nothing in particular");
  // Neither Tab nor a click on the text around the field leaves it without a keyboard.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("combobox")).toBeFocused();
  // Where the caret is at the moment the comment has the focus again, before anything else can run.
  await comment.evaluate((field) =>
    field.addEventListener("focus", () =>
      queueMicrotask(() => document.body.setAttribute("data-caret", String(getSelection()?.anchorOffset))),
    ),
  );
  // The first empties the field.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(commandBar(page)).toBeHidden();
  await expect(page.locator("body")).toHaveAttribute("data-caret", String("Seen on".length));
  await page.keyboard.type(" Monday");
  await expect(comment).toContainText("Seen on Monday");
});

test("a dialog opened with the right mouse button can be typed in at once", async ({ page, newIssue }) => {
  const issue = await newIssue("Right-clicked");
  await open(page, "/issues?q=Right-clicked");
  const row = page.locator("[data-row]", { hasText: issue.title });
  await row.getByRole("link").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /Delete issue/ }).click();
  const question = page.getByRole("alertdialog");
  await expect(question).toBeVisible();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(question.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(question).toBeHidden();
  await expect(row.locator(":focus")).toHaveCount(1);
});
