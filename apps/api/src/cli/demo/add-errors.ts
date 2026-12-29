import { describeException } from "../../services/fingerprint.ts";
import { ERRORS, type ErrorSeed } from "./errors.ts";
import type { Random } from "./random.ts";
import { addActivity, addToSearch, ago, between, issueOf, later, MINUTE, touch, type World } from "./world.ts";

const HOUR = 60 * MINUTE;
/** What services/fingerprint.ts keeps of a group. */
const KEPT_OCCURRENCES = 100;

export function addErrors(world: World): void {
  const { rows, random, workspaceId, people } = world;
  for (const seed of ERRORS) {
    const { type, message, stack } = seed;
    const { fingerprint, title, culprit } = describeException({ type, message, stack });
    const times = occurrences(world, seed);
    const [firstSeenAt] = times;
    const lastSeenAt = times.at(-1);
    if (!firstSeenAt || !lastSeenAt) throw new Error(`${title} never happened`);
    const { id: projectId, applicationId: live } = world.projects[seed.project];
    const applicationId = seed.staging ? world.stagingId : live;
    const issue = seed.issue ? issueOf(world, seed.issue) : null;
    const id = random.id("errorGroup", firstSeenAt);
    const subject = { type: "error_group", id } as const;
    const ignoredAt = seed.ignored === undefined ? null : ago(world, seed.ignored);
    rows.errorGroups.push({
      id,
      workspaceId,
      projectId,
      applicationId,
      fingerprint,
      title,
      culprit,
      count: times.length,
      firstSeenAt,
      lastSeenAt,
      issueId: issue?.row.id ?? null,
      ignoredAt,
    });

    const perHour = new Map<number, number>();
    for (const time of times) {
      const hour = Math.floor(time.getTime() / HOUR);
      perHour.set(hour, (perHour.get(hour) ?? 0) + 1);
    }
    for (const [hour, count] of perHour)
      rows.errorCounts.push({ workspaceId, errorGroupId: id, hour: new Date(hour * HOUR), count });
    for (const at of times.slice(-KEPT_OCCURRENCES))
      rows.diagnostics.push({
        id: random.id("diagnostic", at),
        workspaceId,
        applicationId,
        errorGroupId: id,
        kind: "exception",
        level: "error",
        message: `${type}: ${message}`,
        data: { type, stack, handled: seed.handled ?? false, environment: null, extra: {} },
        at,
      });

    const { name = "" } = rows.applications.find((row) => row.id === applicationId) ?? {};
    const application = { type: "integration", id: applicationId, name } as const;
    addToSearch(world, lastSeenAt, { type: "error_group", id, title, body: stack });
    addActivity(world, firstSeenAt, application, subject, projectId, "error_group.created", { title, culprit });
    if (issue) {
      const known = new Date(Math.max(issue.row.createdAt.getTime(), firstSeenAt.getTime()));
      const linkedAt = between(world, known, later(known, random.between(5, 90) * MINUTE));
      const by = people[issue.seed.to ?? "hana"];
      addActivity(world, linkedAt, by, { type: "issue", id: issue.row.id }, issue.projectId, "issue.error_linked", {
        errorGroupId: id,
        title,
      });
      addActivity(world, linkedAt, by, subject, projectId, "error_group.linked", {
        issueId: issue.row.id,
        identifier: issue.row.identifier,
      });
      touch(issue, linkedAt);
    }
    if (ignoredAt) addActivity(world, ignoredAt, people.priya, subject, projectId, "error_group.ignored");
  }
}

/** When an error happened, oldest first: more often by day than at night, unless it belongs to one hour. */
function occurrences(world: World, { spans, hour }: ErrorSeed): Date[] {
  const { random } = world;
  const times: number[] = [];
  for (const [from, until, atStart, atEnd] of spans) {
    const start = ago(world, from).getTime();
    const end = ago(world, until).getTime();
    times.push(start);
    for (let time = start; time < end; time += HOUR) {
      const perDay = atStart + (atEnd - atStart) * ((time - start) / (end - start));
      const count = roughly(random, (perDay / 24) * weightOf(new Date(time).getUTCHours(), hour));
      for (let i = 0; i < count; i++) times.push(Math.min(end, time + random.next() * HOUR));
    }
  }
  return times.sort((a, b) => a - b).map((time) => new Date(Math.round(time)));
}

const roughly = (random: Random, expected: number) => Math.floor(expected + random.next());

function weightOf(hour: number, only: number | undefined): number {
  if (only !== undefined) return hour === only ? 24 : 0;
  return hour >= 7 && hour < 22 ? 1.45 : 0.25;
}
