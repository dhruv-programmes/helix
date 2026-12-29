// Uses the built site the way a reader does. Needs Chrome or Edge, which GitHub's machines have.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const PORT = "4031";
const address = `http://localhost:${PORT}/helix/`;
let server;
let browser;
before(async () => {
  server = spawn(process.execPath, [fileURLToPath(new URL("../serve.mjs", import.meta.url)), PORT]);
  await once(server.stdout, "data");
  browser = await chromium
    .launch({ channel: "chrome" })
    .catch(() => chromium.launch({ channel: "msedge" }))
    .catch(() => chromium.launch());
});
after(async () => {
  await browser?.close();
  server?.kill();
});

/** Opens a page, and fails the test if it logs an error or breaks its own content policy. */
async function visit(path, options = {}, run) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  const page = await context.newPage();
  const problems = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  // A page that is left early skips its transition, which Chrome reports and nobody sees.
  page.on("pageerror", (error) => !/^\w+: Transition was/.test(error) && problems.push(String(error)));
  await page.goto(address + path);
  await run(page, context);
  await context.close();
  assert.deepEqual(problems, []);
}
const ground = (page) => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
const LIGHT = "rgb(255, 255, 255)";
const DARK = "rgb(11, 11, 16)";

test("search opens with a key, forgives a typo and leads to the part of the page", async () => {
  await visit("docs/", {}, async (page) => {
    await page.keyboard.press("Control+k");
    const input = page.getByRole("combobox");
    await input.waitFor();
    assert.ok((await page.getByRole("option").count()) > 3, "it offers something before anybody types");
    await input.fill("bakcups");
    await page
      .getByRole("option", { name: /^Backups/ })
      .first()
      .waitFor();
    await input.fill("reverse proxy buffering");
    await page.getByRole("option").first().waitFor();
    await input.fill("forgotten password");
    const first = page.getByRole("option").first();
    assert.match(await first.textContent(), /forgotten password/i);
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.getByRole("option").nth(1).getAttribute("aria-selected"), "true");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/docs\/[a-z-]+\/#.*password/);
  });
});

test("search says so when there is nothing, and Escape gives the page back", async () => {
  await visit("docs/issues/", {}, async (page) => {
    await page.keyboard.press("/");
    await page.getByRole("combobox").fill("zzqqxxyy");
    await page.getByText("Nothing in the documentation has").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("dialog[open]").count(), 0);
  });
});

test("the theme follows the system until somebody chooses, and the choice stays", async () => {
  await visit("docs/", { colorScheme: "dark" }, async (page) => {
    assert.equal(await ground(page), DARK);
    await page.getByRole("button", { name: "Switch between light and dark" }).click();
    assert.equal(await ground(page), LIGHT);
    await page.goto(`${address}docs/evidence/`);
    assert.equal(await ground(page), LIGHT);
    // The picture belongs to the theme that shows, and the other one is not even fetched.
    await page.locator(".shot").first().scrollIntoViewIfNeeded();
    assert.ok(await page.locator(".shot .when-light img").first().isVisible());
    assert.equal(
      await page
        .locator(".shot .when-dark img")
        .first()
        .evaluate((image) => image.currentSrc),
      "",
    );
    await page.getByRole("button", { name: "Switch between light and dark" }).click();
    assert.equal(await page.evaluate(() => localStorage.getItem("theme")), null);
    assert.equal(await ground(page), DARK);
  });
});

test("no page is wider than the screen, and no picture is cut", async () => {
  const paths = ["", "docs/", "docs/search/", "docs/api/", "docs/configuration/", "docs/agent-runs/", "docs/widget/"];
  await Promise.all(
    [320, 390, 820, 1280].flatMap((width) =>
      paths.map((path) =>
        visit(path, { viewport: { width, height: 900 }, reducedMotion: "reduce" }, async (page) => {
          const found = await page.evaluate(async () => {
            for (const image of document.querySelectorAll(".zoom img")) if (image.offsetWidth) image.loading = "eager";
            await Promise.all(
              [...document.images].filter((i) => i.offsetWidth && i.loading === "eager").map((i) => i.decode()),
            );
            return {
              over: document.documentElement.scrollWidth - innerWidth,
              cut: [...document.querySelectorAll(".zoom img")]
                .filter((image) => image.offsetWidth)
                .filter((image) => {
                  const box = image.getBoundingClientRect();
                  const shape = box.width / box.height / (image.naturalWidth / image.naturalHeight);
                  return box.left < 0 || box.right > innerWidth || Math.abs(shape - 1) > 0.02;
                })
                .map((image) => image.currentSrc),
            };
          });
          assert.deepEqual(found, { over: 0, cut: [] }, `${path || "front page"} at ${width}`);
        }),
      ),
    ),
  );
});

test("a choice between texts counts for the next page as well", async () => {
  await visit("docs/quick-start/", {}, async (page) => {
    await page.getByText("Node.js", { exact: true }).click();
    assert.ok(await page.getByText("pnpm seed", { exact: false }).first().isVisible());
    assert.ok(!(await page.getByText("You need Docker with Compose").isVisible()));
    await page.goto(address);
    assert.ok(await page.locator("#install .tab", { hasText: "embedded database" }).isVisible());
  });
});

