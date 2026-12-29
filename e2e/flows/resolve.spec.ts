import type { Page } from "@playwright/test";
import { expect, open, test } from "../helix.ts";
import { type Workshop, workshop } from "../runner.ts";

/** The promise of HELIX, with nothing faked but the agent's mind: a real runner, repository, test run and merge. */

test.describe.configure({ timeout: 120_000 });
let shop: Workshop | null = null;
test.afterEach(async () => {
  await shop?.close();
  shop = null;
});

async function send(page: Page, identifier: string, agent: string): Promise<void> {
  await open(page, `/issues/${identifier}`);
  await page.getByRole("button", { name: "Resolve now" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Resolve now" });
  await dialog.getByRole("button", { name: "Agent" }).click();
  await page.keyboard.type(agent);
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: `Send ${agent}` }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Watch" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Run / })).toBeVisible();
}

test("a bug is fixed by an agent, checked by HELIX, approved by a person and merged", async ({
  page,
  api,
  baseURL,
  newIssue,
}) => {
  shop = await workshop(api, baseURL as string, "honest");
  const issue = await newIssue("Totals are wrong", { projectId: shop.project.id, type: "bug" });
  await send(page, issue.identifier, shop.agent.name);
  const run = new URL(page.url()).pathname;

  // Work, as it is reported.
  await expect(page.getByText("HELIX's checks passed on")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("tab", { name: "Changes" }).click();
  await expect(page.getByText("sum.mjs").first()).toBeVisible();
  await expect(page.getByText("a + b").first()).toBeVisible();
  expect(shop.read("src/sum.mjs"), "nothing is merged before a person decides").toContain("a - b");

  await page.keyboard.press("a");
  await page.getByRole("form", { name: "Approve" }).getByRole("textbox").fill("Right cause, small change.");
  await page.keyboard.press("ControlOrMeta+Enter");
  const pull = page.locator('[data-obj^="pull_request:"]').first();
  await expect(pull).toBeVisible({ timeout: 30_000 });
  await pull.click();

  const merging = page.getByRole("region", { name: "Merging" });
  await expect(merging).toContainText("Approved");
  await merging.getByRole("button").first().click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button").last().click();
  await expect(page.getByText("Merged").first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => shop?.read("src/sum.mjs")).toContain("a + b");

  // That the problem is gone is somebody's word, and closing the issue is a decision of its own. Both are one step.
  await open(page, run);
  await page.getByRole("button", { name: "Confirm the resolution" }).click();
  await page.getByRole("textbox", { name: "How you know" }).fill("Added up a basket by hand");
  await page
    .getByRole("button", { name: /^Record/ })
    .last()
    .click();
  const status = async () => (await api.call("issues.get", { params: { id: issue.id } })).status;
  const resolve = page.getByRole("button", { name: `Mark ${issue.identifier} as resolved` });
  await expect(resolve).toBeVisible();
  expect(await status(), "only a person resolves an issue").not.toBe("resolved");
  await resolve.click();
  await expect(resolve).toBeHidden();
  await expect.poll(status).toBe("resolved");
});

test("an agent that says it is done is not believed when the tests fail", async ({ page, api, baseURL, newIssue }) => {
  shop = await workshop(api, baseURL as string, "boastful");
  const issue = await newIssue("Totals are still wrong", { projectId: shop.project.id, type: "bug" });
  await send(page, issue.identifier, shop.agent.name);

  await expect(page.getByRole("button", { name: /^Approve/ })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("HELIX's checks passed on")).toHaveCount(0);
  await page.keyboard.press("a");
  const form = page.getByRole("form", { name: "Approve" });
  await expect(form.getByRole("checkbox")).not.toBeChecked();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(form.getByRole("alert")).toBeVisible();
  await expect(form, "still undecided").toBeVisible();
});

test("a run that was not allowed to push is pushed by the person who approves it", async ({
  page,
  api,
  baseURL,
  newIssue,
}) => {
  // The rules a new agent starts with.
  shop = await workshop(api, baseURL as string, "honest", {});
  const issue = await newIssue("Totals stay on the runner", { projectId: shop.project.id, type: "bug" });
  await send(page, issue.identifier, shop.agent.name);
  await expect(page.getByText("HELIX's checks passed on")).toBeVisible({ timeout: 60_000 });

  await page.keyboard.press("a");
  await expect(page.getByRole("form", { name: "Approve" }).getByRole("textbox")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.getByRole("button", { name: "Open a pull request" }).click();
  await expect(page.locator('[data-obj^="pull_request:"]').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Open a pull request" })).toHaveCount(0);
});

test("an agent asks, a person answers, and it goes on from there", async ({ page, api, baseURL, newIssue }) => {
  shop = await workshop(api, baseURL as string, "unsure");
  const issue = await newIssue("Totals are unclear", { projectId: shop.project.id, type: "bug" });
  await send(page, issue.identifier, shop.agent.name);
  const first = new URL(page.url()).pathname;

  const question = page.getByRole("region", { name: `${shop.agent.name} needs an answer` });
  await expect(question).toContainText("add the two numbers, or multiply them?", { timeout: 60_000 });
  await expect(page.getByText("Needs an answer").first()).toBeVisible();
  await page.keyboard.press("a");
  await expect(question.getByRole("textbox")).toBeFocused();
  await page.keyboard.type("Add them up.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.getByRole("button", { name: "Watch" }).click();
  await expect(page.getByText("HELIX's checks passed on")).toBeVisible({ timeout: 60_000 });

  await open(page, first);
  await expect(question, "the question is settled").toContainText("It went on in");
  await expect(question.getByRole("textbox")).toHaveCount(0);
});
