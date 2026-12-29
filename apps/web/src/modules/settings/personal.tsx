import type { Preferences } from "@helix/contracts";
import { type FormEvent, useEffect, useState } from "react";
import { runCommand } from "@/commands/registry.ts";
import { Parts, Segmented } from "@/components/obsidian/analytics/parts.tsx";
import { Avatar, Button, Field, Input, LoadError, Skeleton } from "@/components/ui/basics.tsx";
import { AgentMark } from "@/components/ui/brands.tsx";
import { PriorityIcon, StatusIcon } from "@/components/ui/icons.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useCan, useMe } from "@/data/access.ts";
import { useDerived } from "@/data/hooks.ts";
import { mutate } from "@/data/mutate.ts";
import { setPreferences, usePreference } from "@/data/preferences.ts";
import { useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { ApiError, api } from "@/lib/api.ts";
import { useNow } from "@/lib/clock.ts";
import { agoLong, dateTime } from "@/lib/format.ts";
import { useMedia } from "@/lib/media.ts";
import { Link } from "@/nav/link.tsx";
import { ROLE_TEXT } from "./access.ts";
import { browserName } from "./browser-name.ts";
import { Fact, Group, problemOf, Setting, TextSetting } from "./parts.tsx";

/* ── Profile ── */

export function Profile() {
  const me = useMe();
  if (!me) return null;
  return (
    <>
      <Group id="account" title="Account">
        <Setting id="account-name" label="Name" htmlFor="my-name" help="Shown next to everything you do.">
          <Avatar user={me} size={24} />
          <TextSetting id="my-name" label="Your name" value={me.name} maxLength={80} onSave={saveName(me.id)} />
        </Setting>
        <EmailSetting email={me.email} />
        <Setting id="account-role" label="Role" help={`${ROLE_TEXT[me.role].summary}.`}>
          <Fact className="text-ink">{ROLE_TEXT[me.role].title}</Fact>
        </Setting>
        <Setting id="account-joined" label="Member since">
          <Fact>{dateTime(me.createdAt)}</Fact>
        </Setting>
      </Group>
      <Group id="password" title="Password" note="Changing it signs you out on every other device and browser.">
        <div className="border-t border-line py-4">
          <PasswordForm email={me.email} />
        </div>
      </Group>
      <Sessions />
    </>
  );
}

const saveName = (id: string) => (name: string) =>
  mutate(
    "auth.profile",
    { body: { name } },
    { optimistic: [{ collection: "users", id, change: { name } }], failure: null },
  );

function EmailSetting({ email }: { email: string }) {
  const [isOpen, setOpen] = useState(false);
  const [next, setNext] = useState("");
  const [password, setPassword] = useState("");
  const [isSaving, setSaving] = useState(false);
  const [errors, setErrors] = useState<{ email?: string; password?: string; form?: string }>({});
  const close = () => {
    setOpen(false);
    setNext("");
    setPassword("");
    setErrors({});
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isSaving) return;
    if (!next.trim() || !password)
      return setErrors({
        ...(next.trim() ? {} : { email: "Enter the new email" }),
        ...(password ? {} : { password: "Enter your password" }),
      });
    setSaving(true);
    try {
      await api("auth.profile", { body: { email: next.trim(), password } });
      close();
      toast({ message: `You sign in with ${next.trim()} from now on` });
    } catch (error) {
      const field =
        error instanceof ApiError ? (["email", "password"] as const).find((name) => error.fields[name]) : null;
      setErrors({ [field ?? "form"]: problemOf(error, field ?? "") });
    } finally {
      setSaving(false);
    }
  };
  if (!isOpen)
    return (
      <Setting id="account-email" label="Email" help="You sign in with it.">
        <Fact className="text-ink">{email}</Fact>
        <Button onClick={() => setOpen(true)}>Change</Button>
      </Setting>
    );
  return (
    <form
      noValidate
      onSubmit={(event) => void submit(event)}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        close();
      }}
      className="flex max-w-sm flex-col gap-3 border-t border-line py-4"
    >
      <Field label="New email" htmlFor="new-email" error={errors.email} help={`Instead of ${email}.`}>
        <Input
          id="new-email"
          type="email"
          autoComplete="email"
          autoFocus
          value={next}
          aria-invalid={Boolean(errors.email)}
          onChange={(event) => setNext(event.target.value)}
        />
      </Field>
      <Field label="Your password" htmlFor="email-password" error={errors.password}>
        <Input
          id="email-password"
          type="password"
          autoComplete="current-password"
          value={password}
          aria-invalid={Boolean(errors.password)}
          onChange={(event) => setPassword(event.target.value)}
        />
      </Field>
      {errors.form && (
        <p role="alert" className="text-xs text-bad">
          {errors.form}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button type="submit" variant="primary" disabled={isSaving}>
          {isSaving ? "Changing" : "Change email"}
        </Button>
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Sessions() {
  const { data, error, refetch } = useApi("auth.sessions", {}, { staleTime: 0 });
  const [ending, setEnding] = useState<string | null>(null);
  const now = useNow();
  const end = async (id: string) => {
    setEnding(id);
    try {
      await api("auth.endSession", { params: { id } });
      await refetch();
    } catch (problem) {
      toast({ tone: "error", message: "Could not sign that browser out", detail: problemOf(problem, "") });
    } finally {
      setEnding(null);
    }
  };
  return (
    <Group
      id="sessions"
      title="Where you are signed in"
      note="If you do not recognize one, sign it out and change your password."
    >
      {error && <LoadError error={error} retry={() => void refetch()} what="your sessions" />}
      {!data && !error && <Skeleton lines={2} className="border-t border-line py-3" />}
      {data?.map((session) => (
        <Setting
          key={session.id}
          id={`session-${session.id}`}
          label={browserName(session.userAgent)}
          help={[
            session.isCurrent ? "This browser" : `Last used ${agoLong(session.lastSeenAt, now)}`,
            session.workspaceName,
            session.ip,
            `Signed in ${dateTime(session.createdAt)}`,
          ]
            .filter(Boolean)
            .join(", ")}
        >
          {session.isCurrent ? (
            <Button
              data-tip="Also removes the copy of this workspace from this browser"
              onClick={() => runCommand("session.signOut")}
            >
              Sign out
            </Button>
          ) : (
            <Button disabled={ending === session.id} onClick={() => void end(session.id)}>
              Sign out
            </Button>
          )}
        </Setting>
      ))}
    </Group>
  );
}

const MIN_PASSWORD = 10;
function PasswordForm({ email }: { email: string }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [isShown, setShown] = useState(false);
  const [state, setState] = useState<{
    kind: "idle" | "saving" | "done";
    errors: { current?: string; next?: string; form?: string };
  }>({ kind: "idle", errors: {} });
  const isDirty = current !== "" || next !== "";
  const edit = (set: (value: string) => void) => (value: string) => {
    set(value);
    setState({ kind: "idle", errors: {} });
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (state.kind === "saving") return;
    const errors = {
      ...(current ? {} : { current: "Enter the password you use now" }),
      ...(next.length < MIN_PASSWORD
        ? { next: `Use at least ${MIN_PASSWORD} characters` }
        : next === current
          ? { next: "This is the password you already have" }
          : {}),
    };
    if (Object.keys(errors).length > 0) return setState({ kind: "idle", errors });
    setState({ kind: "saving", errors: {} });
    try {
      await api("auth.password", { body: { current, next } });
      setCurrent("");
      setNext("");
      setShown(false);
      setState({ kind: "done", errors: {} });
    } catch (error) {
      const field =
        error instanceof ApiError ? (["current", "next"] as const).find((name) => error.fields[name]) : null;
      setState({ kind: "idle", errors: { [field ?? "form"]: problemOf(error, field ?? "") } });
    }
  };
  const { errors } = state;
  const type = isShown ? "text" : "password";
  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="flex max-w-sm flex-col gap-3">
      {/* Tells password managers which account this is about. */}
      <input type="text" name="username" autoComplete="username" value={email} readOnly hidden />
      <Field label="Current password" htmlFor="current-password" error={errors.current}>
        <Input
          id="current-password"
          type={type}
          autoComplete="current-password"
          value={current}
          aria-invalid={Boolean(errors.current)}
          aria-describedby={errors.current ? "current-password-error" : undefined}
          onChange={(event) => edit(setCurrent)(event.target.value)}
        />
      </Field>
      <Field
        label="New password"
        htmlFor="new-password"
        error={errors.next}
        help={`At least ${MIN_PASSWORD} characters. A few unrelated words are easy to remember and hard to guess.`}
      >
        <Input
          id="new-password"
          type={type}
          autoComplete="new-password"
          value={next}
          aria-invalid={Boolean(errors.next)}
          aria-describedby={errors.next ? "new-password-error" : undefined}
          onChange={(event) => edit(setNext)(event.target.value)}
        />
      </Field>
      {errors.form && (
        <p role="alert" className="text-xs text-bad">
          {errors.form}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={!isDirty || state.kind === "saving"}>
          {state.kind === "saving" ? "Changing" : "Change password"}
        </Button>
        {isDirty && (
          <Button variant="ghost" aria-pressed={isShown} onClick={() => setShown(!isShown)}>
            {isShown ? "Hide passwords" : "Show passwords"}
          </Button>
        )}
        <span role="status" className="text-xs text-good">
          {state.kind === "done" && "Changed. Your other devices have to sign in again."}
        </span>
      </div>
    </form>
  );
}

/* ── Appearance ── */

/**
 * Only colours that no state uses. Violet and amber were on offer once and may still be saved: they look like "ready
 * for review" and like a warning, so they are drawn as blue now.
 */
const ACCENTS: { id: Preferences["accent"]; label: string; hue: number }[] = [
  { id: "blue", label: "Blue", hue: 260 },
  { id: "teal", label: "Teal", hue: 185 },
];

export function Appearance() {
  const theme = usePreference("theme");
  const density = usePreference("density");
  const accent = usePreference("accent");
  const sidebar = usePreference("sidebar");
  const systemIsDark = useMedia("(prefers-color-scheme: dark)");
  const isReduced = useMedia("(prefers-reduced-motion: reduce)");
  return (
    <>
      <Sample />
      <Group title="Look" note="Applies at once, on every device you use.">
        <Setting
          id="theme"
          label="Theme"
          help={
            theme === "system" ? `Follows your system, which is ${systemIsDark ? "dark" : "light"} now.` : undefined
          }
        >
          <Parts>
            <Segmented
              label="Theme"
              value={theme}
              onChange={(next) => setPreferences({ theme: next })}
              options={[
                { id: "system", label: "System" },
                { id: "light", label: "Light" },
                { id: "dark", label: "Dark" },
              ]}
            />
          </Parts>
        </Setting>
        <Setting id="density" label="Row height" help="Compact rows fit about a fifth more on a screen.">
          <Parts>
            <Segmented
              label="Row height"
              value={density}
              onChange={(next) => setPreferences({ density: next })}
              options={[
                { id: "comfortable", label: "Comfortable" },
                { id: "compact", label: "Compact" },
              ]}
            />
          </Parts>
        </Setting>
        <Setting id="accent" label="Agent colour" help="Marks what agents do, and what is selected.">
          <Parts>
            <Segmented
              label="Agent colour"
              value={accent === "teal" ? "teal" : "blue"}
              onChange={(next) => setPreferences({ accent: next })}
              options={ACCENTS.map(({ id, label, hue }) => ({
                id,
                label: (
                  <>
                    <span
                      aria-hidden="true"
                      className="size-2 rounded-full max-[420px]:hidden"
                      style={{ background: `oklch(0.62 0.15 ${hue})` }}
                    />
                    {label}
                  </>
                ),
              }))}
            />
          </Parts>
        </Setting>
        <Setting id="sidebar" label="Sidebar">
          <Parts>
            <Segmented
              label="Sidebar"
              value={sidebar.collapsed ? "hidden" : "shown"}
              onChange={(next) => setPreferences({ sidebar: { ...sidebar, collapsed: next === "hidden" } })}
              options={[
                { id: "shown", label: "Shown" },
                { id: "hidden", label: "Hidden" },
              ]}
            />
          </Parts>
        </Setting>
        <Setting
          id="motion"
          label="Motion"
          help="Follows the reduced motion setting of your system. HELIX has no switch of its own."
        >
          <Fact>{isReduced ? "Reduced" : "On"}</Fact>
        </Setting>
      </Group>
    </>
  );
}

/** A few made-up rows in the chosen look. They are a picture, so nothing in them can be used. */
function Sample() {
  const row = "flex h-(--hx-row) items-center gap-2.5 border-b border-line px-3 last:border-b-0";
  return (
    <figure className="mb-8">
      <div
        aria-hidden="true"
        inert
        className="select-none overflow-hidden rounded-lg bg-surface shadow-[inset_0_0_0_1px_var(--hx-line-strong)]"
      >
        <div className={row}>
          <PriorityIcon priority="high" />
          <StatusIcon status="in_progress" />
          <span className="min-w-0 flex-1 truncate">An issue somebody is working on</span>
          <span className="text-xs text-subtle">2h</span>
        </div>
        <div className={`${row} bg-selected`}>
          <PriorityIcon priority="medium" />
          <StatusIcon status="todo" />
          <span className="min-w-0 flex-1 truncate">A selected issue</span>
          <span className="text-xs text-subtle">1d</span>
        </div>
        <div className={row}>
          <AgentMark kind="claude_code" />
          <span className="min-w-0 flex-1 truncate">
            An agent at work <span className="text-xs text-agent">Reading files</span>
          </span>
          <Button variant="agent" tabIndex={-1}>
            Resolve now
          </Button>
        </div>
      </div>
      <figcaption className="mt-1.5 text-xs text-subtle">An example of how lists look with these settings</figcaption>
    </figure>
  );
}

/* ── Notifications ── */

const REASONS: { when: string; detail: string; admin?: true }[] = [
  { when: "Someone mentions you", detail: "In an issue, a comment or a document" },
  { when: "An issue is assigned to you", detail: "By a person or an automation" },
  {
    when: "Someone comments",
    detail: "On an issue, run, pull request or document you are part of, or where you commented before",
  },
  { when: "An issue changes status", detail: "When you reported it or are assigned to it" },
  {
    when: "A run stops or is reviewed",
    detail: "It is ready for review, was reviewed or did not finish. You started it, or its issue is yours",
  },
  { when: "Customers report it again", detail: "New feedback on an issue assigned to you" },
  { when: "A resolved problem returns", detail: "The error behind an issue assigned to you happened again" },
  { when: "An automation tells you", detail: "Rules can send a message to people they name" },
  { when: "A connection stops working", detail: "GitHub, email, AI or a webhook", admin: true },
];

export function Notifications() {
  const isAdmin = useCan("integrations.manage");
  const hasEmail = useDerived(["integrations"], () => store.all("integrations").some((item) => item.kind === "email"));
  return (
    <>
      <Group
        id="inbox"
        title="What reaches your inbox"
        note="Never what you did yourself. This list is the same for everyone and cannot be changed yet. To quieten one notification, snooze or archive it."
        action={
          <Button asChild>
            <Link href="/inbox">Open inbox</Link>
          </Button>
        }
      >
        <dl>
          {REASONS.filter((reason) => isAdmin || !reason.admin).map(({ when, detail }) => (
            <div key={when} className="flex flex-wrap gap-x-6 border-t border-line py-2">
              <dt className="basis-52 font-medium">{when}</dt>
              <dd className="min-w-0 flex-1 basis-60 text-muted">{detail}</dd>
            </div>
          ))}
        </dl>
      </Group>
      <Group id="email" title="By email">
        <p className="border-t border-line py-2.5 text-muted">
          HELIX sends no notifications by email.{" "}
          {hasEmail
            ? "The connected email server is used for invitations and for answers to customers."
            : "Once an email server is connected, it is used for invitations and for answers to customers."}
        </p>
      </Group>
    </>
  );
}

/** Warns before the browser throws away something typed but not saved. */
export function useLeaveWarning(isDirty: boolean): void {
  useEffect(() => {
    if (!isDirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isDirty]);
}
