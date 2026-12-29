import { can } from "@helix/contracts";
import {
  Bell,
  ChevronLeft,
  Database,
  Info,
  Keyboard,
  KeyRound,
  Palette,
  ScrollText,
  Search,
  Settings2,
  Tag,
  UserRound,
  Users,
} from "lucide-react";
import {
  type ComponentType,
  type KeyboardEvent,
  type RefObject,
  useDeferredValue,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { type Command, commandTitle, type Icon, useAllCommands, useCommands } from "@/commands/registry.ts";
import { Page } from "@/components/page.tsx";
import { Button, EmptyState, Kbd } from "@/components/ui/basics.tsx";
import { useCan, useMe } from "@/data/access.ts";
import { useSession } from "@/data/sync.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { navigate, useScrollMemory } from "@/nav/router.ts";
import { AUTHOR } from "@/preview/author.tsx";
import { AuditLog } from "./audit.tsx";
import { DataAndPrivacy, useHasRetentionDraft } from "./data.tsx";
import { About, General } from "./general.tsx";
import { Labels } from "./labels.tsx";
import { Members } from "./members.tsx";
import { Locked } from "./parts.tsx";
import { Appearance, Notifications, Profile } from "./personal.tsx";
import { isAllowed, SECTIONS, type Section, type SectionId, searchSettings, sectionOf } from "./sections.ts";
import { Shortcuts } from "./shortcuts.tsx";
import { Tokens } from "./tokens.tsx";

const SCREENS: Record<SectionId, { Icon: Icon; Screen: ComponentType }> = {
  profile: { Icon: UserRound, Screen: Profile },
  appearance: { Icon: Palette, Screen: Appearance },
  shortcuts: { Icon: Keyboard, Screen: Shortcuts },
  notifications: { Icon: Bell, Screen: Notifications },
  workspace: { Icon: Settings2, Screen: General },
  members: { Icon: Users, Screen: Members },
  labels: { Icon: Tag, Screen: Labels },
  tokens: { Icon: KeyRound, Screen: Tokens },
  data: { Icon: Database, Screen: DataAndPrivacy },
  audit: { Icon: ScrollText, Screen: AuditLog },
  about: { Icon: Info, Screen: About },
};
const FIRST: SectionId = "profile";

/**
 * Personal and workspace settings. The list of sections stays beside them; where there is no room for both, /settings
 * is the list and each section has its own page with a way back.
 */
export function SettingsPage({ params }: { params: Record<string, string> }) {
  const role = useMe()?.role;
  const search = useRef<HTMLInputElement>(null);
  const requested = params.section;
  const section = sectionOf(requested ?? FIRST);
  const sections = useMemo(() => SECTIONS.filter((item) => isAllowed(item, (need) => can(role, need))), [role]);

  const commands = useMemo((): Command[] => {
    const go = (step: 1 | -1) => () => {
      const at = sections.findIndex((item) => item.id === (section?.id ?? FIRST));
      const next = sections[at + step];
      if (next) navigate(`/settings/${next.id}`, { replace: true });
    };
    return [
      {
        // The same command as in lists, so one choice of keys works in both.
        id: "view.filter",
        title: "Find a setting",
        group: "View",
        icon: Search,
        shortcut: "f",
        keywords: "search settings",
        run: () => search.current?.focus(),
      },
      { id: "settings.next", title: "Next section", group: "Go to", shortcut: "j", hidden: true, run: go(1) },
      { id: "settings.previous", title: "Previous section", group: "Go to", shortcut: "k", hidden: true, run: go(-1) },
    ];
  }, [sections, section]);
  useCommands(commands);

  return (
    <Page title="Settings" documentTitle={section ? `${section.title} · Settings` : "Settings"} scroll={false}>
      <div className="@container/settings flex min-h-0 flex-1">
        <SectionList
          sections={sections}
          current={section?.id ?? null}
          isOpen={requested !== undefined}
          searchRef={search}
          className={requested ? "hidden @2xl/settings:flex" : "flex"}
        />
        {/* Its own scroll position per section, and always from the top in a new one. */}
        <Content key={section?.id ?? requested} id={section?.id ?? null} isRequested={requested !== undefined} />
      </div>
      <Credit />
    </Page>
  );
}

/** Below the scrolling parts, so it stays in sight in every section. */
const Credit = () => (
  <footer className="shrink-0 border-t border-line px-4 py-2 text-center text-xs text-muted">
    Built with{" "}
    <span role="img" aria-label="love">
      ❤️
    </span>{" "}
    by{" "}
    <a
      href={AUTHOR.url}
      target="_blank"
      rel="noreferrer"
      data-card="author"
      className="font-medium text-ink underline decoration-line-strong underline-offset-4 hover:decoration-current"
    >
      {AUTHOR.name}
    </a>
  </footer>
);

function Content({ id, isRequested }: { id: SectionId | null; isRequested: boolean }) {
  const scroller = useScrollMemory(`settings:${id}`);
  const section = sectionOf(id ?? undefined);
  const role = useMe()?.role;
  const isOpen = section ? isAllowed(section, (need) => can(role, need)) : false;
  const Screen = id ? SCREENS[id].Screen : null;
  return (
    <div
      ref={scroller}
      className={cn(
        "obsidian-dashboard-shell-scroll min-h-0 min-w-0 flex-1 overflow-y-auto",
        !isRequested && "hidden @2xl/settings:block",
      )}
    >
      <div className="max-w-[760px] px-4 pb-20 pt-4 text-sm @2xl/settings:px-8 @2xl/settings:pt-6">
        <Link
          href="/settings"
          className="-ml-1.5 mb-3 inline-flex h-8 items-center gap-1 rounded-md pl-1 pr-2 text-muted hover:bg-hover pointer-coarse:h-10 @2xl/settings:hidden"
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
          All settings
        </Link>
        {!section || !Screen ? (
          <EmptyState
            title="There is no such section"
            action={
              <Button asChild>
                <Link href="/settings">Show all settings</Link>
              </Button>
            }
          >
            Pick one from the list, or search for the setting.
          </EmptyState>
        ) : (
          <>
            <h2 className="mb-5 text-lg font-semibold">{section.title}</h2>
            {isOpen ? (
              <Screen />
            ) : (
              section.needs && (
                <Locked needs={section.needs} action="open it">
                  You do not have access to this section.
                </Locked>
              )
            )}
          </>
        )}
      </div>
    </div>
  );
}

/* ── The list of sections, and the search over all settings ── */

const itemClass =
  "flex h-8 items-center gap-2.5 rounded-md px-2 font-medium text-muted hover:bg-hover hover:text-ink aria-[current=page]:bg-active aria-[current=page]:text-ink pointer-coarse:h-10 @2xl/settings:h-7 @2xl/settings:pointer-coarse:h-9";

function SectionList({
  sections,
  current,
  isOpen,
  searchRef,
  className,
}: {
  sections: readonly Section[];
  current: SectionId | null;
  /** Whether the address names a section. Without one, a narrow screen shows this list alone and nothing is open. */
  isOpen: boolean;
  searchRef: RefObject<HTMLInputElement | null>;
  className: string;
}) {
  const [query, setQuery] = useState("");
  const workspace = useSession((session) => session.workspace?.name);
  const hasDraft = useHasRetentionDraft();
  const groups = [
    { id: "personal", title: "Personal" },
    { id: "workspace", title: workspace ?? "Workspace" },
  ];
  return (
    <nav
      aria-label="Settings"
      className={cn(
        "obsidian-dashboard-shell-scroll w-full min-w-0 shrink-0 flex-col overflow-y-auto px-3 pb-6 pt-3 text-sm @2xl/settings:w-56 @2xl/settings:border-r @2xl/settings:border-line",
        className,
      )}
    >
      <Find query={query} onQuery={setQuery} inputRef={searchRef} />
      {query.trim() === "" &&
        groups.map((group) => (
          <section key={group.id} aria-label={group.title} className="mt-4">
            <h2 className="truncate px-2 pb-1 text-xs font-medium text-subtle">{group.title}</h2>
            <ul className="flex flex-col gap-px">
              {sections
                .filter((section) => section.group === group.id)
                .map(({ id, title }) => {
                  const { Icon: SectionIcon } = SCREENS[id];
                  return (
                    <li key={id}>
                      <Link
                        href={`/settings/${id}`}
                        aria-current={isOpen && current === id ? "page" : undefined}
                        className={cn(
                          itemClass,
                          !isOpen && current === id && "@2xl/settings:bg-active @2xl/settings:text-ink",
                        )}
                      >
                        <SectionIcon className="size-4 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{title}</span>
                        {id === "data" && hasDraft && (
                          <span className="-ml-2 shrink-0 text-2xs font-normal text-warn">Unsaved</span>
                        )}
                      </Link>
                    </li>
                  );
                })}
            </ul>
          </section>
        ))}
    </nav>
  );
}

/** Finds a setting by its name or by what people call it. Arrows choose, Enter goes there. */
function Find({
  query,
  onQuery,
  inputRef,
}: {
  query: string;
  onQuery: (query: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const id = useId();
  const role = useMe()?.role;
  const canRead = useCan("workspace.read");
  const wanted = useDeferredValue(query.trim());
  const commands = useAllCommands();
  const [active, setActive] = useState(0);
  const hits = useMemo(() => {
    const found = searchSettings(wanted, (need) => can(role, need)).map((entry) => ({
      key: entry.id,
      href: `/settings/${entry.section}?setting=${entry.id}`,
      title: entry.title,
      note: sectionOf(entry.section)?.title ?? "",
    }));
    const names = wanted
      ? commands
          .filter((command) => !command.hidden)
          .map((command) => commandTitle(command, { targets: [], path: "/" }))
          .filter((title) => title.toLowerCase().includes(wanted.toLowerCase()))
      : [];
    return names.length > 0
      ? [
          ...found,
          {
            key: "commands",
            href: `/settings/shortcuts?q=${encodeURIComponent(wanted)}`,
            title: names.length === 1 ? `Keys of ${names[0]}` : `Keys of ${names.length} commands`,
            note: "Keyboard shortcuts",
          },
        ]
      : found;
  }, [wanted, role, commands]);
  const index = Math.min(active, Math.max(0, hits.length - 1));
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (hits.length > 0) setActive((index + (event.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length);
    } else if (event.key === "Enter") {
      const hit = hits[index];
      if (!hit) return;
      event.preventDefault();
      onQuery("");
      navigate(hit.href);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (query) onQuery("");
      else event.currentTarget.blur();
    }
  };
  const isOpen = query.trim() !== "";
  if (!canRead) return null;
  return (
    <>
      <div className="flex h-8 shrink-0 items-center gap-2 rounded-md bg-raised px-2 shadow-control focus-within:shadow-[0_0_0_1.5px_var(--hx-agent)]">
        <Search aria-hidden="true" className="size-3.5 shrink-0 text-subtle" />
        <input
          ref={inputRef}
          role="combobox"
          aria-label="Find a setting"
          aria-expanded={isOpen}
          aria-controls={`${id}-hits`}
          aria-activedescendant={isOpen && hits.length > 0 ? `${id}-${index}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="Find a setting"
          value={query}
          onChange={(event) => {
            onQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          className="h-full min-w-0 flex-1 bg-transparent outline-none"
        />
        {!query && <Kbd keys="f" />}
      </div>
      {isOpen && (
        <div id={`${id}-hits`} role="listbox" aria-label="Settings found" className="mt-2 flex flex-col gap-px">
          {hits.map((hit, i) => (
            <Link
              key={hit.key}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === index}
              tabIndex={-1}
              href={hit.href}
              onPointerMove={() => i !== index && setActive(i)}
              onClick={() => onQuery("")}
              className="rounded-md px-2 py-1.5 aria-selected:bg-active"
            >
              <span className="block truncate font-medium">{hit.title}</span>
              <span className="block truncate text-xs text-subtle">{hit.note}</span>
            </Link>
          ))}
          {hits.length === 0 && (
            <p role="status" className="px-2 py-3 text-xs text-subtle">
              No setting matches “{query.trim()}”.
            </p>
          )}
        </div>
      )}
    </>
  );
}
