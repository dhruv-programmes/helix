import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DEFAULT_WIDGET_CONFIG } from "@helix/contracts";
import { expect, open, test, unique } from "../helix.ts";

/** From a customer's own page to an issue, with the real widget on a site that is not HELIX. */

/** A page of someone else's, on its own address, because browsers keep public pages away from this machine. */
async function site(helix: string): Promise<{ origin: string; show: (key: string) => void; close: () => void }> {
  let key = "";
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(`<!doctype html><html lang="en"><title>Basket</title><h1>Your basket</h1>
      <button onclick="console.error('Coupon service said 500'); throw new Error('coupon is undefined')">
      Apply the coupon</button>
      <script src="${helix}/widget/widget.js" data-key="${key}" async></script></html>`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    show: (next) => {
      key = next;
    },
    close: () => server.close(),
  };
}

test("a customer reports a problem, and it becomes an issue with everything that explains it", async ({
  page,
  browser,
  api,
  baseURL,
}) => {
  const mark = unique();
  const pottery = await site(baseURL as string);
  const { tables } = await api.call("sync.bootstrap");
  const project = tables.projects[0];
  if (!project) throw new Error("The demo company has no projects");
  const app = await api.call("applications.create", {
    params: { id: project.id },
    body: { name: `Pottery ${mark}`, environment: "production" },
  });
  await api.call("applications.update", {
    params: { id: app.id },
    body: { widget: { ...DEFAULT_WIDGET_CONFIG, allowedOrigins: [pottery.origin] } },
  });
  await open(page, "/feedback");

  pottery.show(app.ingestKey);
  const visitor = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const shop = await visitor.newPage();
  await shop.goto(pottery.origin);
  await shop.getByRole("button", { name: "Feedback" }).waitFor();
  await shop.getByRole("button", { name: "Apply the coupon" }).click();
  await shop.getByRole("button", { name: "Feedback" }).click();
  const said = `The coupon does nothing ${mark}`;
  await shop.getByRole("textbox", { name: "What went wrong?" }).fill(said);
  await shop.getByRole("textbox", { name: /Email/ }).fill("ann@pottery.test");
  await shop.getByRole("button", { name: "Send", exact: true }).click();
  await expect(shop.getByText("Thank you, your message was sent")).toBeVisible();
  await visitor.close();
  pottery.close();

  // It arrives by itself.
  const row = page.locator("[data-row]", { hasText: said });
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.getByRole("complementary", { name: "About this report" })).toContainText("ann@pottery.test");
  await expect(page.getByText("coupon is undefined").first()).toBeVisible();

  await page
    .getByRole("button", { name: /Create (an )?issue/ })
    .first()
    .click();
  const title = page.getByRole("textbox", { name: "Title of the issue" });
  await expect(title).toBeFocused();
  await expect(title).toHaveValue(new RegExp(mark));
  await page.keyboard.press("Enter");
  await expect(title).toBeHidden();
  await expect
    .poll(async () => {
      const { tables: now } = await api.call("sync.bootstrap");
      const report = now.feedback.find((item) => item.title.includes(mark));
      return now.issues.find((issue) => issue.id === report?.issueId)?.title;
    })
    .toContain(mark);
});

test("a site that is not on the list cannot send reports", async ({ browser, api, baseURL }) => {
  const pottery = await site(baseURL as string);
  const { tables } = await api.call("sync.bootstrap");
  const app = await api.call("applications.create", {
    params: { id: tables.projects[0]?.id as string },
    body: { name: `Pottery ${unique()}`, environment: "production" },
  });
  await api.call("applications.update", {
    params: { id: app.id },
    body: { widget: { ...DEFAULT_WIDGET_CONFIG, allowedOrigins: ["https://elsewhere.test"] } },
  });
  pottery.show(app.ingestKey);
  const visitor = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const shop = await visitor.newPage();
  const refused = shop.waitForResponse((response) => response.url().includes("/ingest/"));
  await shop.goto(pottery.origin);
  expect((await refused).status()).toBe(403);
  await expect(shop.getByRole("button", { name: "Feedback" })).toHaveCount(0);
  await visitor.close();
  pottery.close();
});
