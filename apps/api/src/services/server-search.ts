import type { ObjectType, SearchHit } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, desc, eq, gte, inArray, like, lt, or, type SQL, sql } from "drizzle-orm";
import type { AppContext } from "../kernel/context.ts";
import { runOfDocument } from "./run-log.ts";

const d = schema.searchDocuments;
/** Longer queries are pasted error messages; the first words decide what matches. */
const MAX_TERMS = 12;
/** Below this many real matches, titles that only look similar are added, for typos. */
const FEW = 3;
/** Low enough for "recieve" to find "receive". Results are ordered by similarity, so looser matches come last. */
const SIMILARITY = "0.35";
const SHORTLIST = 200;
/** Names the output column: repeating the expression would make Postgres compute it twice. */
const byScore = sql`score desc`;
const HEADLINE_CHARS = 10_000;
/** As much of a text as is indexed for a run, and how many such texts are worth the time. */
const WHOLE_CHARS = 90_000;
const MAX_WHOLE = 8;
/** Control characters mark the match, because text is returned as text and may itself contain markup. */
const [START, STOP] = ["\u0002", "\u0003"];
const MARKS = new RegExp(`([${START}${STOP}])`);
const HEADLINE = `StartSel=${START}, StopSel=${STOP}, MaxFragments=1, MaxWords=30, MinWords=12`;

/**
 * Issue identifiers a query may mean: "HEL-42", "hel 42" and "hel42" all give HEL-42. Without a separator the key
 * could end in a digit ("v212"), so every split is returned and the caller looks them all up.
 */
export function identifiersIn(q: string): string[] {
  const found = new Set<string>();
  for (const [, key = "", number] of q.matchAll(/(?<![\w-])([a-z][a-z0-9]{1,5})[\s-]([1-9]\d{0,8})(?![\w-])/gi))
    found.add(`${key.toUpperCase()}-${number}`);
  for (const [word] of q.matchAll(/(?<![\w-])[a-z][a-z0-9]{2,14}(?![\w-])/gi)) {
    for (let at = 2; at <= 6 && at < word.length; at++)
      if (/^[1-9]\d{0,8}$/.test(word.slice(at))) found.add(`${word.slice(0, at).toUpperCase()}-${word.slice(at)}`);
  }
  return [...found].slice(0, 20);
}

/** Commits a query may name: seven or more characters of a hash, alone, in a sentence or in an address. */
export function hashesIn(q: string): string[] {
  const found = q.matchAll(/(?<![\w-])[0-9a-f]{7,64}(?![\w-])/gi);
  return [...new Set(Array.from(found, ([hash]) => hash.toLowerCase()))].slice(0, 5);
}

interface Terms {
  wanted: string[];
  excluded: string[];
  /** The last word is probably still being typed, so it also matches as a prefix. Null after a quoted phrase. */
  typing: string | null;
  /** Quotes or an exclusion mean the person is being precise, so similar titles would only get in the way. */
  precise: boolean;
}

/** Words, "quoted phrases" and -excluded ones. Tokens without a letter or digit are dropped: they match nothing. */
function parseTerms(q: string): Terms {
  const terms: Terms = { wanted: [], excluded: [], typing: null, precise: false };
  for (const [, minus, phrase, word] of q.replaceAll("\0", " ").matchAll(/(?<!\S)(-?)(?:"([^"]*)"?|(\S+))/g)) {
    const text = phrase ?? word ?? "";
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    if (minus || phrase !== undefined) terms.precise = true;
    if (minus) terms.excluded.push(text);
    else if (terms.wanted.length < MAX_TERMS) {
      terms.wanted.push(text);
      terms.typing = word ?? null;
    }
  }
  return terms;
}

const english = (text: string) => sql`phraseto_tsquery('english', ${text})`;
const simple = (text: string) => sql`phraseto_tsquery('simple', ${text})`;
const allOf = (parts: SQL[]) => sql.join(parts, sql` && `);

/**
 * The tsquery for a query someone typed. Titles are indexed as written and bodies stemmed, so each word may match
 * either way, wherever the other words matched. Stop words are ignored unless there is nothing else.
 */
function tsqueryOf({ wanted, excluded, typing }: Terms): SQL {
  const prefix = typing === null ? null : sql`to_tsquery('simple', ${`'${typing.replace(/['\\]/g, " ")}':*`})`;
  const last = wanted.length - 1;
  const word = (_text: string, i: number, base: SQL) => (prefix && i === last ? sql`(${base} || ${prefix})` : base);
  const strict = allOf(
    wanted.map(
      (text, i) =>
        sql`case when numnode(${english(text)}) = 0 then ''::tsquery else ${word(text, i, sql`(${english(text)} || ${simple(text)})`)} end`,
    ),
  );
  const literal = allOf(wanted.map((text, i) => word(text, i, simple(text))));
  // websearch_to_tsquery understands "a or b", which matching word by word does not.
  const web = sql`websearch_to_tsquery('english', ${wanted.map((text) => (/\s/.test(text) ? `"${text}"` : text)).join(" ")})`;
  const positive = sql`(case when numnode(${strict}) = 0 then ${literal} else (${strict}) || ${web} end)`;
  if (excluded.length === 0) return positive;
  return sql`${positive} && ${allOf(excluded.map((text) => sql`!!(${english(text)} || ${simple(text)})`))}`;
}

