#!/usr/bin/env node
// Looks at pages of a running HELIX as the demo account, and reports what went wrong on them.
//
//   node e2e/shot.mjs /issues /issues/CHK-12 --theme both --size 1440x900 --out .shots
//   node e2e/shot.mjs /issues --keys "j j Enter" --click "text=Filter" --wait 400 --hover "[data-obj]"
//
// Actions run in the order given and apply to every page. Prints the files it wrote, then console errors, failed
// requests, and layout problems (sideways scrolling, text cut off by its own box).
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";

const args = process.argv.slice(2);
const options = {
  theme: "dark",
  size: "1440x900",
  out: ".shots",
  base: "http://localhost:3000",
  wait: "0",
  scale: "1",
};
const paths = [];
const actions = [];
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (!arg.startsWith("--")) {
    // Git Bash turns "/issues" into a Windows path.
    paths.push(arg.replace(/^[A-Z]:\/Program Files\/Git/i, "") || "/");
    continue;
  }
  const name = arg.slice(2);
  const value = args[++i];
  if (["keys", "click", "rightclick", "hover", "type", "pause", "eval"].includes(name)) actions.push([name, value]);
  else options[name] = value;
}
const [width, height] = options.size.split("x").map(Number);
const demo = readFileSync(new URL("./demo.ts", import.meta.url), "utf8");
const [, email, password] = /email: "([^"]+)",\s*password: "([^"]+)"/.exec(demo);
mkdirSync(options.out, { recursive: true });

const launch = () =>
  chromium
    .launch({ channel: "msedge" })
    .catch(() => chromium.launch({ channel: "chrome" }).catch(() => chromium.launch()));
const browser = await launch();
const stateFile = join(options.out, ".session.json");
let failed = false;
try {
  for (const theme of options.theme === "both" ? ["dark", "light"] : [options.theme]) {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: Number(options.scale),
      colorScheme: theme,
      reducedMotion: "reduce",
      ...(width < 700 ? { hasTouch: true, isMobile: true } : {}),
      ...(existsSync(stateFile) ? { storageState: stateFile } : {}),
    });
    const signedIn = await context.request.get(`${options.base}/api/v1/auth/status`).then((r) => r.json());
    if (!signedIn.signedIn) {
      const response = await context.request.post(`${options.base}/api/v1/auth/login`, {
        data: { email, password },
        headers: { origin: options.base },
      });
      if (!response.ok()) throw new Error(`Could not sign in: ${await response.text()}`);
      await context.storageState({ path: stateFile });
    }
    for (const path of paths.length > 0 ? paths : ["/"]) {
      const page = await context.newPage();
      const problems = new Set();
      page.on(
        "console",
        (message) => message.type() === "error" && problems.add(`console: ${message.text().slice(0, 600)}`),
      );
      page.on("pageerror", (error) => problems.add(`error: ${String(error.stack ?? error).slice(0, 800)}`));
      page.on("response", (r) => r.status() >= 400 && problems.add(`${r.status()} ${r.request().method()} ${r.url()}`));
      await page.goto(options.base + path, { waitUntil: "load" });
      await page
        .waitForSelector("[data-app-ready], main", { timeout: 20_000 })
        .catch(() => problems.add("the page never became ready"));
      await page.waitForLoadState("networkidle", { timeout: 2500 }).catch(() => {});
      for (const [name, value] of actions) {
        try {
          if (name === "keys") for (const key of value.split(" ")) await page.keyboard.press(key, { delay: 20 });
          else if (name === "type") await page.keyboard.type(value, { delay: 15 });
          else if (name === "pause") await page.waitForTimeout(Number(value));
          else if (name === "eval") console.log("eval:", JSON.stringify(await page.evaluate(value)));
          else if (name === "hover") await page.locator(value).first().hover({ timeout: 4000 });
          else if (name === "rightclick") await page.locator(value).first().click({ button: "right", timeout: 4000 });
          else await page.locator(value).first().click({ timeout: 4000 });
          await page.waitForTimeout(250);
        } catch (error) {
          problems.add(`${name} "${value}": ${String(error).split("\n")[0]}`);
        }
      }
      await page.waitForTimeout(Number(options.wait) + 250);
      for (const problem of await page.evaluate(layoutProblems)) problems.add(problem);
      const file = join(
        options.out,
        `${path.replace(/[^\w-]+/g, "_").replace(/^_|_$/g, "") || "home"}-${width}-${theme}.png`,
      );
      await page.screenshot({ path: file });
      console.log(resolve(file).replaceAll("\\", "/"));
      for (const problem of problems) console.log(`  ! ${problem}`);
      failed ||= problems.size > 0;
      await page.close();
    }
    await context.close();
  }
} finally {
  await browser.close();
}
process.exitCode = failed ? 1 : 0;

function layoutProblems() {
  const found = [];
  if (document.documentElement.scrollWidth > window.innerWidth + 1)
    found.push(`layout: the page scrolls sideways (${document.documentElement.scrollWidth}px)`);
  for (const element of document.querySelectorAll("button, a, h1, h2, h3, p, span, label")) {
    const style = getComputedStyle(element);
    const own = [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim());
    if (!own || element.clientWidth === 0 || style.overflowX !== "hidden" || style.textOverflow === "ellipsis")
      continue;
    if (element.closest(".sr-only") || element.classList.contains("sr-only")) continue;
    if (element.scrollWidth > element.clientWidth + 2)
      found.push(`layout: text is cut off: "${element.textContent.trim().slice(0, 60)}"`);
  }
  return found.slice(0, 8);
}
