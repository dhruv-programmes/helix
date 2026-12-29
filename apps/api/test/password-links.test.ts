import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { API_PREFIX, createId, type Role } from "@helix/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256 } from "../src/kernel/crypto.ts";
import { addMember } from "../src/services/workspaces.ts";
import { Client, type Mailbox, ORIGIN, openMailbox, PASSWORD, schema, type TestServer, testServer } from "./helpers.ts";

const NEW_PASSWORD = "a different long password";
let server: TestServer;
beforeAll(async () => {
  server = await testServer({ ALLOW_PRIVATE_NETWORK: "true" });
}, 60_000);
afterAll(() => server.close());

let visitors = 0;
/** Every request comes from another address, because these are limited to ten a minute for each. */
const request = (method: "GET" | "POST", path: string, headers: Record<string, string> = {}, payload?: object) =>
  server.app.inject({
    method,
    url: `${API_PREFIX}${path}`,
    remoteAddress: `10.0.${Math.floor(++visitors / 250)}.${(visitors % 250) + 1}`,
    headers: { origin: ORIGIN, ...headers },
    ...(payload ? { payload } : {}),
  });
const ask = (by: Client, personId: string) => request("POST", `/members/${personId}/password-link`, by.headers);
const linkFor = async (by: Client, person: Client) => {
  const response = await ask(by, person.userId);
  expect(response.statusCode, response.body).toBe(200);
  return (response.json().url as string).replace(`${ORIGIN}/password/`, "");
};
const look = (token: string) => request("GET", `/auth/password-links/${token}`);
const use = (token: string, password = NEW_PASSWORD) =>
  request("POST", `/auth/password-links/${token}`, {}, { password });
const emailOf = async (person: Client) =>
  (await server.ctx.db.select().from(schema.users).where(eq(schema.users.id, person.userId)))[0]?.email as string;
const signIn = async (person: Client, password: string) =>
  (await request("POST", "/auth/login", {}, { email: await emailOf(person), password })).statusCode;
const joins = (person: Client, workspace: Client, role: Role) =>
  addMember(server.ctx.db, workspace.workspaceId, person.userId, role);
const change = (by: Client, id: string, body: { role?: Role; active?: boolean }) =>
  by.call("members.update", { params: { id }, body });
const auditOf = async (owner: Client) => (await owner.call("audit.list")).items.map(({ action }) => action);

describe("a link to choose a new password", () => {
  it("works once, signs the person in, and signs them out everywhere else", async () => {
    const owner = await server.workspace();
    const member = await server.member(owner, "member", "Kim");
    const created = (await ask(owner, member.userId)).json();
    const token = created.url.replace(`${ORIGIN}/password/`, "");
    expect(Math.round((new Date(created.expiresAt).getTime() - Date.now()) / 3600_000)).toBe(24);
    const stored = await server.ctx.db
      .select()
      .from(schema.passwordLinks)
      .where(eq(schema.passwordLinks.userId, member.userId));
    expect(stored).toMatchObject([{ tokenHash: sha256(token), createdBy: owner.userId }]);
    expect(JSON.stringify(stored)).not.toContain(token);

    // Until it is used, nothing changes.
    expect((await member.raw("auth.session")).statusCode).toBe(200);
    expect((await look(token)).json()).toEqual({ email: await emailOf(member) });
    expect((await use(token, "short")).statusCode).toBe(400);

    const used = await use(token);
    expect(used.statusCode).toBe(200);
    expect(used.json()).toMatchObject({ user: { id: member.userId }, workspace: { id: owner.workspaceId } });
    const cookie = `${used.cookies[0]?.name}=${used.cookies[0]?.value}`;
    expect((await new Client(server.app, { cookie }).raw("auth.session")).statusCode).toBe(200);
    expect((await member.raw("auth.session")).statusCode).toBe(401);
    expect([await signIn(member, PASSWORD), await signIn(member, NEW_PASSWORD)]).toEqual([401, 200]);

    expect((await use(token)).statusCode).toBe(404);
    expect((await look(token)).statusCode).toBe(404);
    expect(await auditOf(owner)).toEqual(["auth.signed_in", "auth.password_reset", "member.password_link_created"]);
  });

  it("lets only one of two people who use it at once through", async () => {
    const owner = await server.workspace();
    const token = await linkFor(owner, await server.member(owner, "member"));
    const answers = await Promise.all([use(token), use(token, "another long password")]);
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 404]);
  });

  it("ends after a day, with the next one, and when the person changes the password another way", async () => {
    const owner = await server.workspace();
    const member = await server.member(owner, "member");
    const first = await linkFor(owner, member);
    const second = await linkFor(owner, member);
    expect((await use(first)).statusCode).toBe(404);
    await server.ctx.db
      .update(schema.passwordLinks)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.passwordLinks.userId, member.userId));
    expect([(await look(second)).statusCode, (await use(second)).statusCode]).toEqual([404, 404]);

    const third = await linkFor(owner, member);
    await member.call("auth.password", { body: { current: PASSWORD, next: "remembered it after all" } });
    expect((await use(third)).statusCode).toBe(404);
  });
});

