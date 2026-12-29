import { randomBytes } from "node:crypto";
import {
  DEFAULT_PREFERENCES,
  DEFAULT_WIDGET_CONFIG,
  DEFAULT_WORKSPACE_SETTINGS,
  type Preferences,
} from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { inArray, sql } from "drizzle-orm";
import type { AppContext } from "../../kernel/context.ts";
import { createSecret, hashPassword, sha256 } from "../../kernel/crypto.ts";
import { withBlobs } from "../../services/images.ts";
import { hueOf, slugify } from "../../services/workspaces.ts";
import { addErrors } from "./add-errors.ts";
import { addFeedback } from "./add-feedback.ts";
import { addConversations, addHistory, addLinks, prepareIssues } from "./add-issues.ts";
import { addAutomations, addDocuments, addViews } from "./add-knowledge.ts";
import { addRunComments, addRuns } from "./add-runs.ts";
import { DOCUMENTS } from "./documents.ts";
import { padIssues } from "./pad-issues.ts";
import {
  AGENTS,
  type AgentKey,
  COMPANY,
  CUSTOMERS,
  LABELS,
  type LabelName,
  OWNER_NAME,
  type PersonKey,
  PROJECTS,
  type ProjectKey,
  SHOP_ORIGIN,
  TEAM,
} from "./people.ts";
import { createRandom } from "./random.ts";
import { createRows, insertRows, type Row } from "./rows.ts";
import { addActivity, addAudit, addToSearch, ago, issueOf, type Person, type World } from "./world.ts";

export const DEFAULT_OWNER_EMAIL = "demo@helix.test";
const FIRST_DAY = 95;

export interface SeedOptions {
  /** Who owns the workspace. An account that exists already joins it and keeps its password. */
  email?: string;
  /** Used only for a new account. Made up when left out, and returned once. */
  password?: string;
  /** The workspace's name. */
  name?: string;
  /** Add the workspace even though HELIX has users already. */
  forceNewWorkspace?: boolean;
  /** How many older, plain issues to add on top, to see how HELIX feels when it is full. */
  moreIssues?: number;
  now?: Date;
}

export interface SeedResult {
  workspaceId: string;
  ownerId: string;
  email: string;
  /** Null when the account existed before. */
  password: string | null;
  counts: { issues: number; feedback: number; customers: number; executions: number; documents: number };
}

/** HELIX already holds someone's work, and nobody said that adding a workspace is fine. */
export class DatabaseInUse extends Error {}

/** Creates a complete workspace of an invented company in one transaction. Only adds rows, never changes any. */
export async function seedDemo(ctx: AppContext, options: SeedOptions = {}): Promise<SeedResult> {
  const { users, workspaces } = schema;
  const count = async (table: typeof users | typeof workspaces) => {
    const [row] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(table);
    return row?.n ?? 0;
  };
  if (!options.forceNewWorkspace && (await count(users)) > 0)
    throw new DatabaseInUse("This database already has users, so nothing was added.");

  const now = options.now ?? new Date();
  // Another workspace in the same database needs other ids.
  const random = createRandom(20_260_105 + (await count(workspaces)));
  const email = (options.email ?? DEFAULT_OWNER_EMAIL).trim().toLowerCase();
  const password = options.password ?? randomBytes(12).toString("base64url");
  const [ownerHash, teamHash] = await Promise.all([hashPassword(password), hashPassword(createSecret("unused"))]);

  const start = ago({ now }, FIRST_DAY);
  const workspaceId = random.id("workspace", start);
  const taken = await ctx.db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(users)
    .where(inArray(sql`lower(${users.email})`, [email, ...Object.values(TEAM).map((person) => person.email)]));
  const used = new Set(taken.map((user) => user.email.toLowerCase()));
  const newUsers: (typeof users.$inferInsert)[] = [];
  const createPerson = (name: string, address: string, passwordHash: string): Person => {
    const id = random.id("user", start);
    // The rest of the team never signs in, so an address someone has already only needs to look different.
    const free = used.has(address) ? address.replace("@", `+${id.slice(-5)}@`) : address;
    used.add(free);
    newUsers.push({ id, email: free, name, hue: hueOf(free), passwordHash, createdAt: start });
    return { type: "user", id, name };
  };
  const existing = taken.find((user) => user.email.toLowerCase() === email);
  const owner: Person = existing
    ? { type: "user", id: existing.id, name: existing.name }
    : createPerson(OWNER_NAME, email, ownerHash);
  const people = {
    owner,
    ...Object.fromEntries(
      Object.entries(TEAM).map(([key, person]) => [key, createPerson(person.name, person.email, teamHash)]),
    ),
  } as World["people"];

  const world = createWorld({ now, random, workspaceId, people, publicUrl: ctx.config.publicUrl }, start);
  prepareIssues(world);
  addErrors(world);
  const blobs = await addFeedback(world);
  addRuns(world);
  addHistory(world);
  addDocuments(world);
  addConversations(world);
  addRunComments(world);
  addLinks(world);
  addViews(world);
  addAutomations(world);
  padIssues(world, options.moreIssues ?? 0);
  countUp(world);
  for (const membership of world.rows.memberships)
    if (membership.userId === owner.id)
      membership.preferences = { ...DEFAULT_PREFERENCES, favorites: favoritesOf(world) };

  const name = options.name ?? COMPANY;
  await withBlobs(ctx, blobs, () =>
    ctx.db.transaction(async (tx) => {
      const [clash] = await tx
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(sql`${workspaces.slug} = ${slugify(name)}`);
      if (newUsers.length > 0) await tx.insert(users).values(newUsers);
      await tx.insert(workspaces).values({
        id: workspaceId,
        slug: clash ? `${slugify(name)}-${workspaceId.slice(-5)}` : slugify(name),
        name,
        isDemo: true,
        settings: DEFAULT_WORKSPACE_SETTINGS,
        nextExecutionNumber: world.rows.executions.length + 1,
        createdAt: start,
      });
      await insertRows(tx as unknown as Database, world.rows);
    }),
  );
  const { issues, feedback, customers, executions, documents } = world.rows;
  return {
    workspaceId,
    ownerId: owner.id,
    email,
    password: existing ? null : password,
    counts: {
      issues: issues.length,
      feedback: feedback.length,
      customers: customers.length,
      executions: executions.length,
      documents: documents.length,
    },
  };
}

