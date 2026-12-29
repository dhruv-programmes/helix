import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { API_PREFIX } from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { and, asc, eq, getTableColumns, gt, isNull, type SQL, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { AppContext, Caller } from "../kernel/context.ts";
import { found, HelixError } from "../kernel/errors.ts";
import { toUser, toWorkspace } from "../kernel/serialize.ts";
import { write } from "../kernel/write.ts";
import { deleteBlobs } from "./images.ts";

const PAGE = 500;
const EXPORT_TTL_MS = 24 * 3600_000;
const EXPORTED = "workspace.exported";

type TenantTable = PgTable & { workspaceId: PgColumn };
interface Part {
  table: TenantTable;
  /** Columns that order the table and identify a row, for paging. */
  key?: string[];
  /** Credentials and internal references that must not leave the server. */
  omit?: string[];
  /** Leaves out rows that nobody can see in HELIX either. */
  where?: SQL;
}

const s = schema;
/**
 * Everything people put into a workspace or HELIX recorded for them. Left out on purpose: sessions and tokens;
 * password, token and lease hashes; encrypted credentials; and the job queue, sync log and search index, which hold
 * no data of their own.
 */
const PARTS: Record<string, Part> = {
  invites: { table: s.invites, omit: ["tokenHash"] },
  projects: { table: s.projects },
  repositories: { table: s.repositories },
  applications: { table: s.applications },
  labels: { table: s.labels },
  issues: { table: s.issues },
  issueTransitions: { table: s.issueTransitions },
  comments: { table: s.comments, omit: ["deletedAt"], where: isNull(s.comments.deletedAt) },
  links: { table: s.links },
  activity: { table: s.activity },
  customers: { table: s.customers },
  feedback: { table: s.feedback },
  attachments: { table: s.attachments, omit: ["blobKey"] },
  recordings: { table: s.recordings },
  errorGroups: { table: s.errorGroups },
  diagnostics: { table: s.diagnostics },
  agents: { table: s.agents },
  runners: { table: s.runners, omit: ["tokenId"] },
  executions: { table: s.executions, omit: ["sessionRef"] },
  executionEvents: { table: s.executionEvents, key: ["executionId", "seq"] },
  verifications: { table: s.verifications },
  changedFiles: { table: s.changedFiles, key: ["ownerType", "ownerId", "position"] },
  pullRequests: { table: s.pullRequests },
  documents: { table: s.documents },
  documentVersions: { table: s.documentVersions, key: ["documentId", "version"] },
  savedViews: { table: s.savedViews },
  notifications: { table: s.notifications },
  integrations: { table: s.integrations, omit: ["secretCipher", "webhookSecretCipher"] },
  webhooks: { table: s.webhooks, omit: ["secretCipher"] },
  webhookDeliveries: { table: s.webhookDeliveries },
  automations: { table: s.automations },
  automationRuns: { table: s.automationRuns },
  auditLog: { table: s.auditLog },
};

async function* pages(tx: Database, workspaceId: string, part: Part): AsyncGenerator<Record<string, unknown>[]> {
  const { table, key = ["id"], omit = [], where } = part;
  const all = getTableColumns(table) as Record<string, PgColumn>;
  const hidden = new Set(["workspaceId", ...omit]);
  const columns = Object.fromEntries(Object.entries(all).filter(([name]) => !hidden.has(name)));
  const order = key.map((name) => all[name] as PgColumn);
  let after: SQL | undefined;
  for (;;) {
    const rows: Record<string, unknown>[] = await tx
      .select(columns)
      .from(table as PgTable)
      .where(and(eq(table.workspaceId, workspaceId), where, after))
      .orderBy(...order.map((column) => asc(column)))
      .limit(PAGE);
    if (rows.length > 0) yield rows;
    const last = rows.at(-1);
    if (!last || rows.length < PAGE) return;
    const values = key.map((name, i) => sql.param(last[name], order[i]));
    after = sql`(${sql.join(order, sql`, `)}) > (${sql.join(values, sql`, `)})`;
  }
}

async function* exportJson(tx: Database, workspaceId: string): AsyncGenerator<string> {
  const [workspace] = await tx.select().from(s.workspaces).where(eq(s.workspaces.id, workspaceId));
  const members = await tx
    .select({ user: s.users, membership: s.memberships })
    .from(s.memberships)
    .innerJoin(s.users, eq(s.users.id, s.memberships.userId))
    .where(eq(s.memberships.workspaceId, workspaceId))
    .orderBy(s.users.id);
  const head = {
    format: "helix-export",
    version: 1,
    exportedAt: new Date(),
    workspace: toWorkspace(found(workspace, "Workspace")),
    members: members.map((row) => toUser(row.user, row.membership)),
  };
  yield `${JSON.stringify(head).slice(0, -1)},"tables":{`;
  let first = true;
  for (const [name, part] of Object.entries(PARTS)) {
    yield `${first ? "" : ","}\n${JSON.stringify(name)}:[`;
    first = false;
    let separator = "";
    for await (const rows of pages(tx, workspaceId, part)) {
      yield separator + rows.map((row) => JSON.stringify(row)).join(",\n");
      separator = ",\n";
    }
    yield "]";
  }
  yield "}}\n";
}

const exportKey = (workspaceId: string, id: string) => `${workspaceId}/exports/${id}.json.gz`;

/**
 * Writes the whole workspace as one JSON file and returns where to download it for the next 24 hours. Rows are read in
 * pages from one snapshot and compressed as they arrive, so only the compressed file is ever held in memory.
 */
export async function exportWorkspace(ctx: AppContext, caller: Caller): Promise<string> {
  const file = await ctx.db.transaction(
    (tx) =>
      pipeline(Readable.from(exportJson(tx as unknown as Database, caller.workspaceId)), createGzip(), (compressed) =>
        buffer(compressed),
      ),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  const id = randomUUID();
  const key = exportKey(caller.workspaceId, id);
  // Recorded first, together with its removal, so a crash in between cannot leave a copy of everything behind.
  await write(ctx, caller, async (w) => {
    await w.audit(EXPORTED, { type: "export", id }, { compressedBytes: file.length });
    await deleteBlobs(w, [key], new Date(Date.now() + EXPORT_TTL_MS));
  });
  await ctx.storage.put(key, file, "application/gzip");
  return `${API_PREFIX}/system/exports/${id}`;
}

/** The gzip-compressed file of an export this workspace made in the last 24 hours. */
export async function openExport(ctx: AppContext, workspaceId: string, id: string): Promise<Readable> {
  const [entry] = await ctx.db
    .select({ id: s.auditLog.id })
    .from(s.auditLog)
    .where(
      and(
        eq(s.auditLog.workspaceId, workspaceId),
        eq(s.auditLog.action, EXPORTED),
        eq(s.auditLog.targetId, id),
        gt(s.auditLog.createdAt, new Date(Date.now() - EXPORT_TTL_MS)),
      ),
    );
  const file = entry ? await ctx.storage.get(exportKey(workspaceId, id)) : null;
  if (!file) throw new HelixError("not_found", "That export has expired. Create a new one.");
  return file.stream;
}
