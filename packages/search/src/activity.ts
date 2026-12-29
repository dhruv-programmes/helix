import { parseQuery } from "./grammar.ts";
import { normalize } from "./text.ts";

/**
 * Reads "maya approved", "who closed HEL-4" or "priya changed the priority to high" as a question about what happened.
 * The history itself stays in one table: this turns words into the verbs and data stored there, so that no entry has
 * to be written a second time as a sentence.
 */
export interface ActivityKind {
  /** As recorded, such as "issue.status_changed". */
  verb: string;
  /** What the data of the entry has to hold, such as ["changes", "priority", "to"]. */
  path?: readonly string[];
  /** The text to find there. Without it, anything will do. */
  value?: string;
}
export interface ActivityQuery {
  /** Null when only a person was named: everything they did. */
  kinds: readonly ActivityKind[] | null;
  actors: readonly string[];
  /** The words that name neither a person nor an action. They have to name what it was done to. */
  about: string;
}
export interface ActorName {
  key: string;
  name: string;
  /**
   * How much of the name has to be typed: any of the words for people, who go by either name, the beginning for
   * agents, and all of it for what is named like a sentence, such as the automation "Close old issues".
   */
  by: "word" | "start" | "whole";
}

const verbs = (...names: string[]): ActivityKind[] => names.map((verb) => ({ verb }));
const has = (path: readonly string[], value?: string) => (value === undefined ? { path } : { path, value });
const reviewed = (decision: string): ActivityKind[] =>
  ["execution.reviewed", "pull_request.reviewed"].map((verb) => ({ verb, ...has(["decision"], decision) }));
const movedTo = (status: string): ActivityKind[] => [{ verb: "issue.status_changed", ...has(["to"], status) }];
const changed = (field: string, to?: string): ActivityKind[] =>
  ["issue.updated", "feedback.updated", "project.updated"].map((verb) => ({
    verb,
    ...(to === undefined ? has(["changes", field]) : has(["changes", field, "to"], to)),
  }));

const CREATED = verbs("issue.created", "document.created", "project.created", "pull_request.opened");
const LINKED = verbs(
  "feedback.linked",
  "error_group.linked",
  "issue.feedback_linked",
  "issue.error_linked",
  "link.added",
  "repository.linked",
);
const UNLINKED = verbs(
  "feedback.unlinked",
  "error_group.unlinked",
  "issue.feedback_unlinked",
  "issue.error_unlinked",
  "link.removed",
  "repository.unlinked",
);
const ATTACHED = verbs("issue.file_attached", "feedback.file_attached", "document.file_attached");
const STATUS = [...verbs("issue.status_changed"), ...changed("status")];
const EDITED = [
  ...verbs("issue.updated", "issue.description_changed", "feedback.updated", "project.updated", "document.updated"),
];
const REOPENED: ActivityKind[] = [
  { verb: "issue.status_changed", ...has(["from"], "resolved") },
  { verb: "issue.status_changed", ...has(["from"], "closed") },
  ...verbs("comment.reopened", "pull_request.reopened"),
];

/** What people call a field, and what it is called in the data. */
const FIELDS: Record<string, string> = {
  title: "title",
  name: "name",
  type: "type",
  kind: "kind",
  priority: "priority",
  severity: "severity",
  assignee: "assigneeId",
  project: "projectId",
  label: "labelIds",
  labels: "labelIds",
  parent: "parentId",
  "parent issue": "parentId",
  duplicate: "duplicateOfId",
  "due date": "dueDate",
  environment: "environment",
  lead: "leadId",
  customer: "customerId",
  settings: "settings",
};

