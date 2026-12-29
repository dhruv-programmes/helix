import { createId, type EnvironmentInfo } from "@helix/contracts";
import { type Database, schema } from "@helix/db";
import { and, asc, desc, eq, gt, gte, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { sha256 } from "../kernel/crypto.ts";
import { conflict, found } from "../kernel/errors.ts";
import { toErrorGroup, toIssue } from "../kernel/serialize.ts";
import type { Write } from "../kernel/write.ts";
import { createIssue } from "./issues.ts";

/* Error groups: recognising the same error again, counting it, and noticing when it matters. */

type ErrorGroupRow = typeof schema.errorGroups.$inferSelect;
type ApplicationRow = typeof schema.applications.$inferSelect;

/** An exception from an application, already cleaned of credentials. */
export interface RecordedException {
  type: string;
  message: string;
  stack: string | null;
  at: Date;
  handled: boolean;
  environmentInfo: EnvironmentInfo | null;
  extra: Record<string, unknown>;
}

const g = schema.errorGroups;
const dg = schema.diagnostics;
const HOUR = 3600_000;

/* ── Fingerprint ── */

/** Replaces what differs between two occurrences of one error: addresses, ids, numbers and quoted values. */
export function normaliseMessage(message: string): string {
  return message
    .slice(0, 1000)
    .replace(/\b[a-z][\w+.-]{0,30}:\/\/[^\s"'<>)]+/gi, "<url>")
    .replace(/"[^"\n]*"|`[^`\n]*`|(?<!\w)'[^'\n]*'(?!\w)/g, "<text>")
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\b(?=\w*\d)(?=\w*[a-z])\w{8,}\b/gi, "<id>")
    .replace(/\d+(?:[.,]\d+)*/g, "<n>")
    .replace(/\s+/g, " ")
    .trim();
}

interface Frame {
  name: string;
  file: string;
  inApp: boolean;
}

/** A source path that stays the same across releases and hosts: no origin, query, content hash or line number. */
const sourceFile = (place: string) =>
  place
    .replace(/(?::\d+){1,2}$/, "")
    .replace(/[?#].*$/, "")
    .replace(/^[a-z][\w+.-]*:\/\/[^/]*/i, "")
    .replace(/[.-](?:[0-9a-f]{8,}|(?=[\w-]*[0-9A-Z])[\w-]{8})(?=\.\w)/g, "");

/** Reads V8 frames, "at name (file:1:2)", and Firefox and Safari frames, "name@file:1:2". */
function readFrames(stack: string): Frame[] {
  const frames: Frame[] = [];
  for (const line of stack.split("\n").slice(0, 60)) {
    const text = line.trim();
    if (text.length > 1000 || !/:\d+\)?$/.test(text)) continue;
    const match = text.endsWith(")")
      ? /^at (?:async |new )?(.+?) \((.+)\)$/.exec(text)
      : (/^at (?:async )?()(\S+)$/.exec(text) ?? /^([^@\s]*)@(\S+)$/.exec(text));
    const [, name, place] = match ?? [];
    if (!place) continue;
    frames.push({
      name: name || "?",
      file: sourceFile(place),
      inApp: !/node_modules|-extension:|^node:|<anonymous>/.test(place),
    });
  }
  return frames;
}

/** "TypeError: x is undefined". Some browsers and libraries already repeat the type in the message. */
const headline = ({ type, message }: Pick<RecordedException, "type" | "message">) =>
  message.startsWith(`${type}: `) ? message : `${type}: ${message}`;

export function describeException(exception: Pick<RecordedException, "type" | "message" | "stack">) {
  const text = headline(exception);
  const frames = readFrames(exception.stack ?? "");
  const own = frames.filter((frame) => frame.inApp);
  const top = (own.length > 0 ? own : frames).slice(0, 3).map((frame) => `${frame.name} (${frame.file})`);
  const line = text.split("\n", 1)[0] ?? text;
  return {
    fingerprint: sha256([normaliseMessage(text), ...top].join("\n")).slice(0, 32),
    title: line.length > 200 ? `${line.slice(0, 199)}…` : line,
    culprit: top[0]?.slice(0, 300) ?? null,
  };
}

/* ── Counting ── */

const hourOf = (time: number) => Math.floor(time / HOUR);

async function addToCounters(w: Write, group: ErrorGroupRow, times: Date[]): Promise<void> {
  const ec = schema.errorCounts;
  const perHour = new Map<number, number>();
  for (const time of times) perHour.set(hourOf(time.getTime()), (perHour.get(hourOf(time.getTime())) ?? 0) + 1);
  await w.tx
    .insert(ec)
    .values(
      [...perHour].map(([hour, count]) => ({
        workspaceId: w.workspaceId,
        errorGroupId: group.id,
        hour: new Date(hour * HOUR),
        count,
      })),
    )
    .onConflictDoUpdate({
      target: [ec.errorGroupId, ec.hour],
      set: { count: sql`${ec.count} + excluded.count` },
    });
}

/** Occurrences per hour over the `hours` hours up to and including the one `now` falls in. Keys count hours since 1970. */
async function hourlyCounts(
  on: Database,
  workspaceId: string,
  groupId: string,
  hours: number,
  now: number,
): Promise<Map<number, number>> {
  const ec = schema.errorCounts;
  const rows = await on
    .select({ hour: ec.hour, count: ec.count })
    .from(ec)
    .where(
      and(
        eq(ec.workspaceId, workspaceId),
        eq(ec.errorGroupId, groupId),
        gte(ec.hour, new Date((hourOf(now) - hours + 1) * HOUR)),
        lte(ec.hour, new Date(now)),
      ),
    );
  return new Map(rows.map((row) => [hourOf(row.hour.getTime()), row.count]));
}

/** Occurrences per UTC day, oldest first, with days without any included as zero. */
export async function dailyCounts(
  on: Database,
  workspaceId: string,
  groupId: string,
  days = 30,
  now = Date.now(),
): Promise<{ day: string; count: number }[]> {
  const day = (time: number) => new Date(time).toISOString().slice(0, 10);
  const totals = new Map(Array.from({ length: days }, (_, i) => [day(now - (days - 1 - i) * 24 * HOUR), 0]));
  for (const [hour, count] of await hourlyCounts(on, workspaceId, groupId, days * 24, now)) {
    const key = day(hour * HOUR);
    // The oldest hours fall on the day before the first one shown.
    if (totals.has(key)) totals.set(key, (totals.get(key) ?? 0) + count);
  }
  return [...totals].map(([key, count]) => ({ day: key, count }));
}

/* ── Recording ── */

/** Payload: { errorGroupId }. Publishes a group's new counts and looks for spikes and regressions. */
export const ERROR_GROUP_JOB = "error_group.review";
/** Occurrences within this time share one sync row, one spike check and one update of the linked issue. */
const COALESCE_MS = 2000;
const KEPT_OCCURRENCES = 100;

/**
 * Finds or creates the group of each exception and counts it. Returns group ids in the order of the input.
 * With `recount: false`, groups that already exist are only marked as seen: an exception attached to a report was
 * normally sent on its own when it happened.
 */
export async function groupExceptions(
  w: Write,
  application: ApplicationRow,
  exceptions: RecordedException[],
  options: { recount: boolean },
): Promise<string[]> {
  const described = exceptions.map((exception) => ({ exception, ...describeException(exception) }));
  const byFingerprint = new Map<string, typeof described>();
  for (const entry of described)
    byFingerprint.set(entry.fingerprint, [...(byFingerprint.get(entry.fingerprint) ?? []), entry]);
  const ids = new Map<string, string>();
  // One order for everyone, so two batches with the same errors cannot wait for each other.
  for (const [fingerprint, entries] of [...byFingerprint].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const sample = entries[0] as (typeof entries)[number];
    const times = entries.map((entry) => entry.exception.at).sort((a, b) => a.getTime() - b.getTime());
    const id = createId("errorGroup");
    const [row] = await w.tx
      .insert(g)
      .values({
        id,
        workspaceId: w.workspaceId,
        projectId: application.projectId,
        applicationId: application.id,
        fingerprint,
        title: sample.title,
        culprit: sample.culprit,
        count: entries.length,
        firstSeenAt: times[0],
        lastSeenAt: times.at(-1),
      })
      .onConflictDoUpdate({
        target: [g.applicationId, g.fingerprint],
        set: {
          ...(options.recount ? { count: sql`${g.count} + excluded.count` } : {}),
          lastSeenAt: sql`greatest(${g.lastSeenAt}, excluded.last_seen_at)`,
        },
      })
      .returning();
    const group = found(row, "Error");
    const created = group.id === id;
    ids.set(fingerprint, group.id);
    if (created || options.recount) await addToCounters(w, group, times);
    if (created) await announce(w, group, sample.exception.stack);
    await w.enqueue(
      ERROR_GROUP_JOB,
      { errorGroupId: group.id },
      { dedupeKey: `${ERROR_GROUP_JOB}:${group.id}`, runAt: new Date(Date.now() + COALESCE_MS) },
    );
  }
  return described.map((entry) => ids.get(entry.fingerprint) as string);
}

async function announce(w: Write, group: ErrorGroupRow, stack: string | null): Promise<void> {
  const subject = { type: "error_group" as const, id: group.id };
  const errorGroup = toErrorGroup(group);
  w.upsert("errorGroups", errorGroup);
  await w.index({ type: "error_group", id: group.id, title: group.title, body: stack ?? group.culprit ?? "" });
  await w.activity({
    subject,
    projectId: group.projectId,
    verb: "error_group.created",
    data: { title: group.title, culprit: group.culprit },
  });
  await w.event({ name: "error_group.created", subject, projectId: group.projectId, payload: { errorGroup } });
}

/** Counts exceptions an application sent as they happened, and keeps the latest of each as examples. */
export async function recordExceptions(
  w: Write,
  application: ApplicationRow,
  exceptions: RecordedException[],
): Promise<void> {
  const groupIds = await groupExceptions(w, application, exceptions, { recount: true });
  await w.tx.insert(dg).values(
    exceptions.map((exception, i) => ({
      id: createId("diagnostic"),
      workspaceId: w.workspaceId,
      applicationId: application.id,
      errorGroupId: groupIds[i],
      kind: "exception",
      level: "error",
      message: headline(exception),
      data: {
        type: exception.type,
        stack: exception.stack,
        handled: exception.handled,
        environment: exception.environmentInfo,
        extra: exception.extra,
      },
      at: exception.at,
    })),
  );
  for (const groupId of [...new Set(groupIds)].sort()) {
    // Occurrences inside a report belong to that report and do not count towards the limit.
    const surplus = w.tx
      .select({ id: dg.id })
      .from(dg)
      .where(
        and(
          eq(dg.workspaceId, w.workspaceId),
          eq(dg.errorGroupId, groupId),
          isNull(dg.feedbackId),
          isNull(dg.recordingId),
        ),
      )
      .orderBy(desc(dg.at), desc(dg.id))
      .offset(KEPT_OCCURRENCES);
    await w.tx.delete(dg).where(inArray(dg.id, surplus));
  }
}

/* ── Reviewing ── */

const SPIKE_MIN = 10;
const SPIKE_FACTOR = 5;
const SPIKE_QUIET_MS = 6 * HOUR;

/** Tells clients about new counts, then checks whether the error is spiking or came back after it was resolved. */
export async function reviewErrorGroup(w: Write, groupId: string, now = Date.now()): Promise<void> {
  const [group] = await w.tx
    .select()
    .from(g)
    .where(and(eq(g.workspaceId, w.workspaceId), eq(g.id, groupId)))
    .for("update");
  if (!group) return;
  w.upsert("errorGroups", toErrorGroup(group));
  const issue = group.issueId ? await refreshOccurrences(w, group.issueId) : null;
  if (group.ignoredAt) return;
  if (issue) await checkRegression(w, group, issue);
  await checkSpike(w, group, now);
}

const happened = (w: Write, subjectId: string, verb: string, after: Date) =>
  and(
    eq(schema.activity.workspaceId, w.workspaceId),
    eq(schema.activity.subjectId, subjectId),
    eq(schema.activity.verb, verb),
    gt(schema.activity.createdAt, after),
  );

/** The issue stays resolved: whether this is the same problem is for a person to decide. */
async function checkRegression(
  w: Write,
  group: ErrorGroupRow,
  issue: typeof schema.issues.$inferSelect,
): Promise<void> {
  if (issue.status !== "resolved" || !issue.resolvedAt || group.lastSeenAt <= issue.resolvedAt) return;
  const [told] = await w.tx
    .select({ id: schema.activity.id })
    .from(schema.activity)
    .where(
      and(
        happened(w, issue.id, "error_group.regressed", issue.resolvedAt),
        sql`${schema.activity.data}->>'errorGroupId' = ${group.id}`,
      ),
    )
    .limit(1);
  if (told) return;
  const subject = { type: "issue" as const, id: issue.id };
  await w.activity({
    subject,
    projectId: issue.projectId,
    verb: "error_group.regressed",
    data: { errorGroupId: group.id, title: group.title },
  });
  await w.notify([issue.assigneeId], {
    kind: "status",
    title: `${issue.identifier} is resolved, but its error happened again`,
    body: group.title,
    subject,
  });
}

async function checkSpike(w: Write, group: ErrorGroupRow, now: number): Promise<void> {
  const hours = await hourlyCounts(w.tx, w.workspaceId, group.id, 25, now);
  // Stored occurrences give the exact last 60 minutes, but at most KEPT_OCCURRENCES of them. Past that the counter of
  // the current hour is the larger of the two.
  const [recent] = await w.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(dg)
    .where(
      and(
        eq(dg.workspaceId, w.workspaceId),
        eq(dg.errorGroupId, group.id),
        isNull(dg.feedbackId),
        gt(dg.at, new Date(now - HOUR)),
      ),
    );
  const lastHour = Math.max(recent?.n ?? 0, hours.get(hourOf(now)) ?? 0);
  const total = [...hours.values()].reduce((sum, count) => sum + count, 0);
  const hourlyAverage = Math.max(0, total - lastHour) / 24;
  if (lastHour < SPIKE_MIN || lastHour <= hourlyAverage * SPIKE_FACTOR) return;
  const [told] = await w.tx
    .select({ id: schema.activity.id })
    .from(schema.activity)
    .where(happened(w, group.id, "error_group.spiked", new Date(now - SPIKE_QUIET_MS)))
    .limit(1);
  if (told) return;
  const subject = { type: "error_group" as const, id: group.id };
  const facts = { lastHour, hourlyAverage: Math.round(hourlyAverage * 10) / 10 };
  await w.activity({ subject, projectId: group.projectId, verb: "error_group.spiked", data: facts });
  await w.event({
    name: "error_group.spiked",
    subject,
    projectId: group.projectId,
    payload: { errorGroup: toErrorGroup(group), ...facts },
  });
}

/* ── Issues ── */

/** An issue's occurrence count is the sum over the errors linked to it. Returns the issue as it is now. */
async function refreshOccurrences(w: Write, issueId: string): Promise<typeof schema.issues.$inferSelect | null> {
  const total = sql`(select coalesce(sum(e.count), 0)::int from ${g} e where e.workspace_id = ${w.workspaceId} and e.issue_id = ${issueId})`;
  const own = and(eq(schema.issues.workspaceId, w.workspaceId), eq(schema.issues.id, issueId));
  const [changed] = await w.tx
    .update(schema.issues)
    .set({ occurrenceCount: total })
    .where(and(own, ne(schema.issues.occurrenceCount, total)))
    .returning();
  if (changed) {
    w.upsert("issues", toIssue(changed));
    return changed;
  }
  const [same] = await w.tx.select().from(schema.issues).where(own);
  return same ?? null;
}

async function lockErrorGroup(w: Write, id: string): Promise<ErrorGroupRow> {
  const [row] = await w.tx
    .select()
    .from(g)
    .where(and(eq(g.workspaceId, w.workspaceId), eq(g.id, id)))
    .for("update");
  return found(row, "Error");
}

export async function updateErrorGroup(
  w: Write,
  id: string,
  patch: { ignored?: boolean; issueId?: string | null },
): Promise<ErrorGroupRow> {
  const before = await lockErrorGroup(w, id);
  const issueId = patch.issueId === undefined ? before.issueId : patch.issueId;
  const ignored = patch.ignored ?? before.ignoredAt !== null;
  const moved = issueId !== before.issueId;
  if (!moved && ignored === (before.ignoredAt !== null)) return before;

  const affected = moved ? [before.issueId, issueId].filter((value): value is string => value !== null) : [];
  if (affected.length > 0) {
    const locked = await w.tx
      .select({ id: schema.issues.id })
      .from(schema.issues)
      .where(and(eq(schema.issues.workspaceId, w.workspaceId), inArray(schema.issues.id, affected)))
      .orderBy(asc(schema.issues.id))
      .for("update");
    if (issueId)
      found(
        locked.find((issue) => issue.id === issueId),
        "Issue",
      );
  }
  const [row] = await w.tx
    .update(g)
    .set({ issueId, ignoredAt: ignored ? (before.ignoredAt ?? new Date()) : null })
    .where(eq(g.id, before.id))
    .returning();
  const after = found(row, "Error");
  w.upsert("errorGroups", toErrorGroup(after));
  const subject = { type: "error_group" as const, id: after.id };
  if (ignored !== (before.ignoredAt !== null))
    await w.activity({
      subject,
      projectId: after.projectId,
      verb: ignored ? "error_group.ignored" : "error_group.unignored",
    });
  for (const affectedId of affected) {
    const issue = await refreshOccurrences(w, affectedId);
    if (!issue) continue;
    const linked = affectedId === issueId;
    await w.activity({
      subject: { type: "issue", id: affectedId },
      projectId: issue.projectId,
      verb: linked ? "issue.error_linked" : "issue.error_unlinked",
      data: { errorGroupId: after.id, title: after.title },
    });
    await w.activity({
      subject,
      projectId: after.projectId,
      verb: linked ? "error_group.linked" : "error_group.unlinked",
      data: { issueId: affectedId, identifier: issue.identifier },
    });
  }
  return after;
}

/** A fence longer than any run of backticks inside, so captured text cannot close it. */
function codeBlock(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}

/** Creates an issue from an error, with the stack of its latest occurrence. */
export async function convertErrorGroup(w: Write, id: string): Promise<typeof schema.issues.$inferSelect> {
  const group = await lockErrorGroup(w, id);
  if (group.issueId) throw conflict("This error already belongs to an issue");
  const [latest] = await w.tx
    .select()
    .from(dg)
    .where(and(eq(dg.workspaceId, w.workspaceId), eq(dg.errorGroupId, id)))
    .orderBy(desc(dg.at), desc(dg.id))
    .limit(1);
  const message = latest?.message ?? group.title;
  const stack = typeof latest?.data.stack === "string" ? latest.data.stack : "";
  // V8 stacks already start with the message.
  const trace = stack.startsWith(message) ? stack : `${message}\n${stack}`.trimEnd();
  const environmentInfo = (latest?.data.environment ?? null) as EnvironmentInfo | null;
  const times = group.count === 1 ? "once" : `${group.count} times`;
  const seen = `Seen ${times} between ${group.firstSeenAt.toISOString()} and ${group.lastSeenAt.toISOString()}.`;
  const created = await createIssue(w, {
    projectId: group.projectId,
    title: group.title,
    description: `${seen}\n\n${codeBlock(trace)}`,
    type: "bug",
    status: "triage",
    priority: "none",
    severity: null,
    assigneeId: null,
    labelIds: [],
    parentId: null,
    environment: environmentInfo?.environment?.slice(0, 60) ?? null,
    environmentInfo,
    dueDate: null,
    occurrenceCount: group.count,
  });
  await updateErrorGroup(w, id, { issueId: created.id });
  return created;
}
