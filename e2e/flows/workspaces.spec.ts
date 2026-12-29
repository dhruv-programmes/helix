import { DEMO } from "../demo.ts";
import { Api, commandBar, expect, open, search, test, unique } from "../helix.ts";

/** Switching moves the whole session, so this has one of its own. The other tests go on in the demo company. */
test("a tab left behind by a switch asks, keeps what was typed, and mixes nothing", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const signIn = await context.request.post("/api/v1/auth/login", {
    data: DEMO,
    headers: { origin: baseURL as string },
  });
  expect(signIn.ok()).toBe(true);
  const api = new Api(context.request, baseURL as string);
  const { tables, workspace } = await api.call("sync.bootstrap");
  const issue = await api.call("issues.create", {
    body: { projectId: tables.projects[0]?.id as string, title: `Left open ${unique()}` },
  });
  const page = await context.newPage();
  await open(page, `/issues/${issue.identifier}`);
  await page.keyboard.press("m");
  await page.keyboard.type("Half a thought");

  const name = `Bakery ${unique()}`;
  const other = await context.newPage();
  await open(other, "/issues");
  await search(other, "create workspace");
  await other.keyboard.press("Enter");
  await other.keyboard.type(name);
  await other.keyboard.press("Enter");
  await expect(commandBar(other)).toBeHidden();
  await expect(other.getByRole("button", { name: new RegExp(name) }).first()).toBeVisible();
  // Nothing of the first workspace is in the second.
  await other.goto("/issues");
  await expect(other.locator("h1").first()).toBeVisible();
  await expect(other.locator("[data-row]")).toHaveCount(0);

  const question = page.getByRole("dialog", { name: new RegExp(`You switched to ${name}`) });
  await expect(question).toBeVisible();
  await question.getByRole("button", { name: `Go back to ${workspace.name}` }).click();
  await expect(question).toBeHidden();
  await expect(page.getByText("Half a thought")).toBeVisible();
  await page.getByText("Half a thought").click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect
    .poll(async () =>
      JSON.stringify(await api.call("comments.list", { query: { subjectType: "issue", subjectId: issue.id } })),
    )
    .toContain("Half a thought");

  // Now the second tab is the one left behind.
  const back = other.getByRole("dialog", { name: new RegExp(`You switched to ${workspace.name}`) });
  await back.getByRole("button", { name: `Show ${workspace.name}` }).click();
  await expect(back).toBeHidden();
  await other.goto("/issues");
  await expect(other.locator("[data-row]").first()).toBeVisible();
  await context.close();
});
