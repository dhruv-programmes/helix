import {
  type Activity,
  type Comment,
  DEFAULT_PREFERENCES,
  EVIDENCE_LEVELS,
  type Execution,
  type PullRequest,
} from "@helix/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandBar } from "@/commands/bar.tsx";
import { startShortcuts } from "@/commands/keys.ts";
import { closeCommandBar, openCommandBar } from "@/commands/registry.ts";
import { Timeline } from "@/components/activity.tsx";
import { FileList } from "@/components/diff/file-list.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { queryClient } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { useSession } from "@/data/sync.ts";
import { Commits } from "@/modules/development/commits.tsx";
import { ChangesPanel } from "@/modules/executions/changes-panel.tsx";
import { IntegrationsPage } from "@/modules/integrations/integrations.tsx";
import { navigate } from "@/nav/router.ts";

const at = "2026-01-01T00:00:00.000Z";
const SHA = "abcdef0123456789abcdef0123456789abcdef01";
const maya = { type: "user" as const, id: "usr_1", name: "Maya" };
const run = {
  id: "exe_1",
  number: 4,
  issueId: "iss_1",
  agentId: "agt_1",
  state: "failed",
  filesChanged: 1,
  additions: 1,
  deletions: 0,
  headSha: SHA,
  flags: [],
  evidence: Object.fromEntries(EVIDENCE_LEVELS.map((level) => [level, null])),
  usage: { inputTokens: null, outputTokens: null, costUsd: null, turns: 0, toolCalls: 0 },
  createdAt: at,
  updatedAt: at,
} as unknown as Execution;
const pr = { id: "pul_1", number: 7, title: "A fix", headSha: SHA } as PullRequest;
const commits = [{ sha: SHA, message: "Fix it", author: "HELIX Agent", committedAt: at }];
/** Ids sort by time, as real ones do. */
const entry = (n: number, more: Partial<Activity> = {}): Activity => ({
  id: `act_${String(n).padStart(3, "0")}`,
  actor: maya,
  verb: "issue.updated",
  subjectType: "issue",
  subjectId: "iss_1",
  projectId: "prj_1",
  data: { changes: { priority: { from: "low", to: "high" } } },
  createdAt: new Date(Date.parse(at) + n * 1000).toISOString(),
  ...more,
});

let answers: Record<string, (query: URLSearchParams) => unknown> = {};
let asked: string[] = [];
let stop: () => void;
beforeEach(() => {
  asked = [];
  answers = {};
  vi.stubGlobal("fetch", async (address: string) => {
    const url = new URL(address, "http://localhost");
    asked.push(url.pathname + url.search);
    const name = Object.keys(answers).find((path) => url.pathname.endsWith(path));
    return new Response(JSON.stringify(name ? answers[name]?.(url.searchParams) : []), {
      headers: { "content-type": "application/json" },
    });
  });
  store.load(
    {
      issues: [{ id: "iss_1", identifier: "HEL-1", title: "Slow checkout", status: "todo", labelIds: [] }],
      users: [{ id: "usr_1", name: "Maya", role: "owner", active: true }],
      executions: [run],
      pullRequests: [pr],
      integrations: [
        {
          id: "int_1",
          kind: "github",
          name: "GitHub",
          status: "connected",
          config: {},
          permissions: [],
          hasSecret: true,
        },
      ],
    } as never,
    1,
  );
  useSession.setState({ phase: "ready", me: { userId: "usr_1", preferences: DEFAULT_PREFERENCES } });
  stop = startShortcuts();
});
afterEach(() => {
  stop();
  act(() => closeCommandBar());
  cleanup();
  queryClient.clear();
  act(() => navigate("/", { replace: true }));
  vi.unstubAllGlobals();
});
const show = (children: ReactNode) =>
  render(<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>);
const previews = () => [...document.querySelectorAll<HTMLElement>("[data-obj]")].map((element) => element.dataset.obj);

describe("previews", () => {
  it("links to a commit, which is in no table of the browser", () => {
    show(<ObjectLink target={{ type: "commit", id: `exe_1/${SHA}` }}>abcdef0</ObjectLink>);
    const link = screen.getByRole("link", { name: "abcdef0" });
    expect(link.getAttribute("href")).toBe(`/executions/exe_1?tab=changes&commit=${SHA}`);
    expect(link.dataset.obj).toBe(`commit:exe_1/${SHA}`);
  });

  it("are on the commits of a pull request and of a run, and the wanted one is marked", () => {
    show(<Commits pr={pr} commits={commits} wanted="abcdef0" />);
    expect(previews()).toEqual([`commit:pul_1/${SHA}`]);
    expect(document.querySelector("li[aria-current]")?.textContent).toContain("Fix it");
    cleanup();

    act(() => navigate(`/executions/exe_1?tab=changes&commit=${SHA}`));
    show(<ChangesPanel run={run} commits={commits} />);
    expect(previews()).toEqual([`commit:exe_1/${SHA}`]);
    expect(document.querySelector("li[aria-current]")?.textContent).toContain("Fix it");
  });

  it("are on every changed file, also by the arrow keys", () => {
    const file = { path: "src/cart.ts", status: "modified", additions: 1, deletions: 0 };
    show(
      <FileList
        subject={{ type: "execution", id: "exe_1" }}
        models={[{ file } as never]}
        viewed={new Set()}
        current={null}
        threadsIn={new Map()}
        onPick={() => {}}
        filterRef={null}
      />,
    );
    expect(previews()).toEqual(["file:exe_1/src/cart.ts"]);
    // The list keeps its arrow keys to itself. Previews still have to know that the keyboard is in use.
    window.dispatchEvent(new Event("pointerdown"));
    const field = screen.getByRole("textbox");
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(document.documentElement.dataset.input).toBe("keyboard");
  });

  it("are on the integrations that are connected", () => {
    show(<IntegrationsPage params={{}} />);
    expect(previews()).toEqual(["integration:int_1"]);
  });
});

