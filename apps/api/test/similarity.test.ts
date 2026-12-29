import { createId, DEFAULT_WIDGET_CONFIG } from "@helix/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemCaller } from "../src/kernel/context.ts";
import { write } from "../src/kernel/write.ts";
import { createFeedback } from "../src/services/feedback.ts";
import { groupExceptions, updateErrorGroup } from "../src/services/fingerprint.ts";
import { createIssue } from "../src/services/issues.ts";
import { significantTerms } from "../src/services/similarity.ts";
import { schema, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
beforeAll(async () => {
  server = await testServer();
}, 60_000);
afterAll(() => server.close());

async function setup() {
  const owner = await server.workspace();
  const { workspaceId } = owner;
  const caller = systemCaller(workspaceId);
  const project = async (key: string) => {
    const id = createId("project");
    await server.ctx.db.insert(schema.projects).values({ id, workspaceId, key, name: key, hue: 1 });
    return id;
  };
  const projectId = await project("HEL");
  const issue = (title: string, description = "", inProject = projectId) =>
    write(server.ctx, caller, (w) =>
      createIssue(w, {
        projectId: inProject,
        title,
        description,
        type: "bug",
        status: "triage",
        priority: "none",
        severity: null,
        assigneeId: null,
        labelIds: [],
        parentId: null,
        environment: null,
        dueDate: null,
      }),
    );
  const report = (body: string) =>
    write(server.ctx, caller, (w) => createFeedback(w, { projectId, source: "manual", kind: "bug", body }));
  return { owner, workspaceId, caller, projectId, project, issue, report };
}

describe("similarity", () => {
  it("keeps the words that say something", () => {
    expect(significantTerms("The checkout doesn't work: checkout has a TIMEOUT & I can't pay")).toEqual([
      "checkout",
      "timeout",
      "pay",
    ]);
  });

  it("finds issues by shared words and by misspelled titles, best first, with a reason", async () => {
    const { owner, issue } = await setup();
    const timeout = await issue("Checkout fails with a timeout", "Paying by card ends in a gateway timeout.");
    const spelling = await issue("Invoice download is broken");
    await issue("Dark mode for the settings page");
    const query = { text: "Timeout when paying at checkout" };

    const matches = await owner.call("issues.similar", { query });
    expect(matches[0]?.issueId).toBe(timeout.id);
    expect(matches[0]?.reason).toMatch(/^Shares: /);
    expect(matches[0]?.reason).toContain("checkout");
    expect(matches).toHaveLength(1);
    for (const match of matches) {
      expect(match.score).toBeGreaterThan(0);
      expect(match.score).toBeLessThanOrEqual(1);
    }
    // Only "invoice" is spelled right. The title still counts for much more than that one word.
    const typo = await owner.call("issues.similar", { query: { text: "Invoice downlod brokn" } });
    expect(typo.map((match) => [match.issueId, match.reason])).toEqual([[spelling.id, "Shares: invoice"]]);
    const word = await owner.call("issues.similar", { query: { text: "Invoice colours differ" } });
    expect(typo[0]?.score).toBeGreaterThan(word[0]?.score ?? 0);
    expect(await owner.call("issues.similar", { query: { ...query, excludeId: timeout.id } })).toEqual([]);
  });

  it("treats the text as text, not as a query", async () => {
    const { owner, issue } = await setup();
    await issue("Checkout fails with a timeout");
    for (const text of ["checkout & | ! ( :* <-> '", "'); drop table issues; --", "%%% \\ ???", "the and for"])
      expect(Array.isArray(await owner.call("issues.similar", { query: { text } }))).toBe(true);
  });

  it("stays inside the workspace and the project", async () => {
    const { owner, projectId, project, issue } = await setup();
    const other = await setup();
    await other.issue("Checkout fails with a timeout");
    const query = { text: "Checkout fails with a timeout" };
    expect(await owner.call("issues.similar", { query })).toEqual([]);
    const elsewhere = await issue("Checkout fails with a timeout", "", await project("APP"));
    expect((await owner.call("issues.similar", { query })).map((match) => match.issueId)).toEqual([elsewhere.id]);
    expect(await owner.call("issues.similar", { query: { ...query, projectId } })).toEqual([]);
  });

  it("puts reports of the same error first, however they are worded", async () => {
    const { owner, workspaceId, caller, projectId, issue, report } = await setup();
    const other = await setup();
    const mine = await report("Checkout button does nothing after entering the voucher");
    const alike = await report("Voucher field on checkout is ignored");
    const sameError = await report("Page went blank yesterday evening");
    const known = await issue("Null basket in payment form");

    const applicationId = createId("application");
    const [application] = await server.ctx.db
      .insert(schema.applications)
      .values({
        id: applicationId,
        workspaceId,
        projectId,
        name: "Shop",
        environment: "production",
        ingestKey: applicationId,
        widget: DEFAULT_WIDGET_CONFIG,
      })
      .returning();
    if (!application) throw new Error("no application");
    await write(server.ctx, caller, async (w) => {
      const [errorGroupId] = await groupExceptions(
        w,
        application,
        [
          {
            type: "TypeError",
            message: "basket is null",
            stack: null,
            at: new Date(),
            handled: false,
            environmentInfo: null,
            extra: {},
          },
        ],
        { recount: false },
      );
      await updateErrorGroup(w, errorGroupId as string, { issueId: known.id });
      await w.tx.insert(schema.diagnostics).values(
        [mine.id, sameError.id].map((feedbackId) => ({
          id: createId("diagnostic"),
          workspaceId,
          feedbackId,
          errorGroupId,
          kind: "exception",
          level: "error",
          message: "TypeError: basket is null",
          at: new Date(),
        })),
      );
    });

    const similar = await owner.call("feedback.similar", { params: { id: mine.id } });
    expect(similar.feedback.map((match) => match.feedbackId)).toEqual([sameError.id, alike.id]);
    expect(similar.feedback[0]).toMatchObject({ reason: "Same error" });
    expect(similar.feedback[1]?.reason).toMatch(/^Shares: .*(voucher|checkout)/);
    expect(similar.issues).toEqual([{ issueId: known.id, score: expect.any(Number), reason: "Same error" }]);

    // Once linked, the issue is no longer a suggestion.
    await owner.call("feedback.update", { params: { id: mine.id }, body: { issueId: known.id } });
    expect((await owner.call("feedback.similar", { params: { id: mine.id } })).issues).toEqual([]);
    await expect(other.owner.call("feedback.similar", { params: { id: mine.id } })).rejects.toMatchObject({
      status: 404,
    });
    const [row] = await server.ctx.db.select().from(schema.issues).where(eq(schema.issues.id, known.id));
    expect(row?.feedbackCount).toBe(1);
  });
});
