import type { Page } from "@playwright/test";
import { commandBar, expect, open, search, test, unique } from "../helix.ts";

/** Screens are fetched one after the other while nothing else happens, a few seconds after the start. */
const loaded = (page: Page) =>
  page.waitForFunction(
    () => {
      const requests = performance.getEntriesByType("resource").filter(({ name }) => name.endsWith(".js"));
      const last = Math.max(...requests.map((entry) => (entry as PerformanceResourceTiming).responseEnd));
      return performance.now() - last > 1500;
    },
    undefined,
    { polling: 200 },
  );

test("without a connection everything can still be read and found, and a change is sent later", async ({
  page,
  context,
  newIssue,
  api,
}) => {
  const issue = await newIssue("Read on the train");
  await open(page, "/issues");
  await expect(page.locator("[data-row]", { hasText: issue.title })).toBeVisible();
  await loaded(page);
  await context.setOffline(true);

  await page.keyboard.press("g");
  await page.keyboard.press("p");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Projects");
  await search(page, issue.title);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${issue.identifier}$`));
  await page.keyboard.press("s");
  await page.keyboard.type("in progress");
  await page.keyboard.press("Enter");
  await expect(page.getByText("HELIX is not reachable")).toBeVisible();
  await expect(page.getByRole("button", { name: "Change status" })).toHaveText("In progress");

  // It said the change would be sent later. It is, and only then does the server have it.
  await context.setOffline(false);
  await expect(page.getByText("HELIX is not reachable")).toHaveCount(0);
  await expect
    .poll(async () => (await api.call("issues.get", { params: { id: issue.id } })).status)
    .toBe("in_progress");
});

test("a filter is kept as a view, and the look survives a reload", async ({ page }) => {
  const name = `Urgent ones ${unique()}`;
  await open(page, "/issues?q=priority:urgent");
  await search(page, "save view");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Save view" }).getByRole("textbox")).toBeFocused();
  await page.keyboard.type(name);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name })).toBeVisible();

  const isDark = () => page.evaluate(() => document.documentElement.classList.contains("dark"));
  const before = await isDark();
  await page.keyboard.press("ControlOrMeta+Shift+d");
  await expect.poll(isDark).toBe(!before);
  await page.reload();
  await expect(page.getByRole("tab", { name })).toBeVisible();
  expect(await isDark()).toBe(!before);
  await page.keyboard.press("ControlOrMeta+Shift+d");
});

test("the inbox is emptied from the keyboard", async ({ page }) => {
  await open(page, "/issues");
  await page.keyboard.press("g");
  await page.keyboard.press("i");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Inbox");
  const first = page.locator("[data-row]").first();
  const id = await first.getAttribute("data-row");
  await page.keyboard.press("j");
  await page.keyboard.press("d");
  await expect(page.locator(`[data-row="${id}"]`)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.locator(`[data-row="${id}"]`)).toHaveCount(1);
  await expect(commandBar(page)).toHaveCount(0);
});

test("somebody who forgot their password chooses a new one with a link from an admin", async ({
  page,
  api,
  browser,
}) => {
  const name = `Forgetful ${unique()}`;
  const email = `${name.replace(" ", ".")}@helix.test`.toLowerCase();
  const nobody = { storageState: { cookies: [], origins: [] } };
  const [old, fresh] = await Promise.all([browser.newPage(nobody), browser.newPage(nobody)]);
  const { url } = await api.call("invites.create", { body: { email, role: "member" } });
  await old.goto(url);
  await old.getByLabel("Your name").fill(name);
  await old.getByLabel("Choose a password").fill("the one they forget");
  await old.keyboard.press("Enter");
  await expect(old.getByRole("button", { name: "Search" }).first()).toBeVisible();

  await open(page, "/settings/members");
  await page.getByRole("button", { name: `More for ${name}` }).press("Enter");
  await page.getByRole("menuitem", { name: "Make a password link" }).press("Enter");
  const link = page.getByLabel("Link to choose a new password");
  await expect(link).toHaveValue(/\/password\/hlx_pwd_/);
  const address = await link.inputValue();

  await fresh.goto(address);
  await expect(fresh.getByLabel("New password")).toBeFocused();
  // A link can end up with somebody else, so the page does not say whose it is.
  await expect(fresh.getByText(email)).toBeHidden();
  await fresh.keyboard.type("one they will remember");
  await fresh.keyboard.press("Enter");
  await expect(fresh.getByRole("button", { name: "Search" }).first()).toBeVisible();
  // Whoever came in with the old password is out, and the link is used up.
  await old.reload();
  await expect(old.getByLabel("Password", { exact: true })).toBeVisible();
  await old.goto(address);
  await expect(old.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
  await Promise.all([old.close(), fresh.close()]);
});