/** Turns a headline with control-character marks into plain text and the ranges that matched. */
function readHeadline(marked: string): Pick<SearchHit, "snippet" | "ranges"> {
  let snippet = "";
  const ranges: SearchHit["ranges"] = [];
  let start = -1;
  for (const part of marked.replace(/\s+/g, " ").trim().split(MARKS)) {
    if (part === START) start = snippet.length;
    else if (part === STOP) {
      if (start >= 0 && snippet.length > start) ranges.push([start, snippet.length]);
      start = -1;
    } else snippet += part;
  }
  return { snippet, ranges };
}

interface Scored {
  type: string;
  id: string;
  score: number;
}
/** Better than any match by words: what was typed is the name of the object. */
const NAMED = 10;

/** Commits whose hash begins like that, and pull requests that were merged as one of them. Newest first. */
async function findByHash(
  ctx: AppContext,
  workspaceId: string,
  hashes: readonly string[],
  scope: SQL | undefined,
  limit: number,
): Promise<{ found: Scored[]; snippets: Map<string, Pick<SearchHit, "snippet" | "ranges">> }> {
  const { pullRequests: p } = schema;
  // The expression of the index `search_documents_commit_ix`. "g" comes after every character of a hash.
  const sha = sql<string>`(split_part(${d.id}, '/', 2)) COLLATE "C"`;
  const commits = await ctx.db
    .select({ type: d.type, id: d.id, sha })
    .from(d)
    .where(and(scope, eq(d.type, "commit"), or(...hashes.map((hash) => and(gte(sha, hash), lt(sha, `${hash}g`))))))
    .orderBy(desc(d.updatedAt), desc(d.id))
    .limit(limit * 2);
  const merged = await ctx.db
    .select({ type: d.type, id: d.id, sha: sql<string>`${p.mergeSha}` })
    .from(p)
    .innerJoin(d, and(eq(d.workspaceId, p.workspaceId), eq(d.type, "pull_request"), eq(d.id, p.id)))
    .where(and(scope, eq(p.workspaceId, workspaceId), or(...hashes.map((hash) => like(p.mergeSha, `${hash}%`)))))
    .orderBy(desc(p.mergedAt))
    .limit(limit);
  const seen = new Set<string>();
  const found: Scored[] = [];
  const snippets = new Map<string, Pick<SearchHit, "snippet" | "ranges">>();
  for (const { type, id, sha } of [...commits, ...merged]) {
    // A run that goes on from another one lists its commits again.
    if (type === "commit" && seen.has(sha)) continue;
    seen.add(sha);
    const lead = type === "commit" ? "" : "Merged as ";
    const length = Math.max(...hashes.filter((hash) => sha.startsWith(hash)).map((hash) => hash.length));
    found.push({ type, id, score: NAMED });
    snippets.set(`${type}/${id}`, { snippet: `${lead}${sha}`, ranges: [[lead.length, lead.length + length]] });
  }
  return { found, snippets };
}

export interface SearchInput {
  q: string;
  types?: readonly ObjectType[];
  limit: number;
}

/**
 * Searches text the browser does not hold: descriptions, comments, documents, files, commits, the logs of runs.
 * Order: issues named by identifier and commits by hash, then full-text matches (titles weigh most, newest first
 * among equals), then similar titles.
 */