describe("making one is refused", () => {
  it("to members, for owners by admins, for oneself, for strangers and for deactivated people", async () => {
    const owner = await server.workspace();
    const [admin, member, gone] = [
      await server.member(owner, "admin"),
      await server.member(owner, "member"),
      await server.member(owner, "member"),
    ];
    await change(owner, gone.userId, { active: false });
    const stranger = await server.workspace("Other");
    const status = async (by: Client, person: Client) => (await ask(by, person.userId)).statusCode;
    expect(await status(member, admin)).toBe(403);
    expect(await status(admin, owner)).toBe(403);
    expect(await status(admin, admin)).toBe(403);
    expect(await status(owner, owner)).toBe(403);
    expect(await status(owner, stranger)).toBe(404);
    expect(await status(owner, gone)).toBe(409);
    expect((await request("POST", `/members/${member.userId}/password-link`)).statusCode).toBe(401);
    expect(await status(admin, member)).toBe(200);
    expect(await status(owner, await server.member(owner, "owner"))).toBe(200);
  });

  it("to every token, whatever it may do otherwise", async () => {
    const owner = await server.workspace();
    const member = await server.member(owner, "viewer");
    const { secret } = await owner.call("tokens.create", {
      body: { name: "Script", scopes: ["workspace.read", "members.manage"], expiresInDays: 1 },
    });
    const script = new Client(server.app, { authorization: `Bearer ${secret}` });
    expect((await ask(script, member.userId)).statusCode).toBe(403);
    const links = await server.ctx.db
      .select()
      .from(schema.passwordLinks)
      .where(eq(schema.passwordLinks.userId, member.userId));
    expect(links).toEqual([]);
  });

  it("when it would open a workspace whose members the maker cannot manage", async () => {
    const [here, there] = [await server.workspace("Here"), await server.workspace("There")];
    const person = await server.member(here, "member");
    await joins(person, there, "viewer");
    const refused = await ask(here, person.userId);
    expect([refused.statusCode, refused.json().error.message]).toEqual([
      403,
      expect.stringContaining("also belongs to a workspace"),
    ]);
    // Somebody let go there can be let back in, and would come with a password that others know.
    await change(there, person.userId, { active: false });
    expect((await ask(here, person.userId)).statusCode).toBe(403);
    await change(there, person.userId, { active: true });

    await joins(here, there, "member");
    expect((await ask(here, person.userId)).statusCode).toBe(403);
    await change(there, here.userId, { role: "admin" });
    expect((await ask(here, person.userId)).statusCode).toBe(200);
    // An admin there cannot reset an owner there, whatever that person is here.
    await change(there, person.userId, { role: "owner" });
    expect((await ask(here, person.userId)).statusCode).toBe(403);
  });
});

