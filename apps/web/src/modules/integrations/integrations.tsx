import type { Integration } from "@helix/contracts";
import { Bot, ChevronLeft, Mail, Rocket, Sparkles, Webhook } from "lucide-react";
import { type ComponentType, type KeyboardEvent, type ReactNode, useMemo } from "react";
import { type Command, useCommands } from "@/commands/registry.ts";
import { Page } from "@/components/page.tsx";
import { BrandMark, brandOfAddress } from "@/components/ui/brands.tsx";
import { useCan } from "@/data/access.ts";
import { useTable } from "@/data/hooks.ts";
import { refKey } from "@/data/objects.ts";
import { cn } from "@/lib/utils.ts";
import { Locked } from "@/modules/settings/parts.tsx";
import { Link } from "@/nav/link.tsx";
import { navigate, useQueryParam } from "@/nav/router.ts";
import { Connection, ConnectionState, useConnection } from "./connections.tsx";
import { AgentsGuide, DeployGuide, McpGuide, RunnersState } from "./guides.tsx";
import { Webhooks, WebhooksState } from "./webhooks.tsx";

interface Item {
  id: string;
  name: string;
  Icon: ComponentType<{ className?: string }>;
  State?: () => ReactNode;
  Detail: () => ReactNode;
}
const GitHubIcon = ({ className }: { className?: string }) => <BrandMark brand="github" className={className} />;
const McpIcon = ({ className }: { className?: string }) => <BrandMark brand="mcp" className={className} />;
/** The provider's own mark once one is connected, if it is one of the known ones. */
function ProviderIcon({ className }: { className?: string }) {
  const brand = brandOfAddress(String(useConnection("ai")?.config.baseUrl ?? ""));
  return brand ? <BrandMark brand={brand} className={className} /> : <Sparkles aria-hidden className={className} />;
}

const GROUPS: { name: string; items: Item[] }[] = [
  {
    name: "Services HELIX uses",
    items: [
      {
        id: "github",
        name: "GitHub",
        Icon: GitHubIcon,
        State: () => <ConnectionState row={useConnection("github")} />,
        Detail: () => <Connection kind="github" />,
      },
      {
        id: "ai",
        name: "AI provider",
        Icon: ProviderIcon,
        State: () => <ConnectionState row={useConnection("ai")} />,
        Detail: () => <Connection kind="ai" />,
      },
      {
        id: "email",
        name: "Email",
        Icon: Mail,
        State: () => <ConnectionState row={useConnection("email")} />,
        Detail: () => <Connection kind="email" />,
      },
    ],
  },
  {
    name: "Programs that use HELIX",
    items: [
      { id: "mcp", name: "MCP server", Icon: McpIcon, Detail: McpGuide },
      { id: "webhooks", name: "Webhooks", Icon: Webhook, State: WebhooksState, Detail: Webhooks },
      { id: "deployments", name: "Deployments", Icon: Rocket, Detail: DeployGuide },
    ],
  },
  {
    name: "Coding agents",
    items: [{ id: "agents", name: "Agents and runners", Icon: Bot, State: RunnersState, Detail: AgentsGuide }],
  },
];
const ITEMS = GROUPS.flatMap((group) => group.items);
const hrefOf = (id: string) => `/integrations?show=${id}`;
const previewOf = (row: Integration | undefined) => row && refKey({ type: "integration", id: row.id });

const COMMANDS: Command[] = ITEMS.map(({ id, name, Icon }) => ({
  id: `integrations.show.${id}`,
  title: `Show ${name === "GitHub" || name === "MCP server" ? name : name.toLowerCase().replace(/^ai /, "AI ")}`,
  group: "Workspace",
  icon: Icon,
  keywords: "integration connect set up",
  run: () => navigate(hrefOf(id)),
}));

/**
 * What HELIX is connected to. The list and one entry are side by side; where there is no room, the entry replaces the
 * list. Which one is open lives in the address.
 */
export function IntegrationsPage(_props: { params: Record<string, string> }) {
  const canManage = useCan("integrations.manage");
  const connections = useTable("integrations");
  const broken = connections.find((row) => row.status === "error");
  const show = useQueryParam("show");
  const asked = ITEMS.find((item) => item.id === show);
  // A broken connection is what someone most likely came for.
  const open = asked ?? ITEMS.find((item) => item.id === broken?.kind) ?? (ITEMS[0] as Item);
  const { Detail } = open;
  const commands = useMemo(() => COMMANDS, []);
  useCommands(commands);
  return (
    <Page title="Integrations" scroll={false}>
      <div className="@container/integrations flex min-h-0 flex-1">
        <nav
          aria-label="Integrations"
          data-preview-side="right"
          onKeyDown={moveThroughLinks}
          className={cn(
            "hx-scroll w-full shrink-0 overflow-y-auto px-2 pt-3 pb-8 @2xl/integrations:block @2xl/integrations:w-[264px] @2xl/integrations:border-r @2xl/integrations:border-line",
            asked && "hidden",
          )}
        >
          {GROUPS.map((group) => (
            <section key={group.name} aria-label={group.name} className="mb-4">
              <h2 className="px-2 pb-1 text-xs text-subtle">{group.name}</h2>
              <ul>
                {group.items.map((item) => (
                  <li key={item.id}>
                    <Link
                      href={hrefOf(item.id)}
                      data-obj={previewOf(connections.find((row) => row.kind === item.id))}
                      aria-current={item === open ? "page" : undefined}
                      className={cn(
                        "flex h-9 items-center gap-2.5 rounded-md px-2 text-sm hover:bg-hover",
                        item === open && "@2xl/integrations:bg-active",
                      )}
                    >
                      <item.Icon className="size-4 shrink-0 text-muted" aria-hidden />
                      <span className="min-w-0 flex-1 truncate font-medium">{item.name}</span>
                      {item.State && <item.State />}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <p className="px-2 text-xs text-subtle">HELIX works without any of these. Each one adds something.</p>
        </nav>
        <div
          // Another entry starts at its top, and its forms start empty.
          key={open.id}
          className={cn(
            "hx-scroll @container/detail min-w-0 flex-1 overflow-y-auto @2xl/integrations:block",
            !asked && "hidden",
          )}
        >
          <div className="flex max-w-[760px] flex-col gap-7 px-5 pt-5 pb-16 @2xl/integrations:px-8">
            <Link
              href="/integrations"
              className="-mb-4 flex h-7 w-fit items-center gap-1.5 text-sm text-muted hover:text-ink @2xl/integrations:hidden"
            >
              <ChevronLeft className="size-3.5" aria-hidden /> All integrations
            </Link>
            {!canManage && ["github", "ai", "email"].includes(open.id) && (
              <div className="[&>p]:mb-0">
                <Locked needs="integrations.manage" action="change it">
                  You can see what is connected.
                </Locked>
              </div>
            )}
            <Detail />
          </div>
        </div>
      </div>
    </Page>
  );
}

/** The arrow keys move through the entries, as in the sidebar. */
function moveThroughLinks(event: KeyboardEvent<HTMLElement>): void {
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  if (!step) return;
  const links = [...event.currentTarget.querySelectorAll<HTMLAnchorElement>("a")];
  const next = links[links.indexOf(document.activeElement as HTMLAnchorElement) + step];
  if (!next) return;
  event.preventDefault();
  next.focus();
}