test("copying takes the code or the whole page", async () => {
  await visit("docs/quick-start/", { permissions: ["clipboard-read", "clipboard-write"] }, async (page) => {
    await page.getByRole("button", { name: "Copy this code" }).first().click();
    // Windows keeps text with its own line ends.
    const clipboard = async () => (await page.evaluate(() => navigator.clipboard.readText())).replaceAll("\r\n", "\n");
    await page.getByRole("status").filter({ hasText: "Copied" }).waitFor();
    assert.equal(
      await clipboard(),
      "git clone https://github.com/dhruv-programmes/helix.git\ncd helix\ncp .env.example .env",
    );
    await page.getByRole("button", { name: "Copy page" }).click();
    await page.waitForFunction(async () => (await navigator.clipboard.readText()).startsWith("# Quick start"));
  });
});

test("a picture opens at its full size and closes with Escape", async () => {
  await visit("docs/", {}, async (page) => {
    await page
      .getByRole("button", { name: /^Enlarge/ })
      .first()
      .click();
    const image = page.locator(".viewer img");
    await image.waitFor();
    assert.ok((await image.evaluate((each) => each.getBoundingClientRect().width)) > 1000);
    await page.keyboard.press("Escape");
    assert.ok(!(await image.isVisible()));
  });
});

test("the filter tester reads filters and plain words as HELIX does", async () => {
  await visit("docs/search/", {}, async (page) => {
    const input = page.getByLabel("Type a filter, or plain words");
    const output = page.locator("[data-play=query] output");
    await input.fill("my urgent bugs");
    await output.getByText("is:mine priority:urgent type:bug").waitFor();
    await input.fill("status:open -label:docs crash");
    await output.getByText("“crash”").waitFor();
    assert.match(await output.textContent(), /Label is not docs/);
  });
});

test("the .env maker writes what somebody needs, with secrets of its own", async () => {
  await visit("docs/configuration/", {}, async (page) => {
    const code = page.locator("[data-play=env] code.lines");
    assert.match(await code.textContent(), /^# .+\nPOSTGRES_PASSWORD=[0-9a-f]{48}\n/);
    await page.getByLabel("Address people will use").fill("helix.example.com");
    await page.getByLabel("Amazon S3").check();
    const text = await code.textContent();
    for (const line of ["PUBLIC_URL=https://helix.example.com", "TRUST_PROXY=1", "S3_REGION=us-east-1"])
      assert.ok(text.split("\n").includes(line), line);
    const key = /HELIX_SECRET_KEY=([0-9a-f]{64})/.exec(text)[1];
    await page.getByRole("button", { name: "Make new ones" }).click();
    assert.ok(!(await code.textContent()).includes(key));
  });
});

test("an endpoint is found by typing, and an address opens it", async () => {
  await visit("docs/api/#endpoint-issues-create", {}, async (page) => {
    const endpoint = page.locator("#endpoint-issues-create");
    assert.ok(await endpoint.evaluate((each) => each.open));
    await page.getByLabel("Find an endpoint").fill("post issues");
    assert.ok(await endpoint.isVisible());
    assert.ok(!(await page.locator("#endpoint-auth-status").isVisible()));
  });
});

test("on a phone the pages are in a drawer, which works without a script", async () => {
  const phone = { viewport: { width: 390, height: 844 }, javaScriptEnabled: false };
  await visit("docs/", phone, async (page) => {
    const link = page.getByRole("navigation", { name: "Documentation pages" }).getByRole("link", { name: "Evidence" });
    assert.ok(!(await link.isVisible()));
    await page.getByRole("button", { name: "Pages" }).click();
    await link.click();
    await page.waitForURL(/docs\/evidence\/$/);
    assert.equal(await page.locator("h1").textContent(), "Evidence");
    // Buttons that need a script are not offered without one.
    assert.ok(!(await page.getByRole("button", { name: "Copy page" }).isVisible()));
  });
});

test("text and code meet 4.5 to 1 in both themes", async () => {
  for (const colorScheme of ["light", "dark"])
    await visit("docs/webhooks/", { colorScheme }, async (page) => {
      const weak = await page.evaluate(() => {
        const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
        const read = (color) => {
          canvas.clearRect(0, 0, 1, 1);
          canvas.fillStyle = color;
          canvas.fillRect(0, 0, 1, 1);
          return [...canvas.getImageData(0, 0, 1, 1).data];
        };
        const light = ([r, g, b]) =>
          [r, g, b]
            .map((v) => v / 255)
            .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const behind = (element) => {
          for (let at = element; at; at = at.parentElement) {
            const color = read(getComputedStyle(at).backgroundColor);
            if (color[3] === 255) return color;
          }
          return read(getComputedStyle(document.documentElement).backgroundColor);
        };
        const found = new Map();
        for (const element of document.querySelectorAll("body *")) {
          const own = [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim());
          if (!own || !element.checkVisibility() || element.closest(".hidden, .skip")) continue;
          const [a, b] = [light(read(getComputedStyle(element).color)), light(behind(element))];
          const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          if (ratio < 4.5) found.set(`${element.tagName}.${element.className}`, ratio.toFixed(2));
        }
        return Object.fromEntries(found);
      });
      assert.deepEqual(weak, {}, colorScheme);
    });
});