describe("a link that exists stops working", () => {
  it("when its maker could not make it any more", async () => {
    const owner = await server.workspace();
    const after = async (role: Role, what: (admin: Client, person: Client) => Promise<unknown>) => {
      const [admin, person] = [await server.member(owner, "admin"), await server.member(owner, role)];
      const token = await linkFor(admin, person);
      await what(admin, person);
      const answer = [(await look(token)).statusCode, (await use(token)).statusCode];
      expect(await signIn(person, NEW_PASSWORD)).toBe(401);
      return answer;
    };
    // Whoever opens it learns only that it is gone, not who lost which role.
    const gone = [404, 404];
    expect(await after("member", (admin) => change(owner, admin.userId, { role: "member" }))).toEqual(gone);
    expect(await after("member", (admin) => change(owner, admin.userId, { active: false }))).toEqual(gone);
    expect(await after("admin", (_, person) => change(owner, person.userId, { role: "owner" }))).toEqual(gone);
    expect(await after("member", (_, person) => change(owner, person.userId, { active: false }))).toEqual(gone);
    const other = await server.workspace("Other");
    expect(await after("member", (_, person) => joins(person, other, "member"))).toEqual(gone);
  });
});

describe("asking for one on the sign-in page", () => {
  let mailbox: Mailbox;
  beforeAll(async () => {
    mailbox = await openMailbox();
  });
  afterAll(() => mailbox.server.close());

  const forgot = (email: string) => request("POST", "/auth/forgot", {}, { email });
  const connectMail = (
    workspace: Client,
    status: "connected" | "error" = "connected",
    configuredBy: string | null = workspace.userId,
  ) =>
    server.ctx.db.insert(schema.integrations).values({
      id: createId("integration"),
      workspaceId: workspace.workspaceId,
      kind: "email",
      name: "Email",
      status,
      configuredBy,
      config: { host: "127.0.0.1", port: mailbox.port, secure: false, from: "helix@example.test" },
    });
  const linksOf = (person: Client) =>
    server.ctx.db.select().from(schema.passwordLinks).where(eq(schema.passwordLinks.userId, person.userId));
  const mailsTo = async (person: Client) => {
    await server.drain();
    const to = `To: ${await emailOf(person)}`;
    return mailbox.messages
      .map((message) => message.replaceAll("=\r\n", "").replaceAll("=3D", "="))
      .filter((message) => message.includes(to));
  };
  const heardBy = async (person: Client) =>
    (await person.call("sync.bootstrap")).tables.notifications.filter(({ kind }) => kind === "system");
  /** The work goes on after the answer, so what must not happen is looked at after something that does. */
  const settled = () => new Promise((done) => setTimeout(done, 150));

  it("answers the same for everybody, and does nothing for strangers and deactivated people", async () => {
    const owner = await server.workspace();
    const gone = await server.member(owner, "member");
    await change(owner, gone.userId, { active: false });
    await connectMail(owner);
    const answers = [
      await forgot("nobody@example.test"),
      await forgot(await emailOf(gone)),
      await forgot(await emailOf(owner)),
    ];
    expect(answers.map((answer) => [answer.statusCode, answer.body])).toEqual(
      Array(3).fill([200, JSON.stringify({ ok: true })]),
    );
    await expect.poll(() => linksOf(owner)).toHaveLength(1);
    await settled();
    expect(await linksOf(gone)).toEqual([]);
    expect(await mailsTo(gone)).toEqual([]);
    expect((await forgot("not an address")).statusCode).toBe(400);
  });

  it("emails a link that works once, for half an hour, and tells the person when it was used", async () => {
    const owner = await server.workspace();
    const member = await server.member(owner, "member");
    await connectMail(owner);
    expect((await forgot((await emailOf(member)).toUpperCase())).statusCode).toBe(200);
    await expect.poll(() => linksOf(member)).toHaveLength(1);
    const [link] = await linksOf(member);
    expect(Math.round(((link?.expiresAt.getTime() ?? 0) - Date.now()) / 60_000)).toBe(30);

    const jobs = await server.ctx.db.select().from(schema.jobs).where(eq(schema.jobs.workspaceId, owner.workspaceId));
    expect(JSON.stringify(jobs)).not.toContain("/password/");
    const [mail] = await mailsTo(member);
    const token = /\/password\/([\w-]+)/.exec(mail ?? "")?.[1] as string;
    expect(mail).toContain(`${ORIGIN}/password/`);
    expect((await use(token)).json()).toMatchObject({ user: { id: member.userId } });
    expect((await use(token)).statusCode).toBe(404);
    expect((await mailsTo(member)).at(-1)).toContain("Subject: Your HELIX password was changed");
    expect(await auditOf(owner)).toEqual(["auth.password_reset", "auth.password_link_emailed"]);
  });

  it("sends three at once at most, and leaves the ones that exist alone", async () => {
    const owner = await server.workspace();
    const member = await server.member(owner, "member");
    await connectMail(owner);
    const byAdmin = await linkFor(owner, member);
    const email = await emailOf(member);
    for (let i = 0; i < 6; i++) await forgot(email);
    await expect.poll(() => linksOf(member)).toHaveLength(4);
    await settled();
    expect(await linksOf(member)).toHaveLength(4);
    expect(await mailsTo(member)).toHaveLength(3);
    expect((await use(byAdmin)).statusCode).toBe(200);
    // Using one ends them all.
    expect(await linksOf(member)).toEqual([]);
  });

  it("never sends the link of an owner through a mail server that an admin can choose", async () => {
    const owner = await server.workspace();
    const second = await server.member(owner, "owner");
    const admin = await server.member(owner, "admin");
    await connectMail(owner);
    await forgot(await emailOf(owner));
    await expect.poll(() => heardBy(second)).toHaveLength(1);
    expect(await linksOf(owner)).toEqual([]);
    expect(await heardBy(admin)).toEqual([]);
    // Without that admin nobody could read more than they may do anyway.
    await change(owner, admin.userId, { active: false });
    await forgot(await emailOf(owner));
    await expect.poll(() => linksOf(owner)).toHaveLength(1);
  });

  it("never uses a mail server that somebody set up who has left, or that nobody knows the origin of", async () => {
    const owner = await server.workspace();
    const [admin, member] = [await server.member(owner, "admin"), await server.member(owner, "member")];
    await connectMail(owner, "connected", admin.userId);
    await forgot(await emailOf(member));
    await expect.poll(() => linksOf(member)).toHaveLength(1);
    const token = /password\/(hlx_pwd_[\w-]+)/.exec((await mailsTo(member)).join())?.[1] ?? "";
    expect((await look(token)).statusCode).toBe(200);

    await change(owner, admin.userId, { active: false });
    expect((await look(token)).statusCode, "it lies on a server that person may still read").toBe(404);
    expect((await use(token)).statusCode).toBe(404);
    for (const person of [owner, member]) await forgot(await emailOf(person));
    await expect.poll(() => heardBy(owner)).toHaveLength(1);
    expect([await linksOf(owner), await linksOf(member)]).toMatchObject([[], [{ emailed: true }]]);

    await server.ctx.db
      .update(schema.integrations)
      .set({ configuredBy: null })
      .where(eq(schema.integrations.workspaceId, owner.workspaceId));
    await forgot(await emailOf(owner));
    await settled();
    expect(await linksOf(owner)).toEqual([]);
  });

  it("ends every link when the person changes their address, and when they become an owner meanwhile", async () => {
    const owner = await server.workspace();
    const [kim, lee] = [await server.member(owner, "member"), await server.member(owner, "member")];
    await server.member(owner, "admin");
    await connectMail(owner);
    const tokenFor = async (person: Client) => {
      await forgot(await emailOf(person));
      await expect.poll(() => linksOf(person)).toHaveLength(1);
      return /password\/(hlx_pwd_[\w-]+)/.exec((await mailsTo(person)).join())?.[1] ?? "";
    };
    const [first, second] = [await tokenFor(kim), await tokenFor(lee)];
    expect([(await look(first)).statusCode, (await look(second)).statusCode]).toEqual([200, 200]);
    await kim.call("auth.profile", { body: { email: `new-${await emailOf(kim)}`, password: PASSWORD } });
    expect((await use(first)).statusCode).toBe(404);
    await change(owner, lee.userId, { role: "owner" });
    expect((await use(second)).statusCode).toBe(404);
  });

  it("does not use the mail server of one workspace for somebody who also belongs to another", async () => {
    const [here, there] = [await server.workspace("Here"), await server.workspace("There")];
    const person = await server.member(here, "member");
    await joins(person, there, "member");
    await connectMail(here);
    await forgot(await emailOf(person));
    await settled();
    expect(await linksOf(person)).toEqual([]);
    expect([await heardBy(here), await heardBy(there)]).toEqual([[], []]);
    await joins(here, there, "admin");
    await joins(there, here, "admin");
    await forgot(await emailOf(person));
    await expect.poll(() => linksOf(person)).toHaveLength(1);
  });

  it("tells those who can help when no mail can be sent, once a day", async () => {
    const owner = await server.workspace();
    const [admin, member, other] = [
      await server.member(owner, "admin"),
      await server.member(owner, "member", "Kim"),
      await server.member(owner, "member"),
    ];
    await connectMail(owner, "error");
    const email = await emailOf(member);
    await forgot(email);
    await expect.poll(() => heardBy(owner)).toHaveLength(1);
    await forgot(email);
    await settled();
    const subject = { title: "Kim forgot their password", subjectType: "user", subjectId: member.userId };
    expect(await heardBy(owner)).toMatchObject([subject]);
    expect(await heardBy(admin)).toMatchObject([subject]);
    expect(await heardBy(other)).toEqual([]);
    expect(await linksOf(member)).toEqual([]);
  });
});

