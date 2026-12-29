import { type Database, schema } from "@helix/db";
import { and, desc, eq, notInArray, or, sql } from "drizzle-orm";

export interface Similar {
  id: string;
  /** 0 to 1. */
  score: number;
  /** Short and human: "Shares: checkout, timeout". */
  reason: string;
}

const MAX_TERMS = 16;
const MIN_SCORE = 0.2;
const SAME_ERROR_SCORE = 0.95;
/** Words too common in reports to say anything about the problem. Postgres drops the rest of the usual stop words. */
const COMMON = new Set(
  `about after again all also always and any are bug but can cannot customer did does doesn don every feedback for from get getting
  gets had has have help here how into isn issue its just like make more need new not now off one only our out page please problem
  really see should since some still than that the their them then there these they thing this time too try trying use user using
  very want was way were what when where which while who why will with won work working works would you your`.split(
    /\s+/,
  ),
);

/** The words that carry the meaning of a text, in the order they appear. */
export function significantTerms(text: string): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}_]{3,40}/gu) ?? [];
  return [...new Set(words)].filter((word) => !COMMON.has(word)).slice(0, MAX_TERMS);
}

/**
 * Issues or feedback that seem to describe the same thing as `text`, best first. Combines shared significant words,
 * weighted by how rare they are among the candidates, with trigram similarity of the titles, which survives a typo or two.
 */
export async function findSimilar(
  on: Database,
  workspaceId: string,
  text: string,
  options: { type: "issue" | "feedback"; projectId?: string; exclude?: string[]; limit?: number },
): Promise<Similar[]> {
  const terms = significantTerms(text);
  if (terms.length === 0) return [];
  const d = schema.searchDocuments;
  const owner = options.type === "issue" ? schema.issues : schema.feedback;
  const title = (text.trim().split("\n", 1)[0] ?? "").slice(0, 200);
  // Terms are only letters, digits and underscores, so they cannot contain tsquery operators.
  const anyTerm = terms.join(" | ");
  const query = sql`(to_tsquery('simple', ${anyTerm}) || to_tsquery('english', ${anyTerm}))`;
  const titleScore = sql<number>`word_similarity(${title}::text, ${d.title})::float8`;
  const candidates = await on
    .select({
      id: d.id,
      titleScore,
      shared: sql<string[]>`(
        select coalesce(json_agg(term), '[]') from json_array_elements_text(${JSON.stringify(terms)}::json) term
        where ${d.tsv} @@ (plainto_tsquery('simple', term) || plainto_tsquery('english', term)))`,
    })
    .from(d)
    .innerJoin(owner, and(eq(owner.workspaceId, d.workspaceId), eq(owner.id, d.id)))
    .where(
      and(
        eq(d.workspaceId, workspaceId),
        eq(d.type, options.type),
        or(sql`${d.tsv} @@ ${query}`, sql`${title}::text <% ${d.title}`),
        options.projectId ? eq(owner.projectId, options.projectId) : undefined,
        options.exclude?.length ? notInArray(d.id, options.exclude) : undefined,
      ),
    )
    .orderBy(desc(sql`ts_rank_cd(${d.tsv}, ${query}) + ${titleScore}`))
    .limit(100);

  const seenIn = new Map(terms.map((term) => [term, candidates.filter((row) => row.shared.includes(term)).length]));
  const weight = (term: string) => Math.log(1 + (candidates.length + 1) / Math.max(1, seenIn.get(term) ?? 1));
  const total = terms.reduce((sum, term) => sum + weight(term), 0);
  // One or two words are too little to call anything the same problem.
  const confidence = Math.min(1, terms.length / 3);
  return candidates
    .map((row) => {
      const shared = row.shared.toSorted((a, b) => weight(b) - weight(a));
      const overlap = shared.reduce((sum, term) => sum + weight(term), 0) / total;
      const score = (1 - (1 - overlap) * (1 - row.titleScore ** 2)) * confidence;
      return {
        id: row.id,
        score: Math.round(Math.min(1, score) * 100) / 100,
        reason: shared.length > 0 ? `Shares: ${shared.slice(0, 3).join(", ")}` : "Similar title",
      };
    })
    .filter((match) => match.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, options.limit ?? 10);
}

/** Feedback captured while the same error happened, and issues that error is linked to. Stronger than any wording. */
export async function findSameError(
  on: Database,
  workspaceId: string,
  feedbackId: string,
): Promise<{ feedback: string[]; issues: string[] }> {
  const dg = schema.diagnostics;
  const groups = sql`(select ${dg.errorGroupId} from ${dg} where ${dg.workspaceId} = ${workspaceId}
    and ${dg.feedbackId} = ${feedbackId} and ${dg.errorGroupId} is not null)`;
  const reports = await on
    .selectDistinct({ id: dg.feedbackId })
    .from(dg)
    .where(
      and(eq(dg.workspaceId, workspaceId), sql`${dg.errorGroupId} in ${groups}`, sql`${dg.feedbackId} is not null`),
    )
    .limit(50);
  const issues = await on
    .selectDistinct({ id: schema.errorGroups.issueId })
    .from(schema.errorGroups)
    .where(
      and(
        eq(schema.errorGroups.workspaceId, workspaceId),
        sql`${schema.errorGroups.id} in ${groups}`,
        sql`${schema.errorGroups.issueId} is not null`,
      ),
    );
  return {
    feedback: reports.flatMap((row) => (row.id && row.id !== feedbackId ? [row.id] : [])),
    issues: issues.flatMap((row) => row.id ?? []),
  };
}

/** Puts matches that hit the same error first, keeping each object once. */
export function preferSameError(sameError: string[], byText: Similar[], limit = 10): Similar[] {
  const same = new Set(sameError);
  return [
    ...sameError.map((id) => ({ id, score: SAME_ERROR_SCORE, reason: "Same error" })),
    ...byText.filter((match) => !same.has(match.id)),
  ]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
