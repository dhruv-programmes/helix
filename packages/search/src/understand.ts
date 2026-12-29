import { isDate } from "./dates.ts";
import type { FilterType } from "./fields.ts";
import type { FilterContext } from "./filters.ts";
import { type FilterOp, parseQuery, type QueryFilter, stringifyQuery } from "./grammar.ts";
import { normalize } from "./text.ts";

/**
 * Turns plain requests such as "my urgent bugs" into a query. There is no model behind this: every word has to be
 * part of a phrase listed here, name something that exists, or be the topic. Otherwise the answer is null, because
 * a plain search is better than a confident misunderstanding.
 */
export interface Understanding {
  /** The list the query is for. */
  type: FilterType;
  query: string;
  /** One line that says how the request was read. */
  explanation: string;
}
export type UnderstandContext = Pick<FilterContext, "me" | "now" | "resolve">;

interface Phrase {
  field: string;
  value: string;
  /** Completes the explanation: "Issues: assigned to you". */
  says: string;
  op?: FilterOp;
}
/** What was recognised at some position, and how many words it took. */
interface Reading {
  length: number;
  phrases: Phrase[];
}

const NOUNS: Record<string, { type: FilterType; label: string; kind?: "bug" | "feature" | "task" }> = {
  issue: { type: "issue", label: "Issues" },
  ticket: { type: "issue", label: "Issues" },
  bug: { type: "issue", label: "Bugs", kind: "bug" },
  "bug report": { type: "issue", label: "Bugs", kind: "bug" },
  feature: { type: "issue", label: "Features", kind: "feature" },
  "feature request": { type: "issue", label: "Features", kind: "feature" },
  task: { type: "issue", label: "Tasks", kind: "task" },
  feedback: { type: "feedback", label: "Feedback" },
  execution: { type: "execution", label: "Executions" },
  run: { type: "execution", label: "Executions" },
  "agent run": { type: "execution", label: "Executions" },
  "pull request": { type: "pull_request", label: "Pull requests" },
  "merge request": { type: "pull_request", label: "Pull requests" },
  pr: { type: "pull_request", label: "Pull requests" },
  customer: { type: "customer", label: "Customers" },
};

const phrase = (field: string, value: string, says: string): Phrase => ({ field, value, says });
const MINE = phrase("is", "mine", "assigned to you");
const UNASSIGNED = phrase("is", "unassigned", "unassigned");
const READY = phrase("state", "ready", "ready for review");
const WITH = (value: string, says: string) => phrase("has", value, `with ${says}`);

