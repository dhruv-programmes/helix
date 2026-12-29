import type { Integration, IntegrationKind } from "@helix/contracts";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import { Button, Checkbox, Field, Input, Switch } from "@/components/ui/basics.tsx";
import { BrandMark } from "@/components/ui/brands.tsx";
import { connect } from "./actions.ts";
import {
  ANTHROPIC_API,
  type Form,
  formOf,
  GITHUB_API,
  KIND_NAME,
  needsSecret,
  type Problems,
  problemsOf,
  refusalOf,
  SECRET_NAME,
  targetChanged,
  withEncryption,
} from "./connection.ts";
import { Choice } from "./pieces.tsx";

/**
 * Connects or changes a connection. HELIX tries the credential before it saves anything, so what is on screen here is
 * not stored until the service accepted it.
 */
export function ConnectionForm({
  kind,
  stored,
  onDone,
}: {
  kind: IntegrationKind;
  stored: Integration | undefined;
  /** Closes the form. Without it, there is nothing to go back to. */
  onDone?: () => void;
}) {
  const id = useId();
  const root = useRef<HTMLFormElement>(null);
  const [form, setForm] = useState(() => formOf(stored));
  const [removeSecret, setRemoveSecret] = useState(false);
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Form>) => {
    setForm({ ...form, ...patch });
    // What was wrong with a field is settled when it changes.
    const { form: _form, ...rest } = problems;
    setProblems(Object.fromEntries(Object.entries(rest).filter(([key]) => !(key in patch))));
  };
  const show = (found: Problems) => {
    setProblems(found);
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const found = problemsOf(kind, form, stored, removeSecret);
    if (Object.keys(found).length > 0) return show(found);
    setProblems({});
    setBusy(true);
    connect(kind, form, removeSecret)
      .then(() => onDone?.())
      .catch((error: unknown) => show(refusalOf(error)))
      .finally(() => setBusy(false));
  };
  /** Everything a text field needs, wired to its label, help and error. */
  const field = (key: Exclude<keyof Form, "secure" | "provider">) => ({
    id: `${id}-${key}`,
    value: form[key],
    disabled: busy,
    spellCheck: false,
    autoComplete: "off",
    "aria-invalid": problems[key] ? true : undefined,
    "aria-describedby": problems[key] ? `${id}-${key}-error` : undefined,
    onChange: (event: { target: { value: string } }) => set({ [key]: event.target.value }),
  });
  const row = (key: keyof Form) => ({ htmlFor: `${id}-${key}`, error: problems[key] });
  const optionalSecret = !needsSecret(kind, form);

  const secret = (label: string, help: ReactNode) => (
    <Field
      label={label}
      optional={optionalSecret && !stored?.hasSecret}
      help={
        stored?.hasSecret && !targetChanged(kind, form, stored)
          ? `One is stored and cannot be shown. Leave this empty to keep it.`
          : help
      }
      {...row("secret")}
    >
      <Input
        {...field("secret")}
        type="password"
        // Stops the browser from offering the HELIX password here, and from saving this one as that.
        autoComplete="new-password"
        disabled={busy || removeSecret}
        placeholder={stored?.hasSecret ? "Stored" : undefined}
        className="font-mono placeholder:font-sans"
      />
      {stored?.hasSecret && optionalSecret && (
        // biome-ignore lint/a11y/noLabelWithoutControl: the checkbox is the child
        <label className="flex w-fit cursor-pointer items-center gap-2 text-xs text-muted">
          <Checkbox
            checked={removeSecret}
            label={`Remove the stored ${SECRET_NAME[kind]}`}
            onChange={() => {
              setRemoveSecret(!removeSecret);
              set({ secret: "" });
            }}
          />
          Remove the stored {SECRET_NAME[kind]}
        </label>
      )}
    </Field>
  );

  return (
    <form ref={root} onSubmit={submit} noValidate className="flex max-w-[460px] flex-col gap-4">
      {kind === "github" && (
        <>
          {secret(
            "Access token",
            <>
              Make one in GitHub under Settings, Developer settings, Personal access tokens. A machine account keeps
              HELIX's work apart from yours.
            </>,
          )}
          <TokenPermissions />
          <Field
            label="API address"
            optional
            help="Only for GitHub Enterprise Server. It ends with /api/v3."
            {...row("apiUrl")}
          >
            <Input {...field("apiUrl")} type="url" placeholder={GITHUB_API} />
          </Field>
        </>
      )}
      {kind === "ai" && (
        <>
          <Choice
            label="Provider"
            value={form.provider}
            options={[
              { id: "anthropic", label: "Anthropic", icon: <BrandMark brand="anthropic" /> },
              { id: "openai_compatible", label: "OpenAI compatible" },
            ]}
            onChange={(provider) =>
              // The other provider's address and model make no sense here.
              set(
                formOf(stored).provider === provider
                  ? { ...formOf(stored), secret: form.secret }
                  : { provider, baseUrl: "", model: "" },
              )
            }
          />
          {form.provider === "openai_compatible" && (
            <Field
              label="API address"
              help="Any service that speaks the OpenAI chat completions format. It usually ends with /v1."
              {...row("baseUrl")}
            >
              <Input {...field("baseUrl")} type="url" placeholder="https://models.example.com/v1" />
            </Field>
          )}
          {secret(
            "API key",
            form.provider === "anthropic"
              ? "Make one in the Claude Console under API keys. Questions are billed to that account."
              : "Leave this empty if the service does not ask for one.",
          )}
          <Field
            label="Model"
            optional={form.provider === "anthropic"}
            help={form.provider === "anthropic" ? "Left empty, HELIX uses its default model." : undefined}
            {...row("model")}
          >
            <Input {...field("model")} placeholder={form.provider === "anthropic" ? "Default" : "Name of the model"} />
          </Field>
          {form.provider === "anthropic" && (
            <Field
              label="API address"
              optional
              help="Only if you go through a gateway of your own."
              {...row("baseUrl")}
            >
              <Input {...field("baseUrl")} type="url" placeholder={ANTHROPIC_API} />
            </Field>
          )}
        </>
      )}
      {kind === "email" && (
        <>
          <div className="grid grid-cols-[minmax(0,1fr)_88px] gap-3">
            <Field label="Mail server" {...row("host")}>
              <Input {...field("host")} placeholder="smtp.example.com" />
            </Field>
            <Field label="Port" {...row("port")}>
              <Input {...field("port")} inputMode="numeric" className="tabular-nums" />
            </Field>
          </div>
          {/* biome-ignore lint/a11y/noLabelWithoutControl: the switch is the child */}
          <label className="flex cursor-pointer items-start gap-3">
            <Switch
              checked={form.secure}
              label="Encrypted from the start"
              disabled={busy}
              onChange={(secure) => set(withEncryption(form, secure))}
            />
            <span className="-mt-0.5">
              <span className="block text-xs font-medium">Encrypted from the start (TLS)</span>
              <span className="mt-0.5 block text-xs text-subtle">
                {form.secure
                  ? "Usual on port 465."
                  : "Off means STARTTLS, usual on port 587. HELIX does not send without encryption."}
              </span>
            </span>
          </label>
          <Field label="User name" optional {...row("username")}>
            <Input {...field("username")} placeholder="helix@example.com" />
          </Field>
          {secret("Password", "Many mail services want an app password here instead of your own.")}
          <Field label="Sender" help="What people see in the From line." {...row("from")}>
            <Input {...field("from")} placeholder="HELIX <helix@example.com>" />
          </Field>
        </>
      )}
      {problems.form && (
        <p role="alert" className="text-sm text-bad">
          {problems.form}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Checking" : stored ? "Check and save" : `Connect ${kind === "email" ? "email" : KIND_NAME[kind]}`}
        </Button>
        {onDone && (
          <Button type="button" variant="ghost" disabled={busy} onClick={onDone}>
            Cancel
          </Button>
        )}
        <span aria-live="polite" className="text-xs text-muted">
          {busy && CHECKING[kind]}
        </span>
      </div>
    </form>
  );
}
const CHECKING: Record<IntegrationKind, string> = {
  github: "Asking GitHub whose token this is",
  ai: "Looking the model up. This costs nothing",
  email: "Signing in to the mail server. Nothing is sent",
};

/** Which rights the token needs, for both kinds of token GitHub has. */
function TokenPermissions() {
  const [type, setType] = useState<"fine" | "classic">("fine");
  return (
    <div className="flex flex-col gap-2 text-xs">
      <Choice
        label="Kind of token"
        value={type}
        options={[
          { id: "fine", label: "Fine-grained token" },
          { id: "classic", label: "Classic token" },
        ]}
        onChange={setType}
      />
      <table className="w-full border-t border-line">
        <caption className="sr-only">Permissions the token needs</caption>
        <tbody>
          {(type === "fine" ? FINE : CLASSIC).map(([permission, why]) => (
            <tr key={permission} className="border-b border-line align-top">
              <th scope="row" className="w-[46%] py-1.5 pr-3 text-left font-medium">
                {permission}
              </th>
              <td className="py-1.5 text-muted">{why}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-subtle">
        {type === "fine"
          ? "Give it only the repositories agents may work in."
          : "It reaches every repository its account can reach. Prefer a fine-grained one."}
      </p>
    </div>
  );
}
const FINE = [
  ["Contents: read and write", "Fetch code and push branches"],
  ["Pull requests: read and write", "Open, follow and merge them"],
  ["Checks: read", "Show whether checks pass. If GitHub does not offer it, use a classic token"],
  ["Commit statuses: read", "The same, for older kinds of checks"],
  ["Workflows: read and write", "Only if agents may change GitHub Actions files"],
] as const;
const CLASSIC = [
  ["repo", "Fetch code, push branches, open and merge pull requests"],
  ["workflow", "Only if agents may change GitHub Actions files"],
] as const;