/** What the owner keeps in the sidebar. */
const favoritesOf = (world: World): Preferences["favorites"] => [
  { type: "issue", id: issueOf(world, "pay-button").row.id },
  { type: "document", id: world.documentIds.get("on-call") as string },
];

type Basis = Pick<World, "now" | "random" | "workspaceId" | "people" | "publicUrl">;

/** The company itself: its people, projects, agents, runners and customers. */
function createWorld(basis: Basis, start: Date): World {
  const { now, random, workspaceId, people } = basis;
  const rows = createRows();
  for (const key of Object.keys(people) as PersonKey[])
    rows.memberships.push({
      workspaceId,
      userId: people[key].id,
      role: key === "owner" ? "owner" : TEAM[key].role,
      preferences: DEFAULT_PREFERENCES,
      createdAt: start,
    });

  const labelIds = {} as World["labelIds"];
  for (const [name, hue] of Object.entries(LABELS)) {
    const id = random.id("label", start);
    labelIds[name as LabelName] = id;
    rows.labels.push({ id, workspaceId, name, hue, createdAt: start });
  }

  const world: World = {
    ...basis,
    rows,
    labelIds,
    projects: {} as World["projects"],
    stagingId: "",
    agents: {} as World["agents"],
    runners: {} as World["runners"],
    customers: new Map(),
    issues: new Map(),
    documentIds: new Map(DOCUMENTS.map(({ slug, age }) => [slug, random.id("document", ago(basis, age))])),
  };

  for (const [key, seed] of Object.entries(PROJECTS) as [ProjectKey, (typeof PROJECTS)[ProjectKey]][]) {
    const id = random.id("project", start);
    const repositoryId = random.id("repository", start);
    const { name, description, hue, repository, config } = seed;
    rows.projects.push({
      id,
      workspaceId,
      key,
      name,
      description,
      hue,
      leadId: people[seed.lead].id,
      createdAt: start,
      updatedAt: start,
    });
    addActivity(world, start, people.owner, { type: "project", id }, id, "project.created", { name });
    addToSearch(world, start, { type: "project", id, title: `${key} ${name}`, body: description });

    const location = `/srv/git/${repository}`;
    const provider = "local";
    rows.repositories.push({
      id: repositoryId,
      workspaceId,
      projectId: id,
      provider,
      name: repository,
      location,
      defaultBranch: "main",
      config,
      createdAt: start,
      updatedAt: start,
    });
    const target = { type: "repository", id: repositoryId } as const;
    addActivity(world, start, people.owner, target, id, "repository.linked", { name: repository });
    addAudit(world, start, people.owner, "repository.linked", target, { name: repository, location, provider, config });

    const connect = (environment: string, origins: string[]) => {
      const applicationId = random.id("application", start);
      rows.applications.push({
        id: applicationId,
        workspaceId,
        projectId: id,
        name: environment === "production" ? name : `${name} ${environment}`,
        environment,
        ingestKey: createSecret("hlx_pub"),
        widget: { ...DEFAULT_WIDGET_CONFIG, allowedOrigins: origins },
        createdAt: start,
        updatedAt: start,
      });
      const subject = { type: "application", id: applicationId } as const;
      addActivity(world, start, people.owner, subject, id, "application.connected", { name, environment });
      addAudit(world, start, people.owner, "application.connected", subject, { name, environment });
      return applicationId;
    };
    world.projects[key] = {
      id,
      repositoryId,
      applicationId: connect("production", key === "SHOP" ? [SHOP_ORIGIN] : []),
    };
    if (key === "SHOP") world.stagingId = connect("staging", [SHOP_ORIGIN.replace("shop.", "staging.")]);
  }

  for (const [key, seed] of Object.entries(AGENTS) as [AgentKey, (typeof AGENTS)[AgentKey]][]) {
    const id = random.id("agent", start);
    rows.agents.push({ ...seed, id, workspaceId, createdAt: start, updatedAt: start });
    world.agents[key] = { type: "agent", id, name: seed.name };
  }

  const capability = (kind: "claude_code" | "codex" | "cursor", version: string) =>
    ({ kind, available: true, version, note: null }) as const;
  // Both were last heard from hours ago, so nothing looks as if it were running now.
  const connectRunner = (environment: "local" | "cloud", name: string, platform: string, seen: number) => {
    const id = random.id("runner", start);
    const tokenId = random.id("token", start);
    const lastSeenAt = ago(basis, seen);
    // Nobody ever sees this token. A real runner gets its own.
    rows.apiTokens.push({
      id: tokenId,
      workspaceId,
      kind: "runner",
      name,
      tokenHash: sha256(createSecret("hlx_run")),
      scopes: [],
      createdBy: people.owner.id,
      lastUsedAt: lastSeenAt,
      createdAt: start,
    });
    rows.runners.push({
      id,
      workspaceId,
      tokenId,
      name,
      environment,
      lastSeenAt,
      version: "0.1.0",
      platform,
      capabilities:
        environment === "local"
          ? [capability("claude_code", "2.1.340"), capability("codex", "0.88.0"), capability("cursor", "2026.12.02")]
          : [capability("claude_code", "2.1.340"), capability("codex", "0.88.0")],
      maxConcurrency: environment === "local" ? 1 : 2,
      createdAt: start,
    });
    world.runners[environment] = { type: "integration", id, name, lastSeenAt };
  };
  connectRunner("local", "Workshop Mac mini", "darwin arm64", 0.204);
  connectRunner("cloud", "Cloud runner", "linux x64", 0.168);

  CUSTOMERS.forEach((seed, i) => {
    const createdAt = ago({ now }, FIRST_DAY - 1);
    const id = random.id("customer", createdAt);
    const row: Row<"customers"> = {
      ...seed,
      id,
      workspaceId,
      externalId: seed.plan === "Guest" ? null : `cust_${1041 + i * 7}`,
      createdAt,
      updatedAt: createdAt,
    };
    rows.customers.push(row);
    world.customers.set(seed.name, row);
    addToSearch(world, createdAt, {
      type: "customer",
      id,
      title: seed.name,
      body: [seed.email, seed.company, row.externalId].filter(Boolean).join("\n"),
    });
  });
  return world;
}