const PHRASES: Record<FilterType, Record<string, Phrase>> = {
  issue: {
    my: MINE,
    mine: MINE,
    "assigned to me": MINE,
    unassigned: UNASSIGNED,
    "without assignee": UNASSIGNED,
    "without an assignee": UNASSIGNED,
    "with no assignee": UNASSIGNED,
    urgent: phrase("priority", "urgent", "urgent priority"),
    "urgent priority": phrase("priority", "urgent", "urgent priority"),
    "high priority": phrase("priority", "high", "high priority"),
    "medium priority": phrase("priority", "medium", "medium priority"),
    "low priority": phrase("priority", "low", "low priority"),
    "without priority": phrase("priority", "none", "no priority"),
    critical: phrase("severity", "critical", "critical severity"),
    major: phrase("severity", "major", "major severity"),
    minor: phrase("severity", "minor", "minor severity"),
    trivial: phrase("severity", "trivial", "trivial severity"),
    open: phrase("is", "open", "open"),
    closed: phrase("is", "closed", "resolved or closed"),
    resolved: phrase("status", "resolved", "resolved"),
    fixed: phrase("status", "resolved", "resolved"),
    overdue: phrase("is", "overdue", "overdue"),
    blocked: phrase("is", "blocked", "blocked"),
    reopened: phrase("is", "reopened", "reopened"),
    "in progress": phrase("status", "in_progress", "in progress"),
    "in review": phrase("status", "in_review", "in review"),
    "in triage": phrase("status", "triage", "in triage"),
    "in backlog": phrase("status", "backlog", "in the backlog"),
    "in the backlog": phrase("status", "backlog", "in the backlog"),
    unlabeled: phrase("no", "label", "without a label"),
    unlabelled: phrase("no", "label", "without a label"),
    "without label": phrase("no", "label", "without a label"),
    "without labels": phrase("no", "label", "without a label"),
    "with feedback": WITH("feedback", "customer feedback"),
    "with customer feedback": WITH("feedback", "customer feedback"),
  },
  feedback: {
    new: phrase("status", "new", "new"),
    unread: phrase("status", "new", "new"),
    linked: phrase("status", "linked", "linked to an issue"),
    unlinked: phrase("no", "issue", "not linked to an issue"),
    dismissed: phrase("status", "dismissed", "dismissed"),
    "with recording": WITH("recording", "a recording"),
    "with recordings": WITH("recording", "a recording"),
    "with a recording": WITH("recording", "a recording"),
    "with errors": WITH("errors", "errors"),
    "with attachments": WITH("attachment", "attachments"),
    "with screenshots": WITH("attachment", "attachments"),
    "from the widget": phrase("source", "widget", "sent from the widget"),
    "from widget": phrase("source", "widget", "sent from the widget"),
    "from email": phrase("source", "email", "sent by email"),
    "by email": phrase("source", "email", "sent by email"),
  },
  execution: {
    my: phrase("is", "mine", "started by you"),
    "started by me": phrase("is", "mine", "started by you"),
    active: phrase("is", "active", "active"),
    finished: phrase("is", "finished", "finished"),
    queued: phrase("state", "queued", "queued"),
    running: phrase("state", "running", "running"),
    paused: phrase("state", "paused", "paused"),
    verifying: phrase("state", "verifying", "verifying"),
    completed: phrase("state", "completed", "completed"),
    failed: phrase("state", "failed", "failed"),
    canceled: phrase("state", "canceled", "canceled"),
    cancelled: phrase("state", "canceled", "canceled"),
    ready: READY,
    "ready for review": READY,
    "waiting for review": READY,
    "to review": READY,
    approved: phrase("review", "approved", "approved"),
    rejected: phrase("review", "rejected", "rejected"),
  },
  pull_request: {
    my: phrase("is", "mine", "opened by you"),
    open: phrase("is", "open", "open"),
    closed: phrase("state", "closed", "closed"),
    merged: phrase("state", "merged", "merged"),
    draft: phrase("state", "draft", "draft"),
    approved: phrase("review", "approved", "approved"),
    "with failing checks": phrase("checks", "failed", "checks failed"),
  },
  customer: {
    "with feedback": WITH("feedback", "feedback"),
    "without feedback": phrase("no", "feedback", "without feedback"),
  },
};

/** Plans are free text, so only common names are recognised. "from angry customers" must not become a plan. */
const PLANS = new Set("free trial starter basic pro plus team business growth scale premium enterprise".split(" "));
/** Words that introduce a date, and the field they mean. */
const DATE_VERBS: Record<FilterType, Record<string, string>> = {
  issue: {
    created: "created",
    opened: "created",
    reported: "created",
    filed: "created",
    updated: "updated",
    changed: "updated",
    resolved: "resolved",
    closed: "resolved",
    fixed: "resolved",
    due: "due",
  },
  feedback: { created: "created", received: "created", sent: "created", updated: "updated" },
  execution: { created: "created", started: "started", finished: "finished", updated: "updated" },
  pull_request: { created: "created", opened: "created", updated: "updated", merged: "merged" },
  customer: { created: "created", updated: "updated", seen: "seen" },
};
const FILLER = new Set(
  "all any the a an that which who are is were was have of and please currently still every".split(" "),
);
const OPENERS = /^(?:(?:please )?(?:show|give|get|find|list|see|search)(?: me)?(?: for)? |what are |which |where are )/;
const TOPIC = new Set(["about", "regarding", "mentioning", "containing", "concerning"]);
/** Words that can follow a topic: "about checkout from enterprise customers". */
const AFTER_TOPIC = new Set(
  "from in on by with without since before after during this last past today yesterday created updated assigned".split(
    " ",
  ),
);
/** Negations and alternatives are easy to get wrong, and verbs ask for something to be done, not for a list. */
const NOT_UNDERSTOOD = new Set(
  (
    "not no never without except but or " +
    "create add new make fix close delete remove assign export import report file merge start open"
  ).split(" "),
);
const UNITS: Record<string, string> = { hour: "h", day: "d", week: "w", month: "m", year: "y" };
const MAX_WORDS = 20;

