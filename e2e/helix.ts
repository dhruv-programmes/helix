import { randomUUID } from "node:crypto";
import { type BodyOf, type EndpointName, endpoints, type Issue, type ResponseOf } from "@helix/contracts";
import { type APIRequestContext, test as base, expect, type Page } from "@playwright/test";

/** Calls the API as the signed-in person, by contract name. For preparing a test, never for what it is about. */
export class Api {
  constructor(
    private readonly request: APIRequestContext,
    private readonly origin: string,
  ) {}
  async call<N extends EndpointName>(
    name: N,
    input: { params?: Record<string, string>; query?: Record<string, string>; body?: BodyOf<N> } = {},
  ): Promise<ResponseOf<N>> {
    const { method, path } = endpoints[name];
    const url = path.replace(/:(\w+)/g, (_all, key: string) => encodeURIComponent(input.params?.[key] ?? ""));
    const response = await this.request.fetch(`/api/v1${url}`, {
      method,
      headers: { origin: this.origin },
      ...(input.query ? { params: input.query } : {}),
      ...(input.body === undefined ? {} : { data: input.body }),
    });
    if (!response.ok()) throw new Error(`${name}: ${response.status()} ${await response.text()}`);
    return response.json();
  }
}

interface Fixtures {
  api: Api;
  /** A new issue of this test's own, so tests that run next to each other do not meet. */
  newIssue: (title?: string, more?: Partial<BodyOf<"issues.create">>) => Promise<Issue>;
  /** Fails the test when the page logs an error, whatever else it checks. */
  healthy: undefined;
}

export const test = base.extend<Fixtures>({
  api: async ({ context, baseURL }, use) => use(new Api(context.request, baseURL as string)),
  newIssue: async ({ api }, use) =>
    use(async (title = "Test issue", more = {}) => {
      const { tables } = await api.call("sync.bootstrap");
      const projectId = tables.projects[0]?.id as string;
      return api.call("issues.create", { body: { projectId, title: `${title} ${unique()}`, ...more } });
    }),
  healthy: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on("pageerror", (error) => problems.push(String(error.stack ?? error)));
      page.on("console", (message) => {
        // The browser itself logs refused and interrupted requests. Tests that cause them check what people see.
        if (message.type() === "error" && !message.text().startsWith("Failed to load resource"))
          problems.push(message.text());
      });
      await use(undefined);
      expect(problems, "errors in the browser's console").toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

export const unique = () => randomUUID().slice(0, 8);

export async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.locator("h1").first()).toBeVisible();
}
export const commandBar = (page: Page) => page.getByRole("dialog", { name: "Search and commands" });
export async function search(page: Page, text: string): Promise<void> {
  await page.keyboard.press("ControlOrMeta+k");
  await expect(commandBar(page)).toBeVisible();
  await page.keyboard.type(text);
}
