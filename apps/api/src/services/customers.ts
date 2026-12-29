import { type Actor, createId, excerpt, type FeedbackSubmission, plainText } from "@helix/contracts";
import { schema } from "@helix/db";
import { and, asc, eq, inArray, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { conflict, found } from "../kernel/errors.ts";
import { toCustomer, toExecution, toFeedback, toIssue, toNotification, toPullRequest } from "../kernel/serialize.ts";
import type { Write } from "../kernel/write.ts";
import { deleteAttachments, deleteRecordings } from "./images.ts";

export type CustomerRow = typeof schema.customers.$inferSelect;
export type CustomerInput = Pick<CustomerRow, "externalId" | "name" | "email" | "company" | "plan" | "value">;

const c = schema.customers;
const REMOVED = "[removed]";
/** Also a valid Postgres regular expression. Lengths are bounded, so a long run of letters is not scanned over and over. */
const EMAIL_IN_TEXT = "[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}([.][A-Za-z0-9-]{1,63})+";
const EMAIL = /^[^\s@<>",;:]{1,64}@[^\s@<>",;:]{1,190}\.[^\s@<>",;:.]{2,63}$/;

export const isEmail = (text: string) => EMAIL.test(text);

/**
 * Everything that matches, counts or erases customers takes this lock first, before any row. Two reports from a new
 * customer that arrive together then create one customer, and counts cannot drift.
 */
export async function lockCustomers(w: Write): Promise<void> {
  await w.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`customers:${w.workspaceId}`}, 0))`);
}

export async function getCustomer(w: Write, id: string): Promise<CustomerRow> {
  const [row] = await w.tx
    .select()
    .from(c)
    .where(and(eq(c.workspaceId, w.workspaceId), eq(c.id, id)));
  return found(row, "Customer");
}

/** How a customer appears as the author of something. */
export const customerActor = (customer: Pick<CustomerRow, "id" | "name"> | null): Actor => ({
  type: "customer",
  id: customer?.id ?? null,
  name: customer?.name ?? "Anonymous customer",
});

async function publish(w: Write, row: CustomerRow): Promise<CustomerRow> {
  w.upsert("customers", toCustomer(row));
  await w.index({
    type: "customer",
    id: row.id,
    title: row.name,
    body: [row.email, row.company, row.externalId].filter(Boolean).join("\n"),
  });
  return row;
}

/** Recounts feedback after it was added or moved. `seenAt` marks contact from the customer. */
export async function refreshCustomer(w: Write, id: string, seenAt?: Date): Promise<CustomerRow | null> {
  const [row] = await w.tx
    .update(c)
    .set({
      feedbackCount: sql`(select count(*)::int from ${schema.feedback} f where f.workspace_id = ${w.workspaceId} and f.customer_id = ${id})`,
      ...(seenAt
        ? { lastSeenAt: sql`greatest(${c.lastSeenAt}, ${seenAt.toISOString()}::timestamptz)`, updatedAt: new Date() }
        : {}),
    })
    .where(and(eq(c.workspaceId, w.workspaceId), eq(c.id, id)))
    .returning();
  if (row) w.upsert("customers", toCustomer(row));
  return row ?? null;
}

async function assertUnused(w: Write, input: Partial<CustomerInput>, exceptId = ""): Promise<void> {
  const same: SQL[] = [];
  if (input.externalId) same.push(eq(c.externalId, input.externalId));
  if (input.email) same.push(sql`lower(${c.email}) = ${input.email.toLowerCase()}`);
  if (same.length === 0) return;
  const [other] = await w.tx
    .select({ name: c.name })
    .from(c)
    .where(and(eq(c.workspaceId, w.workspaceId), ne(c.id, exceptId), or(...same)))
    .limit(1);
  if (other) throw conflict(`${other.name} already has that email address or external id`);
}

export async function createCustomer(
  w: Write,
  input: Partial<CustomerInput> & Pick<CustomerInput, "name">,
): Promise<CustomerRow> {
  await lockCustomers(w);
  await assertUnused(w, input);
  return insertCustomer(w, input);
}

async function insertCustomer(
  w: Write,
  input: Partial<CustomerInput> & Pick<CustomerInput, "name">,
): Promise<CustomerRow> {
  const [row] = await w.tx
    .insert(c)
    .values({ ...input, id: createId("customer"), workspaceId: w.workspaceId })
    .returning();
  return publish(w, found(row, "Customer"));
}

export async function updateCustomer(w: Write, id: string, patch: Partial<CustomerInput>): Promise<CustomerRow> {
  await lockCustomers(w);
  await assertUnused(w, patch, id);
  const [row] = await w.tx
    .update(c)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(c.workspaceId, w.workspaceId), eq(c.id, id)))
    .returning();
  return publish(w, found(row, "Customer"));
}

/**
 * Finds or creates the customer behind a report from a website. Nobody checked the claim, so it can only add what
 * HELIX does not know yet: it never changes a name, address or plan already on record. Null means anonymous.
 */
export async function matchCustomer(w: Write, claim: FeedbackSubmission["user"]): Promise<CustomerRow | null> {
  const text = (value: string | null | undefined) => value?.replaceAll("\0", "").trim() || null;
  const externalId = text(claim?.externalId);
  const claimed = text(claim?.email);
  const email = claimed && isEmail(claimed) ? claimed : null;
  if (!externalId && !email) return null;
  const name = text(claim?.name);
  const details = { externalId, email, company: text(claim?.company), plan: text(claim?.plan) };

  await lockCustomers(w);
  const find = async (match: SQL) =>
    (
      await w.tx
        .select()
        .from(c)
        .where(and(eq(c.workspaceId, w.workspaceId), match))
        .orderBy(asc(c.createdAt), asc(c.id))
        .limit(1)
    )[0];
  const byId = externalId ? await find(eq(c.externalId, externalId)) : undefined;
  const known = byId ?? (email ? await find(sql`lower(${c.email}) = ${email.toLowerCase()}`) : undefined);
  if (!known) return insertCustomer(w, { ...details, name: name ?? email ?? (externalId as string) });

  const missing: Partial<CustomerInput> = {};
  // Ids can be guessed, and replies go to the address. So an address only comes with a customer HELIX first hears of.
  for (const [field, value] of Object.entries(details) as [keyof typeof details, string | null][])
    if (value && !known[field] && !(byId && field === "email")) missing[field] = value;
  // A customer first seen without a name is listed under their address or id until a name arrives.
  if (name && (known.name === known.email || known.name === known.externalId)) missing.name = name;
  if (Object.keys(missing).length === 0) return known;
  const [row] = await w.tx
    .update(c)
    .set({ ...missing, updatedAt: new Date() })
    .where(eq(c.id, known.id))
    .returning();
  return publish(w, found(row, "Customer"));
}

const mentions = (text: SQL, values: (string | null)[]) =>
  or(...values.flatMap((value) => (value ? [sql`position(${value} in ${text}) > 0`] : [])));

/** Removes addresses, and this customer's own name and id, from text that stays behind: here, or inside Postgres. */
function eraser(customer: CustomerRow) {
  const own = [customer.email, customer.externalId, customer.name]
    .filter((value): value is string => value !== null && value.length > 2)
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(own.map((value) => `(?<![\\p{L}\\p{N}])(?:${value})(?![\\p{L}\\p{N}])`).join("|"), "gu");
  const emails = new RegExp(EMAIL_IN_TEXT, "g");
  const inSql = [...own.map((value) => `(?<![[:alnum:]])(?:${value})(?![[:alnum:]])`), EMAIL_IN_TEXT].join("|");
  // Enough to know them by where nothing else leads to them. A first name alone could be anybody's.
  const telling = [customer.email, customer.name.trim().includes(" ") ? customer.name : null].filter(
    (value): value is string => Boolean(value),
  );
  return {
    names: (text: SQL) => mentions(text, telling) ?? sql`false`,
    erase: (text: string) => (own.length ? text.replace(pattern, REMOVED) : text).replace(emails, REMOVED),
    erased: (text: SQL | PgColumn) => sql<string>`regexp_replace(${text}, ${inSql}, ${REMOVED}, 'g')`,
    /** Only inside the texts of a JSON value. A customer whose id is "200" or "title" must not change its shape. */
    erasedJson: (json: PgColumn) => sql`erase_in_json(${json}, ${inSql}, ${REMOVED})`,
  };
}

/**
 * Erases a customer. What they reported stays as plain text without a person attached; everything that could identify
 * them goes, including the copies in activity, queued jobs, webhook payloads and the log clients catch up from.
 */
export async function eraseCustomer(w: Write, id: string): Promise<void> {
  const { tx, workspaceId } = w;
  const s = schema;
  await lockCustomers(w);
  const customer = await getCustomer(w, id);
  const { erase, erased, erasedJson, names } = eraser(customer);
  const now = new Date();

  // The order every write uses: runs, then reports, then issues.
  const theirIssues = tx
    .select({ id: s.issues.id })
    .from(s.issues)
    .where(
      and(
        eq(s.issues.workspaceId, workspaceId),
        or(
          sql`${s.issues.reporter}->>'id' = ${id}`,
          inArray(
            s.issues.id,
            tx
              .select({ id: s.feedback.issueId })
              .from(s.feedback)
              .where(and(eq(s.feedback.workspaceId, workspaceId), eq(s.feedback.customerId, id))),
          ),
        ),
      ),
    );
  await tx
    .select({ id: s.executions.id })
    .from(s.executions)
    .where(and(eq(s.executions.workspaceId, workspaceId), inArray(s.executions.issueId, theirIssues)))
    .orderBy(asc(s.executions.id))
    .for("update");
  const reports = await tx
    .select()
    .from(s.feedback)
    .where(and(eq(s.feedback.workspaceId, workspaceId), eq(s.feedback.customerId, id)))
    .orderBy(asc(s.feedback.id))
    .for("update");
  const reportIds = reports.map((row) => row.id);
  const recordings = await tx
    .select({ id: s.recordings.id })
    .from(s.recordings)
    .where(
      and(
        eq(s.recordings.workspaceId, workspaceId),
        or(
          eq(s.recordings.customerId, id),
          inArray(
            s.recordings.id,
            reports.flatMap((row) => row.recordingId ?? []),
          ),
        ),
      ),
    );
  await deleteRecordings(
    w,
    recordings.map((row) => row.id),
  );
  await deleteAttachments(w, "feedback", reportIds);
  await tx
    .delete(s.diagnostics)
    .where(and(eq(s.diagnostics.workspaceId, workspaceId), inArray(s.diagnostics.feedbackId, reportIds)));
  for (const report of reports) {
    const body = erase(report.body);
    const [row] = await tx
      .update(s.feedback)
      .set({
        customerId: null,
        title: erase(report.title),
        body,
        excerpt: excerpt(body),
        environmentInfo: null,
        customFields: {},
        attachmentCount: 0,
        updatedAt: now,
      })
      .where(eq(s.feedback.id, report.id))
      .returning();
    const kept = found(row, "Feedback");
    w.upsert("feedback", toFeedback(kept));
    await w.index({ type: "feedback", id: kept.id, title: kept.title, body: kept.body });
  }

  // Issues made from their reports quote them, whoever is named as the reporter.
  const reported = reports.flatMap((row) => row.issueId ?? []);
  const issues = await tx
    .select()
    .from(s.issues)
    .where(
      and(
        eq(s.issues.workspaceId, workspaceId),
        or(sql`${s.issues.reporter}->>'id' = ${id}`, inArray(s.issues.id, reported)),
      ),
    )
    .orderBy(asc(s.issues.id))
    .for("update");
  const nobody: Actor = { type: "customer", id: null, name: "Deleted customer" };
  for (const issue of issues) {
    const description = erase(issue.description);
    const isTheirs = issue.reporter.id === id;
    const [row] = await tx
      .update(s.issues)
      .set({
        ...(isTheirs ? { reporter: nobody, environmentInfo: null } : {}),
        title: erase(issue.title),
        description,
        excerpt: excerpt(description),
      })
      .where(eq(s.issues.id, issue.id))
      .returning();
    const kept = found(row, "Issue");
    w.upsert("issues", toIssue(kept));
    await w.index({
      type: "issue",
      id: kept.id,
      title: `${kept.identifier} ${kept.title}`,
      body: plainText(kept.description),
    });
  }

  const aftermath = await eraseFromWork(
    w,
    issues.map((row) => row.id),
    reportIds,
    { erased, erasedJson, names },
  );
  const gone = await deletedIssues(w, reportIds);
  // Their earlier copies leave the log below, so clients that are behind have to be told once more.
  for (const issueId of gone) w.remove("issues", issueId);

  const links = await tx
    .delete(s.links)
    .where(
      and(
        eq(s.links.workspaceId, workspaceId),
        or(
          and(eq(s.links.sourceType, "customer"), eq(s.links.sourceId, id)),
          and(eq(s.links.targetType, "customer"), eq(s.links.targetId, id)),
        ),
      ),
    )
    .returning();
  for (const link of links) w.remove("links", link.id);

  const touched = [id, ...reportIds, ...issues.map((row) => row.id), ...aftermath, ...gone];
  await tx
    .update(s.activity)
    .set({ actor: nobody })
    .where(and(eq(s.activity.workspaceId, workspaceId), sql`${s.activity.actor}->>'id' = ${id}`));
  await tx
    .update(s.activity)
    .set({ data: erasedJson(s.activity.data) })
    .where(
      and(
        eq(s.activity.workspaceId, workspaceId),
        or(
          inArray(s.activity.subjectId, touched),
          // The history of other objects quotes the title of what they were linked to.
          sql`exists (select 1 from jsonb_path_query(${s.activity.data}, '$.** ? (@.type() == "string")') value
            where value #>> '{}' in ${touched})`,
        ),
      ),
    );
  await tx
    .update(s.auditLog)
    .set({ data: erasedJson(s.auditLog.data) })
    .where(and(eq(s.auditLog.workspaceId, workspaceId), inArray(s.auditLog.targetId, touched)));
  const notifications = await tx
    .update(s.notifications)
    .set({
      title: erased(s.notifications.title),
      body: erased(s.notifications.body),
      actor: sql`case when ${s.notifications.actor}->>'id' = ${id} then ${JSON.stringify(nobody)}::jsonb else ${s.notifications.actor} end`,
    })
    .where(
      and(
        eq(s.notifications.workspaceId, workspaceId),
        or(inArray(s.notifications.subjectId, touched), sql`${s.notifications.actor}->>'id' = ${id}`),
      ),
    )
    .returning();
  for (const row of notifications)
    w.personalChange(row.userId, { collection: "notifications", op: "upsert", id: row.id, data: toNotification(row) });
  const jobText = sql`${s.jobs.payload}::text`;
  await tx.delete(s.jobs).where(
    and(
      eq(s.jobs.workspaceId, workspaceId),
      or(
        and(ne(s.jobs.state, "running"), mentions(jobText, [id, customer.email])),
        // What is done is only kept to look at, and may quote the objects named here.
        and(inArray(s.jobs.state, ["done", "failed"]), mentions(jobText, touched)),
      ),
    ),
  );
  // Work still to be done about these objects goes ahead, without the names.
  await tx
    .update(s.jobs)
    .set({ payload: erasedJson(s.jobs.payload) })
    .where(and(eq(s.jobs.workspaceId, workspaceId), mentions(jobText, touched)));
  await tx
    .delete(s.webhookDeliveries)
    .where(
      and(
        eq(s.webhookDeliveries.workspaceId, workspaceId),
        mentions(sql`${s.webhookDeliveries.payload}::text`, [customer.email, ...touched]),
      ),
    );
  // This write publishes the final state of every object named here, so a client catching up needs no earlier one.
  await w.forgetSent([...touched, ...notifications.map((row) => row.id)]);

  await w.index({ type: "customer", id, title: "", body: "" });
  await tx.delete(c).where(and(eq(c.workspaceId, workspaceId), eq(c.id, id)));
  w.remove("customers", id);
  await w.audit(
    "customer.erased",
    { type: "customer", id },
    { feedback: reports.length, recordings: recordings.length },
  );
}

