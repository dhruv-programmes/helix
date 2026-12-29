import { AGENT_FILES_FOLDER, type AgentFile } from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { and, eq, inArray, or, sql } from "drizzle-orm";

/*
 * The pictures and files an agent gets with an issue. A screenshot often says what the words leave out. Only what an
 * agent can read is passed on, so nothing in the folder is a program, an archive or a film.
 */

export interface BriefFile extends AgentFile {
  /** The name people gave it. Untrusted, unlike the path. */
  name: string;
  /** What it is, for people and agents. */
  note: string;
  fromCustomer: boolean;
}
export interface BriefFiles {
  passed: BriefFile[];
  leftOut: { id: string; name: string; why: string }[];
}
export const NO_FILES: BriefFiles = { passed: [], leftOut: [] };

const MAX_FILES = 12;
const MAX_TOTAL_BYTES = 40 * 1024 * 1024;
const READABLE = new Set(
  "txt log md markdown csv tsv json jsonl ndjson har xml yaml yml toml ini conf properties html css svg diff patch sql pdf ts tsx js jsx mjs cjs py rb go rs java kt swift c h cpp cs php vue svelte graphql proto".split(
    " ",
  ),
);
const PICTURES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

const ending = (name: string) => /\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1]?.toLowerCase() ?? "";
const sizeOf = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** A name that means the same to every file system and says nothing to a shell. The number keeps names apart. */
function pathFor(position: number, filename: string): string {
  const end = ending(filename);
  const stem = (end ? filename.slice(0, -end.length - 1) : filename)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);
  return `${AGENT_FILES_FOLDER}/${position}${stem ? `-${stem}` : ""}${end ? `.${end}` : ""}`;
}

/** What is attached to the issue, to what customers reported about it, and to its comments, in this order. */
export async function loadBriefFiles(
  db: Database,
  issue: Pick<typeof schema.issues.$inferSelect, "id" | "workspaceId">,
): Promise<BriefFiles> {
  const { attachments: a, comments: c, feedback: f } = schema;
  const { workspaceId } = issue;
  const comments = db
    .select({ id: c.id })
    .from(c)
    .where(and(eq(c.workspaceId, workspaceId), eq(c.subjectType, "issue"), eq(c.subjectId, issue.id)));
  const feedback = db
    .select({ id: f.id })
    .from(f)
    .where(and(eq(f.workspaceId, workspaceId), eq(f.issueId, issue.id)));
  const rows = await db
    .select()
    .from(a)
    .where(
      and(
        eq(a.workspaceId, workspaceId),
        or(
          and(eq(a.subjectType, "issue"), eq(a.subjectId, issue.id)),
          and(eq(a.subjectType, "feedback"), inArray(a.subjectId, feedback)),
          and(eq(a.subjectType, "comment"), inArray(a.subjectId, comments)),
        ),
      ),
    )
    .orderBy(sql`case ${a.subjectType} when 'issue' then 0 when 'feedback' then 1 else 2 end`, a.createdAt, a.id)
    .limit(200);

  const files: BriefFiles = { passed: [], leftOut: [] };
  let total = 0;
  for (const row of rows) {
    const { id, filename: name, size } = row;
    const isPicture = PICTURES.has(row.mime);
    const why =
      !isPicture && !READABLE.has(ending(name)) && row.mime !== "text/plain"
        ? "agents cannot read this kind of file"
        : files.passed.length >= MAX_FILES || total + size > MAX_TOTAL_BYTES
          ? "there are too many files"
          : null;
    if (why) {
      files.leftOut.push({ id, name, why });
      continue;
    }
    total += size;
    const source = { feedback: "from a customer", comment: "from a comment" }[row.subjectType];
    const shape = isPicture ? `picture${row.width && row.height ? `, ${row.width} × ${row.height}` : ""}` : null;
    const note = [shape, sizeOf(size), source].filter(Boolean).join(", ");
    files.passed.push({
      id,
      name,
      size,
      path: pathFor(files.passed.length + 1, name),
      note,
      fromCustomer: row.subjectType === "feedback",
    });
  }
  return files;
}
