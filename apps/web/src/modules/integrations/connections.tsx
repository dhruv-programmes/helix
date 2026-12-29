import type { Integration, IntegrationKind } from "@helix/contracts";
import { Check, CircleAlert, LockKeyhole, Minus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button, LoadError, Skeleton } from "@/components/ui/basics.tsx";
import { BrandMark, brandName, brandOfAddress } from "@/components/ui/brands.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useTable } from "@/data/hooks.ts";
import { useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { useSession } from "@/data/sync.ts";
import { useNow } from "@/lib/clock.ts";
import { agoLong, dateTime, plural } from "@/lib/format.ts";
import { askForNewWebhookSecret, askToDisconnect, forgetShown, test, useShown } from "./actions.ts";
import { accountOf, isLocalAddress, KIND_NAME, permissionParts, SECRET_NAME } from "./connection.ts";
import { ConnectionForm } from "./connection-form.tsx";
import { CopyValue, Fact, Facts, Head, Once, Section, State } from "./pieces.tsx";

/* GitHub, the AI provider and email: one credential each, tried before it is saved and every six hours after. */

const ABOUT: Record<IntegrationKind, { adds: string; without: string }> = {
  github: {
    adds: "HELIX can push an agent's branch, open the pull request, follow its checks and reviews, and merge it when you say so.",
    without: "Without it, agents still work in repositories on your runners, and you push and merge yourself.",
  },
  ai: {
    adds: "Questions about an issue, an error or a run are answered in full sentences.",
    without:
      "Without it, the same questions are answered from recorded facts. Coding agents do not use this key: they sign in on their runner.",
  },
  email: {
    adds: "HELIX sends invitations, and tells customers about progress when you ask it to.",
    without: "Without it, you copy invitation links and send them yourself.",
  },
};
export const useConnection = (kind: IntegrationKind): Integration | undefined =>
  useTable("integrations").find((row) => row.kind === kind);

export function ConnectionState({ row }: { row: Integration | undefined }) {
  if (!row) return <State tone="off">Not connected</State>;
  if (row.status === "error") return <State tone="bad">Needs attention</State>;
  return row.status === "disabled" ? <State tone="off">Off</State> : <State tone="good">Connected</State>;
}

export function Connection({ kind }: { kind: IntegrationKind }) {
  const row = useConnection(kind);
  const canManage = useCan("integrations.manage");
  const [isEditing, setEditing] = useState(false);
  const [testing, setTesting] = useState(false);
  const runTest = () => {
    setTesting(true);
    void test(kind).finally(() => setTesting(false));
  };
  return (
    <>
      <Head
        title={KIND_NAME[kind]}
        status={<ConnectionState row={row} />}
        actions={
          canManage &&
          row &&
          !isEditing && (
            <>
              <Button disabled={testing} onClick={runTest}>
                {testing ? "Testing" : "Test"}
              </Button>
              <Button onClick={() => setEditing(true)}>Change</Button>
              <Button variant="ghost" onClick={() => askToDisconnect(kind)}>
                Disconnect
              </Button>
            </>
          )
        }
      >
        <p>{ABOUT[kind].adds}</p>
        {!row && <p>{ABOUT[kind].without}</p>}
      </Head>
      {row?.status === "error" && !isEditing && (
        <div role="alert" className="flex items-start gap-2 rounded-lg bg-sunken p-3 text-sm shadow-control">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-bad" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="break-words font-medium">{row.lastError ?? "The last check failed."}</p>
            <p className="mt-0.5 text-xs text-muted">
              {canManage
                ? `Fix it at the other end and test again, or enter a new ${SECRET_NAME[kind]}.`
                : "An admin has to fix this. HELIX has told them."}
            </p>
          </div>
          {canManage && <Button onClick={() => setEditing(true)}>Enter a new {SECRET_NAME[kind]}</Button>}
        </div>
      )}
      {canManage && (!row || isEditing) ? (
        <ConnectionForm kind={kind} stored={row} {...(row ? { onDone: () => setEditing(false) } : {})} />
      ) : (
        row && <Connected row={row} />
      )}
      {kind === "github" && row && !isEditing && <GitHubExtras row={row} canManage={canManage} />}
    </>
  );
}

function Connected({ row }: { row: Integration }) {
  const { config, permissions } = row;
  const text = (key: string) => String(config[key] ?? "");
  const brand = brandOfAddress(text("baseUrl"));
  return (
    <>
      <Facts>
        {row.kind === "github" && (
          <>
            <Fact name="Account">{accountOf(row) ?? row.name}</Fact>
            <Fact name="API address">{text("apiUrl")}</Fact>
          </>
        )}
        {row.kind === "ai" && (
          <>
            <Fact name="Provider">
              <span className="inline-flex items-center gap-2">
                {brand && <BrandMark brand={brand} />}
                {brand ? brandName(brand) : config.provider === "anthropic" ? "Anthropic" : "OpenAI compatible"}
              </span>
            </Fact>
            <Fact name="Model">{text("model")}</Fact>
            <Fact name="API address">{text("baseUrl")}</Fact>
          </>
        )}
        {row.kind === "email" && (
          <>
            <Fact name="Sender">{text("from")}</Fact>
            <Fact name="Mail server">
              {text("host")}, port {text("port")}, {config.secure ? "TLS" : "STARTTLS"}
            </Fact>
            <Fact name="User name">{text("username") || <span className="text-muted">None</span>}</Fact>
          </>
        )}
        <Fact name={SECRET_NAME[row.kind].replace(/^./, (letter) => letter.toUpperCase())}>
          <span className="text-muted">{row.hasSecret ? "Stored, and never shown" : "None"}</span>
        </Fact>
        <Fact name="Last check">
          <LastCheck at={row.lastCheckedAt} />
          <span className="text-muted">. HELIX checks every 6 hours.</span>
        </Fact>
      </Facts>
      <Section
        title="What HELIX may do"
        note={row.status === "error" ? "As of the last check that worked." : undefined}
      >
        <ul className="flex flex-col gap-1.5 text-sm">
          {permissions.map((permission) => (
            <Permission key={permission.label} {...permission} />
          ))}
          {permissions.length === 0 && <li className="text-muted">Nothing was granted.</li>}
        </ul>
      </Section>
    </>
  );
}
function LastCheck({ at }: { at: string | null }) {
  const now = useNow();
  const words = at ? agoLong(at, now) : "never";
  return <span data-tip={at ? dateTime(at) : undefined}>{words.charAt(0).toUpperCase() + words.slice(1)}</span>;
}
function Permission({ label, granted }: Integration["permissions"][number]) {
  const { what, note } = permissionParts(label);
  // With a remark, "not granted" would be a guess: the service did not say.
  const word = granted ? "Allowed" : note ? "Not certain" : "Not allowed";
  return (
    <li className="flex items-start gap-2">
      {granted ? (
        <Check role="img" aria-label={word} className="mt-[3px] size-3.5 shrink-0 text-good" />
      ) : (
        <Minus role="img" aria-label={word} className="mt-[3px] size-3.5 shrink-0 text-faint" />
      )}
      <span className="min-w-0">
        <span className={granted ? undefined : "text-muted"}>{what}</span>
        {note && <span className="block text-xs text-subtle">{note}</span>}
      </span>
    </li>
  );
}

/* ── GitHub only ── */

function GitHubExtras({ row, canManage }: { row: Integration; canManage: boolean }) {
  const workspaceId = useSession((session) => session.workspace?.id ?? "");
  const shown = useShown((state) => (state.shown?.of === "github" ? state.shown : null));
  const { origin } = window.location;
  const address = `${origin}/hooks/github/${workspaceId}`;
  if (!canManage) return null;
  return (
    <>
      <Section
        title="Hear from GitHub at once"
        note="Add a webhook in GitHub, and checks, reviews, merges and deployments appear here as they happen. Without it, HELIX asks GitHub about open pull requests every few minutes."
      >
        {shown && (
          <Once title="Your webhook secret" label="Webhook secret" value={shown.secret} onDone={forgetShown}>
            Paste it into GitHub's webhook form now. HELIX does not show it again.
          </Once>
        )}
        <ol className="mb-3 flex list-decimal flex-col gap-1 pl-5 text-sm marker:text-subtle">
          <li>In the repository or organization on GitHub, open Settings, Webhooks, Add webhook.</li>
          <li>Fill in the values below.</li>
          <li>
            Choose individual events: Pull requests, Pull request reviews, Pull request review comments, Check suites,
            Check runs, Statuses, Deployment statuses.
          </li>
        </ol>
        <Facts>
          <Fact name="Payload URL">
            <CopyValue label="payload URL" value={address} />
          </Fact>
          <Fact name="Content type">
            <CopyValue label="content type" value="application/json" />
          </Fact>
          <Fact name="Secret">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-muted">
                {shown ? "Shown above" : "Made when GitHub was connected. It is shown once."}
              </span>
              {!shown && <Button onClick={askForNewWebhookSecret}>Make a new secret</Button>}
            </span>
          </Fact>
        </Facts>
        {isLocalAddress(origin) && (
          <p className="mt-2 flex items-start gap-1.5 text-xs text-muted">
            <CircleAlert className="mt-px size-3.5 shrink-0 text-warn" aria-hidden />
            You opened HELIX at {window.location.host}, which GitHub cannot reach. Use the address people reach it at
            from outside.
          </p>
        )}
      </Section>
      {row.status === "connected" && <Repositories />}
    </>
  );
}

const SOME = 8;
/** What the token can see, asked only when someone wants to know. */
function Repositories() {
  const canLink = useCan("projects.manage");
  const [isOpen, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const { data, error, refetch } = useApi("integrations.githubRepos", {}, { enabled: isOpen, staleTime: 5 * 60_000 });
  const linked = useDerived(["repositories"], () =>
    store
      .all("repositories")
      .map((repository) => plainLocation(repository.location))
      .join("\n"),
  ).split("\n");
  if (!canLink) return null;
  const shown = all ? data : data?.slice(0, SOME);
  return (
    <Section
      title="Repositories it can see"
      action={!isOpen && <Button onClick={() => setOpen(true)}>Ask GitHub</Button>}
      note={
        data && data.length > 0
          ? `${plural(data.length, "repository", "repositories")}, most recently pushed first. Link one to a project to send agents there.`
          : undefined
      }
    >
      {isOpen &&
        (error ? (
          <LoadError what="the repositories" error={error} retry={() => void refetch()} />
        ) : !shown ? (
          <Skeleton lines={4} />
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted">None. Give the token access to a repository in GitHub, then ask again.</p>
        ) : (
          <>
            <ul className="border-t border-line text-sm">
              {shown.map((repository) => (
                <li
                  key={repository.name}
                  className="flex min-h-9 flex-wrap items-center gap-x-3 border-b border-line py-1.5"
                >
                  <span className="flex min-w-0 flex-1 basis-48 items-center gap-1.5">
                    <span className="truncate">{repository.name}</span>
                    {repository.private && (
                      <LockKeyhole role="img" aria-label="Private" className="size-3 shrink-0 text-faint" />
                    )}
                  </span>
                  <Note>{linked.includes(plainLocation(repository.location)) && "Linked to a project"}</Note>
                  <Note>{repository.canPush ? "Can push" : "Read only"}</Note>
                </li>
              ))}
            </ul>
            {data && data.length > SOME && !all && (
              <Button variant="ghost" className="mt-1.5 -ml-2" onClick={() => setAll(true)}>
                Show all {data.length}
              </Button>
            )}
          </>
        ))}
    </Section>
  );
}
const Note = ({ children }: { children: ReactNode }) => <span className="text-xs text-muted">{children}</span>;
/** The same repository can be linked with or without ".git". */
const plainLocation = (location: string) => location.toLowerCase().replace(/(?:\.git)?\/*$/, "");
