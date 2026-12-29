import { expect, type Page } from "@playwright/test";

export interface Wanted {
  selector: string;
  /** Text the element must contain. */
  text?: string;
  /** Wait until nothing matches instead. */
  gone?: boolean;
  /** What `topOf` has to answer for the selector. */
  top?: { count: number; is: string };
}

/** The first entries of a list as one text, from top to bottom, whatever their order in the document is. */
const TOP = `(selector, count) => [...document.querySelectorAll(selector)]
  .map((element) => ({ text: element.dataset.row ?? element.textContent, top: element.getBoundingClientRect().top }))
  .sort((a, b) => a.top - b.top).slice(0, count).map(({ text }) => text).join("|")`;

export const topOf = (page: Page, selector: string, count: number): Promise<string> =>
  page.evaluate(`(${TOP})(${JSON.stringify(selector)}, ${count})`);

/**
 * Milliseconds from an input event to the painted frame that shows its result. Both ends are read inside the page, so
 * the time the test needs to talk to the browser is not in the number.
 */
export async function timeTo(page: Page, act: () => Promise<unknown>, wanted: Wanted): Promise<number> {
  const wantedWithTop = { ...wanted, topOf: TOP };
  await page.evaluate(({ selector, text, gone, top, topOf }) => {
    const read = new Function(`return ${topOf}`)() as (selector: string, count: number) => string;
    const found = () =>
      top
        ? read(selector, top.count) === top.is
        : [...document.querySelectorAll(selector)].some(
            (element) =>
              (!text || element.textContent?.includes(text)) && getComputedStyle(element).visibility !== "hidden",
          );
    const holder = window as unknown as { measured: Promise<number> };
    holder.measured = new Promise((done, fail) => {
      setTimeout(() => fail(new Error(`Nothing matched ${selector} ${text ?? ""} within 10 seconds`)), 10_000);
      let start = 0;
      // The last key of a sequence such as "g i" is the one that counts.
      const mark = (event: Event) => {
        start = event.timeStamp;
      };
      const kinds = ["keydown", "pointerdown", "pointerover"];
      for (const kind of kinds) addEventListener(kind, mark, { capture: true });
      const look = () => {
        if (!start || found() === Boolean(gone)) return void requestAnimationFrame(look);
        for (const kind of kinds) removeEventListener(kind, mark, { capture: true });
        const from = start;
        // Runs right after this frame was painted.
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => done(performance.now() - from);
        port2.postMessage(null);
      };
      requestAnimationFrame(look);
    });
  }, wantedWithTop);
  await act();
  return page.evaluate(() => (window as unknown as { measured: Promise<number> }).measured);
}

export const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;

/** Prints every number, so a slow creep is visible long before a budget breaks. */
export function within(name: string, values: number[], budget: number): void {
  const middle = median(values);
  const worst = Math.max(...values);
  console.log(
    `  ${name.padEnd(44)} ${middle.toFixed(0).padStart(5)} ms   worst ${worst.toFixed(0)}   budget ${budget}   (${values.length} times)`,
  );
  expect.soft(middle, `${name}: the median is over its budget`).toBeLessThanOrEqual(budget);
}

export async function times(count: number, run: (i: number) => Promise<number>): Promise<number[]> {
  const values: number[] = [];
  for (let i = 0; i < count; i++) values.push(await run(i));
  return values;
}

/**
 * Milliseconds per letter until the first entries of a list are those that belong to the text typed so far. The text is
 * typed twice: first slowly, to learn which entries these are, then measured. Letters that change nothing do not count.
 */
export async function timeLetters(
  page: Page,
  word: string,
  { selector, count }: { selector: string; count: number },
): Promise<number[]> {
  const settleMs = 500;
  const letters = [...word];
  const press = (letter: string) => page.keyboard.press(letter === " " ? "Space" : letter);
  let last = await topOf(page, selector, count);
  const firsts: string[] = [];
  for (const letter of letters) {
    await press(letter);
    await page.waitForTimeout(settleMs);
    firsts.push(await topOf(page, selector, count));
  }
  for (const _ of letters) await page.keyboard.press("Backspace");
  await page.waitForTimeout(settleMs);
  const values: number[] = [];
  for (const [i, letter] of letters.entries()) {
    const top = firsts[i] as string;
    if (top === last) await press(letter);
    else values.push(await timeTo(page, () => press(letter), { selector, top: { count, is: top } }));
    await page.waitForTimeout(settleMs);
    last = top;
  }
  return values;
}

export async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.locator("h1").first().waitFor();
  await page.waitForLoadState("networkidle").catch(() => {});
}
