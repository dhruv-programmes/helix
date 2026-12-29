import { DEMO } from "../demo.ts";
import { expect, test } from "../helix.ts";

test.use({ storageState: { cookies: [], origins: [] } });

test("signing in, and leaving nothing behind when signing out", async ({ page }) => {
  await page.goto("/issues");
  await page.getByLabel("Email").fill(DEMO.email);
  await page.getByLabel("Password", { exact: true }).fill("not the password");
  await page.keyboard.press("Enter");
  await expect(page.getByText("That email and password do not match")).toBeVisible();

  await page.getByLabel("Password", { exact: true }).fill(DEMO.password);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Issues");
  await expect(page.locator("[data-row]").first()).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("sign out");
  await page.getByRole("option", { name: "Sign out" }).click();
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  // The copy kept for a fast start must not outlive the session on a shared computer.
  const left = await page.evaluate(async () => {
    const names = (await indexedDB.databases()).map((database) => database.name as string);
    let rows = 0;
    for (const name of names) {
      const database = await new Promise<IDBDatabase>((done, fail) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => done(request.result);
        request.onerror = () => fail(request.error);
      });
      for (const store of database.objectStoreNames)
        rows += await new Promise<number>((done) => {
          const request = database.transaction(store).objectStore(store).count();
          request.onsuccess = () => done(request.result);
        });
      database.close();
    }
    return rows;
  });
  expect(left).toBe(0);
});

test("a forgotten password can be asked for, and the page tells nobody who has an account", async ({ page }) => {
  await page.goto("/issues");
  await page.getByLabel("Email").fill("nobody@example.test");
  await page.getByRole("link", { name: "Forgot password?" }).click();
  // What was typed is there already, and not in the address, where others could read it.
  await expect(page.getByLabel("Email")).toHaveValue("nobody@example.test");
  expect(page.url()).toMatch(/\/forgot$/);
  await page.getByRole("button", { name: "Send me a link" }).click();
  await expect(page.getByRole("status")).toContainText("If nobody@example.test has an account here");
  await page.getByRole("link", { name: "Back to sign in" }).click();
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText(/owner|server|docs\//i);

  await page.goto("/password/hlx_pwd_not_a_real_one");
  await expect(page.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
  await page.getByRole("link", { name: "Ask for a new link" }).click();
  await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
});

test("a typed password can be shown", async ({ page }) => {
  await page.goto("/issues");
  const password = page.getByLabel("Password", { exact: true });
  await password.fill("something long");
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(password).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Hide password" }).click();
  await expect(password).toHaveAttribute("type", "password");
});
