import {
  type AuditEntry,
  EVIDENCE_LABEL,
  type EvidenceLevel,
  OBJECT_TYPES,
  type ObjectRef,
  type ObjectType,
} from "@helix/contracts";
import { plural } from "@/lib/format.ts";

type Data = Record<string, unknown>;
type Change = { from: unknown; to: unknown };
const text = (value: unknown, fallback = "") => (typeof value === "string" && value ? value : fallback);
const count = (value: unknown) => (typeof value === "number" ? value : 0);
const article = (word: string) => (/^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`);

/**
 * "Tomás … made Priya an admin." The object stands apart, so the screen can link it while it still exists.
 * Without an object the sentence is `before` alone.
 */
export interface AuditSentence {
  before: string;
  /** What it was called at the time. */
  object?: string;
  after?: string;
}
type Describe = (data: Data) => AuditSentence;

const named =
  (before: string, fallback: string): Describe =>
  (data) => ({ before, object: text(data.name, fallback) });
const INTEGRATION: Record<string, string> = { github: "GitHub", email: "the email server", ai: "the AI provider" };
const connection =
  (before: string, after?: string): Describe =>
  (data) => ({ before, object: INTEGRATION[text(data.kind)] ?? "a connection", ...(after ? { after } : {}) });
const RETENTION_WORDS: Record<string, string> = {
  recordingsDays: "session recordings",
  diagnosticsDays: "diagnostics",
  executionLogsDays: "run logs",
  auditDays: "the audit log",
};

function workspaceChanges(changes: Record<string, Change>): string {
  const parts: string[] = [];
  if (changes.name) parts.push(`renamed the workspace to ${text(changes.name.to, "something else")}`);
  const from = (changes.settings?.from ?? {}) as Data;
  const to = (changes.settings?.to ?? {}) as Data;
  const switched = (key: string, on: string, off: string) => {
    if (from[key] !== to[key]) parts.push(to[key] ? on : off);
  };
  if (changes.settings) {
    switched("syncIssueStatus", "let runs move their issues", "stopped runs from moving their issues");
    switched(
      "requirePassingChecks",
      "asked for a confirmation before approving while checks have not passed",
      "allowed approving without a confirmation while checks have not passed",
    );
    const before = (from.retention ?? {}) as Data;
    const after = (to.retention ?? {}) as Data;
    for (const [key, words] of Object.entries(RETENTION_WORDS))
      if (before[key] !== after[key])
        parts.push(`set ${words} to be kept for ${plural(count(after[key]), "day")} instead of ${count(before[key])}`);
  }
  if (parts.length === 0) return "changed the workspace settings";
  const last = parts.pop();
  return parts.length > 0 ? `${parts.join(", ")} and ${last}` : (last ?? "");
}
function memberChanges(changes: Record<string, Change>): AuditSentence {
  const active = changes.active?.to;
  const role = text(changes.role?.to);
  if (active === false) return { before: "deactivated", object: "a member" };
  if (active === true) return { before: "let", object: "a member", after: role ? `back in as ${role}` : "back in" };
  return { before: "made", object: "a member", after: role ? article(role) : "a different role" };
}

const ACTIONS: Record<string, Describe> = {
  "auth.signed_in": () => ({ before: "signed in" }),
  "auth.password_changed": () => ({ before: "changed their password" }),
  "auth.password_link_emailed": () => ({ before: "emailed a link to choose a new password to", object: "a member" }),
  "auth.password_reset": () => ({ before: "chose a new password with a link" }),
  "auth.profile_changed": ({ changes }) => {
    const { name, email } = (changes ?? {}) as Record<string, Change>;
    const parts = [name && `their name to ${text(name.to)}`, email && `their email to ${text(email.to)}`];
    return { before: `changed ${parts.filter(Boolean).join(" and ")}` };
  },
  "auth.session_ended": () => ({ before: "signed one of their other browsers out" }),
  "member.joined": ({ role }) => ({
    before: "added",
    object: "someone",
    after: `as ${text(role, "member")}, by invitation`,
  }),
  "member.updated": ({ changes }) => memberChanges((changes ?? {}) as Record<string, Change>),
  "member.password_link_created": ({ onServer }) => ({
    before: "made a link to choose a new password for",
    object: "a member",
    after: onServer ? "with the command on the server" : "",
  }),
  "invite.created": ({ email, role }) => ({
    before: "invited",
    object: text(email, "someone"),
    after: `as ${text(role, "member")}`,
  }),
  "invite.revoked": ({ email }) => ({ before: "withdrew the invitation for", object: text(email, "someone") }),
  "token.created": named("created the API token", "without a name"),
  "token.revoked": ({ kind, name }) => ({
    before: kind === "runner" ? "revoked the runner token" : "revoked the API token",
    object: text(name, "without a name"),
  }),
  "workspace.created": named("created the workspace", "without a name"),
  "workspace.updated": ({ changes }) => ({ before: workspaceChanges((changes ?? {}) as Record<string, Change>) }),
  // The recorded size is that of the compressed file, which is not the size people see after downloading it.
  "workspace.exported": () => ({ before: "exported the whole workspace" }),
  "label.deleted": ({ name, issues }) => ({
    before: "deleted the label",
    object: text(name, "without a name"),
    after: count(issues) > 0 ? `and took it off ${plural(count(issues), "issue")}` : "",
  }),
  "recording.deleted": () => ({ before: "deleted a session recording" }),
  "customer.erased": ({ feedback, recordings }) => ({
    before: `erased a customer, with ${plural(count(recordings), "recording")} and the personal data in ${plural(count(feedback), "report")}`,
  }),
  "issue.deleted": ({ identifier, title }) => ({
    before: "deleted the issue",
    object: [text(identifier), text(title)].filter(Boolean).join(" ") || "without a title",
  }),
  "agent.created": named("added the agent", "without a name"),
  "agent.updated": named("changed the agent", "without a name"),
  "agent.deleted": named("deleted the agent", "without a name"),
  "runner.created": named("added the runner", "without a name"),
  "runner.removed": named("removed the runner", "without a name"),
  "repository.linked": named("linked the repository", "without a name"),
  "repository.updated": named("changed the repository", "settings"),
  "repository.unlinked": named("unlinked the repository", "without a name"),
  "application.connected": named("connected the application", "without a name"),
  "application.updated": named("changed the application", "settings"),
  "application.key_rotated": (data) => ({ ...named("replaced the key of", "an application")(data) }),
  "application.disconnected": named("disconnected the application", "without a name"),
  "automation.created": named("created the automation", "without a name"),
  "automation.updated": ({ name, changed, enabled }) => ({
    before:
      Array.isArray(changed) && changed.length === 1 && changed[0] === "enabled"
        ? `turned ${enabled ? "on" : "off"} the automation`
        : "changed the automation",
    object: text(name, "without a name"),
  }),
  "automation.deleted": named("deleted the automation", "without a name"),
  "integration.connected": connection("connected"),
  "integration.updated": connection("changed the connection to"),
  "integration.checked": ({ kind, status }) => ({
    ...connection("checked the connection to")({ kind }),
    after: status === "connected" ? "and it works" : "and it does not work",
  }),
  "integration.disconnected": connection("disconnected"),
  "webhook.created": ({ host }) => ({ before: "added a webhook to", object: text(host, "an address") }),
  "webhook.updated": ({ host }) => ({ before: "changed the webhook to", object: text(host, "an address") }),
  "webhook.deleted": ({ host }) => ({ before: "deleted the webhook to", object: text(host, "an address") }),
  "webhook.disabled": ({ host, failures }) => ({
    before: "turned off the webhook to",
    object: text(host, "an address"),
    after: `after ${plural(count(failures), "failed delivery", "failed deliveries")}`,
  }),
  "execution.dispatched": ({ agent, issue }) => ({
    before: `sent ${text(agent, "an agent")} to work on ${text(issue, "an issue")} in`,
    object: "a run",
  }),
  "execution.pause": () => ({ before: "paused", object: "a run" }),
  "execution.resume": () => ({ before: "resumed", object: "a run" }),
  "execution.cancel": () => ({ before: "canceled", object: "a run" }),
  "execution.reverify": () => ({ before: "asked for the checks to run again on", object: "a run" }),
  "execution.evidence": ({ level, status }) => ({
    before: "recorded evidence on",
    object: "a run",
    after: `(${EVIDENCE_LABEL[text(level) as EvidenceLevel]?.toLowerCase() ?? "unknown"}: ${text(status, "unknown")})`,
  }),
  "execution.reviewed": ({ decision, overrodeFailingChecks }) => ({
    before:
      { approved: "approved", rejected: "rejected", changes_requested: "asked for changes in" }[text(decision)] ??
      "reviewed",
    object: "a run",
    after: overrodeFailingChecks ? "although its checks had not passed" : "",
  }),
  "execution.delivered": ({ agentMayPush }) => ({
    before: "asked HELIX to push the approved commit of",
    object: "a run",
    after: agentMayPush === false ? "whose agent was not allowed to push" : "",
  }),
  "pull_request.opened": ({ draft }) => ({ before: draft ? "opened the draft" : "opened", object: "a pull request" }),
  "pull_request.merge_requested": ({ method }) => ({
    before: "asked to merge",
    object: "a pull request",
    after: text(method) ? `(${text(method)})` : "",
  }),
  "pull_request.merged": () => ({ before: "merged", object: "a pull request" }),
};

/** In words. An action this version does not know is still shown, by its own name. */
export function describeAudit(entry: Pick<AuditEntry, "action" | "data">): AuditSentence {
  const describe = ACTIONS[entry.action];
  if (describe) return describe(entry.data);
  const [subject = "", verb = ""] = entry.action.split(".");
  return { before: `${verb.replaceAll("_", " ")} ${subject.replaceAll("_", " ")}`.trim() };
}
export const auditTarget = (entry: Pick<AuditEntry, "targetType" | "targetId">): ObjectRef | null =>
  entry.targetId && (OBJECT_TYPES as readonly string[]).includes(entry.targetType ?? "")
    ? { type: entry.targetType as ObjectType, id: entry.targetId }
    : null;

export const AUDIT_TOPICS = {
  access: "Sign-in, members and tokens",
  runs: "Runs, agents and pull requests",
  setup: "Settings and connections",
  removed: "Deletions and exports",
} as const;
export type AuditTopic = keyof typeof AUDIT_TOPICS;
const SUBJECTS: Record<Exclude<AuditTopic, "removed">, readonly string[]> = {
  access: ["auth", "member", "invite", "token"],
  runs: ["execution", "pull_request", "agent", "runner"],
  setup: ["workspace", "repository", "application", "integration", "webhook", "automation", "label"],
};
export const inTopic = (action: string, topic: AuditTopic) =>
  topic === "removed"
    ? /\.(deleted|erased|removed|revoked|unlinked|disconnected|exported)$/.test(action)
    : SUBJECTS[topic].includes(action.split(".")[0] ?? "");

export interface AuditFilter {
  who: string | null;
  topic: AuditTopic | null;
  query: string;
}
export function matchesAudit(entry: AuditEntry, filter: AuditFilter): boolean {
  if (filter.who && entry.actor.id !== filter.who) return false;
  if (filter.topic && !inTopic(entry.action, filter.topic)) return false;
  const words = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const { before, object = "", after = "" } = describeAudit(entry);
  const all = `${entry.actor.name} ${before} ${object} ${after} ${entry.action} ${entry.ip ?? ""} ${JSON.stringify(entry.data)}`;
  const haystack = all.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/** What was recorded, flattened to names and values. */
export function auditDetails(data: Data): [name: string, value: string][] {
  const rows: [string, string][] = [];
  const show = (value: unknown): string =>
    value === null || value === undefined || value === ""
      ? "none"
      : value === true
        ? "yes"
        : value === false
          ? "no"
          : Array.isArray(value)
            ? value.map(show).join(", ") || "none"
            : typeof value === "object"
              ? JSON.stringify(value)
              : String(value);
  const isChange = (value: object): value is Change => "from" in value && "to" in value;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const plain = (value: unknown): value is Data => typeof value === "object" && value !== null && !Array.isArray(value);
  const walk = (value: Data, path: string[]) => {
    for (const [key, item] of Object.entries(value)) {
      const name = [...path, words(key)];
      if (!plain(item)) rows.push([name.join(", "), show(item)]);
      else if (!isChange(item)) walk(item, name);
      else if (plain(item.from) && plain(item.to)) {
        const from = item.from;
        const to = item.to;
        const changed = Object.keys({ ...from, ...to }).filter((each) => !same(from[each], to[each]));
        walk(Object.fromEntries(changed.map((each) => [each, { from: from[each], to: to[each] }])), name);
      } else rows.push([name.join(", "), `${show(item.from)} → ${show(item.to)}`]);
    }
  };
  walk("changes" in data && plain(data.changes) ? { ...data.changes, ...omit(data, "changes") } : data, []);
  return rows;
}
const omit = (data: Data, key: string) => Object.fromEntries(Object.entries(data).filter(([name]) => name !== key));
/** "maxCostUsd" to "max cost usd". */
const words = (key: string) =>
  key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .toLowerCase();
