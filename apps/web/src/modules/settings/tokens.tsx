import type { ApiToken, Capability } from "@helix/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Button, Checkbox, EmptyState, Field, Input, LoadError, Skeleton } from "@/components/ui/basics.tsx";
import { confirmAction } from "@/components/ui/dialog.tsx";
import { useMe } from "@/data/access.ts";
import { useRow } from "@/data/hooks.ts";
import { mutate } from "@/data/mutate.ts";
import { keyOf, useApi } from "@/data/queries.ts";
import { ApiError } from "@/lib/api.ts";
import { useNow } from "@/lib/clock.ts";
import { agoLong, shortDate } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { setQuery, useQueryParam } from "@/nav/router.ts";
import { CAPABILITY_TEXT, grantableScopes } from "./access.ts";
import { Group, problemOf, ShownOnce, selectClass } from "./parts.tsx";

const DAY = 24 * 3600_000;
const SOON = 14 * DAY;

export function Tokens() {
  const isCreating = useQueryParam("new") !== null;
  const { data, error, refetch } = useApi("tokens.list", {});
  const [created, setCreated] = useState<{ name: string; secret: string } | null>(null);
  const mine = data?.filter((token) => token.kind === "api");
  const runners = data?.filter((token) => token.kind === "runner");
  const waiting = error ? (
    <LoadError error={error} retry={() => void refetch()} what="the tokens" />
  ) : (
    <Skeleton lines={3} className="border-t border-line py-4" />
  );
  const create = () => setQuery({ new: "1", setting: null });
  return (
    <>
      {created && (
        <ShownOnce
          title={`The token ${created.name} is ready`}
          label="API token"
          value={created.secret}
          onDone={() => setCreated(null)}
        >
          Copy it now: HELIX keeps only a fingerprint and cannot show it again. Send it with each request as{" "}
          <code className="font-mono">Authorization: Bearer</code> followed by the token.
        </ShownOnce>
      )}
      {isCreating && (
        <CreateToken
          onCreated={(name, secret) => {
            setCreated({ name, secret });
            setQuery({ new: null });
          }}
          onClose={() => setQuery({ new: null })}
        />
      )}
      <Group
        id="tokens"
        title="For scripts and tools"
        note="A token opens the API and the MCP server to whoever has it, so treat it like a password."
        action={
          !isCreating &&
          mine?.length !== 0 && (
            <Button variant="primary" onClick={create}>
              <Plus />
              New token
            </Button>
          )
        }
      >
        {mine === undefined ? (
          waiting
        ) : mine.length === 0 && isCreating ? (
          <p className="border-t border-line py-2.5 text-muted">None yet.</p>
        ) : mine.length === 0 ? (
          <EmptyState
            className="py-10"
            title="No API tokens"
            action={
              <Button variant="primary" onClick={create}>
                <Plus />
                New token
              </Button>
            }
          >
            Create one for a script, or to connect a coding tool to HELIX over MCP.
          </EmptyState>
        ) : (
          <ul>
            {mine.map((token) => (
              <Row key={token.id} token={token} />
            ))}
          </ul>
        )}
      </Group>
      <Group
        id="runner-tokens"
        title="For runners"
        note="Each runner has one, made when the runner was added. It works only for that and opens nothing else."
        action={
          <Button asChild>
            <Link href="/agents?tab=runners">Open runners</Link>
          </Button>
        }
      >
        {runners === undefined ? (
          waiting
        ) : runners.length === 0 ? (
          <p className="border-t border-line py-2.5 text-muted">No runner has been added.</p>
        ) : (
          <ul>
            {runners.map((token) => (
              <Row key={token.id} token={token} />
            ))}
          </ul>
        )}
      </Group>
    </>
  );
}

