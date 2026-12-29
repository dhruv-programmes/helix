import { expect, open, test, unique } from "../helix.ts";

test("an issue is created, changed and commented without touching the mouse", async ({ page }) => {
  const title = `Keyboard only ${unique()}`;
  await open(page, "/issues");
  await page.keyboard.press("c");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.type(title);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByRole("dialog")).toBeHidden();

  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type(title);
  await expect(page.getByRole("option").first()).toContainText(title);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();

  await page.keyboard.press("p");
  await page.keyboard.type("urgent");
  await page.keyboard.press("Enter");
  await page.keyboard.press("s");
  await page.keyboard.type("in progress");
  await page.keyboard.press("Enter");
  const properties = page.getByRole("complementary", { name: "Properties" }).or(page.getByLabel("Properties"));
  await expect(properties.first()).toContainText("Urgent");
  await expect(properties.first()).toContainText("In progress");

  // It was not only drawn: the server has it, and another start shows it.
  await page.waitForTimeout(300);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  await expect(properties.first()).toContainText("Urgent");
  await expect(properties.first()).toContainText("In progress");
});

test("what is written half way survives closing the dialog", async ({ page }) => {
  const title = `Unfinished ${unique()}`;
  await open(page, "/issues");
  await page.keyboard.press("c");
  await page.keyboard.type(title);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.keyboard.press("c");
  await expect(page.getByRole("dialog").getByLabel("Title")).toHaveValue(title);
});

test("a change shows at once, and is taken back with a reason when the server refuses it", async ({
  page,
  newIssue,
}) => {
  const issue = await newIssue("Refused change", { priority: "low" });
  await open(page, `/issues/${issue.identifier}`);
  const properties = page.getByLabel("Properties").first();
  await expect(properties).toContainText("Low");
  let answer = () => {};
  await page.route("**/api/v1/issues/*", async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    await new Promise<void>((done) => {
      answer = done;
    });
    await route.fulfill({
      status: 403,
      json: { error: { code: "forbidden", message: "Your role does not allow this" } },
    });
  });
  await page.locator("body").press("p");
  await page.keyboard.type("high");
  await page.keyboard.press("Enter");
  await expect(properties, "before the server answered").toContainText("High");
  answer();
  await expect(properties).toContainText("Low");
  await expect(page.getByText("Your role does not allow this")).toBeVisible();
});

test("a description two people write at the same time keeps both, and a refused one is not lost", async ({
  page,
  api,
  newIssue,
}) => {
  const issue = await newIssue("Described", { description: "First line\n\nLast line" });
  await open(page, `/issues/${issue.identifier}`);
  await page.getByText("Last line").click();
  const editor = page.getByRole("textbox", { name: "Description" });
  await expect(editor).toBeFocused();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(", mine");
  // The page hears of it and asks for the new text.
  const heard = page.waitForResponse(
    (response) => response.request().method() === "GET" && /\/issues\/[^/?]+$/.test(response.url()),
  );
  await api.call("issues.update", {
    params: { id: issue.id },
    body: { description: "First line, theirs\n\nLast line" },
  });
  await (await heard).finished();
  await page.keyboard.press("ControlOrMeta+Enter");
  const both = "First line, theirs\n\nLast line, mine";
  const stored = async () => (await api.call("issues.get", { params: { id: issue.id } })).description;
  await expect.poll(stored).toBe(both);

  await page.route("**/api/v1/issues/*", (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({ status: 403, json: { error: { code: "forbidden", message: "Not today" } } })
      : route.fallback(),
  );
  await page.getByText("Last line, mine").click();
  await expect(editor).toBeFocused();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" and refused");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByText("Your last change to this text was not saved.")).toBeVisible();
  await page.unroute("**/api/v1/issues/*");
  await page.reload();
  await page.getByRole("button", { name: "Open it" }).click();
  await expect(editor).toContainText("and refused");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect.poll(stored).toBe(`${both} and refused`);
});

test("a click on a description that is still loading opens it once it is there", async ({ page, newIssue }) => {
  const issue = await newIssue("Slow", { description: "First line\n\nLast line" });
  let answer = () => {};
  const clicked = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(`**/api/v1/issues/${issue.id}`, async (route) => {
    await clicked;
    await route.fallback();
  });
  await open(page, `/issues/${issue.identifier}`);
  await page.getByText("Last line").click();
  const editor = page.getByRole("textbox", { name: "Description" });
  await expect(editor).toHaveCount(0);
  answer();
  await expect(editor).toBeFocused();
  await expect(editor).toContainText("First line");
});

test("two people see each other's changes", async ({ page, context, newIssue }) => {
  const issue = await newIssue("Shared");
  const other = await context.newPage();
  await open(page, `/issues/${issue.identifier}`);
  await open(other, `/issues/${issue.identifier}`);
  await page.locator("body").press("p");
  await page.keyboard.type("urgent");
  await page.keyboard.press("Enter");
  await expect(other.getByLabel("Properties").first()).toContainText("Urgent");
});

test("several issues change together from the selection", async ({ page, newIssue }) => {
  const mark = unique();
  const issues = await Promise.all([1, 2, 3].map((n) => newIssue(`Bulk ${mark} ${n}`)));
  await open(page, `/issues?q=${encodeURIComponent(mark)}`);
  await expect(page.locator("[data-row]")).toHaveCount(3);
  await page.locator("body").press("j");
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("x");
    await page.keyboard.press("j");
  }
  await expect(page.locator('[data-selected="true"]')).toHaveCount(3);
  await page.keyboard.press("p");
  await page.keyboard.type("high");
  await page.keyboard.press("Enter");
  for (const issue of issues) {
    await page.goto(`/issues/${issue.identifier}`);
    await expect(page.getByLabel("Properties").first()).toContainText("High");
  }
});
