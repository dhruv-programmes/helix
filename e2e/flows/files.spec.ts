import type { Locator, Page } from "@playwright/test";
import { expect, open, test, unique } from "../helix.ts";

/** What a paste or a drop brings: pictures drawn here, everything else as text. Browsers do not let a test copy files. */
async function bring(target: Locator, how: "paste" | "drop", names: readonly string[]): Promise<void> {
  await target.evaluate(
    async (element, [how, names]) => {
      const data = new DataTransfer();
      for (const name of names) {
        const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 200 });
        const pen = canvas.getContext("2d");
        if (pen) pen.fillStyle = "#2563eb";
        pen?.fillRect(0, 0, 320, 40);
        const picture = await new Promise<Blob | null>((done) => canvas.toBlob(done));
        const isPicture = name.endsWith(".png") && picture;
        data.items.add(
          new File([isPicture ? picture : `The content of ${name}`], name, { type: isPicture ? "image/png" : "" }),
        );
      }
      element.dispatchEvent(
        how === "paste"
          ? new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })
          : new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }),
      );
    },
    [how, names] as const,
  );
}
const waiting = (inside: Page | Locator) => inside.getByRole("list", { name: "Attached files" }).getByRole("listitem");

test("pictures and files are pasted into a comment, sent, looked at and downloaded", async ({ page, newIssue }) => {
  const issue = await newIssue("The total is cut off");
  await open(page, `/issues/${issue.identifier}`);
  // Nothing has the focus: a paste still finds the comment field, and typing goes on in it.
  await bring(page.locator("body"), "paste", ["cart.png", "till.png"]);
  await expect(waiting(page)).toHaveCount(2);
  await page.keyboard.type("Both screens");
  await bring(page.locator("[data-composer]"), "drop", ["trace.har"]);
  await expect(waiting(page)).toHaveCount(3);
  await page.keyboard.press("ControlOrMeta+Enter");

  await expect(waiting(page)).toHaveCount(0);
  const comment = page.locator("li[id^=cmt_]").last();
  await expect(comment).toContainText("Both screens");
  const pictures = comment.getByRole("button", { name: /^Open / });
  await expect(pictures).toHaveCount(2);
  await expect
    .poll(() => pictures.locator("img").evaluateAll((all) => all.map((one) => (one as HTMLImageElement).naturalWidth)))
    .toEqual([320, 320]);

  await pictures.first().click();
  await expect(page.getByRole("dialog", { name: "cart.png" })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("dialog", { name: "till.png" })).toContainText("2 of 2");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(pictures.first(), "back where it was opened").toBeFocused();

  const download = page.waitForEvent("download");
  await comment.getByRole("link", { name: /trace\.har/ }).click();
  expect((await download).suggestedFilename()).toBe("trace.har");
});

test("a paste on a list starts an issue with the picture in it", async ({ page, api }) => {
  await open(page, "/issues");
  await bring(page.locator("body"), "paste", ["error.png"]);
  const dialog = page.getByRole("dialog");
  await expect(waiting(dialog)).toHaveCount(1);
  const title = `Pasted ${unique()}`;
  await page.keyboard.type(title);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(dialog).toBeHidden();
  const made = async () => (await api.call("sync.bootstrap")).tables.issues.find((issue) => issue.title === title);
  await expect.poll(made).toBeTruthy();
  const { identifier } = (await made()) ?? { identifier: "" };
  await open(page, `/issues/${identifier}`);
  await expect(page.getByRole("button", { name: "Open error.png" })).toBeVisible();
});

test("files wait through a reload, one that is too large says so, and either can be taken away", async ({
  page,
  newIssue,
}) => {
  const issue = await newIssue("Nothing gets lost");
  await open(page, `/issues/${issue.identifier}`);
  await bring(page.locator("body"), "paste", ["kept.png", "gone.txt"]);
  await expect(waiting(page)).toHaveCount(2);
  await page
    .getByRole("button", { name: /^Remove gone/ })
    .first()
    .click();
  await expect(waiting(page)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Comment", exact: true })).toBeEnabled();
  await page.reload();
  await expect(waiting(page)).toHaveCount(1);

  await page.locator("[data-composer]").evaluate((element) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(26 * 1024 * 1024)], "film.mp4", { type: "video/mp4" }));
    element.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await expect(page.getByText(/25 MB/).first()).toBeVisible();
});

test("a file lands where the cursor is in a document, and undo takes it out", async ({ page, context }) => {
  await open(page, "/issues");
  await page.keyboard.press("Shift+D");
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toBeFocused();
  await page.keyboard.type(`With a picture ${unique()}`);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Look at this:");
  await page.keyboard.press("Enter");
  const text = page.getByRole("textbox", { name: "Text" });
  await bring(text, "paste", ["oven.png"]);
  await expect(text.locator("img[src*='/files/att_']")).toBeVisible();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  const colleague = await context.newPage();
  await open(colleague, new URL(page.url()).pathname);
  await expect(colleague.getByRole("textbox", { name: "Text" }).locator("img")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(text.locator("img[src*='/files/att_']")).toHaveCount(0);
  await expect(text).toContainText("Look at this:");
});
