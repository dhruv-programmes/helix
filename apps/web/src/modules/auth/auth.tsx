import { ArrowLeft, Eye, EyeOff } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { Button, Field, IconButton, Input, Skeleton } from "@/components/ui/basics.tsx";
import { HelixMark } from "@/components/ui/strand.tsx";
import { useApi } from "@/data/queries.ts";
import { enterWorkspace } from "@/data/sync.ts";
import { ApiError, api } from "@/lib/api.ts";
import { Link } from "@/nav/link.tsx";
import { navigate, usePath, useQueryParam } from "@/nav/router.ts";

/**
 * Sign in, first-time setup, accepting an invitation and choosing a new password. Anybody can open these, so they say
 * what to do next and nothing about the server, its people or their roles.
 */
export function AuthScreens({ mode }: { mode: "sign_in" | "setup" | "invite" | "password" | "forgot" }) {
  return (
    <main className="hx-scroll grid h-dvh place-items-center overflow-y-auto bg-canvas px-4 py-10 text-sm">
      <div className="w-full max-w-[340px]">
        <HelixMark size={72} className="mx-auto mb-6" />
        {mode === "setup" ? (
          <Setup />
        ) : mode === "invite" ? (
          <Invite />
        ) : mode === "password" ? (
          <NewPassword />
        ) : mode === "forgot" ? (
          <Forgot />
        ) : (
          <SignIn />
        )}
      </div>
    </main>
  );
}

function useForm(submit: (values: Record<string, string>) => Promise<unknown>) {
  const [state, setState] = useState<{ busy: boolean; message: string | null; fields: Record<string, string> }>({
    busy: false,
    message: null,
    fields: {},
  });
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = Object.fromEntries(
      [...new FormData(event.currentTarget)].map(([key, value]) => [key, String(value)]),
    );
    setState({ busy: true, message: null, fields: {} });
    try {
      await submit(values);
      // Most forms are gone by now, but one that comes back has to work again.
      setState({ busy: false, message: null, fields: {} });
    } catch (error) {
      const fields = error instanceof ApiError ? (error.fields ?? {}) : {};
      setState({
        busy: false,
        message:
          Object.keys(fields).length > 0
            ? null
            : error instanceof Error
              ? error.message
              : "Something went wrong. Try again.",
        fields,
      });
    }
  };
  return { ...state, onSubmit };
}
const Heading = ({ children, note }: { children: ReactNode; note?: ReactNode }) => (
  <header className="mb-5 text-center">
    <h1 className="text-balance text-xl font-semibold">{children}</h1>
    {note && <p className="mt-1.5 text-balance text-muted">{note}</p>}
  </header>
);
const Problem = ({ message }: { message: string | null }) =>
  message ? (
    <p role="alert" className="text-balance text-center text-bad">
      {message}
    </p>
  ) : null;
