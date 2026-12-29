import type { AgentKind, AgentPermissions, ExecutionLimits, RepositoryConfig, Role } from "@helix/contracts";
import { DEFAULT_AGENT_PERMISSIONS, DEFAULT_EXECUTION_LIMITS, DEFAULT_REPOSITORY_CONFIG } from "@helix/contracts";

/** Quillmere sells furniture and homeware online. Everything here is invented; addresses use reserved domains. */
export const COMPANY = "Quillmere";
export const SHOP_ORIGIN = "https://shop.quillmere.test";

export type PersonKey = "owner" | "tomas" | "priya" | "kofi" | "hana" | "leila";
export const TEAM: Record<Exclude<PersonKey, "owner">, { name: string; email: string; role: Role }> = {
  tomas: { name: "Tomás Herrera", email: "tomas@quillmere.test", role: "admin" },
  priya: { name: "Priya Nair", email: "priya@quillmere.test", role: "member" },
  kofi: { name: "Kofi Mensah", email: "kofi@quillmere.test", role: "member" },
  hana: { name: "Hana Sato", email: "hana@quillmere.test", role: "member" },
  leila: { name: "Leila Haddad", email: "leila@quillmere.test", role: "viewer" },
};
export const OWNER_NAME = "Maya Lindqvist";

export type ProjectKey = "SHOP" | "PAY" | "APP";
export const PROJECTS: Record<
  ProjectKey,
  { name: string; description: string; hue: number; lead: PersonKey; repository: string; config: RepositoryConfig }
> = {
  SHOP: {
    name: "Storefront",
    description: "The web shop: catalogue, search, basket and checkout.",
    hue: 212,
    lead: "priya",
    repository: "storefront",
    config: {
      ...DEFAULT_REPOSITORY_CONFIG,
      setupCommand: "pnpm install --frozen-lockfile",
      testCommand: "pnpm test",
      buildCommand: "pnpm build",
      lintCommand: "pnpm lint",
      instructions:
        "Prices are integers in minor units. Never format money by hand, use `formatMoney`.\nEvery change to the checkout needs a test in `src/checkout`.",
      protectedPaths: [".github/**", "infra/**"],
    },
  },
  PAY: {
    name: "Payments API",
    description: "Charges, refunds, invoices and the webhooks other services listen to.",
    hue: 158,
    lead: "tomas",
    repository: "payments-api",
    config: {
      ...DEFAULT_REPOSITORY_CONFIG,
      setupCommand: "pnpm install --frozen-lockfile",
      testCommand: "pnpm test",
      lintCommand: "pnpm lint",
      instructions:
        "Money moves here. Every write to `charges` or `refunds` happens in a transaction and carries an idempotency key.\nNever log request bodies.",
      protectedPaths: ["migrations/**", "infra/**"],
      commandTimeoutMinutes: 10,
    },
  },
  APP: {
    name: "Companion app",
    description: "Order tracking, delivery slots and returns on iOS and Android.",
    hue: 28,
    lead: "kofi",
    repository: "companion-app",
    config: {
      ...DEFAULT_REPOSITORY_CONFIG,
      setupCommand: "pnpm install --frozen-lockfile",
      testCommand: "pnpm test",
      lintCommand: "pnpm lint",
      instructions: "Screens work without a connection and say so. All text goes through `t()`.",
      protectedPaths: ["ios/certificates/**", "android/keystore/**"],
    },
  },
};

export const LABELS = {
  checkout: 212,
  payments: 158,
  search: 262,
  performance: 32,
  accessibility: 190,
  regression: 4,
  security: 348,
  delivery: 96,
  trade: 44,
  ios: 226,
  android: 132,
  "needs design": 300,
  maintenance: 210,
} as const;
export type LabelName = keyof typeof LABELS;

export type AgentKey = "claude" | "codex" | "cursor";
export const AGENTS: Record<
  AgentKey,
  { name: string; kind: AgentKind; instructions: string; permissions: AgentPermissions; limits: ExecutionLimits }
> = {
  claude: {
    name: "Claude Code",
    kind: "claude_code",
    instructions: "Reproduce the problem with a failing test before changing anything. Keep the change small.",
    permissions: { ...DEFAULT_AGENT_PERMISSIONS, pushBranch: true, openPullRequest: true },
    limits: { ...DEFAULT_EXECUTION_LIMITS, maxCostUsd: 5 },
  },
  codex: {
    name: "Codex",
    kind: "codex",
    instructions: "Follow the conventions of the files around your change.",
    permissions: { ...DEFAULT_AGENT_PERMISSIONS, pushBranch: true },
    limits: DEFAULT_EXECUTION_LIMITS,
  },
  cursor: {
    name: "Cursor",
    kind: "cursor",
    instructions: "Only for changes limited to the interface.",
    permissions: DEFAULT_AGENT_PERMISSIONS,
    limits: { ...DEFAULT_EXECUTION_LIMITS, maxMinutes: 30 },
  },
};