describe("activity in the command bar", () => {
  const search = async (hits: object[], activity: object[]) => {
    answers = { "/search": () => ({ hits, activity, semantic: false }) };
    show(<CommandBar />);
    act(() => openCommandBar({ initialQuery: "zzz maya approved", context: { targets: [], path: "/" } }));
    await screen.findByRole("group", { name: "Activity" });
  };
  const approved = {
    ...entry(9, { verb: "execution.reviewed", subjectType: "execution", subjectId: "exe_1" }),
    data: { decision: "approved", number: 4, note: "" },
    subjectTitle: "Run 4 HEL-1 Slow checkout",
  };
  const text = (score: number) => ({
    type: "feedback",
    id: "fbk_1",
    title: "My card was approved",
    snippet: "approved",
    ranges: [],
    score,
    parent: null,
  });
  const groups = () => screen.getAllByRole("group").map((group) => group.getAttribute("aria-label"));

  it("says who did what to which object, and opens the entry", async () => {
    await search([text(0.6)], [approved]);
    const option = within(screen.getByRole("group", { name: "Activity" })).getByRole("option");
    expect(option.textContent).toContain("Run 4 HEL-1 Slow checkout");
    expect(option.textContent).toContain("Maya approved this run");
    expect(option.querySelector("a, [data-obj]"), "the line is one thing to choose").toBeNull();
    act(() => option.click());
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      "/executions/exe_1?tab=evidence#act_009",
    );
  });

  it("comes before text that holds only some of the words, and after text that holds them all", async () => {
    await search([text(0.6)], [approved]);
    expect(groups().slice(-2)).toEqual(["Activity", "In text and code"]);
    act(() => closeCommandBar());
    cleanup();
    queryClient.clear();
    await search([text(1.4)], [approved]);
    expect(groups().slice(-2)).toEqual(["In text and code", "Activity"]);
  });
});

describe("arriving at one entry of a history", () => {
  const history = (all: Activity[]) => (query: URLSearchParams) => {
    const cursor = query.get("cursor");
    const newestFirst = all.toReversed().filter(({ id }) => !cursor || id < cursor);
    return { items: newestFirst.slice(0, 50), nextCursor: newestFirst.length > 50 ? newestFirst[49]?.id : null };
  };
  const marked = () => document.querySelector("li[aria-current]")?.id;

  it("fetches as far back as it is, unfolds it and marks it", async () => {
    answers = { "/activity": history(Array.from({ length: 170 }, (_, n) => entry(n))), "/comments": () => [] };
    act(() => navigate("/issues/HEL-1#act_060"));
    show(<Timeline subject={{ type: "issue", id: "iss_1" }} composer={false} />);
    await waitFor(() => expect(marked()).toBe("act_060"));
    // The page before the entry's own was not needed.
    expect(asked.filter((path) => path.includes("/activity"))).toHaveLength(3);
  });

  it("asks for nothing more when the entry is not there", async () => {
    answers = { "/activity": history(Array.from({ length: 70 }, (_, n) => entry(n))), "/comments": () => [] };
    act(() => navigate("/issues/HEL-1#act_999"));
    show(<Timeline subject={{ type: "issue", id: "iss_1" }} composer={false} />);
    await screen.findByText(/more changes/);
    expect(marked()).toBeUndefined();
    expect(asked.filter((path) => path.includes("/activity"))).toHaveLength(1);
  });

  it("marks a comment, and goes to the line that one was written on", async () => {
    const comment = (id: string, anchor: Comment["anchor"]) =>
      ({
        id,
        subjectType: "execution",
        subjectId: "exe_1",
        author: maya,
        body: "Look here",
        anchor,
        resolvedAt: null,
        createdAt: at,
        updatedAt: at,
      }) as Comment;
    const anchor = { path: "src/cart.ts", side: "new", line: 3, sha: SHA } as Comment["anchor"];
    answers = {
      "/activity": () => ({ items: [], nextCursor: null }),
      "/comments": () => [comment("cmt_1", null), comment("cmt_2", anchor)],
    };
    act(() => navigate("/executions/exe_1?tab=evidence#cmt_1"));
    show(<Timeline subject={{ type: "execution", id: "exe_1" }} composer={false} />);
    await waitFor(() => expect(marked()).toBe("cmt_1"));
    act(() => navigate("/executions/exe_1?tab=evidence#cmt_2"));
    await waitFor(() => expect(window.location.search).toBe("?tab=changes"));
    expect(window.location.hash).toBe("#cmt_2");
  });
});