/** Issues that quoted these reports and were deleted since. Only the history of the reports still knows about them. */
async function deletedIssues(w: Write, reportIds: string[]): Promise<string[]> {
  const { activity: a, issues: i } = schema;
  const issueId = sql<string>`${a.data}->>'issueId'`;
  const rows = await w.tx
    .selectDistinct({ id: issueId })
    .from(a)
    .leftJoin(i, sql`${i.id} = ${issueId}`)
    .where(
      and(
        eq(a.workspaceId, w.workspaceId),
        eq(a.subjectType, "feedback"),
        inArray(a.subjectId, reportIds),
        sql`${issueId} is not null`,
        isNull(i.id),
      ),
    );
  return rows.map((row) => row.id);
}

/**
 * Removes a customer from what was written about their issues: comments, agent runs with their logs, and pull requests.
 * Returns the ids of the objects clients have copies of.
 */
async function eraseFromWork(
  w: Write,
  issueIds: string[],
  reportIds: string[],
  { erased, erasedJson, names }: Pick<ReturnType<typeof eraser>, "erased" | "erasedJson" | "names">,
): Promise<string[]> {
  const { tx, workspaceId } = w;
  const {
    attachments: a,
    comments: m,
    executions: x,
    executionEvents: e,
    verifications: v,
    pullRequests: p,
    searchDocuments: d,
  } = schema;
  const runs = await tx
    .update(x)
    .set({
      prompt: erased(x.prompt),
      instructions: erased(x.instructions),
      agentSummary: erased(x.agentSummary),
      failureDetail: erased(x.failureDetail),
      commits: erasedJson(x.commits),
    })
    .where(and(eq(x.workspaceId, workspaceId), inArray(x.issueId, issueIds)))
    .returning();
  for (const run of runs) w.upsert("executions", toExecution(run));
  const runIds = runs.map((run) => run.id);
  await tx
    .update(e)
    .set({ title: erased(e.title), detail: erased(e.detail), data: erasedJson(e.data) })
    .where(and(eq(e.workspaceId, workspaceId), inArray(e.executionId, runIds)));
  await tx
    .update(v)
    .set({ summary: erased(v.summary), checks: erasedJson(v.checks) })
    .where(and(eq(v.workspaceId, workspaceId), inArray(v.executionId, runIds)));
  const pullRequests = await tx
    .update(p)
    .set({ title: erased(p.title), body: erased(p.body), commits: erasedJson(p.commits) })
    .where(
      and(
        eq(p.workspaceId, workspaceId),
        or(
          inArray(p.issueId, issueIds),
          // Its issue may have been deleted, and then only the text says whom it was for.
          and(isNull(p.issueId), names(sql`concat_ws(' ', ${p.title}, ${p.body}, ${p.commits}::text)`)),
        ),
      ),
    )
    .returning();
  for (const pullRequest of pullRequests) w.upsert("pullRequests", toPullRequest(pullRequest));
  const subjects = [...issueIds, ...reportIds, ...runIds, ...pullRequests.map((row) => row.id)];
  await tx
    .update(m)
    .set({ body: erased(m.body) })
    .where(and(eq(m.workspaceId, workspaceId), inArray(m.subjectId, subjects)));
  const commentIds = tx
    .select({ id: m.id })
    .from(m)
    .where(and(eq(m.workspaceId, workspaceId), inArray(m.subjectId, subjects)));
  await tx
    .update(a)
    .set({ filename: erased(a.filename) })
    .where(and(eq(a.workspaceId, workspaceId), or(inArray(a.subjectId, subjects), inArray(a.subjectId, commentIds))));
  // Everything that can be found by these texts, whether it is one of these objects or belongs to one.
  await tx
    .update(d)
    .set({ title: erased(d.title), body: erased(d.body) })
    .where(and(eq(d.workspaceId, workspaceId), or(inArray(d.id, subjects), inArray(d.parentId, subjects))));
  return [...runIds, ...pullRequests.map((row) => row.id)];
}