export interface CustomerSeed {
  name: string;
  email: string;
  company?: string;
  plan: "Guest" | "Member" | "Trade" | "Trade Plus";
  /** Yearly spending in whole pounds, where the team records it. */
  value?: number;
}
const customer = (
  name: string,
  email: string,
  plan: CustomerSeed["plan"],
  value?: number,
  company?: string,
): CustomerSeed => ({ name, email, plan, ...(value === undefined ? {} : { value }), ...(company ? { company } : {}) });

export const CUSTOMERS: CustomerSeed[] = [
  customer("Ines Duarte", "ines@northgatecafes.test", "Trade Plus", 48200, "Northgate Cafés"),
  customer("Callum Reid", "callum@reidinteriors.test", "Trade Plus", 36500, "Reid Interiors"),
  customer("Amara Obi", "amara@obistudio.test", "Trade", 18400, "Obi Studio"),
  customer("Jonas Falk", "jonas@hotelbirkenhof.test", "Trade Plus", 61000, "Hotel Birkenhof"),
  customer("Mei Tanaka", "mei@tanakadesign.test", "Trade", 12750, "Tanaka Design"),
  customer("Rafael Pinto", "rafael@casapinto.test", "Trade", 9800, "Casa Pinto"),
  customer("Sofia Marin", "sofia@marinevents.test", "Trade", 15300, "Marin Events"),
  customer("Dervla Quinn", "dervla@quinnlettings.test", "Trade", 22100, "Quinn Lettings"),
  customer("Oskar Wren", "oskar@wrenoffices.test", "Trade Plus", 54700, "Wren Offices"),
  customer("Fatima Zahra", "fatima@riadbooking.test", "Trade", 11200, "Riad Booking"),
  customer("Henrik Moe", "henrik@fjordlodges.test", "Trade", 17600, "Fjord Lodges"),
  customer("Bianca Rossi", "bianca@studiorossi.test", "Trade", 8900, "Studio Rossi"),
  customer("Grace Whitlock", "grace.whitlock@example.com", "Member", 640),
  customer("Daniel Osei", "daniel.osei@example.com", "Member", 1120),
  customer("Hannah Birch", "hannah.birch@example.com", "Member", 380),
  customer("Yusuf Demir", "yusuf.demir@example.com", "Member", 910),
  customer("Clara Novak", "clara.novak@example.com", "Member", 1540),
  customer("Peter Lowe", "peter.lowe@example.com", "Member", 270),
  customer("Aisling Byrne", "aisling.byrne@example.com", "Member", 860),
  customer("Marcus Hill", "marcus.hill@example.com", "Member", 495),
  customer("Lucía Ferrer", "lucia.ferrer@example.com", "Member", 730),
  customer("Tom Ashdown", "tom.ashdown@example.com", "Member", 215),
  customer("Nadia Petrova", "nadia.petrova@example.com", "Member", 1980),
  customer("Samuel Adeyemi", "samuel.adeyemi@example.com", "Member", 560),
  customer("Ruth Kendall", "ruth.kendall@example.com", "Member", 430),
  customer("Emil Larsen", "emil.larsen@example.com", "Member", 1260),
  customer("Joana Reis", "joana.reis@example.com", "Member", 675),
  customer("Arjun Mehta", "arjun.mehta@example.com", "Member", 1430),
  customer("Karin Ek", "karin.ek@example.com", "Member", 980),
  customer("Wei Zhang", "wei.zhang@example.com", "Member", 1175),
  customer("Eleanor Marsh", "eleanor.marsh@example.com", "Member", 2240),
  customer("Mateusz Zielinski", "mateusz.zielinski@example.com", "Member", 350),
  customer("Zoe Carter", "zoe.carter@example.com", "Member", 790),
  customer("Hugo Lambert", "hugo.lambert@example.com", "Member", 1010),
  customer("Bea Fontaine", "bea.fontaine@example.com", "Guest"),
  customer("Colin Drury", "colin.drury@example.com", "Guest"),
  customer("Ingrid Solberg", "ingrid.solberg@example.com", "Guest"),
  customer("Omar Farouk", "omar.farouk@example.com", "Guest"),
  customer("Molly Fenwick", "molly.fenwick@example.com", "Guest"),
  customer("Andre Silva", "andre.silva@example.com", "Guest"),
  customer("Tara Joshi", "tara.joshi@example.com", "Guest"),
  customer("Victor Hale", "victor.hale@example.com", "Guest"),
  customer("Lena Hoffmann", "lena.hoffmann@example.com", "Guest"),
  customer("Isaac Bright", "isaac.bright@example.com", "Guest"),
  customer("Nora Vance", "nora.vance@example.com", "Guest"),
];