function TextField({
  name,
  label,
  error,
  help,
  optional,
  children,
  ...input
}: {
  name: string;
  label: string;
  error?: string | undefined;
  help?: string;
  optional?: boolean;
} & React.ComponentProps<"input">) {
  return (
    <Field label={label} htmlFor={name} error={error} {...(help ? { help } : {})} {...(optional ? { optional } : {})}>
      <span className="relative block">
        <Input
          id={name}
          name={name}
          required={!optional}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${name}-error` : undefined}
          className="h-9"
          {...input}
        />
        {children}
      </span>
    </Field>
  );
}

/** With an eye to check what was typed, which is kinder than asking for it twice. */
function PasswordField({
  aside,
  label,
  ...field
}: Omit<React.ComponentProps<typeof TextField>, "type"> & { aside?: ReactNode }) {
  const [isShown, setShown] = useState(false);
  return (
    <div className="relative">
      <TextField {...field} label={label} type={isShown ? "text" : "password"} className="h-9 pr-9">
        <IconButton
          label={isShown ? "Hide password" : "Show password"}
          aria-pressed={isShown}
          onClick={() => setShown(!isShown)}
          className="absolute top-1/2 right-1 -translate-y-1/2"
        >
          {isShown ? <EyeOff /> : <Eye />}
        </IconButton>
      </TextField>
      {/* Last, so that Tab goes from the email straight to the password. */}
      {aside && <span className="absolute top-0 right-0 text-xs">{aside}</span>}
    </div>
  );
}

/** What was typed on one screen is there on the next. It stays out of the address, which others may see. */
let typedEmail = "";

function SignIn() {
  const form = useForm(async (values) => {
    await api("auth.login", { body: { email: values.email ?? "", password: values.password ?? "" } });
    await enterWorkspace();
  });
  return (
    <form noValidate onSubmit={form.onSubmit} className="flex flex-col gap-4">
      <Heading>Sign in to HELIX</Heading>
      <TextField
        name="email"
        label="Email"
        type="email"
        autoComplete="username"
        autoFocus
        defaultValue={typedEmail}
        onChange={(event) => {
          typedEmail = event.target.value;
        }}
        error={form.fields.email}
      />
      <PasswordField
        name="password"
        label="Password"
        aside={
          <Link href="/forgot" className="text-muted hover:text-ink">
            Forgot password?
          </Link>
        }
        autoComplete="current-password"
        error={form.fields.password}
      />
      <Problem message={form.message} />
      <Button variant="primary" type="submit" disabled={form.busy} className="h-9 w-full">
        {form.busy ? "Signing in" : "Sign in"}
      </Button>
    </form>
  );
}

const BackToSignIn = () => (
  <Button asChild variant="ghost" className="h-9 w-full">
    <Link href="/">
      <ArrowLeft /> Back to sign in
    </Link>
  </Button>
);

function Forgot() {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const form = useForm(async ({ email = "" }) => {
    await api("auth.forgot", { body: { email } });
    setSentTo(email.trim());
  });
  if (sentTo)
    return (
      <div role="status" className="flex flex-col gap-4 text-center">
        {/* The same for every address. Whether it belongs to somebody is not for whoever is asking to know. */}
        <Heading>Request sent</Heading>
        <p className="text-balance">
          If <span className="font-medium [overflow-wrap:anywhere]">{sentTo}</span> has an account here, you will get a
          link to choose a new password.
        </p>
        <p className="text-balance text-muted">
          Nothing after a few minutes? Look in your spam folder, or ask an admin of your workspace.
        </p>
        <Button className="mt-1 h-9 w-full" onClick={() => setSentTo(null)}>
          Try another email
        </Button>
        <BackToSignIn />
      </div>
    );
  return (
    <form noValidate onSubmit={form.onSubmit} className="flex flex-col gap-4">
      <Heading note="Enter the email address you sign in with.">Reset your password</Heading>
      <TextField
        name="email"
        label="Email"
        type="email"
        autoComplete="username"
        autoFocus
        defaultValue={typedEmail}
        onChange={(event) => {
          typedEmail = event.target.value;
        }}
        error={form.fields.email}
      />
      <Problem message={form.message} />
      <Button variant="primary" type="submit" disabled={form.busy} className="h-9 w-full">
        {form.busy ? "Sending" : "Send me a link"}
      </Button>
      <BackToSignIn />
    </form>
  );
}

function Setup() {
  const token = useQueryParam("token") ?? "";
  /** Once the server has asked for it, the field stays, or what was typed in it would go with the next attempt. */
  const [needsToken, setNeedsToken] = useState(false);
  const form = useForm(async ({ workspaceName = "", name = "", email = "", password = "", setupToken = token }) => {
    try {
      await api("auth.setup", {
        body: { workspaceName, name, email, password, ...(setupToken ? { setupToken } : {}) },
      });
    } catch (error) {
      if (error instanceof ApiError && (error.fields.setupToken || /setup (token|code)/i.test(error.message)))
        setNeedsToken(true);
      throw error;
    }
    navigate("/", { replace: true });
    await enterWorkspace();
  });
  return (
    <form noValidate onSubmit={form.onSubmit} className="flex flex-col gap-4">
      <Heading note="This creates the first workspace and makes you its owner. Everything stays on this server.">
        Set up HELIX
      </Heading>
      <TextField
        name="workspaceName"
        label="Workspace name"
        autoComplete="organization"
        autoFocus
        maxLength={80}
        error={form.fields.workspaceName}
      />
      <TextField name="name" label="Your name" autoComplete="name" maxLength={80} error={form.fields.name} />
      <TextField name="email" label="Email" type="email" autoComplete="username" error={form.fields.email} />
      <PasswordField
        name="password"
        label="Password"
        autoComplete="new-password"
        minLength={10}
        help="At least 10 characters."
        error={form.fields.password}
      />
      {needsToken && (
        <TextField
          name="setupToken"
          label="Setup token"
          autoComplete="off"
          defaultValue={token}
          help="The SETUP_TOKEN in this server's configuration."
          error={form.fields.setupToken}
        />
      )}
      <Problem message={form.message} />
      <Button variant="primary" type="submit" disabled={form.busy} className="h-9 w-full">
        {form.busy ? "Creating the workspace" : "Create workspace"}
      </Button>
    </form>
  );
}

function Invite() {
  const token = usePath().split("/")[2] ?? "";
  const invite = useApi("auth.invite", { params: { token } });
  const form = useForm(async ({ name = "", password = "" }) => {
    await api("auth.accept", {
      params: { token },
      body: { name: name || (invite.data?.email.split("@")[0] ?? "Member"), password },
    });
    navigate("/", { replace: true });
    await enterWorkspace();
  });
  if (invite.isPending) return <Skeleton lines={5} />;
  if (!invite.data && !(invite.error instanceof ApiError && invite.error.code === "not_found"))
    return (
      <>
        <Heading note={invite.error?.message}>This invitation could not be checked</Heading>
        <Button variant="primary" className="h-9 w-full" onClick={() => void invite.refetch()}>
          Try again
        </Button>
      </>
    );
  if (!invite.data)
    return (
      <>
        <Heading>This invitation does not work</Heading>
        <p className="text-balance text-center text-muted">
          Invitations expire and can be used once. Ask the person who invited you to send a new one.
        </p>
      </>
    );
  const { email, workspaceName, existingUser } = invite.data;
  return (
    <form noValidate onSubmit={form.onSubmit} className="flex flex-col gap-4">
      <Heading note={<>You were invited as {email}.</>}>Join {workspaceName}</Heading>
      {!existingUser && (
        <TextField
          name="name"
          label="Your name"
          autoComplete="name"
          autoFocus
          maxLength={80}
          error={form.fields.name}
        />
      )}
      <input type="hidden" autoComplete="username" value={email} readOnly />
      <PasswordField
        name="password"
        label={existingUser ? "Your HELIX password" : "Choose a password"}
        autoComplete={existingUser ? "current-password" : "new-password"}
        {...(existingUser ? {} : { minLength: 10, help: "At least 10 characters." })}
        error={form.fields.password}
      />
      <Problem message={form.message} />
      <Button variant="primary" type="submit" disabled={form.busy} className="h-9 w-full">
        {form.busy ? "Joining" : `Join ${workspaceName}`}
      </Button>
    </form>
  );
}

function NewPassword() {
  const token = usePath().split("/")[2] ?? "";
  const link = useApi("auth.passwordLink", { params: { token } });
  const form = useForm(async ({ password = "" }) => {
    await api("auth.resetPassword", { params: { token }, body: { password } });
    navigate("/", { replace: true });
    await enterWorkspace();
  });
  if (link.isPending) return <Skeleton lines={4} />;
  if (!link.data)
    return (
      <>
        {link.error instanceof ApiError && link.error.code !== "not_found" ? (
          <Heading note={link.error.message}>This link could not be checked</Heading>
        ) : (
          <Heading note="It has expired or was already used.">This link no longer works</Heading>
        )}
        <Button asChild variant="primary" className="h-9 w-full">
          <Link href="/forgot">Ask for a new link</Link>
        </Button>
      </>
    );
  const { email } = link.data;
  return (
    <form noValidate onSubmit={form.onSubmit} className="flex flex-col gap-4">
      <Heading note="This signs you out in every other browser.">Choose a new password</Heading>
      <input type="hidden" autoComplete="username" value={email} readOnly />
      <PasswordField
        name="password"
        label="New password"
        autoComplete="new-password"
        autoFocus
        minLength={10}
        help="At least 10 characters."
        error={form.fields.password}
      />
      <Problem message={form.message} />
      <Button variant="primary" type="submit" disabled={form.busy} className="h-9 w-full">
        {form.busy ? "Saving" : "Save and sign in"}
      </Button>
    </form>
  );
}
