// Takes the product pictures from a running demo, whose company and people are invented:
//
//   pnpm demo --port 4021 --data .helix/site-shots
//   pnpm --filter @helix/site shots http://localhost:4021
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import sharp from "sharp";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const base = process.argv[2] ?? "http://localhost:4001";
const [, email, password] = /email: "([^"]+)",\s*password: "([^"]+)"/.exec(
  readFileSync(path("../../../e2e/demo.ts"), "utf8"),
);
await mkdir(path("../public/shots"), { recursive: true });

const browser = await chromium.launch({ channel: "msedge" });
try {
  for (const theme of ["dark", "light"]) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: theme,
      reducedMotion: "reduce",
    });
    await context.request.post(`${base}/api/v1/auth/login`, { data: { email, password }, headers: { origin: base } });
    const { tables } = await (await context.request.get(`${base}/api/v1/sync/bootstrap`)).json();
    const latestRun = (identifier) => {
      const issue = tables.issues.find((row) => row.identifier === identifier);
      const [run] = tables.executions
        .filter((row) => row.issueId === issue.id && row.state === "ready")
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return `/executions/${run.id}`;
    };
    for (const [name, address] of [
      ["claim", latestRun("SHOP-33")],
      ["run", latestRun("SHOP-35")],
      ["issue", "/issues/SHOP-35"],
      ["feedback", "/feedback"],
    ]) {
      const page = await context.newPage();
      await page.goto(base + address);
      await page.waitForLoadState("networkidle").catch(() => {});
      await page.waitForTimeout(900);
      const png = await page.screenshot();
      await page.close();
      for (const width of [1440, 2880])
        await sharp(png)
          .resize(width)
          .webp({ quality: 82, effort: 6 })
          .toFile(path(`../public/shots/${name}-${theme}-${width}.webp`));
      console.log(`${name} ${theme}`);
    }
    await context.close();
  }
} finally {
  await browser.close();
}