/** A plain object also answers to "constructor". */
const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;
const singular = (word: string) => (word.length > 3 || word === "prs" ? word.replace(/s$/, "") : word);

export function understand(text: string, context: UnderstandContext): Understanding | null {
  // Someone who writes filters does not need them guessed.
  if (parseQuery(text).filters.length > 0) return null;
  const words = normalize(text)
    .replace(/[?!.]+(?=\s|$)|,|"/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .replace(OPENERS, "")
    .split(" ");
  if (words.length > MAX_WORDS) return null;

  const noun = findNoun(words);
  const type = noun?.type ?? "issue";
  const phrases: Phrase[] = [];
  const topic: string[] = [];
  let unknown: string[] = [];
  let collecting = false;
  let afterNoun = 0;
  let at = 0;
  while (at < words.length) {
    const word = words[at]!;
    if (noun && at === noun.start) {
      // One or two unknown words right before the noun say what it is about: "checkout bugs".
      if (unknown.length > 2 || (unknown.length > 0 && !noun.plural)) return null;
      topic.push(...unknown);
      unknown = [];
      collecting = false;
      afterNoun = phrases.length;
      at += noun.length;
      continue;
    }
    // Inside a topic only a new part of the sentence counts: "new" in "about the new dashboard" is not a status.
    const reading = collecting && !AFTER_TOPIC.has(word) ? null : read(words, at, type, context, phrases, afterNoun);
    if (reading) {
      if (unknown.length > 0) return null;
      phrases.push(...reading.phrases);
      collecting = false;
      at += reading.length;
      continue;
    }
    at++;
    if (TOPIC.has(word) && topic.length === 0) collecting = true;
    else if (FILLER.has(word)) continue;
    else if (collecting) topic.push(word);
    else if (NOT_UNDERSTOOD.has(word)) return null;
    else unknown.push(word);
  }
  if (unknown.length > 0 || topic.length > 5) return null;

  const recognised = phrases.length + (topic.length > 0 ? 1 : 0);
  const obvious = words.length > 1 && phrases.some((each) => each.field === "assignee" || each === MINE);
  if (noun ? recognised === 0 : topic.length > 0 || (recognised < 2 && !obvious)) return null;
  // Two priorities or two dates mean something this does not know how to say.
  const single = phrases.filter(({ field }) => field !== "is" && field !== "has" && field !== "no");
  if (new Set(single.map(({ field }) => field)).size < single.length) return null;

  if (noun?.kind) phrases.push(phrase(type === "feedback" ? "kind" : "type", noun.kind, ""));
  const filters = phrases.map(
    ({ field, value, op = "eq" }): QueryFilter => ({ field, values: [value], negated: false, op }),
  );
  // Without a filter this is a plain search, unless the topic was named as one: "feedback about checkout".
  if (filters.length === 0 && !words.some((word) => TOPIC.has(word))) return null;
  const said = phrases.map(({ says }) => says).filter((says) => says !== "");
  if (topic.length > 0) said.push(`mentioning "${topic.join(" ")}"`);
  return {
    type,
    query: stringifyQuery({ text: topic.join(" "), filters }),
    explanation: `${noun?.label ?? "Issues"}: ${said.join(", ")}`,
  };
}

interface Noun {
  start: number;
  length: number;
  plural: boolean;
  type: FilterType;
  label: string;
  kind?: string;
}

function findNoun(words: string[]): Noun | null {
  const found: Noun[] = [];
  for (let start = 0; start < words.length; start++) {
    for (const length of [2, 1]) {
      const last = words[start + length - 1];
      if (last === undefined) continue;
      const known = own(NOUNS, [...words.slice(start, start + length - 1), singular(last)].join(" "));
      if (!known) continue;
      found.push({ ...known, start, length, plural: last !== singular(last) || last === "feedback" });
      start += length - 1;
      break;
    }
  }
  const [first] = found;
  if (!first) return null;
  // Only feedback comes "from … customers", and "bugs from enterprise customers" is feedback about bugs.
  const customers = found.find((noun) => noun.type === "customer" && words.slice(0, noun.start).includes("from"));
  if (customers && first !== customers) {
    if (first.type !== "issue" && first.type !== "feedback") return null;
    return first.kind === "task" ? null : { ...first, type: "feedback" };
  }
  return first;
}

function read(
  words: string[],
  at: number,
  type: FilterType,
  context: UnderstandContext,
  before: readonly Phrase[],
  afterNoun: number,
): Reading | null {
  return (
    readDate(words, at, type, context, before) ??
    readPhrase(words, at, type) ??
    readName(words, at, type, context, before.slice(afterNoun))
  );
}

function readPhrase(words: string[], at: number, type: FilterType): Reading | null {
  for (let length = Math.min(4, words.length - at); length > 0; length--) {
    const text = words.slice(at, at + length).join(" ");
    const known = own(PHRASES[type], text);
    if (known) return { length, phrases: [known] };
  }
  return null;
}

function readDate(
  words: string[],
  start: number,
  type: FilterType,
  context: UnderstandContext,
  before: readonly Phrase[],
): Reading | null {
  let at = start;
  const verb = own(DATE_VERBS[type], words[at]!);
  // "failed executions today" are the ones that failed today, whenever they were created.
  const over = before.some(({ field, value }) => field === "state" && /^(failed|completed|canceled)$/.test(value));
  let field = type === "execution" && over ? "finished" : type === "customer" ? "seen" : "created";
  if (verb) {
    field = verb;
    at++;
  }
  const done = (length: number, value: string, says: string, op: FilterOp = "eq"): Reading => {
    const name = field === "seen" ? "last seen" : field;
    return { length: at + length - start, phrases: [{ field, value, op, says: `${name} ${says}` }] };
  };
  const rest = words.slice(at).join(" ");

  const older = /^(older|newer) than (\d{1,3}|an?|one) (hour|day|week|month|year)s?\b/.exec(rest);
  if (older) {
    const amount = Number(older[2]) || 1;
    const says = `${older[1] === "older" ? "more" : "less"} than ${count(amount, older[3]!)} ago`;
    return done(4, amount + UNITS[older[3]!]!, says, older[1] === "older" ? "lt" : "gt");
  }
  const span =
    /^((?:(?:in|from|during|within) )?(?:the )?)(last|past|next) (?:(\d{1,3}) )?(hour|day|week|month|year)s?\b/.exec(
      rest,
    );
  if (span) {
    const [matched, lead = "", direction, digits, unit = ""] = span;
    if ((direction === "next") !== (field === "due")) return null;
    // "last week" is the week before this one; "the last week" and "the past week" are the 7 days up to now.
    const rolling =
      digits !== undefined || direction === "past" || lead.endsWith("the ") || unit === "hour" || unit === "day";
    const length = matched.split(" ").length;
    if (rolling) {
      const amount = Number(digits ?? 1);
      return done(
        length,
        amount + UNITS[unit]!,
        `in the ${direction === "next" ? "next" : "last"} ${count(amount, unit)}`,
      );
    }
    return done(length, `${direction}_${unit}`, `${direction} ${unit}`);
  }

  const lead = /^(from|on|in|during|since|before|after|by)$/.exec(words[at] ?? "")?.[1];
  if (lead) at++;
  for (const length of [2, 1]) {
    if (at + length > words.length) continue;
    const typed = words.slice(at, at + length).join(" ");
    // A lone number is more likely an issue than a year.
    const isNumber = /^\d{4}$/.test(typed);
    if (!isDate(typed, context.now) || /^\d+ ?[a-z]+$/.test(typed) || (isNumber && !(lead && /^20/.test(typed))))
      continue;
    const value = typed.replace(" ", "_");
    if (lead === "since") return done(length, value, `since ${typed}`, "gte");
    if (lead === "before") return done(length, value, `before ${typed}`, "lt");
    if (lead === "after") return done(length, value, `after ${typed}`, "gt");
    if (lead === "by") return field === "due" ? done(length, value, `by ${typed}`, "lte") : null;
    return done(length, value, typed);
  }
  return null;
}
const count = (amount: number, unit: string) => (amount === 1 ? unit : `${amount} ${unit}s`);

/** What somebody did, or when they did it. Being open or assigned is a state that nobody has to have caused. */
const isAct = ({ field, value }: Phrase) =>
  field === "is" ? /^(closed|blocked|reopened|finished)$/.test(value) : ACT_FIELDS.has(field);
const ACT_FIELDS = new Set(["status", "state", "review", "resolved", "updated", "finished", "merged"]);
/** An agent finishes a run or fails at it. Reviewing and canceling is for people. */
const byAgent = ({ field, value }: Phrase) => field !== "review" && value !== "canceled";

/** Names of people, projects, labels, agents and customers, but only those that exist. */
function readName(
  words: string[],
  at: number,
  type: FilterType,
  { resolve }: UnderstandContext,
  /** What was read since the noun: in "issues resolved by priya" the name belongs to "resolved". */
  before: readonly Phrase[],
): Reading | null {
  const rest = words.slice(at).join(" ");
  const plan = /^(?:from |on )?(?:the )?(\S+) (?:plan )?customers?\b/.exec(rest);
  if (plan && PLANS.has(plan[1]!) && (type === "feedback" || type === "customer")) {
    const length = plan[0].split(" ").length;
    // In a list of customers the noun itself is read separately.
    const own = type === "customer" ? 1 : 0;
    return {
      length: length - own,
      phrases: [phrase("plan", plan[1]!, `${type === "customer" ? "" : "from customers "}on the ${plan[1]} plan`)],
    };
  }

  const owner = /^(\S+)'s$/.exec(words[at]!)?.[1];
  if (owner && type === "issue" && resolve.user(owner).length > 0) {
    return { length: 1, phrases: [phrase("assignee", owner, `assigned to ${owner}`)] };
  }

  const lead =
    /^(assigned to|labell?ed(?: with)?|tagged(?: with)?|reported by|in|for|from|by|with|using|on)(?: the)?(?: project)? /.exec(
      rest,
    );
  const skipped = lead ? lead[0].trim().split(" ").length : 0;
  const role = lead ? lead[1]!.split(" ")[0] : null;
  const acts = role === "by" ? before.filter(isAct) : [];
  for (let length = Math.min(3, words.length - at - skipped); length > 0; length--) {
    const name = words.slice(at + skipped, at + skipped + length).join(" ");
    if (FILLER.has(name) || own(NOUNS, singular(name)) || name.length < 2) continue;
    const result = (field: string, says: string): Reading => {
      const extra = field === "project" && words[at + skipped + length] === "project" ? 1 : 0;
      return { length: skipped + length + extra, phrases: [phrase(field, name, says)] };
    };
    const inProject = () => (resolve.project(name).length > 0 ? result("project", `in ${name}`) : null);
    const labelled = () => (resolve.label(name).length > 0 ? result("label", `labelled ${name}`) : null);
    const agent = () => (resolve.agent(name).length > 0 ? result("agent", `run by ${name}`) : null);
    const user = (field: string, says: string) => (resolve.user(name).length > 0 ? result(field, says) : null);

    let found: Reading | null = null;
    // No filter says who resolved, merged or approved something. The history does, so this stays a plain search.
    if (acts.length > 0) found = type === "execution" && acts.every(byAgent) ? agent() : null;
    else if (role === "assigned") found = type === "issue" ? user("assignee", `assigned to ${name}`) : null;
    else if (role === "labeled" || role === "labelled" || role === "tagged")
      found = type === "issue" ? labelled() : null;
    else if (role === "reported") found = type === "issue" ? user("reporter", `reported by ${name}`) : null;
    else if (role === "in" || role === "on" || role === "for") found = type === "customer" ? null : inProject();
    else if (role === "from" || role === "by") {
      if (type === "issue") found = user("reporter", `reported by ${name}`) ?? inProject();
      if (type === "pull_request") found = user("author", `opened by ${name}`) ?? inProject();
      if (type === "execution") found = agent() ?? user("by", `started by ${name}`) ?? inProject();
      if (type === "feedback") {
        found = resolve.customer(name).length > 0 ? result("customer", `from ${name}`) : inProject();
      }
    } else if (role === "with" || role === "using") found = type === "execution" ? agent() : null;
    // Without a word that says what it is, only a name in front of the noun counts: "shop issues", "claude runs".
    else if (findNoun(words.slice(at + length, at + length + 2))?.start === 0) {
      if (type === "execution") found = agent() ?? inProject();
      else if (type !== "customer") found = inProject() ?? (type === "issue" ? labelled() : null);
    }
    if (found) return found;
  }
  return null;
}
