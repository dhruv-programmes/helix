import { gzipSync } from "node:zlib";
import { type EnvironmentInfo, excerpt, type FeedbackKind, type FeedbackSource } from "@helix/contracts";
import { customerActor } from "../../services/customers.ts";
import { feedbackTitle } from "../../services/feedback.ts";
import { type Blob, chunkKey, splitRecording } from "../../services/images.ts";
import { ERRORS } from "./errors.ts";
import { LOOSE, REPORTS, type Report } from "./feedback.ts";
import type { LabelName, ProjectKey } from "./people.ts";
import { SHOP_ORIGIN } from "./people.ts";
import { recordCheckout } from "./recording.ts";
import type { Row } from "./rows.ts";
import {
  addActivity,
  addNotification,
  addToSearch,
  ago,
  between,
  type DemoIssue,
  later,
  MINUTE,
  touch,
  type World,
} from "./world.ts";

const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RECORDINGS_KEPT_DAYS = 30;
/** The issue whose reports come with a recorded visit, and how many of the latest do. */
const RECORDED = { issue: "pay-button", count: 5 };

type Device = Pick<EnvironmentInfo, "browser" | "os" | "device" | "viewport" | "locale">;
const DESKTOPS: Device[] = [
  { browser: "Chrome 143", os: "Windows 11", device: "Desktop", viewport: "1280x800", locale: "en-GB" },
  { browser: "Firefox 146", os: "Windows 11", device: "Desktop", viewport: "1440x900", locale: "en-GB" },
  { browser: "Safari 26", os: "macOS 26", device: "Desktop", viewport: "1512x860", locale: "en-GB" },
  { browser: "Edge 143", os: "Windows 11", device: "Desktop", viewport: "1366x768", locale: "de-DE" },
];
const PHONES: Device[] = [
  { browser: "Safari 26", os: "iOS 26", device: "Mobile", viewport: "390x844", locale: "en-GB" },
  { browser: "Chrome 143", os: "Android 16", device: "Mobile", viewport: "412x915", locale: "en-GB" },
];

const PAGES: Partial<Record<LabelName, string>> = {
  checkout: "/checkout",
  delivery: "/checkout",
  payments: "/checkout",
  search: "/search",
  trade: "/trade",
};

interface Incoming {
  from: string | null;
  text: string;
  project: ProjectKey;
  kind: FeedbackKind;
  source: FeedbackSource;
  at: Date;
  labels?: LabelName[];
  issue?: DemoIssue;
  dismissed?: true;
  recorded?: boolean;
}

/** Stores all feedback in the order it arrived. Returns the recordings to put into storage. */
export async function addFeedback(world: World): Promise<Blob[]> {
  const incoming = [...world.issues.values()].flatMap((issue) => reportsOn(world, issue));
  for (const { age, source, ...loose } of LOOSE)
    incoming.push({ ...loose, at: ago(world, age), source: source ?? defaultSource(loose.project) });
  incoming.sort((a, b) => a.at.getTime() - b.at.getTime());

  const blobs: Blob[] = [];
  for (const item of incoming) blobs.push(...(await store(world, item)));
  return blobs;
}

/** The shop and the app have a widget. Nobody meets the payments service directly, so people write an email. */
const defaultSource = (project: ProjectKey): FeedbackSource => (project === "PAY" ? "email" : "widget");

function reportsOn(world: World, issue: DemoIssue): Incoming[] {
  const { random } = world;
  const { seed, row } = issue;
  const reports = REPORTS[seed.slug] ?? [];
  // An issue the team wrote down itself was often preceded by the first complaints.
  const from = seed.by === "customer" ? row.createdAt : later(row.createdAt, -1.5 * DAY);
  const until = settlementOf(world, issue) ?? later(world.now, -20 * MINUTE);
  const arrive = ([, , source]: Report, i: number) => {
    if (i === 0 && seed.by === "customer") return later(row.createdAt, -random.between(12, 170) * MINUTE);
    const at = later(from, random.between(0.02, 0.97) * (until.getTime() - from.getTime()));
    // Nobody reports a problem while it is fixed.
    const calm = seed.reopened?.find(([fixed, back]) => at > ago(world, fixed) && at < ago(world, back));
    return calm ? later(ago(world, calm[1]), -random.between(1, 30) * MINUTE * (source ? 1 : 2)) : at;
  };
  const times = reports.map(arrive);
  // The latest reports are the ones with a recording: older recordings are deleted after a month.
  const latest = [...times].sort((a, b) => b.getTime() - a.getTime()).slice(0, RECORDED.count);
  return reports.map((report, i): Incoming => {
    const [name, text, source] = report;
    const at = times[i] as Date;
    return {
      from: name,
      text,
      source: source ?? defaultSource(seed.project),
      project: seed.project,
      kind: seed.type === "feature" ? "feature" : seed.type === "task" ? "general" : "bug",
      labels: seed.labels ?? [],
      issue,
      at,
      recorded: seed.slug === RECORDED.issue && !source && latest.includes(at),
    };
  });
}

