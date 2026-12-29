import { schema } from "@helix/db";
import { and, desc, eq, inArray, like, type SQL, sql } from "drizzle-orm";
import type { AppContext } from "../kernel/context.ts";
import type { Write } from "../kernel/write.ts";
import { redactSecrets } from "./diff-flags.ts";

/** The log is a document of its own, so it does not dilute what people wrote about the run, and can expire before it. */
const LOG = "/log";
export const runLogId = (executionId: string) => `${executionId}${LOG}`;
/** The run that a search document of type "execution" belongs to. */
export const runOfDocument = (id: string) => (id.endsWith(LOG) ? id.slice(0, -LOG.length) : id);

/** The words of the agent, and everything that comes with an output. */
const KINDS = ["message", "command", "tool", "error", "log", "check"];
const MAX_EVENTS = 5_000;
/** The end of an output says how it went. */
const TAIL = 4_000;
const MESSAGE = 8_000;
/** For all messages of a run together, and again for all outputs. Beyond that the latest are kept. */
const MAX_TEXT = 30_000;

/**
 * Makes what the agent said and what its commands printed last findable, once the run is over. Reads the stored
 * events, from which secrets were removed when they arrived.
 */
export async function indexRunLog(w: Write, executionId: string): Promise<void> {
  const e = schema.executionEvents;
  const rows = await w.tx
    .select({
      kind: e.kind,
      title: e.title,
      detail: sql<
        string | null
      >`case when ${e.kind} = 'message' then left(${e.detail}, ${MESSAGE}) else right(${e.detail}, ${TAIL}) end`,
    })
    .from(e)
    .where(and(eq(e.workspaceId, w.workspaceId), eq(e.executionId, executionId), inArray(e.kind, KINDS)))
    .orderBy(desc(e.seq))
    .limit(MAX_EVENTS);
  await w.index({
    type: "execution",
    id: runLogId(executionId),
    title: "",
    body: runLogText(rows),
    parent: { type: "execution", id: executionId },
  });
}

/** What is worth finding in the events of a run, which come latest first. */
export function runLogText(events: Iterable<{ kind: string; title: string; detail?: string | null }>): string {
  const said: string[] = [];
  const printed: { name: string; text: string }[] = [];
  for (const { kind, title, detail = null } of events) {
    if (!KINDS.includes(kind)) continue;
    if (kind === "message") {
      said.push(detail ?? title);
      continue;
    }
    // Raw output arrives in pieces. Together they are one output, and only its end counts.
    const name = `${kind} ${title}`;
    const next = printed.at(-1);
    if ((kind === "log" || kind === "check") && next?.name === name)
      next.text = endOf(`${detail ?? ""}\n${next.text}`, TAIL);
    else printed.push({ name, text: [title, detail].filter(Boolean).join("\n") });
  }
  const text = [latest(said), latest(printed.map((output) => output.text))].filter(Boolean).join("\n\n");
  // Once more, because text that arrived in pieces is whole only here. The marks themselves are nothing to find.
  return redactSecrets(text).replaceAll("[redacted]", " ");
}

/** What is indexed of a log goes as soon as any of its events do. Called right before those are deleted. */
export async function forgetRunLogs(ctx: AppContext, workspaceId: string, expired: SQL | undefined): Promise<void> {
  const { searchDocuments: d, executionEvents: e } = schema;
  await ctx.db
    .delete(d)
    .where(
      and(
        eq(d.workspaceId, workspaceId),
        eq(d.type, "execution"),
        like(d.id, `%${LOG}`),
        inArray(d.parentId, ctx.db.selectDistinct({ id: e.executionId }).from(e).where(expired)),
      ),
    );
}

/** Postgres does not store half a character, which cutting can leave. */
const endOf = (text: string, length: number) => text.slice(-length).replace(/^[\udc00-\udfff]/, "");

/** As many as fit, counted from the latest, in the order in which they were written. */
function latest(newestFirst: readonly string[]): string {
  const kept: string[] = [];
  let room = MAX_TEXT;
  for (const text of newestFirst) {
    if (room <= 0) break;
    kept.unshift(endOf(text, room));
    room -= text.length;
  }
  return kept.join("\n\n");
}