const ACTIONS = new Map<string, readonly ActivityKind[]>();
const say = (phrases: string, kinds: readonly ActivityKind[]) => {
  for (const phrase of phrases.split(", ")) ACTIONS.set(phrase, kinds);
};
say("approved", reviewed("approved"));
say("rejected", reviewed("rejected"));
say("requested changes, asked for changes, changes requested", reviewed("changes_requested"));
say("reviewed", verbs("execution.reviewed", "pull_request.reviewed"));
say("created, made", CREATED);
say("opened", verbs("pull_request.opened", "issue.created"));
say("reported, filed", verbs("issue.created", "feedback.created", "error_group.created"));
say("sent feedback, received", verbs("feedback.created"));
say("sent", verbs("feedback.created", "execution.dispatched"));
say("added", [...CREATED, ...verbs("comment.added", "link.added"), ...ATTACHED, ...changed("labelIds")]);
say("wrote", verbs("comment.added", "document.created", "document.updated"));
say("commented, replied", verbs("comment.added"));
say("changed", [...EDITED, ...STATUS]);
say("updated, edited", EDITED);
say("moved", [...verbs("issue.status_changed"), ...changed("projectId")]);
say("resolved", [...movedTo("resolved"), ...verbs("comment.resolved")]);
say("fixed, completed", movedTo("resolved"));
say("closed", [...movedTo("closed"), ...verbs("pull_request.closed")]);
say("reopened", REOPENED);
say("triaged", [{ verb: "issue.status_changed", ...has(["from"], "triage") }]);
say("renamed", [...changed("title"), ...changed("name")]);
say("assigned, reassigned, unassigned", changed("assigneeId"));
say("labelled, labeled, tagged", changed("labelIds"));
say("prioritized, prioritised", changed("priority"));
say("linked, related", LINKED);
say("unlinked", UNLINKED);
say("blocked", [{ verb: "link.added", ...has(["kind"], "blocks") }]);
say("connected", verbs("repository.linked", "application.connected"));
say("disconnected", verbs("repository.unlinked", "application.disconnected"));
say("deleted", verbs("issue.deleted", "comment.deleted", "link.removed"));
say("removed", [...verbs("issue.deleted", "comment.deleted", "application.disconnected"), ...UNLINKED]);
say("archived", verbs("document.archived", "project.archived"));
say("restored", verbs("document.restored", "project.restored"));
say("attached, uploaded", ATTACHED);
say("ignored", verbs("error_group.ignored"));
say("unignored, stopped ignoring", verbs("error_group.unignored"));
say("regressed", verbs("error_group.regressed"));
say("spiked", verbs("error_group.spiked"));
say("dismissed, dropped", [...changed("status", "dismissed"), ...verbs("pull_request.request_dropped")]);
say("notified, told", verbs("feedback.customer_notified"));
say("dispatched, ran", verbs("execution.dispatched"));
say("started", [...verbs("execution.started"), ...movedTo("in_progress")]);
say("finished", verbs("execution.ready"));
say(
  "failed",
  verbs("execution.failed", "execution.push_failed", "pull_request.open_failed", "pull_request.merge_failed"),
);
say("stopped", verbs("execution.failed", "execution.canceled"));
say("canceled, cancelled", verbs("execution.canceled"));
say("resumed", verbs("execution.resumed"));
say("pushed", verbs("execution.branch_pushed"));
say("deployed, released, shipped", verbs("execution.deployed"));
say("confirmed", verbs("execution.resolution_confirmed"));
say("merged", verbs("pull_request.merged"));
say("marked as ready, marked ready", verbs("pull_request.ready"));
for (const verb of ["changed", "set", "updated", "edited", "cleared", "removed"]) {
  // "Changed the status" and "the status was changed".
  const field = (name: string, kinds: readonly ActivityKind[]) => say(`${verb} ${name}, ${name} ${verb}`, kinds);
  field("status", STATUS);
  field("state", STATUS);
  field("description", [...verbs("issue.description_changed"), ...changed("description")]);
  for (const [name, stored] of Object.entries(FIELDS)) field(name, changed(stored));
}

/** Every verb that can be found. Somebody's whole history is read verb by verb, so one that is missing stays hidden. */
export const ACTIVITY_VERBS: readonly string[] = [
  ...new Set([...ACTIONS.values()].flatMap((kinds) => kinds.map(({ verb }) => verb))),
];

