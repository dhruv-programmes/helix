import { commandBar, expect, open, search, test } from "../helix.ts";

test.describe("the command bar", () => {
  const cases: [string, string, string][] = [
    ["a typo", "adress chnaged", "Pay button does nothing after the delivery address is changed"],
    ["part of a word", "deliv addr", "Pay button does nothing after the delivery address is changed"],
    ["an id without its hyphen", "shop35", "Pay button does nothing after the delivery address is changed"],
    ["words in another order", "changed address pay", "Pay button does nothing after the delivery address is changed"],
  ];
  for (const [what, text, found] of cases)
    test(`finds an issue by ${what}`, async ({ page }) => {
      await open(page, "/projects");
      await search(page, text);
      // Reports that say the same may come first, but nobody should have to scroll.
      const results = commandBar(page).getByRole("option");
      await expect(results.filter({ hasText: found }).first()).toBeInViewport();
    });

  test("previews a result, and opens it without losing the place", async ({ page }) => {
    await open(page, "/projects");
    await search(page, "shop-35");
    await expect(commandBar(page).getByRole("complementary", { name: "Preview" })).toContainText("SHOP-35");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/issues\/SHOP-35$/);
    await page.keyboard.press("[");
    await expect(page).toHaveURL(/\/projects$/);
  });

  test("finds a commit by the start of its hash, and opens it where it can be read", async ({ page, api }) => {
    const { tables } = await api.call("sync.bootstrap");
    // Without a pull request the run is the only place that knows the commit.
    const run = tables.executions.find(({ headSha, filesChanged, pullRequestId, state }) =>
      Boolean(headSha && filesChanged > 0 && !pullRequestId && state === "ready"),
    );
    const sha = run?.headSha as string;
    await open(page, "/projects");
    await search(page, sha.slice(0, 7).toUpperCase());
    await expect(commandBar(page).getByRole("option")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/executions/${run?.id}\\?tab=changes&commit=${sha}$`));
    const commit = page.getByRole("region", { name: "Commits" }).locator("[aria-current]");
    await expect(commit).toContainText(sha.slice(0, 7));
    await expect(commit).toBeInViewport();
  });

  test("finds what somebody did, and opens the object at that entry", async ({ page }) => {
    await open(page, "/projects");
    await search(page, "priya changed status");
    const found = commandBar(page).getByRole("group", { name: "Activity" }).getByRole("option");
    await expect(found.first()).toContainText(/Priya Nair moved this issue from .+ to .+/);
    await found.last().click();
    await expect(page).toHaveURL(/\/issues\/.+#act_/);
    const entry = page.getByRole("region", { name: "Activity" }).locator("[aria-current]");
    await expect(entry).toContainText("Priya Nair moved this issue");
    await expect(entry).toBeInViewport();
  });

  test("runs commands, and offers those that fit the open object", async ({ page }) => {
    await open(page, "/issues/SHOP-35");
    await search(page, "copy id");
    await expect(commandBar(page).getByRole("option").first()).toContainText(/copy/i);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    const dark = () => page.evaluate(() => document.documentElement.classList.contains("dark"));
    const before = await dark();
    await search(page, "toggle theme");
    await page.keyboard.press("Enter");
    await expect.poll(dark).toBe(!before);
  });

  test("escape goes back exactly one step", async ({ page, newIssue }) => {
    const issue = await newIssue("One step");
    await open(page, `/issues/${issue.identifier}`);
    await page.keyboard.press("s");
    await expect(page.getByRole("dialog", { name: "Change status" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog"), "its own keys opened it, so there is no search to go back to").toHaveCount(
      0,
    );

    await search(page, "change status");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: "Change status" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(commandBar(page).getByRole("combobox")).toHaveValue("change status");
  });

  test("says so when nothing matches", async ({ page }) => {
    await open(page, "/issues");
    await search(page, "zzzzqqqq");
    await expect(commandBar(page).getByRole("option")).toHaveCount(0);
    await expect(commandBar(page)).toContainText(/nothing|no result/i);
  });
});
