import type { Project, PullRequest, Repository, RepositoryConfig } from "@helix/contracts";
import { ChevronDown, Plus, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { CopyButton } from "@/components/code.tsx";
import { Parts, Segmented } from "@/components/obsidian/analytics/parts.tsx";
import { PullRequestRowContent } from "@/components/rows.tsx";
import { Badge, Button, Field, Input, LoadError, Skeleton } from "@/components/ui/basics.tsx";
import { RepositoryMark } from "@/components/ui/brands.tsx";
import { confirmAction, Dialog } from "@/components/ui/dialog.tsx";
import { OptionList } from "@/components/ui/picker.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRelated, useTable } from "@/data/hooks.ts";
import { change, mutate } from "@/data/mutate.ts";
import { useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { ApiError } from "@/lib/api.ts";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { setQuery, useQueryParam } from "@/nav/router.ts";
import { allowPath, shellOf } from "../executions/start-commands.ts";
import { updateRepository, updateRepositoryConfig } from "./actions.ts";
import { readLines } from "./facts.ts";
import { Box, ObjectRow, Quiet, Section, Setting } from "./parts.tsx";

const SHOWN = 30;
const STATE_ORDER: Record<PullRequest["state"], number> = { open: 0, draft: 1, merged: 2, closed: 2 };

/** Where the code is, how it is checked, and what is proposed for it. */
export function CodeTab({ project }: { project: Project }) {
  const canManage = useCan("projects.manage") && project.archivedAt === null;
  const repositories = useRelated("repositories", "projectId", project.id);
  const asked = useQueryParam("repository");
  const linking = useQueryParam("link") === "1";
  const pulls = useDerived(
    ["pullRequests"],
    () =>
      [...store.by("pullRequests", "projectId", project.id)].sort(
        (a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || b.updatedAt.localeCompare(a.updatedAt),
      ),
    [project.id],
  );
  const [all, setAll] = useState(false);
  return (
    <div className="flex w-full max-w-5xl flex-col gap-8 px-5 py-5">
      <Section
        title="Repositories"
        action={
          canManage && (
            <Button onClick={() => setQuery({ link: "1" })}>
              <Plus /> Link a repository
            </Button>
          )
        }
      >
        {repositories.length === 0 ? (
          <Quiet>
            {canManage
              ? "Link the repository that holds this project's code, so agents can work in it and HELIX can check what they change."
              : "No repository is linked. Someone with the admin role can link one."}
          </Quiet>
        ) : (
          <Box>
            <ul>
              {repositories.map((repository) => (
                <RepositoryItem
                  key={repository.id}
                  repository={repository}
                  isOpen={repository.id === asked}
                  canManage={canManage}
                />
              ))}
            </ul>
          </Box>
        )}
      </Section>
      <Section
        title="Pull requests"
        note={pulls.length > 0 ? `${pulls.filter((pull) => STATE_ORDER[pull.state] < 2).length} open` : undefined}
      >
        {pulls.length === 0 ? (
          <Quiet>Pull requests for this project appear here, from agents and from people.</Quiet>
        ) : (
          <Box>
            <ul>
              {(all ? pulls : pulls.slice(0, SHOWN)).map((pull) => (
                <ObjectRow key={pull.id} target={{ type: "pull_request", id: pull.id }}>
                  <PullRequestRowContent pr={pull} />
                </ObjectRow>
              ))}
            </ul>
          </Box>
        )}
        {pulls.length > SHOWN && !all && (
          <Button variant="ghost" className="mt-2" onClick={() => setAll(true)}>
            Show {pulls.length - SHOWN} more
          </Button>
        )}
      </Section>
      {linking && canManage && <LinkRepository project={project} onClose={() => setQuery({ link: null })} />}
    </div>
  );
}

const CHECKS: [keyof RepositoryConfig, string][] = [
  ["lintCommand", "lint"],
  ["buildCommand", "build"],
  ["testCommand", "tests"],
  ["browserCommand", "browser check"],
];
function RepositoryItem({
  repository,
  isOpen,
  canManage,
}: {
  repository: Repository;
  isOpen: boolean;
  canManage: boolean;
}) {
  const { config } = repository;
  const checks = CHECKS.filter(([key]) => config[key]).map(([, label]) => label);
  const panel = `repository-${repository.id}`;
  return (
    <li className="border-b border-line last:border-0">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={panel}
        data-obj={`repository:${repository.id}`}
        onClick={() => setQuery({ repository: isOpen ? null : repository.id })}
        className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-sm hover:bg-hover"
      >
        <ChevronDown className={cn("size-3.5 shrink-0 text-faint", !isOpen && "-rotate-90")} aria-hidden />
        <RepositoryMark provider={repository.provider} className="size-4" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-medium">{repository.name}</span>
          <span className="truncate font-mono text-2xs text-subtle">{repository.location}</span>
        </span>
        <span
          className={cn(
            "hidden items-center gap-1.5 text-xs @2xl/dashboard-shell:flex",
            checks.length > 0 ? "text-muted" : "text-warn",
          )}
        >
          {checks.length > 0 ? (
            `Checks: ${checks.join(", ")}`
          ) : (
            <>
              <TriangleAlert className="size-3.5" aria-hidden /> No checks
            </>
          )}
        </span>
        <span className="hidden max-w-32 shrink-0 truncate font-mono text-2xs text-subtle @lg/dashboard-shell:block">
          {repository.defaultBranch}
        </span>
        <Badge>{repository.provider === "github" ? "GitHub" : "Local"}</Badge>
      </button>
      {isOpen && (
        <div id={panel} className="border-t border-line px-4 pt-4 pb-5">
          <RepositorySettings repository={repository} canManage={canManage} hasChecks={checks.length > 0} />
        </div>
      )}
    </li>
  );
}

const COMMANDS: {
  key: "setupCommand" | "lintCommand" | "buildCommand" | "testCommand" | "browserCommand";
  label: string;
  placeholder: string;
  help: string;
}[] = [
  {
    key: "setupCommand",
    label: "Setup",
    placeholder: "pnpm install --frozen-lockfile",
    help: "Runs once in every fresh working copy.",
  },
  { key: "lintCommand", label: "Lint", placeholder: "pnpm lint", help: "Style and types." },
  { key: "buildCommand", label: "Build", placeholder: "pnpm build", help: "Proves that it still compiles." },
  { key: "testCommand", label: "Tests", placeholder: "pnpm test", help: "The strongest evidence that a fix works." },
  {
    key: "browserCommand",
    label: "Browser check",
    placeholder: "pnpm playwright test",
    help: "End-to-end tests, if there are any.",
  },
];
function RepositorySettings({
  repository,
  canManage,
  hasChecks,
}: {
  repository: Repository;
  canManage: boolean;
  hasChecks: boolean;
}) {
  const { id, config, provider } = repository;
  const set = (patch: Partial<RepositoryConfig>) => updateRepositoryConfig(id, patch);
  const isLocal = provider === "local";
  const command = allowPath(shellOf(repository.location), repository.location);
  return (
    <div className="flex max-w-3xl flex-col gap-7">
      <section>
        <h3 className="text-sm font-semibold">Commands</h3>
        <p className="mt-0.5 mb-3 text-sm text-muted">
          HELIX runs these itself after an agent has finished. Their exit codes are the evidence you review, whatever
          the agent says.
          {!hasChecks && (
            <span className="text-warn">
              {" "}
              Without a lint, build or test command nothing an agent does can be verified.
            </span>
          )}
        </p>
        <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2">
          {COMMANDS.map(({ key, label, placeholder, help }) => (
            <Setting
              key={key}
              label={label}
              help={help}
              placeholder={placeholder}
              value={config[key] ?? ""}
              canEdit={canManage}
              mono
              maxLength={1000}
              onSave={(text) => set({ [key]: text || null })}
            />
          ))}
          <Setting
            label="Time limit in minutes"
            help="A command that takes longer is stopped and counts as failed."
            value={String(config.commandTimeoutMinutes)}
            canEdit={canManage}
            check={(text) =>
              /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= 120 ? null : "Enter a number from 1 to 120"
            }
            onSave={(text) => set({ commandTimeoutMinutes: Number(text) })}
          />
        </div>
      </section>
      <section className="flex flex-col gap-4">
        <h3 className="-mb-2 text-sm font-semibold">What agents may touch</h3>
        <Setting
          label="Never change"
          help={
            <>
              One pattern per line, such as <code className="font-mono">infra/**</code>. Agents are told to leave these
              files alone, and a run that changed one is flagged for its reviewer. What else a run may touch is chosen
              when it starts.
            </>
          }
          rows="many"
          mono
          value={config.protectedPaths.join("\n")}
          empty="No file is protected"
          placeholder={".github/**\ninfra/**"}
          canEdit={canManage}
          check={(text) =>
            readLines(text).length > 100
              ? "Use at most 100 patterns"
              : readLines(text).some((line) => line.length > 200)
                ? "A pattern can have at most 200 characters"
                : null
          }
          onSave={(text) => set({ protectedPaths: readLines(text) })}
        />
        <Setting
          label="Instructions for agents"
          help="Every agent that works here reads this first: conventions, traps, what a good change looks like."
          rows="many"
          value={config.instructions}
          maxLength={20_000}
          canEdit={canManage}
          placeholder="Every change to the checkout needs a test in src/checkout."
          onSave={(instructions) => set({ instructions })}
        />
      </section>
      <section className="flex flex-col gap-4">
        <h3 className="-mb-2 text-sm font-semibold">Where it is</h3>
        <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2">
          {isLocal && (
            <Setting
              label="Name"
              value={repository.name}
              canEdit={canManage}
              maxLength={200}
              check={(text) => (text ? null : "Give the repository a name")}
              onSave={(name) => updateRepository(id, { name })}
            />
          )}
          <Setting
            label="Default branch"
            help="New work starts from it, and goes back to it."
            value={repository.defaultBranch}
            canEdit={canManage}
            mono
            maxLength={200}
            check={(text) => (text ? null : "Enter the name of a branch")}
            onSave={(defaultBranch) => updateRepository(id, { defaultBranch })}
          />
          <Setting
            className="sm:col-span-2"
            label={isLocal ? "Folder on the runner's machine" : "Address"}
            value={repository.location}
            canEdit={canManage}
            mono
            maxLength={500}
            check={(text) =>
              text ? null : isLocal ? "Enter the full path" : "Enter owner/name or an https:// address"
            }
            onSave={(location) => updateRepository(id, { location })}
          />
        </div>
        {isLocal && (
          <div className="rounded-lg bg-sunken px-3 py-2.5 text-sm">
            <p>
              Whether this folder is trusted is decided on the runner's machine, not here. The runner refuses local
              folders until it is started with
            </p>
            <p className="mt-1.5 flex items-center gap-1">
              <code className="min-w-0 truncate font-mono text-xs">{command}</code>
              <CopyButton text={command} />
            </p>
            <p className="mt-1.5 text-muted">
              HELIX works in copies of its own. It does not touch the files or the branch you have checked out there.
            </p>
          </div>
        )}
      </section>
      {canManage && <Unlink repository={repository} />}
    </div>
  );
}

function Unlink({ repository }: { repository: Repository }) {
  const { runs, pulls } = useDerived(
    ["executions", "pullRequests"],
    () => ({
      runs: store.by("executions", "repositoryId", repository.id).length,
      pulls: store.by("pullRequests", "repositoryId", repository.id).length,
    }),
    [repository.id],
  );
  const lost = [runs > 0 && plural(runs, "agent run"), pulls > 0 && plural(pulls, "pull request")].filter(Boolean);
  return (
    <section className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-4">
      <p className="min-w-0 flex-1 basis-64 text-sm text-muted">
        Unlinking removes {lost.length > 0 ? `${lost.join(" and ")} from HELIX` : "it from HELIX"}. The repository
        itself is not touched.
      </p>
      <Button
        className="text-bad"
        onClick={() =>
          confirmAction({
            title: `Unlink ${repository.name}?`,
            description: `${lost.length > 0 ? `This deletes ${lost.join(" and ")} with their logs, changes and evidence.` : "Its commands and instructions are deleted."} This cannot be undone. The repository itself is not touched.`,
            confirmLabel: "Unlink repository",
            tone: "danger",
            onConfirm: () => {
              setQuery({ repository: null });
              change(
                "repositories.delete",
                { params: { id: repository.id } },
                {
                  optimistic: [{ collection: "repositories", id: repository.id, change: null }],
                  failure: `unlink ${repository.name}`,
                },
              );
            },
          })
        }
      >
        Unlink repository
      </Button>
    </section>
  );
}

/* ── Linking one ── */

const FORM = "link-repository";
type Provider = Repository["provider"];

function LinkRepository({ project, onClose }: { project: Project; onClose: () => void }) {
  const github = useTable("integrations").some(
    (integration) => integration.kind === "github" && integration.status !== "disabled",
  );
  const [provider, setProvider] = useState<Provider>(github ? "github" : "local");
  const [location, setLocation] = useState("");
  const [ownName, setOwnName] = useState<string | null>(null);
  const [branch, setBranch] = useState("main");
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const lastPart =
    location
      .trim()
      // Windows copies a path with quotes around it. The server leaves them out too.
      .replace(/^(["'])(.*)\1$/, "$2")
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) ?? "";
  const name = ownName ?? (provider === "local" ? lastPart : location);

  const submit = async () => {
    const wrong: Record<string, string> = {
      ...(location.trim()
        ? {}
        : { location: provider === "github" ? "Choose a repository" : "Enter the full path to the repository" }),
      ...(branch.trim() ? {} : { defaultBranch: "Enter the name of a branch" }),
      ...(location.trim() && !name.trim() ? { name: "Give the repository a name" } : {}),
    };
    setProblems(wrong);
    if (Object.keys(wrong).length > 0 || saving) return;
    setSaving(true);
    try {
      const repository = await mutate(
        "repositories.create",
        {
          params: { id: project.id },
          body: { provider, name: name.trim(), location: location.trim(), defaultBranch: branch.trim() },
        },
        { failure: null },
      );
      setQuery({ link: null, repository: repository?.id ?? null });
    } catch (error) {
      setSaving(false);
      const fields = error instanceof ApiError ? error.fields : {};
      setProblems(
        Object.keys(fields).length > 0
          ? fields
          : { form: error instanceof Error ? error.message : "The repository could not be linked. Try again." },
      );
    }
  };
  const choose = (next: Provider) => {
    setProvider(next);
    setLocation("");
    setOwnName(null);
    setProblems({});
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Link a repository to ${project.name}`}
      className="max-w-lg"
      footer={
        <>
          {problems.form && (
            <p role="alert" className="min-w-0 flex-1 text-xs text-bad">
              {problems.form}
            </p>
          )}
          <span className="ml-auto flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              type="submit"
              form={FORM}
              disabled={saving || !location.trim() || (provider === "github" && !github)}
            >
              {saving ? "Linking" : "Link repository"}
            </Button>
          </span>
        </>
      }
    >
      <form
        id={FORM}
        className="flex flex-col gap-4 px-4 pt-1 pb-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Parts>
          <Segmented
            label="Where the repository is"
            value={provider}
            options={[
              { id: "github", label: "On GitHub" },
              { id: "local", label: "On a runner's machine" },
            ]}
            onChange={choose}
          />
        </Parts>
        {provider === "github" ? (
          <GithubChoice
            isConnected={github}
            chosen={location}
            problem={problems.location}
            onChoose={(repository) => {
              setLocation(repository.location);
              setOwnName(repository.name);
              setBranch(repository.defaultBranch);
              setProblems({});
            }}
          />
        ) : (
          <>
            <Field
              label="Folder"
              htmlFor={`${FORM}-location`}
              error={problems.location}
              help="The full path on the machine where the runner is started."
            >
              <Input
                id={`${FORM}-location`}
                // The dialog was just opened to type this.
                autoFocus
                value={location}
                placeholder="/srv/git/storefront"
                spellCheck={false}
                maxLength={500}
                aria-invalid={Boolean(problems.location)}
                onChange={(event) => setLocation(event.target.value)}
                className="font-mono text-xs"
              />
            </Field>
            <Field label="Name" htmlFor={`${FORM}-name`} error={problems.name}>
              <Input
                id={`${FORM}-name`}
                value={name}
                maxLength={200}
                aria-invalid={Boolean(problems.name)}
                onChange={(event) => setOwnName(event.target.value)}
              />
            </Field>
          </>
        )}
        {(provider === "local" || location) && (
          <Field
            label="Default branch"
            htmlFor={`${FORM}-branch`}
            error={problems.defaultBranch}
            help="New work starts from it, and goes back to it."
          >
            <Input
              id={`${FORM}-branch`}
              value={branch}
              spellCheck={false}
              maxLength={200}
              aria-invalid={Boolean(problems.defaultBranch)}
              onChange={(event) => setBranch(event.target.value)}
              className="font-mono text-xs"
            />
          </Field>
        )}
        {(provider === "local" || github) && (
          <p className="text-xs text-subtle">Next, you set the commands that install, test and build it.</p>
        )}
      </form>
    </Dialog>
  );
}

interface GithubRepository {
  name: string;
  location: string;
  defaultBranch: string;
  canPush: boolean;
}
function GithubChoice({
  isConnected,
  chosen,
  problem,
  onChoose,
}: {
  isConnected: boolean;
  chosen: string;
  problem: string | undefined;
  onChoose: (repository: GithubRepository) => void;
}) {
  const { data, isPending, error, refetch } = useApi("integrations.githubRepos", {}, { enabled: isConnected });
  const linked = useTable("repositories");
  const taken = new Set(linked.map((repository) => repository.location));
  if (!isConnected)
    return (
      <p className="text-sm text-muted">
        GitHub is not connected.{" "}
        <Link href="/integrations" className="text-ink underline decoration-line-strong underline-offset-3">
          Connect it under Integrations
        </Link>
        , then choose a repository here.
      </p>
    );
  if (error) return <LoadError what="your repositories" error={error} retry={() => void refetch()} />;
  if (isPending) return <Skeleton lines={5} className="py-2" />;
  if (data.length === 0)
    return (
      <p className="text-sm text-muted">
        The connected GitHub account cannot see any repository. Give it access on GitHub, then open this again.
      </p>
    );
  const current = data.find((repository) => repository.location === chosen);
  return (
    <div className="flex flex-col gap-1.5">
      <div className={cn("overflow-hidden rounded-lg shadow-control", problem && "shadow-[0_0_0_1.5px_var(--hx-bad)]")}>
        <OptionList
          placeholder="Find a repository"
          emptyText="No repository with that name"
          onDone={() => {}}
          options={data.map((repository) => ({
            id: repository.location,
            title: repository.name,
            selected: repository.location === chosen,
            ...(taken.has(repository.location)
              ? { hint: "Already linked" }
              : repository.canPush
                ? {}
                : { hint: "Read only" }),
            run: () => onChoose(repository),
          }))}
        />
      </div>
      {problem && (
        <p role="alert" className="text-xs text-bad">
          {problem}
        </p>
      )}
      {current && !current.canPush && (
        <p className="text-xs text-warn">
          The connected account may only read {current.name}, so HELIX cannot open pull requests in it.
        </p>
      )}
    </div>
  );
}
