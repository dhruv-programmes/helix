import { expect, type Page, test } from "@playwright/test";
import { median, open, timeLetters, times, timeTo, within } from "./measure.ts";

/** The numbers HELIX promises, measured from the input to the painted result, with ten thousand issues in memory. */

const ROW = "[data-row]";
/** What the server finds in long texts is added below a moment later, so only the best hit is looked at. */
const BEST_HIT = { selector: '[role="dialog"] [role="option"]', count: 1 };
const settle = (page: Page) => page.waitForTimeout(150);
/** Escape first clears what was typed, then closes. */
async function closeBar(page: Page): Promise<void> {
  const dialog = page.locator('[role="dialog"]');
  for (let i = 0; i < 3 && (await dialog.count()) > 0; i++) {
    await page.keyboard.press("Escape");
    await settle(page);
  }
  await expect(dialog).toHaveCount(0);
}

test("keyboard, search and navigation answer at once", async ({ page }) => {
  await open(page, "/issues");
  await page.locator(ROW).first().waitFor();
  await page.keyboard.press("j");

  within(
    "Move the cursor in a list",
    await times(12, async () => {
      const id = await page.evaluate(() => {
        const rows = [...document.querySelectorAll<HTMLElement>("[data-row]")];
        const top = (row: HTMLElement) => row.getBoundingClientRect().top;
        rows.sort((a, b) => top(a) - top(b));
        return rows[rows.findIndex((row) => row.dataset.cursor === "true") + 1]?.dataset.row;
      });
      return timeTo(page, () => page.keyboard.press("j"), { selector: `[data-row="${id}"][data-cursor="true"]` });
    }),
    50,
  );

  within(
    "Open the command bar",
    await times(8, async () => {
      const time = await timeTo(page, () => page.keyboard.press("ControlOrMeta+k"), {
        selector: '[role="dialog"] [role="option"]',
      });
      await closeBar(page);
      return time;
    }),
    100,
  );

  const typed: number[] = [];
  for (const word of ["pasword", "delivry", "gift card"]) {
    await page.keyboard.press("ControlOrMeta+k");
    await page.locator('[role="dialog"] input').waitFor();
    typed.push(...(await timeLetters(page, word, BEST_HIT)));
    expect(await page.locator('[role="dialog"] input').inputValue()).toBe(word);
    await expect(page.locator('[role="dialog"] [role="option"]').first()).toBeVisible();
    await closeBar(page);
  }
  within("Type a letter in the command bar", typed, 50);

  const places: [string, string][] = [
    ["p", "Projects"],
    ["s", "Issues"],
    ["e", "Agent executions"],
    ["i", "Inbox"],
  ];
  within(
    "Go to another screen",
    await times(12, async (i) => {
      const [key, title] = places[i % places.length] as [string, string];
      await page.keyboard.press("g");
      const time = await timeTo(page, () => page.keyboard.press(key), { selector: "h1", text: title });
      await settle(page);
      return time;
    }),
    100,
  );
});

test("issues open, change and filter at once", async ({ page }) => {
  await open(page, "/issues");
  await page.locator(ROW).first().waitFor();
  await page.keyboard.press("j");

  within(
    "Open an issue from the list",
    await times(6, async () => {
      const row = page.locator('[data-row][data-cursor="true"]');
      const title = (await row.locator("[data-row-link]").innerText()).replace(/^[A-Z]+-\d+\s/, "").slice(0, 40);
      const time = await timeTo(page, () => page.keyboard.press("Enter"), {
        selector: `h1[aria-label*=${JSON.stringify(title)}]`,
      });
      await settle(page);
      await page.goBack();
      await page.locator(ROW).first().waitFor();
      await settle(page);
      await page.keyboard.press("j");
      return time;
    }),
    100,
  );

  within(
    "Open the status menu",
    await times(6, async () => {
      const time = await timeTo(page, () => page.keyboard.press("s"), { selector: '[role="listbox"] [role="option"]' });
      await page.keyboard.press("Escape");
      await settle(page);
      await expect(page.getByRole("dialog"), "one Escape closes it").toHaveCount(0, { timeout: 1 });
      return time;
    }),
    100,
  );

  within(
    "Show a preview while hovering",
    await times(6, async (i) => {
      await page.mouse.move(4, 4);
      await page.waitForTimeout(700);
      // After the keyboard was used, the first movement only wakes the pointer up.
      await page.mouse.move(8, 8);
      const box = await page
        .locator(ROW)
        .nth(i + 2)
        .boundingBox();
      if (!box) throw new Error("The row is not on screen");
      return timeTo(page, () => page.mouse.move(box.x + 260, box.y + box.height / 2), { selector: '[role="tooltip"]' });
    }),
    // The target is 150 ms. Of those, 110 are waited on purpose, so that crossing a list does not open anything.
    150,
  );
  await page.mouse.move(4, 4);

  await page.keyboard.press("f");
  await expect(page.getByRole("combobox", { name: "Filter issues" })).toBeFocused();
  within(
    "Filter ten thousand issues, per letter",
    await timeLetters(page, "delivery address", { selector: ROW, count: 10 }),
    100,
  );
});

