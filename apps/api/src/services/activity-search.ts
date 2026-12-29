import type { ActivityHit, ObjectType } from "@helix/contracts";
import { schema } from "@helix/db";
import { ACTIVITY_VERBS, type ActivityKind, type ActorName, readActivityQuery } from "@helix/search";
import { and, desc, eq, inArray, notInArray, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppContext } from "../kernel/context.ts";
import { toActivity } from "../kernel/serialize.ts";
import { searchWorkspace } from "./server-search.ts";

type ActivityRow = typeof schema.activity.$inferSelect;
interface Subject {
  type: string;
  id: string;
}

const h = alias(schema.activity, "h");
/** As in the index `activity_actor_ix`, which answers "what did this person do" without reading the whole history. */
const actorKey = sql`lower(coalesce(${h.actor}->>'id', ${h.actor}->>'name'))`;
const newest = desc(h.id);
const MAX_ENTRIES = 8;
/** What happens to a run is written down for its issue too, so more is read than shown. */
const READ = 60;
const MAX_SUBJECTS = 20;
/** The other half of an entry about the feedback or the error itself. */
const MIRRORED = ["issue.feedback_linked", "issue.feedback_unlinked", "issue.error_linked", "issue.error_unlinked"];

/**
 * Finds what happened: "maya approved", "who closed HEL-4". The history is by far the largest table, so its
 * entries are not copied into the search index as sentences. The words are read as verbs and people instead, and
 * the table is asked directly.
 */
export async function searchActivity(
  ctx: AppContext,
  workspaceId: string,
  q: string,
  userId: string | null,
): Promise<ActivityHit[]> {
  const query = readActivityQuery(q, await actorNames(ctx, workspaceId, userId));
  if (!query) return [];
  const subjects = query.about ? await findSubjects(ctx, workspaceId, query.about) : null;
  if (subjects?.length === 0) return [];
  const { kinds, actors } = query;

  const filter = and(
    eq(h.workspaceId, workspaceId),
    kinds ? anyKind(kinds) : undefined,
    subjects ? undefined : notInArray(h.verb, MIRRORED),
  );
  let found: SQL | undefined;
  if (subjects) {
    const pairs = subjects.map(({ type, id }) => sql`(${type}, ${id})`);
    found = and(
      filter,
      sql`(${h.subjectType}, ${h.subjectId}) in (${sql.join(pairs, sql`, `)})`,
      actors.length > 0 ? inArray(actorKey, actors) : undefined,
    );
  } else if (actors.length > 0) {
    const verbs = kinds ? [...new Set(kinds.map(({ verb }) => verb))] : ACTIVITY_VERBS;
    const theirs = ctx.db
      .select({ id: h.id })
      .from(h)
      .where(and(filter, sql`${h.verb} = v.verb`, sql`${actorKey} = k.actor`))
      .orderBy(newest)
      .limit(READ);
    found = sql`${h.id} in (select f.id from unnest(${listOf(verbs)}) v(verb) cross join unnest(${listOf(actors)}) k(actor)
      cross join lateral ${theirs} f order by f.id desc limit ${READ})`;
  } else found = filter;
  const rows = await ctx.db.select().from(h).where(found).orderBy(newest).limit(READ);

  const entries = once(rows).slice(0, MAX_ENTRIES);
  const titles = await titlesOf(
    ctx,
    workspaceId,
    entries.map((row) => ({ type: row.subjectType, id: row.subjectId })),
  );
  return entries.map((row) => ({
    ...toActivity(row),
    subjectTitle: titles.get(`${row.subjectType}/${row.subjectId}`) ?? "",
  }));
}

/** Verbs and ids contain no commas. */
const listOf = (values: readonly string[]) => sql`string_to_array(${values.join(",")}, ',')`;

