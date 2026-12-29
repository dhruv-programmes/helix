import { gunzipSync, gzipSync } from "node:zlib";
import { createId, DEFAULT_WIDGET_CONFIG, FILE_ROUTES, formatFile, MAX_FILE_BYTES } from "@helix/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemCaller } from "../src/kernel/context.ts";
import { write } from "../src/kernel/write.ts";
import { createFeedback } from "../src/services/feedback.ts";
import { contentDisposition, readImage } from "../src/services/images.ts";
import { applyRetention } from "../src/services/workspace-retention.ts";
import { type Client, ORIGIN, schema, type TestServer, testServer } from "./helpers.ts";

let server: TestServer;
beforeAll(async () => {
  server = await testServer();
}, 60_000);
afterAll(() => server.close());

const PNG = Buffer.concat([
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
  Buffer.from([0, 0, 5, 0, 0, 0, 3, 32]),
  Buffer.from("0802000000", "hex"),
]);

async function setup() {
  const owner = await server.workspace();
  const { workspaceId } = owner;
  const projectId = createId("project");
  await server.ctx.db.insert(schema.projects).values({ id: projectId, workspaceId, key: "HEL", name: "Shop", hue: 1 });
  const feedback = await write(server.ctx, systemCaller(workspaceId), (w) =>
    createFeedback(w, { projectId, source: "manual", kind: "bug", body: "Something is wrong here" }),
  );
  return { owner, workspaceId, projectId, feedbackId: feedback.id };
}

async function upload(
  client: Client,
  query: Record<string, string>,
  data: Buffer,
  name = "notes.txt",
  type = "text/plain",
  headers: Record<string, string> = {},
) {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(data)], { type }), name);
  const encoded = new Response(form);
  return server.app.inject({
    method: "POST",
    url: `${FILE_ROUTES.upload}?${new URLSearchParams(query)}`,
    headers: {
      origin: ORIGIN,
      ...client.headers,
      "content-type": encoded.headers.get("content-type") as string,
      ...headers,
    },
    payload: Buffer.from(await encoded.arrayBuffer()),
  });
}
const download = (client: Client, id: string, headers: Record<string, string> = {}) =>
  server.app.inject({
    method: "GET",
    url: FILE_ROUTES.download.replace(":id", id),
    headers: { ...client.headers, ...headers },
  });

describe("images", () => {
  const jpeg = (width: number, height: number) => {
    const size = Buffer.alloc(4);
    size.writeUInt16BE(height, 0);
    size.writeUInt16BE(width, 2);
    return Buffer.concat([
      Buffer.from("ffd8ffe000104a46494600010100000100010000", "hex"),
      Buffer.from("ffc0001108", "hex"),
      size,
      Buffer.alloc(12),
    ]);
  };
  const webp = (format: string, body: string) =>
    Buffer.concat([
      Buffer.from("RIFF\0\0\0\0WEBP", "latin1"),
      Buffer.from(format, "latin1"),
      Buffer.alloc(4),
      Buffer.from(body, "hex"),
      Buffer.alloc(10),
    ]);

  it("reads the size of every supported format from its header", () => {
    expect(readImage(PNG)).toEqual({ mime: "image/png", width: 1280, height: 800 });
    expect(readImage(jpeg(640, 480))).toEqual({ mime: "image/jpeg", width: 640, height: 480 });
    expect(readImage(webp("VP8X", "000000007f0200df0100"))).toEqual({
      mime: "image/webp",
      width: 640,
      height: 480,
    });
    expect(readImage(webp("VP8 ", "0000009d012a8002e001"))).toEqual({ mime: "image/webp", width: 640, height: 480 });
    expect(readImage(webp("VP8L", "2f7fc27700"))).toEqual({ mime: "image/webp", width: 640, height: 480 });
  });

  it("refuses pictures that are empty, enormous or cut off", () => {
    expect(readImage(jpeg(0, 480))).toBeNull();
    expect(readImage(jpeg(65_000, 65_000))).toBeNull();
    for (const image of [PNG, jpeg(640, 480), webp("VP8X", "000000007f0200df0100")])
      for (let length = 0; length < 24; length++) expect(readImage(image.subarray(0, length))).toBeNull();
  });
});

