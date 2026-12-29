import { API_PREFIX, createId, WORKSPACE_ID_HEADER } from "@helix/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "../src/kernel/auth.ts";
import { addMember, createWorkspace } from "../src/services/workspaces.ts";
import { Client, ORIGIN, schema, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
beforeAll(async () => {
  server = await testServer();
});
afterAll(() => server.close());

const showing = (workspaceId: string) => ({ [WORKSPACE_ID_HEADER]: workspaceId });
/** The browser after a request that replaced its session cookie. */
async function follow(client: Client, response: Awaited<ReturnType<Client["raw"]>>, workspaceId: string) {
  const cookie = response.cookies.findLast((each) => each.name === SESSION_COOKIE);
  if (!cookie?.value) throw new Error("No new session");
  return new Client(server.app, { cookie: `${SESSION_COOKIE}=${cookie.value}` }, client.userId, workspaceId);
}
/** Someone who works in Alpha and in Beta, and whose browser is in Alpha. */
async function betweenTwo() {
  const alpha = await server.workspace("Alpha");
  const beta = await createWorkspace(server.ctx.db, { name: "Beta" });
  await addMember(server.ctx.db, beta.id, alpha.userId, "owner");
  return { alpha, betaId: beta.id };
}

describe("a tab that still shows the workspace its session has left", () => {
  it("is refused before anything is read or written", async () => {
    const { alpha, betaId } = await betweenTwo();
    const project = await alpha.call("projects.create", { body: { key: "ALP", name: "Alpha" } });
    const switched = await alpha.raw("auth.switch", { body: { workspaceId: betaId } }, showing(alpha.workspaceId));
    expect(switched.statusCode).toBe(200);
    // The cookie is shared, so the other tab has the new session as well.
    const tab = await follow(alpha, switched, betaId);

    for (const [name, input] of [
      ["sync.since", { query: { since: 0 } }],
      ["sync.bootstrap", {}],
      ["documents.create", { body: { title: "Secret Alpha plan" } }],
      ["issues.create", { body: { projectId: project.id, title: "For Alpha" } }],
      ["preferences.update", { body: { theme: "dark" } }],
    ] as const) {
      const response = await tab.raw(name, input, showing(alpha.workspaceId));
      expect([name, response.statusCode]).toEqual([name, 409]);
      expect(response.json().error.code).toBe("workspace_changed");
    }
    const file = await server.app.inject({
      method: "POST",
      url: `${API_PREFIX}/files?subjectType=issue&subjectId=${createId("issue")}`,
      headers: { origin: ORIGIN, ...tab.headers, ...showing(alpha.workspaceId) },
    });
    expect(file.json().error.code).toBe("workspace_changed");
    const stream = await server.app.inject({
      url: `${API_PREFIX}/sync/stream?since=0&workspace=${alpha.workspaceId}`,
      headers: tab.headers,
    });
    expect([stream.statusCode, stream.json().error.code]).toEqual([409, "workspace_changed"]);

    const { documents, sessions } = schema;
    expect(await server.ctx.db.select().from(documents).where(eq(documents.workspaceId, betaId))).toEqual([]);
    expect(await server.ctx.db.select().from(sessions).where(eq(sessions.workspaceId, betaId))).toHaveLength(1);
    // The same tab once it shows the right one.
    const document = await tab.call("documents.create", { body: { title: "Beta plan" } }, showing(betaId));
    expect(document.title).toBe("Beta plan");
  });

  it("does not concern clients that name no workspace, or tokens", async () => {
    const { alpha, betaId } = await betweenTwo();
    expect((await alpha.raw("sync.bootstrap")).statusCode).toBe(200);
    const { secret } = await alpha.call("tokens.create", {
      body: { name: "Script", scopes: ["workspace.read"], expiresInDays: null },
    });
    const script = new Client(server.app, { authorization: `Bearer ${secret}` });
    expect((await script.raw("sync.bootstrap", {}, showing(betaId))).json().workspace.id).toBe(alpha.workspaceId);
  });
});

describe("creating another workspace", () => {
  it("lets an owner make an empty one, and moves only their own session there", async () => {
    const alpha = await server.workspace("Alpha");
    const colleague = await server.member(alpha, "admin");
    const project = await alpha.call("projects.create", { body: { key: "ONE", name: "One" } });
    const issue = await alpha.call("issues.create", { body: { projectId: project.id, title: "Alpha only" } });

    const response = await alpha.raw("workspaces.create", { body: { name: "  Second  " } });
    expect(response.statusCode).toBe(200);
    const info = response.json();
    expect(info.workspace).toMatchObject({ name: "Second", isDemo: false });
    expect(info.workspace.id).not.toBe(alpha.workspaceId);
    expect(info.workspaces.map((each: { name: string; role: string }) => [each.name, each.role])).toEqual(
      expect.arrayContaining([
        ["Alpha", "owner"],
        ["Second", "owner"],
      ]),
    );

    const there = await follow(alpha, response, info.workspace.id);
    const { tables } = await there.call("sync.bootstrap");
    expect(tables.users.map((user) => user.id)).toEqual([alpha.userId]);
    expect([tables.issues, tables.projects, tables.feedback, tables.documents]).toEqual([[], [], [], []]);
    expect((await there.raw("issues.get", { params: { id: issue.id } })).statusCode).toBe(404);
    expect((await there.call("audit.list")).items.map((entry) => [entry.action, entry.actor.id])).toEqual([
      ["workspace.created", alpha.userId],
    ]);

    // Nothing about it reaches the people of the first workspace.
    const elsewhere = await colleague.call("auth.session");
    expect(elsewhere.workspaces.map((each) => each.id)).toEqual([alpha.workspaceId]);
    expect((await colleague.raw("auth.switch", { body: { workspaceId: info.workspace.id } })).statusCode).toBe(403);
    expect((await colleague.call("audit.list")).items.map((entry) => entry.action)).not.toContain("workspace.created");
  });

  it("is refused to people who own none, whoever they work for, and to tokens", async () => {
    const alpha = await server.workspace("Alpha");
    for (const role of ["admin", "member", "viewer"] as const) {
      const person = await server.member(alpha, role);
      const response = await person.raw("workspaces.create", { body: { name: "Mine" } });
      expect([role, response.statusCode]).toEqual([role, 403]);
    }
    const { secret } = await alpha.call("tokens.create", {
      body: { name: "Script", scopes: ["workspace.manage"], expiresInDays: null },
    });
    const script = new Client(server.app, { authorization: `Bearer ${secret}` });
    expect((await script.raw("workspaces.create", { body: { name: "Mine" } })).statusCode).toBe(401);
    expect((await server.anonymous.raw("workspaces.create", { body: { name: "Mine" } })).statusCode).toBe(401);
  });
});

describe("preferences", () => {
  it("merge what two tabs changed, and keep what neither of them mentioned", async () => {
    const owner = await server.workspace();
    const save = (body: Parameters<typeof owner.call<"preferences.update">>[1]) =>
      owner.call("preferences.update", body);
    const [first, second] = [
      { type: "issue" as const, id: "iss_1" },
      { type: "issue" as const, id: "iss_2" },
    ];
    await save({ body: { addFavorites: [first], sidebar: { width: 300 } } });
    await save({ body: { addFavorites: [second, first], shortcuts: { "issue.create": "n", "search.open": "" } } });
    await save({ body: { shortcuts: { "issue.create": null }, sidebar: { collapsed: true } } });
    const after = await save({ body: { removeFavorites: [first], theme: "dark" } });
    expect(after).toMatchObject({
      theme: "dark",
      density: "comfortable",
      favorites: [second],
      shortcuts: { "search.open": "" },
      sidebar: { width: 300, collapsed: true },
    });
    expect((await owner.call("auth.session")).preferences).toEqual(after);
  });
});

describe("a create that is sent again because its first answer got lost", () => {
  it("is told apart from one that is refused for another reason", async () => {
    const owner = await server.workspace();
    const project = await owner.call("projects.create", { body: { key: "TWO", name: "Two" } });
    const other = await owner.call("issues.create", { body: { projectId: project.id, title: "Other" } });
    const issueId = createId("issue");
    const creates = [
      ["issues.create", { id: issueId, projectId: project.id, title: "Once" }],
      ["labels.create", { id: createId("label"), name: "Regression", hue: 10 }],
      ["documents.create", { id: createId("document"), title: "Notes" }],
      ["comments.create", { id: createId("comment"), subjectType: "issue", subjectId: other.id, body: "Same here" }],
      [
        "links.create",
        {
          id: createId("link"),
          sourceType: "issue",
          sourceId: other.id,
          targetType: "issue",
          targetId: issueId,
          kind: "relates",
        },
      ],
      ["feedback.create", { id: createId("feedback"), kind: "bug", body: "The total is wrong", projectId: project.id }],
    ] as const;
    for (const [name, body] of creates) {
      const first = await owner.raw(name, { body });
      expect([name, first.statusCode]).toEqual([name, 200]);
      const again = await owner.raw(name, { body });
      expect([name, again.statusCode, again.json().error.fields]).toEqual([name, 409, { id: "Already exists" }]);
    }
    const taken = await owner.raw("labels.create", { body: { id: createId("label"), name: "regression", hue: 20 } });
    expect([taken.statusCode, taken.json().error.fields]).toEqual([409, { name: "Already in use" }]);
    const linked = await owner.raw("links.create", { body: { ...creates[4][1], id: createId("link") } });
    expect(linked.statusCode).toBe(409);
    expect(linked.json().error.fields).toBeUndefined();
  });
});