function anyKind(kinds: readonly ActivityKind[]): SQL | undefined {
  const verbs = [...new Set(kinds.map(({ verb }) => verb))];
  const either = kinds.map(({ verb, path, value }) => {
    if (!path) return eq(h.verb, verb);
    const at = sql`${`{${path.join(",")}}`}::text[]`;
    // Clearing a field is a change too, so without a value it is the field that has to be there.
    const holds = value === undefined ? sql`${h.data} #> ${at} is not null` : sql`${h.data} #>> ${at} = ${value}`;
    return and(eq(h.verb, verb), holds);
  });
  return and(inArray(h.verb, verbs), or(...either));
}

/** Everybody and everything whose name can appear in the history. Customers are left out: there are too many. */
async function actorNames(ctx: AppContext, workspaceId: string, userId: string | null): Promise<ActorName[]> {
  const { users, memberships, agents, automations, runners, applications } = schema;
  const named = (table: typeof agents | typeof automations | typeof runners | typeof applications, by: string) =>
    sql`select id, name, ${by}::text as by from ${table} where workspace_id = ${workspaceId}`;
  const rows = await ctx.handle.rows<{ id: string; name: string; by: ActorName["by"] }>(sql`
    select u.id, u.name, 'word' as by from ${users} u join ${memberships} m on m.user_id = u.id
      where m.workspace_id = ${workspaceId}
    union all ${named(agents, "start")}
    union all ${named(automations, "whole")}
    union all ${named(runners, "whole")}
    union all ${named(applications, "whole")}`);
  return [
    ...rows.map(({ id, name, by }) => ({ key: id, name, by })),
    // They have no id, so their entries are found by name.
    { key: "github", name: "GitHub", by: "whole" },
    { key: "helix", name: "HELIX", by: "whole" },
    ...(userId ? ["me", "I"].map((name) => ({ key: userId, name, by: "whole" as const })) : []),
  ];
}

/** The objects somebody means by "HEL-4" or "checkout timeout". A match in a comment or a file means where it is. */
async function findSubjects(ctx: AppContext, workspaceId: string, about: string): Promise<Subject[]> {
  const hits = await searchWorkspace(ctx, workspaceId, { q: about, limit: MAX_SUBJECTS });
  // Named outright, then found by its words. Titles that only look similar count when there is nothing else.
  const best = [10, 1, 0].map((least) => hits.filter(({ score }) => score >= least)).find((some) => some.length > 0);
  const subjects = (best ?? []).map(({ type, id, parent }) =>
    parent && (type === "file" || type === "commit" || id.startsWith("cmt_")) ? parent : { type, id },
  );
  return [...new Map(subjects.map(({ type, id }) => [`${type}/${id}`, { type, id }])).values()];
}

/** Keeps one of the entries that one action wrote for a run and its issue: the one about the run. */
function once(rows: readonly ActivityRow[]): ActivityRow[] {
  const entries = new Map<string, ActivityRow>();
  for (const row of rows) {
    const { linkId, executionId, pullRequestId } = row.data;
    const shared = linkId ?? executionId ?? pullRequestId;
    const key = shared ? `${row.verb} ${row.createdAt.getTime()} ${shared}` : row.id;
    const known = entries.get(key);
    if (!known || (known.subjectType === "issue" && row.subjectType !== "issue")) entries.set(key, row);
  }
  return [...entries.values()];
}

async function titlesOf(
  ctx: AppContext,
  workspaceId: string,
  subjects: readonly Subject[],
): Promise<Map<string, string>> {
  if (subjects.length === 0) return new Map();
  const d = schema.searchDocuments;
  const pairs = subjects.map(({ type, id }) => sql`(${type as ObjectType}, ${id})`);
  const rows = await ctx.db
    .select({ type: d.type, id: d.id, title: d.title })
    .from(d)
    .where(and(eq(d.workspaceId, workspaceId), sql`(${d.type}, ${d.id}) in (${sql.join(pairs, sql`, `)})`));
  return new Map(rows.map(({ type, id, title }) => [`${type}/${id}`, title]));
}
