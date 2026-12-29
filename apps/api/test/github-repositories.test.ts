import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createId, DEFAULT_AGENT_PERMISSIONS, DEFAULT_EXECUTION_LIMITS } from "@helix/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { secretContext } from "../src/services/credentials.ts";
import { type Client, schema, type TestServer, testServer } from "./helpers.ts";

const TOKEN = "ghp_fake_token_for_tests_only_0000";

/** Path → answer. Everything else is a 404, as on GitHub. */
let answers: Record<string, { status?: number; body: unknown }> = {};
let asked: string[] = [];
let http: Server;
let host = "";
let server: TestServer;

beforeAll(async () => {
  http = createServer((request, response) => {
    const path = request.url ?? "";
    asked.push(path);
    const { status = 200, body } = answers[path] ?? { status: 404, body: { message: "Not Found" } };
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  host = `127.0.0.1:${(http.address() as AddressInfo).port}`;
  server = await testServer({ ALLOW_PRIVATE_NETWORK: "true" });
}, 60_000);
afterAll(async () => {
  await server.close();
  http.closeAllConnections();
  await new Promise((resolve) => http.close(resolve));
});
beforeEach(() => {
  asked = [];
  answers = {
    "/repos/acme/shop": { body: { default_branch: "main", permissions: { push: true } } },
    "/repos/acme/shop/branches/main": { body: { name: "main" } },
    "/repos/acme/shop/branches/release/2": { body: { name: "release/2" } },
  };
});

type Permissions = { label: string; granted: boolean }[];

async function setup(connection: { apiUrl?: string; permissions?: Permissions; status?: "disabled" } = {}) {
  const owner = await server.workspace();
  const { apiUrl = `http://${host}`, permissions = [], status = "connected" } = connection;
  const id = createId("integration");
  await server.ctx.db.insert(schema.integrations).values({
    id,
    workspaceId: owner.workspaceId,
    kind: "github",
    name: "GitHub",
    status,
    config: { apiUrl },
    secretCipher: server.ctx.vault.seal(TOKEN, secretContext(id)),
    permissions,
  });
  const project = await owner.call("projects.create", { body: { key: "HEL", name: "Shop" } });
  const link = (location: string, defaultBranch = "main") =>
    owner.call("repositories.create", {
      params: { id: project.id },
      body: { provider: "github", name: location, location, defaultBranch },
    });
  return { owner, project, link };
}

describe("linking a repository of the connected GitHub", () => {
  it("means the connected server by owner/name, and stores what exists there", async () => {
    const { link } = await setup();
    const stored = { name: "acme/shop", location: `https://${host}/acme/shop.git` };
    expect(await link("acme/shop")).toMatchObject(stored);
    expect(await link(`https://${host}/acme/shop`, "release/2")).toMatchObject({
      ...stored,
      defaultBranch: "release/2",
    });
    expect(asked).toContain("/repos/acme/shop/branches/release/2");
  });

  it("goes back to github.com when that server is disconnected", async () => {
    const { link } = await setup({ status: "disabled" });
    expect((await link("acme/shop")).location).toBe("https://github.com/acme/shop.git");
    expect(asked).toEqual([]);
  });

  it("names what is missing, and links nothing", async () => {
    const { owner, link } = await setup();
    await expect(link("acme/does-not-exist")).rejects.toMatchObject({
      status: 400,
      fields: { location: expect.stringContaining("GitHub has no repository acme/does-not-exist") },
    });
    await expect(link("acme/shop", "develop")).rejects.toMatchObject({
      status: 400,
      fields: { defaultBranch: "acme/shop has no branch develop. Its default branch is main." },
    });
    delete answers["/repos/acme/shop/branches/main"];
    await expect(link("acme/shop")).rejects.toMatchObject({
      fields: { defaultBranch: expect.stringContaining("has no branch main yet. Push a first commit") },
    });
    const r = schema.repositories;
    expect(await server.ctx.db.select().from(r).where(eq(r.workspaceId, owner.workspaceId))).toEqual([]);
  });

  it("still links when GitHub does not answer the question", async () => {
    for (const status of [401, 403, 429, 500]) {
      answers["/repos/acme/shop"] = { status, body: { message: "No" } };
      expect((await (await setup()).link("acme/shop")).name, String(status)).toBe("acme/shop");
    }
    const unreachable = await setup({ apiUrl: "http://127.0.0.1:9" });
    expect((await unreachable.link("acme/shop")).location).toBe("https://127.0.0.1:9/acme/shop.git");
  });

  it("does not ask one server about a repository on another", async () => {
    const { link } = await setup();
    expect((await link("https://github.com/acme/elsewhere")).name).toBe("acme/elsewhere");
    expect(asked).toEqual([]);
  });
});

describe("the preview of a run that may push", () => {
  const FINE_GRAINED = "Push branches and open pull requests: GitHub does not say in advance for this kind of token";

  async function warnings(
    { owner, project, link }: Awaited<ReturnType<typeof setup>>,
    pushBranch = true,
  ): Promise<string> {
    const { id: repositoryId } = await link("acme/shop");
    asked = [];
    const issue = await owner.call("issues.create", { body: { projectId: project.id, title: "Broken" } });
    const agent = await addAgent(owner);
    const preview = () =>
      owner.call("executions.preview", {
        body: {
          issueId: issue.id,
          repositoryId,
          agentId: agent.id,
          permissions: { ...DEFAULT_AGENT_PERMISSIONS, pushBranch },
        },
      });
    await preview();
    return (await preview()).warnings.join("\n");
  }
  const addAgent = (owner: Client) =>
    owner.call("agents.create", {
      body: {
        name: "Claude",
        kind: "claude_code",
        model: null,
        command: [],
        instructions: "",
        permissions: DEFAULT_AGENT_PERMISSIONS,
        limits: DEFAULT_EXECUTION_LIMITS,
        enabled: true,
      },
    });

  it("warns when the token is known not to push, but only if the run would", async () => {
    const permissions = [{ label: "Push branches", granted: false }];
    expect(await warnings(await setup({ permissions }))).toContain("token may not push branches");
    expect(asked).toEqual([]);
    expect(await warnings(await setup({ permissions }), false)).not.toContain("push");
  });

  it("warns when GitHub says the account may not push there, and asks once", async () => {
    const it = await setup();
    answers["/repos/acme/shop"] = { body: { default_branch: "main", permissions: { push: false } } };
    expect(await warnings(it)).toContain("may not push to acme/shop");
    expect(asked).toEqual(["/repos/acme/shop"]);
  });

  it("stays silent about what it does not know", async () => {
    const unknown = await setup({ permissions: [{ label: FINE_GRAINED, granted: false }] });
    expect(await warnings(unknown)).not.toContain("push");
    const refused = await setup();
    answers["/repos/acme/shop"] = { status: 500, body: {} };
    expect(await warnings(refused)).not.toContain("push");
  });
});