export async function searchWorkspace(
  ctx: AppContext,
  workspaceId: string,
  { q, types, limit }: SearchInput,
): Promise<SearchHit[]> {
  const terms = parseTerms(q);
  if (terms.wanted.length === 0) return [];
  const scope = and(eq(d.workspaceId, workspaceId), types?.length ? inArray(d.type, [...types]) : undefined);
  const scores = new Map<string, Scored>();
  const add = (rows: readonly Scored[]) => {
    for (const row of rows) if (!scores.has(`${row.type}/${row.id}`)) scores.set(`${row.type}/${row.id}`, row);
  };

  const identifiers = identifiersIn(q);
  if (identifiers.length > 0) {
    const named = ctx.db
      .select({ id: schema.issues.id })
      .from(schema.issues)
      .where(and(eq(schema.issues.workspaceId, workspaceId), inArray(schema.issues.identifier, identifiers)));
    add(
      await ctx.db
        .select({ type: d.type, id: d.id, score: sql<number>`${NAMED}::float8` })
        .from(d)
        .where(and(scope, eq(d.type, "issue"), inArray(d.id, named))),
    );
  }

  const hashes = hashesIn(q);
  const byHash = hashes.length > 0 ? await findByHash(ctx, workspaceId, hashes, scope, limit) : null;
  if (byHash) add(byHash.found);

  const [parsed] = await ctx.handle.rows<{ query: string }>(sql`select (${tsqueryOf(terms)})::text as query`);
  const query = parsed?.query ?? "";
  if (query) {
    const parsedQuery = sql`${query}::tsquery`;
    // Ranking long bodies is slow, so when a common word matches thousands of rows only a shortlist gets it:
    // title matches first, then the newest.
    const shortlist = ctx.db
      .select({ type: d.type, id: d.id, tsv: d.tsv, updatedAt: d.updatedAt })
      .from(d)
      .where(and(scope, sql`${d.tsv} @@ ${parsedQuery}`))
      .orderBy(desc(sql`ts_rank(ts_filter(${d.tsv}, '{a}'), ${parsedQuery})`), desc(d.updatedAt))
      .limit(SHORTLIST)
      .as("shortlist");
    const rank = sql<number>`1 + ts_rank('{0.05, 0.1, 0.3, 1}', ${shortlist.tsv}, ${parsedQuery})::float8`.as("score");
    add(
      await ctx.db
        .select({ type: shortlist.type, id: shortlist.id, score: rank })
        .from(shortlist)
        .orderBy(byScore, desc(shortlist.updatedAt))
        .limit(limit),
    );
  }

  // Titles only: comparing trigrams of whole bodies takes seconds on a large workspace.
  const loose = terms.wanted.join(" ").slice(0, 100);
  if (scores.size < Math.min(FEW, limit) && loose.length > 3 && !terms.precise && !byHash?.found.length) {
    const similarity = sql<number>`word_similarity(${loose}, ${d.title})::float8`.as("score");
    add(
      await ctx.db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('pg_trgm.word_similarity_threshold', ${SIMILARITY}, true)`);
        return tx
          .select({ type: d.type, id: d.id, score: similarity })
          .from(d)
          .where(and(scope, sql`${d.title} %> ${loose}`))
          .orderBy(byScore, desc(d.updatedAt))
          .limit(limit);
      }),
    );
  }

  // A run and its log are two documents, and one result: the better match of the two.
  const runs = new Set<string>();
  const chosen = [...scores.values()]
    .filter(({ type, id }) => {
      if (type !== "execution") return true;
      const run = runOfDocument(id);
      return !runs.has(run) && runs.add(run);
    })
    .slice(0, limit);
  if (chosen.length === 0) return [];
  const rows = await readDocuments(ctx, workspaceId, chosen, query);
  return chosen.flatMap(({ type, id, score }) => {
    const row = rows.get(`${type}/${id}`);
    if (!row) return [];
    const run = type === "execution" ? rows.get(`${type}/${runOfDocument(id)}`) : undefined;
    const { title, parentType, parentId } = run ?? row;
    return [
      {
        type: type as ObjectType,
        id: runOfDocument(id),
        title,
        ...(byHash?.snippets.get(`${type}/${id}`) ?? readHeadline(row.headline)),
        parent: parentType && parentId ? { type: parentType as ObjectType, id: parentId } : null,
        score,
      },
    ];
  });
}

interface Found {
  type: string;
  id: string;
  title: string;
  parentType: string | null;
  parentId: string | null;
  headline: string;
}
/** The documents to show, with the text around the match. */
async function readDocuments(
  ctx: AppContext,
  workspaceId: string,
  chosen: readonly Scored[],
  query: string,
): Promise<Map<string, Found>> {
  const key = ({ type, id }: { type: string; id: string }) => `${type}/${id}`;
  const read = (wanted: readonly { type: string; id: string }[], text: SQL) => {
    const keys = sql.join(
      wanted.map(({ type, id }) => sql`(${type}, ${id})`),
      sql`, `,
    );
    return ctx.db
      .select({
        type: d.type,
        id: d.id,
        title: d.title,
        parentType: d.parentType,
        parentId: d.parentId,
        length: sql<number>`length(${d.body})`,
        headline: sql<string>`ts_headline('english', translate(${text}, ${START + STOP}, ''), ${query}::tsquery, ${HEADLINE})`,
      })
      .from(d)
      .where(and(eq(d.workspaceId, workspaceId), sql`(${d.type}, ${d.id}) in (${keys})`));
  };
  const runs = chosen.flatMap(({ type, id }) => (type === "execution" ? [{ type, id: runOfDocument(id) }] : []));
  const rows = await read([...chosen, ...runs], sql`left(${d.body}, ${sql.raw(String(HEADLINE_CHARS))})`);
  const found = new Map<string, Found>(rows.map((row) => [key(row), row]));

  // Making a headline takes time for every word, so all of a long text is read only when the match was not at the
  // beginning. Nearly all of these are logs of runs.
  const wanted = new Set(chosen.map(key));
  const later = rows.filter(
    (row) => wanted.has(key(row)) && row.length > HEADLINE_CHARS && !row.headline.includes(START),
  );
  if (later.length > 0) {
    const whole = await read(
      later.slice(0, MAX_WHOLE),
      sql`substr(${d.body}, ${sql.raw(String(HEADLINE_CHARS + 1))}, ${sql.raw(String(WHOLE_CHARS))})`,
    );
    for (const row of whole) if (row.headline.includes(START)) found.set(key(row), row);
  }
  return found;
}
