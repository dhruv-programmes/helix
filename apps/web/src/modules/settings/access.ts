import { CAPABILITIES, type Capability, can, ROLES, type Role, type User } from "@helix/contracts";

export const ROLE_TEXT: Record<Role, { title: string; summary: string }> = {
  owner: { title: "Owner", summary: "Everything, including workspace settings and other owners" },
  admin: { title: "Admin", summary: "Sets up projects, agents and connections, and manages people" },
  member: { title: "Member", summary: "Works on issues, feedback and documents, and sends and reviews agents" },
  viewer: { title: "Viewer", summary: "Reads everything, changes nothing" },
};

/** What a capability lets a person do, and what it lets a token do. They differ: a token can never approve code. */
export const CAPABILITY_TEXT: Record<Capability, { person: string; token: string }> = {
  "workspace.read": {
    person: "Read issues, feedback, runs, documents and analytics",
    token: "Read issues, feedback, runs, documents and analytics",
  },
  "issues.write": {
    person: "Create and change issues, comments and labels",
    token: "Create and change issues, comments and labels",
  },
  "feedback.write": {
    person: "Record and sort feedback, edit customers",
    token: "Record and sort feedback, edit customers",
  },
  "documents.write": { person: "Write documents", token: "Write documents" },
  "executions.dispatch": {
    person: "Send agents to work, pause and cancel runs",
    token: "Send agents to work, pause and cancel runs",
  },
  "executions.review": {
    person: "Approve or reject runs, open and merge pull requests",
    token: "Record evidence, open and merge pull requests. Only people can approve a run",
  },
  "projects.manage": {
    person: "Set up projects, repositories and applications, delete issues, erase customers",
    token: "Set up projects, repositories and applications, delete issues, erase customers",
  },
  "integrations.manage": {
    person: "Connect GitHub, email, AI and webhooks, create API tokens",
    token: "Connect GitHub, email, AI and webhooks, revoke tokens",
  },
  "automations.manage": { person: "Write automations", token: "Write automations" },
  "agents.manage": { person: "Add and change agents and runners", token: "Add and change agents, remove runners" },
  "members.manage": {
    person: "Invite people, change roles, deactivate people, make password links",
    token: "Invite people, change roles, deactivate people",
  },
  "audit.read": { person: "Read the audit log", token: "Read the audit log" },
  "workspace.manage": {
    person: "Change workspace settings and how long data is kept, export everything",
    token: "Change workspace settings and how long data is kept, export everything",
  },
};

/** Weakest first, so each row of the table adds to the one before it. */
export const ROLE_COLUMNS: readonly Role[] = [...ROLES].reverse();
export const rolesWith = (capability: Capability) => ROLE_COLUMNS.filter((role) => can(role, capability));
/** "Owners", "Admins and owners": who to ask. */
export function whoCan(capability: Capability): string {
  const names = rolesWith(capability).map((role) => `${ROLE_TEXT[role].title}s`);
  const last = names.pop() ?? "Nobody";
  const list = names.length > 0 ? `${names.join(", ")} and ${last}` : last;
  return list[0] + list.slice(1).toLowerCase();
}

/** What a person may change about a member. The server checks the same rules; this explains them beforehand. */
export interface MemberRules {
  /** Roles on offer. Empty when the role cannot be changed. */
  roles: readonly Role[];
  canDeactivate: boolean;
  canReactivate: boolean;
  /** Why something is not on offer, when that is not obvious. */
  reason: string | null;
}
type Person = Pick<User, "id" | "role" | "active">;
export function memberRules(me: Person | undefined, member: Person, everyone: readonly Person[]): MemberRules {
  const none = (reason: string | null): MemberRules => ({
    roles: [],
    canDeactivate: false,
    canReactivate: false,
    reason,
  });
  if (!me || !can(me.role, "members.manage")) return none(null);
  const isLastOwner =
    member.role === "owner" &&
    member.active &&
    !everyone.some((person) => person.id !== member.id && person.role === "owner" && person.active);
  if (isLastOwner) return none("The only owner. Make someone else an owner before changing this one.");
  if (member.id === me.id) return none("Another owner or admin has to change your own role.");
  if (member.role === "owner" && me.role !== "owner") return none("Only an owner can change another owner.");
  if (!member.active) return { roles: [], canDeactivate: false, canReactivate: true, reason: null };
  return {
    roles: ROLES.filter((role) => role !== "owner" || me.role === "owner"),
    canDeactivate: true,
    canReactivate: false,
    reason: null,
  };
}

/** Scopes a person can hand to a token: never more than their own. Reading comes first and is chosen to begin with. */
export const grantableScopes = (role: Role | undefined) => CAPABILITIES.filter((capability) => can(role, capability));