function Row({ token }: { token: ApiToken }) {
  const client = useQueryClient();
  const now = useNow();
  const maker = useRow("users", token.createdBy);
  const expires = token.expiresAt ? Date.parse(token.expiresAt) : null;
  const isExpired = expires !== null && expires <= now;
  const isRunner = token.kind === "runner";
  const revoke = () =>
    confirmAction({
      title: `Revoke ${token.name}?`,
      description: isRunner
        ? "The runner can no longer report to HELIX, so a run it is working on will not finish. To use the machine again, add it as a new runner."
        : "Whatever uses this token stops working at once. This cannot be undone.",
      confirmLabel: "Revoke token",
      tone: "danger",
      onConfirm: () => {
        const key = keyOf("tokens.list");
        const before = client.getQueryData<ApiToken[]>(key);
        client.setQueryData<ApiToken[]>(key, (list) => list?.filter((item) => item.id !== token.id));
        mutate("tokens.revoke", { params: { id: token.id } }, { failure: `revoke ${token.name}` }).then(
          () => void client.invalidateQueries({ queryKey: key }),
          () => client.setQueryData(key, before),
        );
      },
    });
  const facts = [
    token.lastUsedAt ? `Last used ${agoLong(token.lastUsedAt, now)}` : "Never used",
    `created ${shortDate(token.createdAt)}${maker ? ` by ${maker.name}` : ""}`,
  ];
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1.5 border-t border-line py-2.5">
      <div className="min-w-0 flex-1 basis-60">
        <p className={cn("truncate font-medium", isExpired && "text-subtle")}>{token.name}</p>
        <p className="text-xs text-subtle">{facts.join(", ")}</p>
        {!isRunner && (
          <p className="mt-1 text-xs text-muted">
            {token.scopes.map((scope) => CAPABILITY_TEXT[scope as Capability]?.token ?? scope).join("; ")}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {!isRunner && (
          <span
            className={cn(
              "text-xs tabular-nums",
              isExpired ? "text-bad" : expires !== null && expires - now < SOON ? "text-warn" : "text-subtle",
            )}
          >
            {expires === null
              ? "Never expires"
              : isExpired
                ? "Expired"
                : `Expires in ${Math.max(1, Math.round((expires - now) / DAY))} days`}
          </span>
        )}
        <Button onClick={revoke}>Revoke</Button>
      </div>
    </li>
  );
}

const EXPIRY = [
  { value: "30", label: "In 30 days" },
  { value: "90", label: "In 90 days" },
  { value: "365", label: "In a year" },
  { value: "", label: "Never" },
] as const;

function CreateToken({
  onCreated,
  onClose,
}: {
  onCreated: (name: string, secret: string) => void;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const role = useMe()?.role;
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<readonly Capability[]>(["workspace.read"]);
  const [expiry, setExpiry] = useState<string>("90");
  const [isBusy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; scopes?: string; form?: string }>({});
  const toggle = (scope: Capability) => {
    setScopes(scopes.includes(scope) ? scopes.filter((item) => item !== scope) : [...scopes, scope]);
    setErrors({});
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isBusy) return;
    const found = {
      ...(name.trim() ? {} : { name: "Enter a name that says what uses the token" }),
      ...(scopes.length > 0 ? {} : { scopes: "Choose at least one permission" }),
    };
    if (Object.keys(found).length > 0) return setErrors(found);
    setBusy(true);
    try {
      const { token, secret } = await mutate(
        "tokens.create",
        { body: { name: name.trim(), scopes: [...scopes], expiresInDays: expiry ? Number(expiry) : null } },
        { failure: null },
      );
      client.setQueryData<ApiToken[]>(keyOf("tokens.list"), (list) => list && [token, ...list]);
      onCreated(token.name, secret);
    } catch (error) {
      const field = error instanceof ApiError ? (["name", "scopes"] as const).find((key) => error.fields[key]) : null;
      setErrors({ [field ?? "form"]: problemOf(error, field ?? "") });
      setBusy(false);
    }
  };
  return (
    <form
      noValidate
      aria-label="New API token"
      onSubmit={(event) => void submit(event)}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
      className="mb-8 rounded-lg bg-sunken p-3 shadow-[inset_0_0_0_1px_var(--hx-line)] @xl/settings:p-4"
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <Field label="Name" htmlFor="token-name" error={errors.name}>
            <Input
              id="token-name"
              // The person just asked for a new token.
              autoFocus
              autoComplete="off"
              maxLength={80}
              placeholder="What will use it"
              value={name}
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? "token-name-error" : undefined}
              onChange={(event) => {
                setName(event.target.value);
                setErrors({});
              }}
            />
          </Field>
        </div>
        <Field label="Expires" htmlFor="token-expiry">
          <select
            id="token-expiry"
            value={expiry}
            onChange={(event) => setExpiry(event.target.value)}
            className={cn(selectClass, "w-32")}
          >
            {EXPIRY.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {expiry === "" && (
        <p className="mt-2 text-xs text-warn">
          If this token leaks, it keeps working until someone notices and revokes it.
        </p>
      )}
      <fieldset className="mt-4">
        <legend className="text-xs font-medium">What it may do</legend>
        <p className="mt-0.5 text-xs text-subtle">
          Choose only what it needs. You cannot give more than your own access.
        </p>
        <ul className="mt-1.5">
          {grantableScopes(role).map((scope) => (
            <li key={scope} className="flex items-start gap-2.5 py-1">
              <Checkbox
                checked={scopes.includes(scope)}
                label={CAPABILITY_TEXT[scope].token}
                onChange={() => toggle(scope)}
                className="mt-0.5"
              />
              {/* The checkbox carries the same words for screen readers; this one is for the pointer. */}
              <button
                type="button"
                tabIndex={-1}
                aria-hidden="true"
                onClick={() => toggle(scope)}
                className="min-w-0 text-left"
              >
                {CAPABILITY_TEXT[scope].token}
              </button>
            </li>
          ))}
        </ul>
        {errors.scopes && (
          <p role="alert" className="mt-1 text-xs text-bad">
            {errors.scopes}
          </p>
        )}
      </fieldset>
      {scopes.length > 0 && !scopes.includes("workspace.read") && (
        <p className="mt-2 text-xs text-warn">
          Without permission to read, it can only send changes and see their answers.
        </p>
      )}
      {errors.form && (
        <p role="alert" className="mt-2 text-xs text-bad">
          {errors.form}
        </p>
      )}
      <div className="mt-3 flex items-center gap-2">
        <Button type="submit" variant="primary" disabled={isBusy}>
          {isBusy ? "Creating the token" : "Create token"}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
