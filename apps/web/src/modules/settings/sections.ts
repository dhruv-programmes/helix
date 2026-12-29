import type { Capability } from "@helix/contracts";

interface SectionShape {
  id: string;
  title: string;
  group: "personal" | "workspace";
  needs?: Capability;
}
/** Every section and setting by name. The list, the search and the addresses all read this. */
const sections = [
  { id: "profile", title: "Profile", group: "personal" },
  { id: "appearance", title: "Appearance", group: "personal" },
  { id: "shortcuts", title: "Keyboard shortcuts", group: "personal" },
  { id: "notifications", title: "Notifications", group: "personal" },
  { id: "workspace", title: "General", group: "workspace" },
  { id: "members", title: "Members", group: "workspace" },
  { id: "labels", title: "Labels", group: "workspace" },
  { id: "tokens", title: "API tokens", group: "workspace", needs: "integrations.manage" },
  { id: "data", title: "Data and privacy", group: "workspace" },
  { id: "audit", title: "Audit log", group: "workspace", needs: "audit.read" },
  { id: "about", title: "About HELIX", group: "workspace" },
] as const satisfies readonly SectionShape[];
export type SectionId = (typeof sections)[number]["id"];
export type Section = SectionShape & { id: SectionId };
export const SECTIONS: readonly Section[] = sections;

export interface SettingEntry {
  /** The row it scrolls to: the id given to `Setting` or `Group`. */
  id: string;
  section: SectionId;
  title: string;
  keywords: string;
  needs?: Capability;
}
export const SETTINGS: readonly SettingEntry[] = [
  { id: "account", section: "profile", title: "Name, email and role", keywords: "account me avatar rename" },
  {
    id: "password",
    section: "profile",
    title: "Password",
    keywords: "change security",
  },
  {
    id: "sessions",
    section: "profile",
    title: "Where you are signed in",
    keywords: "devices browsers sessions sign out log out security",
  },
  { id: "theme", section: "appearance", title: "Theme", keywords: "dark light system mode colour color" },
  { id: "density", section: "appearance", title: "Row height", keywords: "density compact comfortable spacing size" },
  { id: "accent", section: "appearance", title: "Agent colour", keywords: "accent blue teal color" },
  { id: "sidebar", section: "appearance", title: "Sidebar", keywords: "navigation hide show collapse" },
  { id: "motion", section: "appearance", title: "Motion", keywords: "animation reduced accessibility" },
  { id: "keys", section: "shortcuts", title: "Keyboard shortcuts", keywords: "keys hotkeys bindings customize reset" },
  {
    id: "inbox",
    section: "notifications",
    title: "What reaches your inbox",
    keywords: "notify mention assigned review",
  },
  { id: "email", section: "notifications", title: "Email notifications", keywords: "mail notify" },
  { id: "name", section: "workspace", title: "Workspace name", keywords: "rename company" },
  {
    id: "sync",
    section: "workspace",
    title: "Move issues along with their runs",
    keywords: "status sync in progress in review automatic",
  },
  {
    id: "checks",
    section: "workspace",
    title: "Ask for confirmation when checks have not passed",
    keywords: "verification require block approval tests review override",
  },
  {
    id: "people",
    section: "members",
    title: "Members",
    keywords: "people team role deactivate remove access forgot password",
  },
  {
    id: "invite",
    section: "members",
    title: "Invite someone",
    keywords: "add member invitation link email pending",
    needs: "members.manage",
  },
  {
    id: "roles",
    section: "members",
    title: "What each role can do",
    keywords: "permissions owner admin member viewer",
  },
  { id: "labels", section: "labels", title: "Labels", keywords: "tags create rename colour color delete" },
  { id: "tokens", section: "tokens", title: "API tokens", keywords: "keys mcp scopes access expiry revoke create" },
  { id: "runner-tokens", section: "tokens", title: "Runner tokens", keywords: "machine agent revoke" },
  { id: "recordings", section: "data", title: "Keep session recordings for", keywords: "retention delete replay days" },
  {
    id: "diagnostics",
    section: "data",
    title: "Keep diagnostics for",
    keywords: "retention delete console network errors days",
  },
  { id: "logs", section: "data", title: "Keep run logs for", keywords: "retention delete agent execution events days" },
  { id: "audit-days", section: "data", title: "Keep the audit log for", keywords: "retention delete history days" },
  {
    id: "export",
    section: "data",
    title: "Export everything",
    keywords: "download backup json",
    needs: "workspace.manage",
  },
  { id: "erase", section: "data", title: "Erase a customer", keywords: "gdpr privacy delete personal data forget" },
  { id: "log", section: "audit", title: "Audit log", keywords: "history security who did what ip address" },
  { id: "health", section: "about", title: "Version and health", keywords: "status database storage uptime jobs" },
  {
    id: "licence",
    section: "about",
    title: "Licence and documentation",
    keywords: "license apache open source docs help",
  },
];

export const sectionOf = (id: string | undefined) => SECTIONS.find((section) => section.id === id);
export const isAllowed = (item: { needs?: Capability }, may: (capability: Capability) => boolean) =>
  !item.needs || may(item.needs);

/** Every word has to occur somewhere. Names count more than keywords, and the start of a word more than its middle. */
export function searchSettings(query: string, may: (capability: Capability) => boolean): SettingEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const startsWord = (text: string, word: string) => text.startsWith(word) || text.includes(` ${word}`);
  const score = (entry: SettingEntry): number | null => {
    const title = entry.title.toLowerCase();
    const rest = `${sectionOf(entry.section)?.title ?? ""} ${entry.keywords}`.toLowerCase();
    let total = 0;
    for (const word of words) {
      const points = startsWord(title, word)
        ? 0
        : startsWord(rest, word)
          ? 1
          : title.includes(word)
            ? 2
            : rest.includes(word)
              ? 3
              : null;
      if (points === null) return null;
      total += points;
    }
    return total;
  };
  return SETTINGS.filter((entry) => {
    const section = sectionOf(entry.section);
    return isAllowed(entry, may) && section !== undefined && isAllowed(section, may);
  })
    .flatMap((entry) => {
      const points = score(entry);
      return points === null ? [] : [{ entry, points }];
    })
    .sort((a, b) => a.points - b.points)
    .map(({ entry }) => entry);
}
