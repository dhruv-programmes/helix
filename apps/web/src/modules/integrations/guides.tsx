import { CodeBlock } from "@/components/code.tsx";
import { Button } from "@/components/ui/basics.tsx";
import { AgentMark, type Brand, BrandMark } from "@/components/ui/brands.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { useCan } from "@/data/access.ts";
import { useTable } from "@/data/hooks.ts";
import { useNow } from "@/lib/clock.ts";
import { agoLong } from "@/lib/format.ts";
import { CAPABILITY_TEXT, whoCan } from "@/modules/settings/access.ts";
import { Link } from "@/nav/link.tsx";
import { setQuery, useQueryParam } from "@/nav/router.ts";
import { useConnection } from "./connections.tsx";
import { Choice, CopyValue, Fact, Facts, Head, Section, State } from "./pieces.tsx";
import {
  DEPLOY_WAYS,
  type DeployWay,
  deploySnippet,
  MCP_CLIENTS,
  MCP_TOOLS,
  type McpClient,
  mcpSnippet,
} from "./snippets.ts";

const isWindows = () => /Windows/.test(navigator.userAgent);

/* What other programs can use to reach HELIX. There is nothing to switch on: a token is what lets them in. */

function TokenHint({ scope }: { scope: string }) {
  const canCreate = useCan("integrations.manage");
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="text-muted">{scope}</span>
      {canCreate ? (
        <Button asChild>
          <Link href="/settings/tokens?new=1">Make a token</Link>
        </Button>
      ) : (
        <span className="text-muted">{whoCan("integrations.manage")} can make one.</span>
      )}
    </span>
  );
}

const CLIENT_NAME: Record<McpClient, string> = { claude: "Claude Code", codex: "Codex", cursor: "Cursor" };
const CLIENT_BRAND: Record<McpClient, Brand> = { claude: "claude_code", codex: "codex", cursor: "cursor" };