describe("uploads", () => {
  it("stores a file, counts it on the feedback, and serves it back", async () => {
    const { owner, feedbackId } = await setup();
    const response = await upload(
      owner,
      { subjectType: "feedback", subjectId: feedbackId, kind: "screenshot" },
      PNG,
      "C:\\shots\\Größe “1”.png",
      "text/html",
    );
    expect(response.statusCode).toBe(200);
    const file = response.json();
    expect(file).toMatchObject({ filename: "Größe “1”.png", mime: "image/png", width: 1280, height: 800 });
    const [row] = await server.ctx.db.select().from(schema.feedback).where(eq(schema.feedback.id, feedbackId));
    expect(row?.attachmentCount).toBe(1);

    const served = await download(owner, file.id);
    expect(served.rawPayload.equals(PNG)).toBe(true);
    expect(served.headers).toMatchObject({
      "content-type": "image/png",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, max-age=3600",
    });
    expect(served.headers["content-disposition"]).toMatch(
      /^inline; filename="Gr__e _1_\.png"; filename\*=UTF-8''Gr%C3/,
    );
    const again = await download(owner, file.id, { "if-none-match": served.headers.etag as string });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe("");

    const issue = await owner.call("feedback.convert", { params: { id: feedbackId }, body: {} });
    expect((await upload(owner, { subjectType: "issue", subjectId: issue.id }, Buffer.from("log"))).statusCode).toBe(
      200,
    );
  });

  it("serves anything a browser could run as a plain download", async () => {
    const { owner, feedbackId } = await setup();
    const active = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    for (const [name, type] of [
      ["a.svg", "image/svg+xml"],
      ["a.html", "text/html"],
      // A claim alone does not make something an image.
      ["a.png", "image/png"],
      ["a.pdf", "application/pdf"],
    ] as const) {
      const file = (await upload(owner, { subjectType: "feedback", subjectId: feedbackId }, active, name, type)).json();
      const served = await download(owner, file.id);
      expect(served.headers["content-type"]).toBe("application/octet-stream");
      expect(served.headers["content-disposition"]).toMatch(/^attachment; /);
      expect(served.headers["x-content-type-options"]).toBe("nosniff");
      expect(served.headers["content-security-policy"]).toContain("sandbox");
    }
    const text = (await upload(owner, { subjectType: "feedback", subjectId: feedbackId }, active)).json();
    expect((await download(owner, text.id)).headers["content-type"]).toBe("text/plain; charset=utf-8");
  });

  it("cannot be tricked into writing a header by a file name", () => {
    const header = contentDisposition("attachment", 'a"; filename=b.exe\r\nx: y%41.txt');
    expect(header).not.toMatch(/[\r\n]/);
    expect(header.split('"')).toHaveLength(3);
  });

  it("refuses wrong files, subjects and people", async () => {
    const { owner, workspaceId, feedbackId } = await setup();
    const other = await setup();
    const viewer = await server.member(owner, "viewer");
    const member = await server.member(owner, "member");
    const target = { subjectType: "feedback", subjectId: feedbackId };
    const text = Buffer.from("x");
    const issue = await owner.call("feedback.convert", { params: { id: feedbackId }, body: {} });
    const commentId = createId("comment");
    await server.ctx.db.insert(schema.comments).values({
      id: commentId,
      workspaceId,
      subjectType: "issue",
      subjectId: issue.id,
      author: { type: "user", id: owner.userId, name: "Olive Owner" },
      body: "Hello",
    });
    const comment = { subjectType: "comment", subjectId: commentId };

    expect((await upload(owner, { ...target, kind: "screenshot" }, text)).statusCode).toBe(400);
    expect((await upload(owner, target, Buffer.alloc(MAX_FILE_BYTES + 1))).statusCode).toBe(413);
    expect((await upload(viewer, target, text)).statusCode).toBe(403);
    expect((await upload(server.anonymous, target, text)).statusCode).toBe(401);
    expect((await upload(other.owner, target, text)).statusCode).toBe(404);
    expect((await upload(owner, target, text, "a", "", { origin: "https://evil.test" })).statusCode).toBe(403);
    expect((await upload(member, comment, text)).statusCode).toBe(403);
    expect((await upload(other.owner, comment, text)).statusCode).toBe(404);
    expect((await upload(owner, comment, text)).statusCode).toBe(200);
    const stored = await server.ctx.db
      .select()
      .from(schema.attachments)
      .where(eq(schema.attachments.workspaceId, workspaceId));
    expect(stored.map((row) => row.subjectType)).toEqual(["comment"]);
  });

  it("serves files only to people in the workspace", async () => {
    const { owner, feedbackId } = await setup();
    const other = await setup();
    const viewer = await server.member(owner, "viewer");
    const file = (
      await upload(owner, { subjectType: "feedback", subjectId: feedbackId }, Buffer.from("secret"))
    ).json();
    expect((await download(viewer, file.id)).statusCode).toBe(200);
    expect((await download(server.anonymous, file.id)).statusCode).toBe(401);
    const refused = await download(other.owner, file.id, { "if-none-match": `"${file.id}"` });
    expect(refused.statusCode).toBe(404);
    expect(refused.body).not.toContain("secret");
  });
});