it("is recorded in every workspace of the person", async () => {
  const [here, there] = [await server.workspace("Here"), await server.workspace("There")];
  const person = await server.member(here, "member");
  await joins(person, there, "member");
  await joins(here, there, "admin");
  expect((await use(await linkFor(here, person))).statusCode).toBe(200);
  for (const owner of [here, there])
    expect(await auditOf(owner)).toEqual(["auth.password_reset", "member.password_link_created"]);
});

it("can be made on the server for the only owner, whatever else they belong to", async () => {
  const dir = await mkdtemp(join(tmpdir(), "helix-reset-"));
  const env = { DATABASE_URL: `embedded:${join(dir, "db")}`, PUBLIC_URL: ORIGIN, HELIX_DATA_DIR: dir };
  const command = (email: string) => {
    const root = join(import.meta.dirname, "..");
    const args = [join(root, "node_modules", "tsx", "dist", "cli.mjs"), "src/cli/reset-password.ts", email];
    return spawnSync(process.execPath, args, { cwd: root, env: { ...process.env, ...env }, encoding: "utf8" });
  };
  try {
    const before = await testServer(env);
    const owner = await before.workspace();
    const [row] = await before.ctx.db.select().from(schema.users).where(eq(schema.users.id, owner.userId));
    await before.close();
    expect(command("nobody@example.test")).toMatchObject({ status: 1, stdout: "" });
    const { stdout, stderr } = command(String(row?.email).toUpperCase());
    const token = /\/password\/(\S+)/.exec(stdout)?.[1];
    expect(token, stderr).toBeDefined();
    const after = await testServer(env);
    try {
      const params = { token: token as string };
      const session = await after.anonymous.call("auth.resetPassword", { params, body: { password: NEW_PASSWORD } });
      expect(session.user.id).toBe(owner.userId);
      const entries = await after.ctx.db
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.workspaceId, owner.workspaceId),
            eq(schema.auditLog.action, "member.password_link_created"),
          ),
        );
      expect(entries).toMatchObject([{ actor: { type: "system" }, data: { onServer: true } }]);
    } finally {
      await after.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);
