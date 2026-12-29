import { CAPABILITIES, can, type Role, type User } from "@helix/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Minus, MoreHorizontal, UserPlus } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import type { CommandOption } from "@/commands/registry.ts";
import {
  DashboardMenu,
  DashboardMenuContent,
  DashboardMenuItem,
  DashboardMenuTrigger,
} from "@/components/obsidian/dashboard-shell.tsx";
import { Avatar, Badge, Button, Field, IconButton, Input, LoadError } from "@/components/ui/basics.tsx";
import { confirmAction } from "@/components/ui/dialog.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useCan, useMe } from "@/data/access.ts";
import { useDerived, useTable } from "@/data/hooks.ts";
import { change, mutate } from "@/data/mutate.ts";
import { keyOf, useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { ApiError } from "@/lib/api.ts";
import { dateTime, plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { setQuery, useQueryParam } from "@/nav/router.ts";
import { CAPABILITY_TEXT, memberRules, ROLE_COLUMNS, ROLE_TEXT } from "./access.ts";
import { Group, Locked, problemOf, ShownOnce, selectClass } from "./parts.tsx";

type InvitedRole = Exclude<Role, "owner">;

export function Members() {
  const canManage = useCan("members.manage");
  const isInviting = useQueryParam("new") !== null && canManage;
  return (
    <>
      {!canManage && (
        <Locked needs="members.manage" action="invite people and change roles">
          You can see who works here.
        </Locked>
      )}
      {isInviting && <InviteForm onClose={() => setQuery({ new: null })} />}
      <People isInviting={isInviting} />
      {canManage && <Invitations />}
      <Roles />
    </>
  );
}

/* ── People ── */

function People({ isInviting }: { isInviting: boolean }) {
  const me = useMe();
  const users = useTable("users");
  const canManage = useCan("members.manage");
  const sorted = useMemo(
    () =>
      [...users].sort(
        (a, b) =>
          Number(b.active) - Number(a.active) ||
          ROLE_COLUMNS.indexOf(b.role) - ROLE_COLUMNS.indexOf(a.role) ||
          a.name.localeCompare(b.name),
      ),
    [users],
  );
  const active = users.filter((user) => user.active).length;
  const [link, setLink] = useState<{ user: User; url: string } | null>(null);
  const makeLink = (user: User) =>
    change(
      "members.passwordLink",
      { params: { id: user.id } },
      {
        failure: `make a password link for ${user.name}`,
        onSuccess: (made) => made && setLink({ user, url: made.url }),
      },
    );
  return (
    <Group
      id="people"
      title="People"
      note={`${plural(active, "active member")}${users.length > active ? `, ${users.length - active} deactivated` : ""}`}
      action={
        canManage &&
        !isInviting && (
          <Button variant="primary" onClick={() => setQuery({ new: "1", setting: null })}>
            <UserPlus />
            Invite someone
          </Button>
        )
      }
    >
      {link && (
        <div className="border-t border-line pt-3">
          <ShownOnce
            key={link.url}
            title={`Send this link to ${link.user.name}`}
            label="Link to choose a new password"
            value={link.url}
            onDone={() => setLink(null)}
          >
            Whoever has it can choose a new password for {link.user.email} and is signed in with it. It works once and
            for a day, and signs them out everywhere else. HELIX shows it only now.
          </ShownOnce>
        </div>
      )}
      <ul>
        {sorted.map((user) => (
          <Person key={user.id} user={user} me={me} everyone={users} onPasswordLink={makeLink} />
        ))}
      </ul>
    </Group>
  );
}

function update(user: User, patch: { role?: Role; active?: boolean }, isUndo = false): void {
  const first = user.name.split(" ")[0];
  change(
    "members.update",
    { params: { id: user.id }, body: patch },
    {
      optimistic: [{ collection: "users", id: user.id, change: patch }],
      failure: patch.role ? `change the role of ${first}` : `${patch.active ? "reactivate" : "deactivate"} ${first}`,
      ...(patch.role && !isUndo
        ? {
            undo: {
              message: `${user.name} is now ${ROLE_TEXT[patch.role].title.toLowerCase()}`,
              run: () => update(user, { role: user.role }, true),
            },
          }
        : {}),
    },
  );
}
function deactivate(user: User): void {
  confirmAction({
    title: `Deactivate ${user.name}?`,
    description:
      "They are signed out at once and cannot come back until someone reactivates them. Their issues, comments and reviews stay.",
    confirmLabel: "Deactivate",
    tone: "danger",
    onConfirm: () => update(user, { active: false }),
  });
}

function Person({
  user,
  me,
  everyone,
  onPasswordLink,
}: {
  user: User;
  me: User | undefined;
  everyone: readonly User[];
  onPasswordLink: (user: User) => void;
}) {
  const rules = memberRules(me, user, everyone);
  const isMe = user.id === me?.id;
  const options = (): CommandOption[] =>
    rules.roles.map((role) => ({
      id: role,
      title: ROLE_TEXT[role].title,
      selected: role === user.role,
      run: () => {
        if (role !== user.role) update(user, { role });
      },
    }));
  return (
    <li className={cn("flex min-h-12 items-center gap-3 border-t border-line py-1.5", !user.active && "text-subtle")}>
      <Avatar user={user} size={24} className={user.active ? "" : "opacity-50 grayscale"} />
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-center gap-2">
          <span data-obj={`user:${user.id}`} className="truncate font-medium">
            {user.name}
          </span>
          {isMe && <Badge>You</Badge>}
          {!user.active && <Badge>Deactivated</Badge>}
        </p>
        <p className="truncate text-xs text-subtle">{user.email}</p>
      </div>
      {rules.roles.length > 0 ? (
        <Picker label={`Change the role of ${user.name}`} options={options} align="end" width={180} placeholder="Role">
          <span className="w-15 text-left">{ROLE_TEXT[user.role].title}</span>
          <ChevronDown aria-hidden="true" className="size-3.5 text-faint" />
        </Picker>
      ) : (
        <span data-tip={rules.reason ?? undefined} className="w-[90px] shrink-0 pl-1.5 text-muted">
          {ROLE_TEXT[user.role].title}
          {rules.reason && <span className="sr-only">. {rules.reason}</span>}
        </span>
      )}
      <PersonMenu
        user={user}
        canDeactivate={rules.canDeactivate}
        canReactivate={rules.canReactivate}
        onPasswordLink={onPasswordLink}
      />
    </li>
  );
}
function PersonMenu({
  user,
  canDeactivate,
  canReactivate,
  onPasswordLink,
}: {
  user: User;
  canDeactivate: boolean;
  canReactivate: boolean;
  onPasswordLink: (user: User) => void;
}) {
  const canManage = useCan("members.manage");
  if (!canManage) return null;
  // Keeps the roles in one column.
  if (!canDeactivate && !canReactivate) return <span aria-hidden="true" className="w-(--hx-control) shrink-0" />;
  return (
    <DashboardMenu>
      <DashboardMenuTrigger asChild>
        <IconButton label={`More for ${user.name}`}>
          <MoreHorizontal />
        </IconButton>
      </DashboardMenuTrigger>
      <DashboardMenuContent align="end">
        {/* The same people may do both: it takes the right to manage this person. */}
        {canDeactivate && (
          <DashboardMenuItem onSelect={() => onPasswordLink(user)}>Make a password link</DashboardMenuItem>
        )}
        {canDeactivate && <DashboardMenuItem onSelect={() => deactivate(user)}>Deactivate</DashboardMenuItem>}
        {canReactivate && (
          <DashboardMenuItem onSelect={() => update(user, { active: true })}>
            Reactivate as {ROLE_TEXT[user.role].title.toLowerCase()}
          </DashboardMenuItem>
        )}
      </DashboardMenuContent>
    </DashboardMenu>
  );
}

/* ── Invitations ── */

interface Sent {
  email: string;
  url: string;
  emailed: boolean;
}
const invite = (email: string, role: InvitedRole) =>
  mutate("invites.create", { body: { email, role } }, { failure: null });

function InviteForm({ onClose }: { onClose: () => void }) {
  const client = useQueryClient();
  const hasEmail = useDerived(["integrations"], () => store.all("integrations").some((item) => item.kind === "email"));
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<InvitedRole>("member");
  const [isBusy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Sent | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isBusy) return;
    const address = email.trim();
    if (!/^\S+@\S+\.\S+$/.test(address)) return setError("Enter an email address, such as name@company.com");
    setBusy(true);
    setError(null);
    try {
      const { url, emailed } = await invite(address, role);
      setSent({ email: address, url, emailed });
      setEmail("");
      void client.invalidateQueries({ queryKey: keyOf("invites.list") });
    } catch (problem) {
      setError(problemOf(problem, "email"));
    } finally {
      setBusy(false);
    }
  };
  if (sent)
    return (
      <InviteLink
        sent={sent}
        onDone={() => {
          setSent(null);
          onClose();
        }}
      />
    );
  return (
    <form
      noValidate
      onSubmit={(event) => void submit(event)}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
      aria-label="Invite someone"
      className="mb-8 rounded-lg bg-sunken p-3 shadow-[inset_0_0_0_1px_var(--hx-line)] @xl/settings:p-4"
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <Field label="Email" htmlFor="invite-email" error={error ?? undefined}>
            <Input
              id="invite-email"
              type="email"
              // The person just asked to invite someone.
              autoFocus
              autoComplete="off"
              value={email}
              aria-invalid={error !== null}
              aria-describedby={error ? "invite-email-error" : undefined}
              onChange={(event) => {
                setEmail(event.target.value);
                setError(null);
              }}
            />
          </Field>
        </div>
        <Field label="Role" htmlFor="invite-role">
          <select
            id="invite-role"
            value={role}
            onChange={(event) => setRole(event.target.value as InvitedRole)}
            className={cn(selectClass, "w-32")}
          >
            {(["member", "admin", "viewer"] as const).map((each) => (
              <option key={each} value={each}>
                {ROLE_TEXT[each].title}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <p className="mt-2.5 text-xs text-subtle">
        {ROLE_TEXT[role].summary}.{" "}
        {hasEmail
          ? "HELIX emails them a link, and shows it to you as well."
          : "No email server is connected, so you get a link to send them yourself."}
      </p>
      <div className="mt-3 flex items-center gap-2">
        <Button type="submit" variant="primary" disabled={isBusy}>
          {isBusy ? "Creating the invitation" : "Create invitation"}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
const InviteLink = ({ sent, isRenewed = false, onDone }: { sent: Sent; isRenewed?: boolean; onDone: () => void }) => (
  <ShownOnce
    title={sent.emailed ? `An email with this link is on its way to ${sent.email}` : `Send this link to ${sent.email}`}
    label="Invitation link"
    value={sent.url}
    onDone={onDone}
  >
    It works once and for 7 days, and lets whoever has it join. {isRenewed ? "The earlier link no longer works. " : ""}
    HELIX shows it only now; you can make a new one later.
  </ShownOnce>
);

function Invitations() {
  const client = useQueryClient();
  const { data, error, refetch, isPending } = useApi("invites.list", {});
  const [renewed, setRenewed] = useState<Sent | null>(null);
  const reload = () => client.invalidateQueries({ queryKey: keyOf("invites.list") });
  const renew = async (email: string, role: InvitedRole) => {
    try {
      const { url, emailed } = await invite(email, role);
      setRenewed({ email, url, emailed });
      await reload();
    } catch (problem) {
      // Someone may have accepted it meanwhile, which is why the server refuses.
      if (problem instanceof ApiError && problem.code === "conflict") await reload();
      setRenewed(null);
      toast({ tone: "error", message: `Could not make a new link for ${email}`, detail: problemOf(problem, "email") });
    }
  };
  const withdraw = (id: string, email: string) => {
    const before = data;
    client.setQueryData(
      keyOf("invites.list"),
      data?.filter((item) => item.id !== id),
    );
    mutate("invites.revoke", { params: { id } }, { failure: `withdraw the invitation for ${email}` }).then(
      () => void reload(),
      () => client.setQueryData(keyOf("invites.list"), before),
    );
  };
  // Most of the time there are none, and then there is nothing to say.
  if (isPending || (data?.length === 0 && !renewed)) return null;
  return (
    <Group title="Pending invitations" note="They have a link and have not joined yet.">
      {error && <LoadError error={error} retry={() => void refetch()} what="the invitations" />}
      {renewed && (
        <div className="border-t border-line pt-3">
          <InviteLink sent={renewed} isRenewed onDone={() => setRenewed(null)} />
        </div>
      )}
      <ul>
        {data?.map((item) => (
          <li
            key={item.id}
            className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-t border-line py-1.5"
          >
            <div className="min-w-0 flex-1 basis-48">
              <p className="truncate font-medium">{item.email}</p>
              <p className="text-xs text-subtle">
                {ROLE_TEXT[item.role].title}, works until {dateTime(item.expiresAt)}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <Button onClick={() => void renew(item.email, item.role as InvitedRole)}>New link</Button>
              <Button variant="ghost" onClick={() => withdraw(item.id, item.email)}>
                Withdraw
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Group>
  );
}

/* ── Roles ── */

/** Read from the same table the server checks, so it cannot say something else. */
function Roles() {
  const mine = useMe()?.role;
  return (
    <Group id="roles" title="What each role can do" note="The same in every workspace.">
      <div className="border-t border-line">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="text-xs text-muted">
              <th scope="col" className="py-2 pr-3 font-medium">
                <span className="sr-only">Permission</span>
              </th>
              {ROLE_COLUMNS.map((role) => (
                <th
                  key={role}
                  scope="col"
                  className="w-12 py-2 text-center text-2xs font-medium @md/settings:w-[72px] @md/settings:text-xs"
                >
                  <span className={role === mine ? "text-ink underline decoration-line-strong underline-offset-4" : ""}>
                    {ROLE_TEXT[role].title}
                  </span>
                  {role === mine && <span className="sr-only"> (your role)</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {CAPABILITIES.map((capability) => (
              <tr key={capability} className="border-t border-line">
                <th scope="row" className="py-2 pr-3 font-normal">
                  {CAPABILITY_TEXT[capability].person}
                </th>
                {ROLE_COLUMNS.map((role) => (
                  <td key={role} className="py-2 text-center">
                    {can(role, capability) ? (
                      <Check role="img" aria-label="Yes" className="mx-auto size-3.5" />
                    ) : (
                      <Minus role="img" aria-label="No" className="mx-auto size-3.5 text-faint" />
                    )}
                  </td>
                ))}
              </tr>
            ))}
            <tr className="border-t border-line">
              <th scope="row" className="py-2 pr-3 font-normal">
                Make someone an owner, or change one
              </th>
              {ROLE_COLUMNS.map((role) => (
                <td key={role} className="py-2 text-center">
                  {role === "owner" ? (
                    <Check role="img" aria-label="Yes" className="mx-auto size-3.5" />
                  ) : (
                    <Minus role="img" aria-label="No" className="mx-auto size-3.5 text-faint" />
                  )}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </Group>
  );
}
export const RolesLink = () => (
  <Link
    href="/settings/members?setting=roles"
    className="underline decoration-line-strong underline-offset-3 hover:decoration-ink"
  >
    See what each role can do
  </Link>
);