describe("recording chunks", () => {
  it("sends the stored gzip once compressed, and only while the recording is kept", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const other = await setup();
    const { db, storage } = server.ctx;
    const [applicationId, id] = [createId("application"), createId("recording")];
    await db.insert(schema.applications).values({
      id: applicationId,
      workspaceId,
      projectId,
      name: "Shop",
      environment: "production",
      ingestKey: applicationId,
      widget: DEFAULT_WIDGET_CONFIG,
    });
    await db.insert(schema.recordings).values({
      id,
      workspaceId,
      projectId,
      applicationId,
      startedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    });
    const events = JSON.stringify([{ type: 3, timestamp: 1, data: "x".repeat(5000) }]);
    const blobKey = `${workspaceId}/recordings/${id}/0.json.gz`;
    await storage.put(blobKey, gzipSync(events), "application/gzip");
    await db
      .insert(schema.recordingChunks)
      .values({ recordingId: id, seq: 0, blobKey, startMs: 0, endMs: 1, sizeBytes: 1 });
    const chunk = (client: Client, seq = "0") =>
      server.app.inject({
        method: "GET",
        url: FILE_ROUTES.recordingChunk.replace(":id", id).replace(":seq", seq),
        headers: { ...client.headers, "accept-encoding": "gzip, br" },
      });

    const served = await chunk(owner);
    expect(served.headers).toMatchObject({
      "content-type": "application/json",
      "content-encoding": "gzip",
      "cache-control": "private, max-age=3600",
    });
    expect(gunzipSync(served.rawPayload).toString()).toBe(events);
    expect((await chunk(other.owner)).statusCode).toBe(404);
    expect((await chunk(server.anonymous)).statusCode).toBe(401);
    for (const seq of ["1", "-1", "x", "99999999999"]) expect((await chunk(owner, seq)).statusCode).toBe(404);
    await db
      .update(schema.recordings)
      .set({ expiresAt: new Date(0) })
      .where(eq(schema.recordings.id, id));
    expect((await chunk(owner)).statusCode).toBe(404);
  });
});

