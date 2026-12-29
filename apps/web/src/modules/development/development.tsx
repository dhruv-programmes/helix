import type { PullRequest } from "@helix/contracts";
import { GitPullRequest, SearchX } from "lucide-react";
import { useEffect, useMemo } from "react";
import { FilterBar } from "@/components/filter-bar.tsx";
import { ObjectList } from "@/components/list.tsx";
import { Page } from "@/components/page.tsx";
import { PullRequestRowContent } from "@/components/rows.tsx";
import { Button, EmptyState } from "@/components/ui/basics.tsx";
import { useMyId } from "@/data/access.ts";
import { useDerived } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";
import { Link } from "@/nav/link.tsx";
import { setQuery, useQueryParam } from "@/nav/router.ts";
import { compileFilter } from "@/search/filters.ts";
import { groupPulls, type PullTab, TAB_TEST } from "./pulls.ts";
import { Repositories } from "./repositories.tsx";
import { setPullTrail } from "./trail.ts";

const PULL_TABS: { value: PullTab; label: string }[] = [
  { value: "review", label: "To review" },
  { value: "open", label: "Open" },
  { value: "merged", label: "Merged" },
  { value: "all", label: "All" },
];
const renderRow = (pr: PullRequest) => <PullRequestRowContent pr={pr} />;

export function DevelopmentPage(_props: { params: Record<string, string> }) {
  const query = useQueryParam("q") ?? "";
  const asked = useQueryParam("tab");
  const counts = useDerived(["pullRequests", "repositories"], () => {
    const pulls = store.all("pullRequests");
    return {
      review: pulls.filter(TAB_TEST.review).length,
      open: pulls.filter(TAB_TEST.open).length,
      merged: pulls.filter(TAB_TEST.merged).length,
      all: pulls.length,
      repositories: store.all("repositories").length,
    };
  });
  // A link that only brings a filter means every pull request, not just the open ones.
  const pullTab = PULL_TABS.find(({ value }) => value === asked)?.value ?? (query ? "all" : "open");
  const onRepositories = asked === "repositories";
  return (
    <Page
      title="Development"
      madeOf={["pullRequests"]}
      tabs={[
        ...PULL_TABS.map(({ value, label }) => ({ value, label, ...(counts[value] ? { count: counts[value] } : {}) })),
        {
          value: "repositories",
          label: "Repositories",
          ...(counts.repositories ? { count: counts.repositories } : {}),
        },
      ]}
      tab={onRepositories ? "repositories" : pullTab}
      onTabChange={(value) =>
        setQuery(
          { tab: value === "open" && !query ? null : value, ...(value === "repositories" ? { q: null } : {}) },
          {},
        )
      }
      {...(onRepositories
        ? {}
        : {
            filters: (
              <FilterBar
                type="pull_request"
                value={query}
                onChange={(next) => setQuery({ q: next || null, tab: pullTab === "open" && !next ? null : pullTab })}
                noun="pull requests"
              />
            ),
            scroll: false as const,
          })}
    >
      {onRepositories ? <Repositories /> : <PullRequests tab={pullTab} query={query} />}
    </Page>
  );
}

function PullRequests({ tab, query }: { tab: PullTab; query: string }) {
  const me = useMyId();
  const matching = useDerived(
    ["pullRequests", "executions", "issues", "projects", "agents", "users"],
    () => store.all("pullRequests").filter(TAB_TEST[tab]).filter(compileFilter("pull_request", query)),
    [tab, query, me],
  );
  const groups = useMemo(
    () =>
      groupPulls(matching, tab).map(({ key, label, items }) => ({
        key,
        items,
        ...(tab === "open" ? { header: label } : {}),
      })),
    [matching, tab],
  );
  useEffect(() => setPullTrail(groups.flatMap((group) => group.items.map((pr) => pr.id))), [groups]);
  return (
    <ObjectList
      id={`pulls:${tab}`}
      type="pull_request"
      label="Pull requests"
      groups={groups}
      renderRow={renderRow}
      selectable={false}
      empty={<NothingHere tab={tab} query={query} />}
    />
  );
}

const EMPTY: Record<PullTab, { title: string; text: string }> = {
  review: {
    title: "Nothing waits for a review",
    text: "Open pull requests that nobody has approved or sent back appear here.",
  },
  open: { title: "No open pull requests", text: "Approve an agent's run and open a pull request from it." },
  merged: { title: "Nothing was merged yet", text: "Merged pull requests are kept here." },
  all: { title: "No pull requests yet", text: "Approve an agent's run and open a pull request from it." },
};
function NothingHere({ tab, query }: { tab: PullTab; query: string }) {
  const some = useDerived(["pullRequests"], () => store.all("pullRequests").length > 0);
  if (query)
    return (
      <EmptyState
        icon={<SearchX />}
        title="No pull requests match"
        action={
          <Button onClick={() => setQuery({ q: null, tab: tab === "open" ? null : tab })}>Remove the filters</Button>
        }
      >
        {tab === "all" ? "Try fewer words or filters." : "Remove a filter, or look at all pull requests."}
      </EmptyState>
    );
  const { title, text } = EMPTY[tab];
  return (
    <EmptyState
      icon={<GitPullRequest />}
      title={some ? title : EMPTY.all.title}
      action={
        some && tab !== "all" ? (
          <Button onClick={() => setQuery({ tab: "all" }, {})}>Show all pull requests</Button>
        ) : (
          <Button asChild>
            <Link href="/executions?q=state:ready">Show runs to review</Link>
          </Button>
        )
      }
    >
      {some ? text : EMPTY.all.text}
    </EmptyState>
  );
}
