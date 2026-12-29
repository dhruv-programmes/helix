import type { Customer, Execution, Feedback, Issue, PullRequest } from "@helix/contracts";
import {
  compileCustomerFilter,
  compileExecutionFilter,
  compileFeedbackFilter,
  compileIssueFilter,
  compilePullRequestFilter,
  type FilterContext,
  type FilterType,
  normalize,
  parseQuery,
} from "@helix/search";
import { myId } from "@/data/access.ts";
import { store } from "@/data/store.ts";
import { finishIndexing, index } from "./local.ts";

const byName = (
  rows: readonly { id: string; name: string }[],
  name: string,
  extra: (row: never) => (string | null)[] = () => [],
) => {
  const wanted = normalize(name);
  const names = (row: { id: string; name: string }) =>
    [row.name, ...extra(row as never)].map((value) => normalize(value ?? ""));
  const exact = rows.filter((row) => row.id === name || names(row).includes(wanted));
  return (
    exact.length > 0
      ? exact
      : rows.filter((row) =>
          names(row).some(
            (value) => value.startsWith(wanted) || value.split(" ").some((word) => word.startsWith(wanted)),
          ),
        )
  ).map((row) => row.id);
};

/** Turns the names in a query into ids, using what is in memory. */
export function filterContext(): FilterContext {
  return {
    me: myId() || null,
    now: Date.now(),
    resolve: {
      user: (name) =>
        name === "me"
          ? [myId()]
          : byName(store.all("users"), name, (user: { email: string }) => [
              user.email,
              user.email.split("@")[0] ?? null,
            ]),
      project: (name) => byName(store.all("projects"), name, (project: { key: string }) => [project.key]),
      label: (name) => byName(store.all("labels"), name),
      customer: (name) =>
        byName(store.all("customers"), name, (customer: { company: string | null; email: string | null }) => [
          customer.company,
          customer.email,
        ]),
      agent: (name) => byName(store.all("agents"), name),
    },
    hasExecution: (issueId) => store.by("executions", "issueId", issueId).length > 0,
    customerPlan: (id) => store.get("customers", id)?.plan ?? null,
    executionState: (issueId) =>
      store.get("executions", store.get("issues", issueId)?.latestExecutionId)?.state ?? null,
  };
}

interface Rows {
  issue: Issue;
  feedback: Feedback;
  execution: Execution;
  pull_request: PullRequest;
  customer: Customer;
}
const COMPILE = {
  issue: compileIssueFilter,
  feedback: compileFeedbackFilter,
  execution: compileExecutionFilter,
  pull_request: compilePullRequestFilter,
  customer: compileCustomerFilter,
};

/**
 * Compiles a query such as "is:open label:checkout timeout" for one kind of row. The words outside filters go through
 * the same index as the command bar, so a list tolerates the same typos and hyphens.
 */
export function compileFilter<T extends FilterType>(type: T, query: string): (row: Rows[T]) => boolean {
  const parsed = parseQuery(query);
  const matches = COMPILE[type](parsed, filterContext()) as unknown as (row: Rows[T]) => boolean;
  const text = parsed.text.trim();
  if (!text) return matches;
  finishIndexing();
  const found = new Set(index.search(text, { types: [type], limit: 5000 }).map((result) => result.doc.id));
  return (row) => found.has(row.id) && matches(row);
}
