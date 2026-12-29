import { expect, it } from "vitest";
import { allowPath, localFolders, quoteFor, startCommands } from "./start-commands.ts";

const local = (location: string) => ({ provider: "local" as const, location });

it.each([
  ["/srv/my shop", "'/srv/my shop'"],
  ["/srv/ann's shop", "'/srv/ann'\\''s shop'"],
  ['/srv/a "b" $(rm x) `y` \\z', `'/srv/a "b" $(rm x) \`y\` \\z'`],
])("quotes %s for bash", (path, quoted) => {
  expect(quoteFor("sh", path)).toBe(quoted);
});

it.each([
  ["C:\\my code\\shop", "'C:\\my code\\shop'"],
  ["C:\\ann's shop", "'C:\\ann''s shop'"],
  ["C:\\ann’s $env:X `n", "'C:\\ann’’s $env:X `n'"],
])("quotes %s for PowerShell", (path, quoted) => {
  expect(quoteFor("powershell", path)).toBe(quoted);
});

it("leaves out the last separator, but not the one that makes a path a root", () => {
  expect(allowPath("powershell", "C:\\my code\\")).toBe("--allow-path 'C:\\my code'");
  expect(allowPath("powershell", "C:\\")).toBe("--allow-path 'C:\\'");
  expect(allowPath("powershell", "\\\\server\\code\\shop\\")).toBe("--allow-path '\\\\server\\code\\shop'");
  expect(allowPath("sh", "/srv/shop/")).toBe("--allow-path '/srv/shop'");
  expect(allowPath("sh", "/")).toBe("--allow-path '/'");
});

it("offers each known folder once, on the kind of machine it can be on", () => {
  const repositories = [
    local("/srv/shop/"),
    local("/srv/shop"),
    local("/srv/api"),
    local("C:\\code\\shop"),
    local("D:/code/web"),
    { provider: "github" as const, location: "https://github.com/a/b.git" },
  ];
  expect(localFolders("sh", repositories)).toEqual(["/srv/api", "/srv/shop"]);
  expect(localFolders("powershell", repositories)).toEqual(["C:\\code\\shop", "D:/code/web"]);
});

it("allows the known folders when checking and when starting", () => {
  const lines = startCommands("sh", "https://helix.test", "hlx_run_x", ["/srv/api", "/srv/my shop"]);
  expect(lines.slice(1)).toEqual([
    "export HELIX_URL=https://helix.test",
    "export HELIX_RUNNER_TOKEN=hlx_run_x",
    "node apps/runner/dist/main.js doctor --allow-path '/srv/api' --allow-path '/srv/my shop'",
    "node apps/runner/dist/main.js --allow-path '/srv/api' --allow-path '/srv/my shop'",
  ]);
  expect(startCommands("powershell", "https://helix.test", "hlx_run_x", []).at(-1)).toBe(
    "node apps/runner/dist/main.js",
  );
});
