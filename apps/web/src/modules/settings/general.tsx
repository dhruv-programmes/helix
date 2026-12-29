import { Badge, Button, LoadError, Skeleton } from "@/components/ui/basics.tsx";
import { useCan } from "@/data/access.ts";
import { useApi } from "@/data/queries.ts";
import { useSession } from "@/data/sync.ts";
import { duration, plural } from "@/lib/format.ts";
import { RolesLink } from "./members.tsx";
import { Fact, Group, Locked, Setting, TextSetting, Toggle } from "./parts.tsx";
import { saveWorkspace } from "./workspace-settings.ts";

/* ── General ── */

export function General() {
  const workspace = useSession((session) => session.workspace);
  const canChange = useCan("workspace.manage");
  if (!workspace) return null;
  const { settings } = workspace;
  return (
    <>
      {!canChange && (
        <Locked needs="workspace.manage" action="change them">
          You can read these settings.
        </Locked>
      )}
      <Group title="Workspace">
        <Setting id="name" label="Name" htmlFor="workspace-name" help="Shown in the sidebar and in invitations.">
          {canChange ? (
            <TextSetting
              id="workspace-name"
              label="The name"
              value={workspace.name}
              maxLength={80}
              onSave={(name) => saveWorkspace({ name })}
            />
          ) : (
            <Fact className="text-ink">{workspace.name}</Fact>
          )}
        </Setting>
        <Setting id="access" label="Who may do what">
          <RolesLink />
        </Setting>
      </Group>
      <Group title="Agent runs">
        <Setting
          id="sync"
          label="Move issues along with their runs"
          help="An issue goes to In progress when a run starts working on it, and to In review when the run is ready. Nothing is ever resolved this way."
        >
          <Toggle
            label="Move issues along with their runs"
            checked={settings.syncIssueStatus}
            canChange={canChange}
            onChange={(syncIssueStatus) =>
              void saveWorkspace({ settings: { syncIssueStatus } }, "save this setting").catch(() => {})
            }
          />
        </Setting>
        <Setting
          id="checks"
          label="Ask for confirmation when checks have not passed"
          help="Whoever approves a run while HELIX's own checks are failing or missing has to say so first. That is always recorded with the run."
        >
          <Toggle
            label="Ask for confirmation when checks have not passed"
            checked={settings.requirePassingChecks}
            canChange={canChange}
            onChange={(requirePassingChecks) =>
              void saveWorkspace({ settings: { requirePassingChecks } }, "save this setting").catch(() => {})
            }
          />
        </Setting>
      </Group>
    </>
  );
}

/* ── About ── */

export function About() {
  const { data, error, refetch, isFetching } = useApi("system.health", {}, { staleTime: 0, refetchInterval: 30_000 });
  return (
    <>
      <Group
        id="health"
        title="This server"
        action={
          <Button disabled={isFetching} onClick={() => void refetch()}>
            Check again
          </Button>
        }
      >
        {error && <LoadError error={error} retry={() => void refetch()} what="the state of the server" />}
        {data ? (
          <div aria-live="polite">
            {data.details && (
              <Setting id="version" label="Version">
                <Fact className="tabular-nums text-ink">{data.details.version}</Fact>
              </Setting>
            )}
            <Setting id="database" label="Database" help="Holds everything except files.">
              <Health ok={data.database} />
            </Setting>
            <Setting id="storage" label="File storage" help="Holds screenshots, attachments, recordings and exports.">
              <Health ok={data.storage} />
            </Setting>
            {data.details && (
              <>
                <Setting id="jobs" label="Background work" help="Emails, webhooks, automations and clean-up wait here.">
                  <Fact className="tabular-nums">
                    {data.details.jobsPending === 0
                      ? "Nothing waiting"
                      : `${plural(data.details.jobsPending, "task")} waiting`}
                  </Fact>
                </Setting>
                <Setting id="uptime" label="Running for">
                  <Fact className="tabular-nums">{uptime(data.details.uptimeSeconds)}</Fact>
                </Setting>
              </>
            )}
          </div>
        ) : (
          !error && <Skeleton lines={5} className="border-t border-line py-4" />
        )}
      </Group>
      <Group id="licence" title="HELIX">
        <Setting
          id="licence-name"
          label="Licence"
          help="Free to use, change and share. The text is in the file LICENSE."
        >
          <Fact>Apache-2.0</Fact>
        </Setting>
        <Setting
          id="docs"
          label="Documentation"
          help="Part of the repository this HELIX was installed from: HTTPS, backups, upgrades and runners."
        >
          <code className="break-all font-mono text-xs text-muted">docs/self-hosting.md</code>
        </Setting>
        <Setting id="privacy" label="What leaves this server" help="No usage statistics and no update checks.">
          <Fact>Only what you connect</Fact>
        </Setting>
      </Group>
    </>
  );
}
const Health = ({ ok }: { ok: boolean }) =>
  ok ? <Badge tone="good">Working</Badge> : <Badge tone="bad">Not reachable</Badge>;
const uptime = (seconds: number) =>
  seconds < 2 * 24 * 3600 ? duration(seconds * 1000) : `${Math.floor(seconds / (24 * 3600))} days`;