/** What a field was changed to. Only read behind a word that says which field: "high" alone is not about priorities. */
const VALUES: Record<string, Record<string, string>> = {
  status: {
    triage: "triage",
    backlog: "backlog",
    todo: "todo",
    "to do": "todo",
    "in progress": "in_progress",
    "in review": "in_review",
    done: "resolved",
    resolved: "resolved",
    closed: "closed",
  },
  priority: { urgent: "urgent", high: "high", medium: "medium", low: "low" },
  severity: { critical: "critical", major: "major", minor: "minor", trivial: "trivial" },
};
/** "maya created issues": the kind of object narrows what was done. */
const NOUNS: Record<string, string> = {
  issue: "issue",
  ticket: "issue",
  bug: "issue",
  feedback: "feedback",
  report: "feedback",
  document: "document",
  project: "project",
  run: "execution",
  execution: "execution",
  "pull request": "pull_request",
  pr: "pull_request",
  comment: "comment",
  error: "error_group",
};
const ARTICLES = new Set(["the", "a", "an", "its", "their", "his", "her"]);
const FILLER = new Set(
  "who what which when did does has have had is was were are been by of on in to for from as with and it this that".split(
    " ",
  ),
);
/** "HEL-42", "#12", and what follows "run" or "pull request". */
const REFERENCE = /^(?:[a-z][a-z0-9]{1,5}-\d+|#\d+)(?=\s|$)|^(?:run|execution|pr|pull request) #?\d+(?=\s|$)/;
const MAX_WORDS = 12;
const MAX_ABOUT = 5;
const LONGEST_PHRASE = 3;

const covers = (wide: ActivityKind, narrow: ActivityKind) =>
  wide.verb === narrow.verb &&
  (wide.path === undefined ||
    (wide.path.every((part, i) => narrow.path?.[i] === part) &&
      (wide.value === undefined || wide.value === narrow.value)));
/** "Changed the status" and "resolved" together mean the second. "Created" and "commented" mean either. */
function combine(a: readonly ActivityKind[], b: readonly ActivityKind[]): readonly ActivityKind[] {
  const both = [
    ...a.filter((kind) => b.some((other) => covers(other, kind))),
    ...b.filter((kind) => a.some((other) => covers(other, kind) && !covers(kind, other))),
  ];
  return both.length > 0 ? both : [...a, ...b];
}

const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

interface Name {
  key: string;
  words: readonly string[];
  by: ActorName["by"];
}
function namesIn(names: readonly Name[], typed: readonly string[], isUnfinished: boolean): string[] {
  const fits = ({ words, by }: Name) =>
    (by !== "whole" || typed.length === words.length) &&
    words.some(
      (_, from) =>
        (by === "word" || from === 0) &&
        typed.every((word, i) => {
          const other = words[from + i];
          return other === word || (isUnfinished && i === typed.length - 1 && other?.startsWith(word));
        }),
    );
  return names.filter(fits).map(({ key }) => key);
}

/** Null when the text names neither an action nor a person, so it is not about what happened. */
export function readActivityQuery(text: string, names: readonly ActorName[]): ActivityQuery | null {
  if (parseQuery(text).filters.length > 0) return null;
  const words = normalize(text)
    .replace(/[?!.,;:"']+(?=\s|$)|(?<=^|\s)["']/g, " ")
    .split(/\s+/)
    .filter((word) => word !== "" && !ARTICLES.has(word));
  if (words.length === 0 || words.length > MAX_WORDS) return null;
  const people = names.map(({ key, name, by }): Name => ({ key, by, words: normalize(name).split(/\s+/) }));

  const actions: (readonly ActivityKind[])[] = [];
  const actors = new Set<string>();
  const assignees = new Set<string>();
  const about: string[] = [];
  let noun: string | undefined;

  /** Tries the longest reading at this position first. Returns how many words it took. */
  const read = (at: number): number => {
    const reference = REFERENCE.exec(words.slice(at, at + LONGEST_PHRASE).join(" "))?.[0];
    if (reference) {
      about.push(reference);
      return reference.split(" ").length;
    }
    for (let length = Math.min(LONGEST_PHRASE, words.length - at); length > 0; length--) {
      const typed = words.slice(at, at + length);
      const phrase = typed.join(" ");
      const last = actions.at(-1);
      const field = last && fieldOf(last);
      const value = field && own(VALUES[field] ?? {}, phrase);
      if (value) {
        // "From to do to in progress": only where it went is asked for.
        if (words[at - 1] !== "from")
          actions[actions.length - 1] = field === "status" ? movedTo(value) : changed(field, value);
        return length;
      }
      const known = ACTIONS.get(phrase);
      if (known) {
        actions.push(known);
        return length;
      }
      const found = namesIn(people, typed, false);
      if (found.length > 0) {
        // "Assigned to maya" is about what maya got, "assigned by maya" about what she did.
        const isAssignee = last !== undefined && last === ACTIONS.get("assigned") && words[at - 1] !== "by";
        for (const key of found) (isAssignee ? assignees : actors).add(key);
        return length;
      }
      // The end is probably still being typed. That counts only once the rest says that this is about what happened.
      if (at + length < words.length || phrase.length < 3 || (actions.length === 0 && actors.size === 0)) continue;
      const begun = [...ACTIONS].filter(([other]) => other.startsWith(phrase)).flatMap(([, kinds]) => kinds);
      const started = namesIn(people, typed, true);
      // "Approved pri…" goes on with a name, "maya pri…" with what she did.
      if (started.length > 0 && (actors.size === 0 || begun.length === 0)) for (const key of started) actors.add(key);
      else if (begun.length > 0) actions.push([...new Set(begun)]);
      else continue;
      return length;
    }
    const pair = words.slice(at, at + 2).join(" ");
    for (const [phrase, length] of [
      [pair, 2],
      [words[at] as string, 1],
    ] as const) {
      const named = own(NOUNS, phrase) ?? own(NOUNS, phrase.replace(/s$/, ""));
      if (!named) continue;
      noun = named;
      return length;
    }
    if (!FILLER.has(words[at] as string)) about.push(words[at] as string);
    return 1;
  };
  for (let at = 0; at < words.length; ) at += read(at);
  if ((actions.length === 0 && actors.size === 0) || about.length > MAX_ABOUT) return null;
  // A name next to other words is a search for those words, unless they are the number of an object.
  if (actions.length === 0 && about.some((word) => !REFERENCE.test(word))) return null;

  let kinds = actions.length > 0 ? actions.reduce(combine) : null;
  if (assignees.size > 0) kinds = [...assignees].flatMap((id) => changed("assigneeId", id));
  if (noun) {
    const narrowed = (kinds ?? verbs(...ACTIVITY_VERBS)).filter(({ verb }) => verb.startsWith(`${noun}.`));
    if (narrowed.length > 0) kinds = narrowed;
  }
  return { kinds, actors: [...actors], about: about.join(" ") };
}

/** The field with known values that an action changes, if it is about one. */
function fieldOf(kinds: readonly ActivityKind[]): string | undefined {
  if (kinds.some(({ verb, path }) => verb === "issue.status_changed" && path === undefined)) return "status";
  return ["priority", "severity"].find((field) => kinds.some(({ path }) => path?.[1] === field));
}
