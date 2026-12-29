// Takes the product pictures from a running demo, whose company and people are invented:
//
//   pnpm demo --port 4021 --data .helix/site-shots
//   pnpm --filter @helix/site shots http://localhost:4021                 all of them
//   pnpm --filter @helix/site shots http://localhost:4021 search widget   only these
//
// Each one exists for a light and a dark page, and once more as a phone shows it. So no page has to cut a picture down.
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import sharp from "sharp";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const [base = "http://localhost:4001", ...only] = process.argv.slice(2);
const [, email, password] = /email: "([^"]+)",\s*password: "([^"]+)"/.exec(
  readFileSync(path("../../../e2e/demo.ts"), "utf8"),
);
const HOME = path("../public/shots/");
const DOCS = path("../../../docs/images/");
await Promise.all([HOME, DOCS].map((folder) => mkdir(folder, { recursive: true })));

const press = (key) => (page) => page.keyboard.press(key);
const latestRun = (identifier) => (tables) => {
  const issue = tables.issues.find((row) => row.identifier === identifier);
  const [run] = tables.executions
    .filter((row) => row.issueId === issue.id && row.state === "ready")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return `/executions/${run.id}`;
};
/** `at` is an address or finds one, `act` brings the page into the state to show, and `isHome` pictures are larger. */
const SHOTS = [
  { name: "claim", at: latestRun("SHOP-33"), isHome: true },
  { name: "run", at: latestRun("SHOP-35"), isHome: true },
  { name: "issue", at: () => "/issues/SHOP-35", isHome: true },
  { name: "feedback", at: () => "/feedback", isHome: true },
  { name: "home", at: () => "/" },
  { name: "issues", at: () => "/issues" },
  {
    name: "search",
    at: () => "/issues",
    act: async (page) => {
      await page.keyboard.press("Control+k");
      await page.waitForTimeout(400);
      await page.keyboard.type("checkout", { delay: 15 });
      await page.waitForTimeout(900);
    },
  },
  { name: "resolve", at: () => "/issues/SHOP-35", act: press("r") },
  { name: "changes", at: latestRun("SHOP-35"), act: press("2") },
  { name: "agents", at: () => "/agents" },
  { name: "automations", at: () => "/automations" },
  { name: "integrations", at: () => "/integrations" },
  { name: "tokens", at: () => "/settings/tokens" },
  { name: "members", at: () => "/settings/members" },
];
const wanted = SHOTS.filter(({ name }) => only.length === 0 || only.includes(name));

// The widget stands on a page that exists only inside this browser, at the address the demo's application allows.
const SHOP = "https://staging.quillmere.test/";
const browser = await chromium.launch({
  channel: "msedge",
  args: ["--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests"],
});
const save = (png, folder, file, width) =>
  sharp(png)
    .resize(width)
    .webp({ quality: 82, effort: 6 })
    .toFile(folder + file);

async function take(theme, size) {
  const isPhone = size === "phone";
  const context = await browser.newContext({
    viewport: isPhone ? { width: 390, height: 720 } : { width: 1200, height: 750 },
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: "reduce",
    ...(isPhone ? { hasTouch: true, isMobile: true } : {}),
  });
  await context.request.post(`${base}/api/v1/auth/login`, { data: { email, password }, headers: { origin: base } });
  const { tables } = await (await context.request.get(`${base}/api/v1/sync/bootstrap`)).json();
  const one = async ({ name, at, act, isHome }) => {
    const page = await context.newPage();
    if (isHome && size === "large") await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(base + at(tables));
    await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(700);
    if (act) {
      await act(page);
      await page.waitForTimeout(900);
    }
    const png = await page.screenshot();
    await page.close();
    if (size === "large") {
      for (const width of [1440, 2880]) await save(png, HOME, `${name}-${theme}-${width}.webp`, width);
    } else if (isPhone) {
      await save(png, DOCS, `${name}-${theme}-phone.webp`, 780);
    } else await save(png, DOCS, `${name}-${theme}.webp`, 1800);
    console.log(`${name} ${theme} ${size}`);
  };
  const list = size === "large" ? wanted.filter(({ isHome }) => isHome) : wanted;
  // Three at a time: one server and one browser have to answer all of them.
  const waiting = [...list];
  await Promise.all(
    [0, 1, 2].map(async () => {
      while (waiting.length) await one(waiting.shift());
    }),
  );
  await context.close();
}
async function takeWidget(theme, size) {
  const isPhone = size === "phone";
  const context = await browser.newContext({
    viewport: isPhone ? { width: 390, height: 720 } : { width: 1200, height: 860 },
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  await context.request.post(`${base}/api/v1/auth/login`, { data: { email, password }, headers: { origin: base } });
  const { tables } = await (await context.request.get(`${base}/api/v1/sync/bootstrap`)).json();
  await context.clearCookies();
  const { ingestKey } = tables.applications.find(({ widget }) => widget.allowedOrigins.includes(SHOP.slice(0, -1)));
  const page = await context.newPage();
  const body = readFileSync(path("../../../packages/widget/demo/index.html"), "utf8");
  await page.route(`${SHOP}**`, (route) => route.fulfill({ contentType: "text/html", body }));
  await page.goto(`${SHOP}checkout?key=${ingestKey}&host=${base}`);
  await page.waitForFunction("window.Helix?.open");
  await page.evaluate(() => window.Helix.open({ kind: "bug" }));
  await page.locator("textarea").fill("I changed my delivery address, and now the Pay button does nothing.");
  await page.waitForTimeout(700);
  await save(await page.screenshot(), DOCS, `widget-${theme}${isPhone ? "-phone" : ""}.webp`, isPhone ? 780 : 1800);
  if (!isPhone) {
    await page.setViewportSize({ width: 1200, height: 1100 });
    // The panel alone, without the shop behind its round corners.
    await page.addStyleTag({
      content:
        "html, body { background: none !important } body > * { visibility: hidden } [data-helix-root] { visibility: visible }",
    });
    const panel = page.locator(".panel");
    await panel.evaluate((element) => {
      element.style.visibility = "visible";
      element.style.boxShadow = "none";
      element.style.maxHeight = "none";
    });
    const png = await panel.screenshot({ omitBackground: true });
    await save(png, HOME, `panel-${theme}-780.webp`, 780);
  }
  await context.close();
  console.log(`widget ${theme} ${size}`);
}

try {
  if (only.length === 0 || only.includes("widget"))
    for (const theme of ["light", "dark"]) for (const size of ["page", "phone"]) await takeWidget(theme, size);
  for (const theme of ["light", "dark"]) for (const size of ["page", "phone", "large"]) await take(theme, size);
} finally {
  await browser.close();
}