/** Fills in what HELIX keeps as a count, from the rows themselves. */
function countUp({ rows, issues }: World): void {
  for (const { row } of issues.values()) {
    row.commentCount = rows.comments.filter((comment) => comment.subjectId === row.id).length;
    row.feedbackCount = rows.feedback.filter((item) => item.issueId === row.id).length;
    row.occurrenceCount = rows.errorGroups
      .filter((group) => group.issueId === row.id)
      .reduce((sum, group) => sum + (group.count ?? 0), 0);
  }
  for (const project of rows.projects)
    project.nextIssueNumber = rows.issues.filter((issue) => issue.projectId === project.id).length + 1;
  for (const customer of rows.customers) {
    const theirs = rows.feedback.filter((item) => item.customerId === customer.id);
    const lastSeenAt = theirs.at(-1)?.createdAt;
    Object.assign(customer, {
      feedbackCount: theirs.length,
      ...(lastSeenAt ? { lastSeenAt, updatedAt: lastSeenAt } : {}),
    });
  }
  for (const application of rows.applications) {
    const times = [
      ...rows.feedback.filter((item) => item.applicationId === application.id).map((item) => item.createdAt as Date),
      ...rows.errorGroups
        .filter((group) => group.applicationId === application.id)
        .map((group) => group.lastSeenAt as Date),
    ];
    if (times.length > 0) application.lastEventAt = new Date(Math.max(...times.map((time) => time.getTime())));
  }
}