/** Null while the issue is open, also when it was resolved before and came back. */
const settlementOf = (world: World, { seed }: DemoIssue) => (seed.done === undefined ? null : ago(world, seed.done));

async function store(world: World, item: Incoming): Promise<Blob[]> {
  const { rows, random, workspaceId, people, projects } = world;
  const { at, issue } = item;
  const project = projects[item.project];
  const widget = item.source === "widget";
  const customer = item.from === null ? null : world.customers.get(item.from);
  if (customer === undefined) throw new Error(`There is no customer called ${item.from}`);
  const actor = customerActor(customer);
  const id = random.id("feedback", at);
  const environmentInfo = widget ? environmentOf(world, item) : null;
  const applicationId = widget ? project.applicationId : null;

  const row: Row<"feedback"> & { status: string } = {
    id,
    workspaceId,
    projectId: project.id,
    applicationId,
    customerId: customer?.id ?? null,
    source: item.source,
    kind: item.kind,
    status: issue ? "linked" : item.dismissed ? "dismissed" : "new",
    title: feedbackTitle(item.text),
    excerpt: excerpt(item.text),
    body: item.text,
    issueId: issue?.row.id ?? null,
    environmentInfo,
    createdAt: at,
    updatedAt: at,
  };
  rows.feedback.push(row);
  addToSearch(world, at, { type: "feedback", id, title: row.title, body: item.text });
  const subject = { type: "feedback", id } as const;
  // What the team types in for someone is their own act.
  const by = item.source === "manual" ? people.hana : actor;
  addActivity(world, at, by, subject, project.id, "feedback.created", { kind: item.kind, source: item.source });
  const blobs = widget ? await attachDiagnostics(world, item, row) : [];

  if (item.dismissed) {
    const dismissedAt = between(world, at, later(at, random.between(1, 14) * HOUR));
    row.updatedAt = dismissedAt;
    addActivity(world, dismissedAt, people.hana, subject, project.id, "feedback.updated", {
      changes: { status: { from: "new", to: "dismissed" } },
    });
  }
  if (!issue) return blobs;

  const issueSubject = { type: "issue", id: issue.row.id } as const;
  const wasOrigin = at < issue.row.createdAt && issue.seed.by === "customer";
  if (wasOrigin) Object.assign(issue.row, { reporter: actor, environmentInfo });
  if (wasOrigin && environmentInfo) issue.row.environment ??= environmentInfo.environment;
  const settled = settlementOf(world, issue);
  const soon = later(at, random.between(0.3, 9) * HOUR);
  // Linked before the issue was settled, and after it existed.
  const known = later(issue.row.createdAt, wasOrigin ? 1000 : 2 * MINUTE);
  const linkedAt = wasOrigin
    ? known
    : between(world, known, settled ? new Date(Math.min(soon.getTime(), settled.getTime() - 5 * MINUTE)) : soon);
  row.updatedAt = linkedAt;
  addActivity(world, linkedAt, people.hana, issueSubject, issue.projectId, "issue.feedback_linked", { feedbackId: id });
  addActivity(world, linkedAt, people.hana, subject, project.id, "feedback.linked", {
    issueId: issue.row.id,
    identifier: issue.row.identifier,
  });
  touch(issue, linkedAt);
  if (!wasOrigin)
    addNotification(world, linkedAt, people.hana, [issue.row.assigneeId], {
      kind: "feedback",
      title: `${issue.row.identifier} has new customer feedback`,
      body: issue.row.title,
      subject: issueSubject,
    });

  if (settled && issue.seed.status === "resolved" && customer?.email && random.next() < 0.85) {
    const notifiedAt = between(world, linkedAt, later(settled, random.between(0.5, 20) * HOUR));
    Object.assign(row, { notifiedAt, updatedAt: notifiedAt });
    addActivity(world, notifiedAt, people.hana, subject, project.id, "feedback.customer_notified");
  }
  return blobs;
}