export function McpGuide() {
  const { origin } = window.location;
  const asked = useQueryParam("client") as McpClient | null;
  const client = asked && MCP_CLIENTS.includes(asked) ? asked : "claude";
  const { place, code, language } = mcpSnippet(client, origin, isWindows());
  return (
    <>
      <Head title="MCP server">
        <p>
          A coding tool on your own computer can look up issues, errors and documents in HELIX while you work, and write
          back what it found. This is for tools you start yourself. Agents that HELIX starts get their issue from HELIX.
        </p>
      </Head>
      <Facts>
        <Fact name="Address">
          <CopyValue label="MCP address" value={`${origin}/mcp`} />
        </Fact>
        <Fact name="Signs in with">
          <TokenHint scope="An API token" />
        </Fact>
      </Facts>
      <Section
        title="Add HELIX to your tool"
        note={`Put the token in an environment variable first, so it does not end up in a shared file: ${
          isWindows() ? '$env:HELIX_TOKEN = "..."' : 'export HELIX_TOKEN="..."'
        }`}
      >
        <Choice
          label="Tool"
          value={client}
          options={MCP_CLIENTS.map((id) => ({
            id,
            label: CLIENT_NAME[id],
            icon: <BrandMark brand={CLIENT_BRAND[id]} />,
          }))}
          onChange={(id) => setQuery({ client: id === "claude" ? null : id })}
        />
        <p className="mt-3 mb-1 text-xs text-muted">{place}</p>
        <CodeBlock code={code} language={language} className="mt-0" />
      </Section>
      <Section
        title="What it offers"
        note="A tool sees only what its token allows. It cannot start agents or approve their work. Text from customers is marked as such, so a careful agent does not take it for an instruction."
      >
        <div className="flex flex-col gap-4">
          {MCP_TOOLS.map((group) => (
            <div key={group.needs}>
              <p className="mb-1 text-xs text-subtle">With “{CAPABILITY_TEXT[group.needs].token}”</p>
              <dl className="border-t border-line text-sm">
                {group.tools.map((tool) => (
                  <div key={tool.name} className="flex flex-wrap gap-x-4 border-b border-line py-1.5">
                    <dt className="w-36 shrink-0 font-mono text-xs leading-5">{tool.name}</dt>
                    <dd className="min-w-0 flex-1 basis-56 text-muted">{tool.does}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      </Section>
    </>
  );
}

const WAY_NAME: Record<DeployWay, string> = { actions: "GitHub Actions", curl: "curl" };
export function DeployGuide() {
  const { origin } = window.location;
  const asked = useQueryParam("way") as DeployWay | null;
  const way = asked && DEPLOY_WAYS.includes(asked) ? asked : "actions";
  const { place, code, language } = deploySnippet(way, origin);
  const github = useConnection("github");
  return (
    <>
      <Head title="Deployments">
        <p>
          Your pipeline tells HELIX which commit went live where. A run whose change was in it then shows that as
          evidence, which is stronger than an agent saying it is done.
        </p>
        {github && (
          <p>Not needed if you use GitHub deployments and added the GitHub webhook: they arrive on their own.</p>
        )}
      </Head>
      <Facts>
        <Fact name="Address">
          <CopyValue label="address" value={`${origin}/hooks/deploy`} />
        </Fact>
        <Fact name="Signs in with">
          <TokenHint scope="An API token that may record evidence" />
        </Fact>
      </Facts>
      <Section title="Call it after a deployment">
        <Choice
          label="Way to call it"
          value={way}
          options={DEPLOY_WAYS.map((id) => ({ id, label: WAY_NAME[id] }))}
          onChange={(id) => setQuery({ way: id === "actions" ? null : id })}
        />
        <p className="mt-3 mb-1 text-xs text-muted">{place}</p>
        <CodeBlock code={code} language={language} className="mt-0" />
      </Section>
      <Section
        title="What to send"
        note="The answer lists the runs the deployment belongs to. An empty list means HELIX knows no run with that commit."
      >
        <Facts>
          <Fact name={<code className="font-mono text-xs">sha</code>}>
            <span className="text-muted">The full commit id, 40 characters. A short one is refused.</span>
          </Fact>
          <Fact name={<code className="font-mono text-xs">environment</code>}>
            <span className="text-muted">Where it went, for example production</span>
          </Fact>
          <Fact name={<code className="font-mono text-xs">status</code>}>
            <span className="text-muted">success or failure</span>
          </Fact>
          <Fact name={<code className="font-mono text-xs">url</code>}>
            <span className="text-muted">Optional. Where to see it</span>
          </Fact>
        </Facts>
      </Section>
    </>
  );
}

/** Coding agents and the machines they run on have their own page. This shows whether they are there. */
export function AgentsGuide() {
  const agents = useTable("agents");
  const runners = useTable("runners");
  const now = useNow();
  return (
    <>
      <Head title="Agents and runners">
        <p>
          Claude Code, Codex and Cursor work on issues from machines you control. HELIX never signs in to them for you:
          each uses the sign-in on its machine.
        </p>
      </Head>
      <Section
        title="Agents"
        action={
          <Button asChild>
            <Link href="/agents">Open agents</Link>
          </Button>
        }
      >
        <ul className="border-t border-line text-sm">
          {agents.map((agent) => (
            <li key={agent.id} className="flex min-h-9 items-center gap-2 border-b border-line">
              <AgentMark kind={agent.kind} className="size-4" />
              <ObjectLink target={{ type: "agent", id: agent.id }} mark={false} className="min-w-0 flex-1" />
              <State tone={agent.enabled ? "good" : "off"}>{agent.enabled ? "On" : "Off"}</State>
            </li>
          ))}
          {agents.length === 0 && <li className="py-2 text-muted">No agent has been added.</li>}
        </ul>
      </Section>
      <Section
        title="Runners"
        note="A runner is a small program that starts agents on its machine. It only calls out, so no port has to be opened."
        action={
          <Button asChild>
            <Link href="/agents?tab=runners">Open runners</Link>
          </Button>
        }
      >
        <ul className="border-t border-line text-sm">
          {runners.map((runner) => (
            <li key={runner.id} className="flex min-h-9 items-center gap-2 border-b border-line">
              <ObjectLink target={{ type: "runner", id: runner.id }} className="min-w-0 flex-1" />
              <State tone={runner.online ? "good" : "off"}>
                {runner.online
                  ? "Online"
                  : runner.lastSeenAt
                    ? `Offline, seen ${agoLong(runner.lastSeenAt, now)}`
                    : "Never connected"}
              </State>
            </li>
          ))}
          {runners.length === 0 && (
            <li className="py-2 text-muted">No runner has been added. Agents need one to work.</li>
          )}
        </ul>
      </Section>
    </>
  );
}
export function RunnersState() {
  const online = useTable("runners").filter((runner) => runner.online).length;
  return online > 0 ? <State tone="good">{online} online</State> : <State tone="off">None online</State>;
}