describe("files of a text that is still being written", () => {
  const draft = async (client: Client, name = "login.png", data = PNG) => {
    const response = await upload(client, { subjectType: "draft" }, data, name, "image/png");
    expect(response.statusCode).toBe(200);
    const file = response.json();
    return { ...file, link: formatFile({ id: file.id, name, isImage: true, note: "1280 × 800, 1 KB" }) };
  };
  const ownerOf = async (id: string) => {
    const [row] = await server.ctx.db.select().from(schema.attachments).where(eq(schema.attachments.id, id));
    return row ? [row.subjectType, row.subjectId] : null;
  };

  it("belong to the uploader alone until a text that names them is saved", async () => {
    const { owner, projectId } = await setup();
    const colleague = await server.member(owner, "admin");
    const file = await draft(owner);
    expect(await ownerOf(file.id)).toEqual(["draft", owner.userId]);
    expect((await download(owner, file.id)).statusCode).toBe(200);
    expect((await download(colleague, file.id)).statusCode).toBe(404);

    // Somebody else naming it does not get it.
    const stolen = { projectId, title: "Not mine", description: file.link };
    await colleague.call("issues.create", { body: stolen });
    expect(await ownerOf(file.id)).toEqual(["draft", owner.userId]);

    const issue = await owner.call("issues.create", { body: { ...stolen, title: "Mine" } });
    expect(await ownerOf(file.id)).toEqual(["issue", issue.id]);
    expect((await download(colleague, file.id)).statusCode).toBe(200);
    // Naming it again elsewhere leaves it where it is.
    const comment = { subjectType: "issue" as const, subjectId: issue.id, body: file.link };
    await owner.call("comments.create", { body: comment });
    expect(await ownerOf(file.id)).toEqual(["issue", issue.id]);
  });

  it("go with comments, edited texts and documents, and are found from the issue", async () => {
    const { owner, projectId } = await setup();
    const issue = await owner.call("issues.create", { body: { projectId, title: "Broken" } });
    const [a, b, c, d] = [await draft(owner, "a.png"), await draft(owner), await draft(owner), await draft(owner)];
    const comment = await owner.call("comments.create", {
      body: { subjectType: "issue", subjectId: issue.id, body: `See\n\n${a.link}` },
    });
    await owner.call("comments.update", { params: { id: comment.id }, body: { body: `${a.link}\n${b.link}` } });
    await owner.call("issues.update", { params: { id: issue.id }, body: { description: c.link } });
    const document = await owner.call("documents.create", { body: { title: "Notes", body: "" } });
    await owner.call("documents.update", {
      params: { id: document.id },
      body: { version: document.version, body: d.link },
    });
    expect(await Promise.all([a, b, c, d].map((file) => ownerOf(file.id)))).toEqual([
      ["comment", comment.id],
      ["comment", comment.id],
      ["issue", issue.id],
      ["document", document.id],
    ]);
    const { attachments } = await owner.call("issues.context", { params: { id: issue.id } });
    expect(attachments.map((file) => file.id).sort()).toEqual([a.id, b.id, c.id].sort());
    await owner.call("comments.delete", { params: { id: comment.id } });
    expect(await ownerOf(a.id)).toEqual(["released", owner.userId]);
  });

  it("can be moved to another text, and are nobody else's business while no text shows them", async () => {
    const { owner, projectId } = await setup();
    const colleague = await server.member(owner, "member");
    const issue = await owner.call("issues.create", { body: { projectId, title: "Broken" } });
    const [moved, quoted] = [await draft(owner), await draft(owner)];
    const write = (body: string) => owner.call("comments.create", { body: { ...subject, body } });
    const subject = { subjectType: "issue" as const, subjectId: issue.id };
    const params = { id: (await write(`${moved.link}\n${quoted.link}`)).id };
    const quote = await write(`As in ${quoted.link}`);

    await owner.call("comments.update", { params, body: { body: "Never mind" } });
    expect(await ownerOf(moved.id)).toEqual(["released", owner.userId]);
    expect((await download(colleague, moved.id)).statusCode).toBe(404);
    // Another comment shows this one.
    expect(await ownerOf(quoted.id)).toEqual(["comment", quote.id]);

    // Cut from the comment and pasted into the description.
    const edit = (description: string) =>
      owner.call("issues.update", { params: { id: issue.id }, body: { description } });
    await edit(moved.link);
    expect(await ownerOf(moved.id)).toEqual(["issue", issue.id]);
    await edit("");
    expect(await ownerOf(moved.id)).toEqual(["released", owner.userId]);

    await owner.call("comments.update", { params: { id: quote.id }, body: { body: "Gone" } });
    expect((await download(owner, quoted.id)).statusCode).toBe(200);
  });

  it("come back when a deleted comment does, and when a colleague restores a text", async () => {
    const { owner, projectId } = await setup();
    const member = await server.member(owner, "member");
    const file = await draft(owner);
    const issue = await owner.call("issues.create", { body: { projectId, title: "Broken", description: file.link } });
    const edit = (by: Client, description: string) =>
      by.call("issues.update", { params: { id: issue.id }, body: { description } });
    await edit(member, "Cleaned up");
    expect(await ownerOf(file.id)).toEqual(["released", member.userId]);
    // Nobody can delete what was once part of something, or a member could remove evidence for good.
    expect((await member.raw("files.discard", { params: { id: file.id } })).statusCode).toBe(404);
    await edit(owner, file.link);
    expect(await ownerOf(file.id)).toEqual(["issue", issue.id]);

    const other = await draft(owner);
    const comment = { subjectType: "issue" as const, subjectId: issue.id, body: other.link };
    const { id } = await owner.call("comments.create", { body: comment });
    await owner.call("comments.delete", { params: { id } });
    const again = await owner.call("comments.create", { body: comment });
    expect(await ownerOf(other.id)).toEqual(["comment", again.id]);
    expect((await download(member, other.id)).statusCode).toBe(200);
  });

  it("stay as long as any text shows them, whatever happens to the first one", async () => {
    const { owner, projectId } = await setup();
    const [quoted, alone] = [await draft(owner), await draft(owner)];
    const issue = await owner.call("issues.create", {
      body: { projectId, title: "Broken", description: `${quoted.link}\n${alone.link}` },
    });
    const twin = await owner.call("issues.create", { body: { projectId, title: "Again", description: quoted.link } });
    await owner.call("issues.delete", { params: { id: issue.id } });
    expect(await ownerOf(quoted.id)).toEqual(["issue", twin.id]);
    expect(await ownerOf(alone.id)).toBeNull();

    // Two people writing at the same moment can leave a file behind that a text shows.
    const { attachments } = schema;
    await server.ctx.db
      .update(attachments)
      .set({ subjectType: "released", subjectId: "", createdAt: new Date(0) })
      .where(eq(attachments.id, quoted.id));
    await applyRetention(server.ctx, new Date());
    expect(await ownerOf(quoted.id)).toEqual(["issue", twin.id]);
  });

  it("do not make a text full of brackets slow", async () => {
    const { owner, projectId } = await setup();
    const { id } = await owner.call("issues.create", { body: { projectId, title: "Odd" } });
    const invented = Array.from({ length: 1500 }, (_, n) => `![](/api/v1/files/att_${String(n).padStart(22, "0")})`);
    const started = performance.now();
    for (const description of ["[".repeat(90_000), "[](".repeat(30_000), invented.join(""), "short"])
      await owner.call("issues.update", { params: { id }, body: { description } });
    expect(performance.now() - started).toBeLessThan(4000);
  });

  it("do not outlive what they were for, or fill the disk", async () => {
    const { owner, projectId } = await setup();
    const issue = await owner.call("issues.create", { body: { projectId, title: "Short-lived" } });
    const { storage } = server.ctx;
    const put = storage.put.bind(storage);
    const stored: string[] = [];
    storage.put = async (key, ...rest) => {
      stored.push(key);
      await put(key, ...rest);
      await owner.call("issues.delete", { params: { id: issue.id } });
    };
    try {
      expect((await upload(owner, { subjectType: "issue", subjectId: issue.id }, PNG)).statusCode).toBe(404);
    } finally {
      storage.put = put;
    }
    expect(await storage.get(stored[0] as string)).toBeNull();

    const big = await draft(owner);
    const { attachments } = schema;
    await server.ctx.db
      .update(attachments)
      .set({ size: 1024 ** 3 })
      .where(eq(attachments.id, big.id));
    const refused = await upload(owner, { subjectType: "draft" }, PNG);
    expect([refused.statusCode, refused.json().error.message]).toEqual([413, expect.stringContaining("1 GB")]);
  });

  it("are attached to feedback somebody records, or the feedback is not recorded", async () => {
    const { owner, projectId } = await setup();
    const file = await draft(owner);
    const body = { projectId, kind: "bug" as const, body: "They sent a picture" };
    const saved = await owner.call("feedback.create", { body: { ...body, attachmentIds: [file.id] } });
    expect(saved.attachmentCount).toBe(1);
    expect(saved.attachments.map(({ id }) => id)).toEqual([file.id]);
    await expect(owner.call("feedback.create", { body: { ...body, attachmentIds: [file.id] } })).rejects.toMatchObject({
      status: 400,
    });
  });

  it("can be taken back by the uploader, and go after a week", async () => {
    const { owner, projectId } = await setup();
    const colleague = await server.member(owner, "owner");
    const [first, second, used] = [await draft(owner), await draft(owner), await draft(owner)];
    const discard = (client: Client, id: string) => client.raw("files.discard", { params: { id } });
    expect((await discard(colleague, first.id)).statusCode).toBe(404);
    expect((await discard(owner, first.id)).statusCode).toBe(200);
    expect((await download(owner, first.id)).statusCode).toBe(404);
    await owner.call("issues.create", { body: { projectId, title: "Uses it", description: used.link } });
    expect((await discard(owner, used.id)).statusCode).toBe(404);

    const later = (days: number) => new Date(Date.now() + days * 24 * 3600_000);
    await applyRetention(server.ctx, later(6));
    expect(await ownerOf(second.id)).not.toBeNull();
    await applyRetention(server.ctx, later(8));
    expect([await ownerOf(second.id), (await ownerOf(used.id))?.[0]]).toEqual([null, "issue"]);
    await server.drain();
    const key = `${owner.workspaceId}/files/${second.id}/data`;
    expect(await server.ctx.storage.get(key)).toBeNull();
  });

  it("cannot come from somebody who may only read, or from a token of nobody", async () => {
    const { owner } = await setup();
    const viewer = await server.member(owner, "viewer");
    expect((await upload(viewer, { subjectType: "draft" }, PNG)).statusCode).toBe(403);
  });
});