/** Each customer keeps their device. */
function environmentOf({ random, customers }: World, { from, project, labels, at }: Incoming): EnvironmentInfo {
  const position = from ? [...customers.keys()].indexOf(from) : random.int(0, 40);
  const phone = project === "APP" || position % 3 === 1;
  const devices = phone ? PHONES : DESKTOPS;
  const device = devices[Math.floor(position / 3) % devices.length] as Device;
  const page = labels?.map((label) => PAGES[label]).find(Boolean) ?? "/";
  // Both are released on Tuesdays.
  const released = new Date(at.getTime() - ((at.getUTCDay() + 5) % 7) * DAY).toISOString().slice(0, 10);
  return {
    environment: "production",
    release: `${project === "APP" ? "app" : "web"}-${released.replaceAll("-", ".")}`,
    url: project === "APP" ? null : `${SHOP_ORIGIN}${page}`,
    ...device,
    ...(project === "APP" ? { browser: null } : {}),
  };
}

/** The errors, console lines and requests around a report, and for the latest ones a recording of the visit. */
async function attachDiagnostics(world: World, item: Incoming, row: Row<"feedback">): Promise<Blob[]> {
  const { rows, random, workspaceId } = world;
  const { at, issue } = item;
  const seed = ERRORS.find((error) => error.issue && error.issue === issue?.seed.slug && !error.staging);
  const group = rows.errorGroups.find((other) => other.issueId === row.issueId && row.issueId);
  if (!seed || !group || seed.project !== item.project) return [];

  const attach = (diagnostics: Omit<Row<"diagnostics">, "id" | "workspaceId">[]) => {
    for (const diagnostic of diagnostics)
      rows.diagnostics.push({
        ...diagnostic,
        id: random.id("diagnostic", diagnostic.at),
        workspaceId,
        applicationId: row.applicationId,
        feedbackId: row.id,
        errorGroupId: diagnostic.kind === "exception" ? group.id : null,
      });
    row.errorCount = diagnostics.filter(({ level }) => level === "error").length;
    if (at > (group.lastSeenAt as Date)) group.lastSeenAt = at;
  };
  if (issue?.seed.slug !== RECORDED.issue) {
    const { type, message, stack } = seed;
    const failedAt = later(at, -random.between(15, 90) * 1000);
    attach([
      {
        kind: "exception",
        level: "error",
        message: `${type}: ${message}`,
        data: { type, stack, handled: false },
        at: failedAt,
      },
    ]);
    return [];
  }

  const info = row.environmentInfo as EnvironmentInfo;
  const startedAt = later(at, -random.between(45, 120) * 1000);
  const visit = recordCheckout(startedAt, random, info.device === "Mobile" ? "phone" : "desktop");
  attach(
    visit.diagnostics.map(({ offsetMs, ...diagnostic }) => ({
      ...diagnostic,
      at: later(startedAt, offsetMs),
      offsetMs: item.recorded ? offsetMs : null,
    })),
  );
  if (!item.recorded) return [];

  row.environmentInfo = { ...info, viewport: visit.viewport };
  const recording = await splitRecording(gzipSync(JSON.stringify(visit.events)), (url) => url);
  if (!recording) throw new Error("The recorded visit has no events");
  const id = random.id("recording", at);
  row.recordingId = id;
  for (const diagnostic of rows.diagnostics) if (diagnostic.feedbackId === row.id) diagnostic.recordingId = id;
  rows.recordings.push({
    id,
    workspaceId,
    projectId: row.projectId,
    applicationId: row.applicationId as string,
    customerId: row.customerId,
    startedAt,
    durationMs: recording.durationMs,
    sizeBytes: recording.chunks.reduce((sum, chunk) => sum + chunk.data.length, 0),
    chunkCount: recording.chunks.length,
    url: visit.url,
    environmentInfo: row.environmentInfo,
    expiresAt: later(at, RECORDINGS_KEPT_DAYS * DAY),
    createdAt: at,
  });
  return recording.chunks.map(({ data, startMs, endMs }, seq) => {
    const key = chunkKey(workspaceId, id, seq);
    rows.recordingChunks.push({ recordingId: id, seq, blobKey: key, startMs, endMs, sizeBytes: data.length });
    return { key, data, type: "application/gzip" };
  });
}