test("a list of ten thousand scrolls smoothly", async ({ page }) => {
  await open(page, "/issues?q=");
  await page.locator(ROW).first().waitFor();
  const { frames, long, rows } = await page.evaluate(async () => {
    let scroller = document.querySelector<HTMLElement>("[data-row]")?.parentElement as HTMLElement;
    while (scroller.parentElement && scroller.scrollHeight <= scroller.clientHeight + 1)
      scroller = scroller.parentElement;
    const longTasks: number[] = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longTasks.push(entry.duration);
    });
    observer.observe({ type: "longtask" });
    const times: number[] = [];
    let last = performance.now();
    let most = 0;
    for (let i = 0; i < 180; i++) {
      scroller.scrollTop += 180;
      const now = await new Promise<number>((done) => requestAnimationFrame(done));
      times.push(now - last);
      last = now;
      most = Math.max(most, document.querySelectorAll("[data-row]").length);
    }
    observer.disconnect();
    return { frames: times.slice(5), long: longTasks, rows: most };
  });
  const sorted = [...frames].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)] as number;
  console.log(
    `  Scroll: median frame ${median(frames).toFixed(1)} ms, 95% under ${p95.toFixed(1)} ms, ${long.length} long tasks, at most ${rows} rows in the page`,
  );
  expect.soft(median(frames), "60 frames a second").toBeLessThan(18);
  expect.soft(p95, "few dropped frames").toBeLessThan(34);
  expect(rows, "only visible rows are in the page").toBeLessThan(120);
});

test("it does not get slower or larger during a long session", async ({ page }) => {
  await open(page, "/issues");
  const session = await page.context().newCDPSession(page);
  const heap = async () => {
    await session.send("HeapProfiler.collectGarbage");
    const { metrics } = await session.send("Performance.getMetrics");
    const read = (name: string) => metrics.find((metric) => metric.name === name)?.value ?? 0;
    return { heap: read("JSHeapUsedSize") / 1048576, nodes: read("Nodes"), listeners: read("JSEventListeners") };
  };
  await session.send("Performance.enable");
  const round = async () => {
    const values: number[] = [];
    for (const [key, title] of [
      ["p", "Projects"],
      ["s", "Issues"],
    ] as const) {
      await page.keyboard.press("g");
      values.push(await timeTo(page, () => page.keyboard.press(key), { selector: "h1", text: title }));
    }
    await page.locator(ROW).first().waitFor();
    await page.keyboard.press("j");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(40);
    await page.goBack();
    return median(values);
  };
  await times(5, round);
  const before = await heap();
  const early = median(await times(5, round));
  await times(30, round);
  const late = median(await times(5, round));
  const after = await heap();
  console.log(
    `  After 40 rounds: ${early.toFixed(0)} → ${late.toFixed(0)} ms, heap ${before.heap.toFixed(0)} → ${after.heap.toFixed(0)} MB, nodes ${before.nodes} → ${after.nodes}, listeners ${before.listeners} → ${after.listeners}`,
  );
  expect.soft(late, "screens open as fast as at the start").toBeLessThan(Math.max(early * 1.5, early + 25));
  expect.soft(after.heap - before.heap, "memory that is never given back, in MB").toBeLessThan(25);
  expect.soft(after.nodes, "elements that are never given back").toBeLessThan(before.nodes * 1.5 + 500);
});

test("coming back shows the last known state before the network answers", async ({ page }) => {
  await open(page, "/issues");
  await page.locator(ROW).first().waitFor();
  // The snapshot is written in the background after changes settle.
  await page.waitForTimeout(3000);
  const starts = await times(4, async () => {
    await page.reload({ waitUntil: "commit" });
    await page.locator(ROW).first().waitFor();
    return page.evaluate(
      () =>
        new Promise<number>((done) =>
          requestAnimationFrame(() => {
            done(performance.now());
          }),
        ),
    );
  });
  within("Reload until the list is there", starts, 1500);
});
