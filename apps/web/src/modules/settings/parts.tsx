import type { Capability } from "@helix/contracts";
import { Check, Copy, Lock } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button, Input, Switch } from "@/components/ui/basics.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useDerived } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";
import { ApiError } from "@/lib/api.ts";
import { cn } from "@/lib/utils.ts";
import { useQueryParam } from "@/nav/router.ts";
import { rolesWith, whoCan } from "./access.ts";

/* The pieces every section is built from, so that all of them read the same way. */

/** Scrolls to a setting that was searched for and puts the keyboard on it. */
function useArrival(id: string) {
  const ref = useRef<HTMLElement>(null);
  const isWanted = useQueryParam("setting") === id;
  useEffect(() => {
    const element = ref.current;
    if (!isWanted || !element) return;
    element.scrollIntoView({ block: "center" });
    element
      .querySelector<HTMLElement>('[data-control] :is(input, select, textarea, button, a):not([tabindex="-1"])')
      ?.focus({ preventScroll: true });
  }, [isWanted]);
  return { ref, isWanted };
}

/** Related settings under one name. */
export function Group({
  id,
  title,
  note,
  action,
  children,
}: {
  id?: string;
  title: string;
  note?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const heading = useId();
  const { ref, isWanted } = useArrival(id ?? "");
  return (
    <section ref={ref} aria-labelledby={heading} className="mt-8 first:mt-0">
      <header className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-2 pb-2">
        <div className="min-w-0 flex-1 basis-60">
          <h3
            id={heading}
            className={cn(
              "text-sm font-semibold",
              id && isWanted && "underline decoration-line-strong underline-offset-4",
            )}
          >
            {title}
          </h3>
          {note && <p className="mt-0.5 max-w-[68ch] text-xs text-subtle">{note}</p>}
        </div>
        {action && <div className="flex shrink-0 items-center gap-1.5">{action}</div>}
      </header>
      <div className="border-b border-line">{children}</div>
    </section>
  );
}

/** One setting: its name, what it changes when the name does not say so, and the control. */
export function Setting({
  id,
  label,
  help,
  htmlFor,
  children,
}: {
  id: string;
  label: string;
  help?: ReactNode;
  /** The control's id, when it is a field that a label can point at. */
  htmlFor?: string;
  children: ReactNode;
}) {
  const { ref, isWanted } = useArrival(id);
  const name = "font-medium";
  return (
    <div
      ref={ref as React.RefObject<HTMLDivElement | null>}
      className={cn(
        "flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-line py-2.5",
        isWanted && "-mx-3 rounded-md bg-hover px-3",
      )}
    >
      <div className={cn("min-w-0 flex-1", help ? "basis-60" : "basis-24")}>
        {htmlFor ? (
          <label htmlFor={htmlFor} className={name}>
            {label}
          </label>
        ) : (
          <p className={name}>{label}</p>
        )}
        {help && <p className="mt-0.5 max-w-[62ch] text-xs text-subtle">{help}</p>}
      </div>
      <div data-control="" className="flex min-h-7 min-w-0 max-w-full items-center gap-2">
        {children}
      </div>
    </div>
  );
}
/** A value nobody edits here. */
export const Fact = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span className={cn("min-w-0 break-words text-muted", className)}>{children}</span>
);

/** A switch, or its position in words for people who may not flip it. */
export function Toggle({
  checked,
  onChange,
  label,
  canChange = true,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  canChange?: boolean;
}) {
  return canChange ? (
    <Switch checked={checked} onChange={onChange} label={label} />
  ) : (
    <Fact>{checked ? "On" : "Off"}</Fact>
  );
}

/** Says who can do `action`, by name, so nobody has to find that out. */
export function Locked({ needs, action, children }: { needs: Capability; action: string; children: ReactNode }) {
  const people = useDerived(["users"], () => {
    const roles = rolesWith(needs);
    // The most capable first: with an owner around, that is whom to ask.
    return store
      .all("users")
      .filter((user) => user.active && roles.includes(user.role))
      .sort((a, b) => roles.indexOf(b.role) - roles.indexOf(a.role) || a.name.localeCompare(b.name))
      .slice(0, 3)
      .map((user) => `${user.id}|${user.name}`)
      .join("\n");
  }, [needs]);
  const names = people ? people.split("\n").map((line) => line.split("|") as [string, string]) : [];
  return (
    <p className="mb-6 flex items-start gap-2 rounded-lg bg-sunken px-3 py-2 text-muted shadow-[inset_0_0_0_1px_var(--hx-line)]">
      <Lock aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-faint" />
      <span>
        {children} {whoCan(needs)} can {action}
        {names.length > 0 && (
          <>
            , for example{" "}
            {names.map(([id, name], i) => (
              <span key={id}>
                {i > 0 && (i === names.length - 1 ? " or " : ", ")}
                <span data-obj={`user:${id}`} className="font-medium text-ink">
                  {name}
                </span>
              </span>
            ))}
          </>
        )}
        .
      </span>
    </p>
  );
}

/** What the server says about a field, or about the whole thing when no field is to blame. */
export const problemOf = (error: unknown, field: string): string => {
  if (!(error instanceof ApiError)) return error instanceof Error ? error.message : "Something went wrong. Try again.";
  const match = Object.entries(error.fields).find(([path]) => path === field || path.endsWith(`.${field}`));
  const detail = match?.[1];
  // "Already in use" says more next to "There is already a label called ios" than alone.
  return detail && detail.length > error.message.length ? detail : error.message;
};

/**
 * A short text that saves by itself: with Enter or on leaving the field. Escape puts the saved text back. What was
 * typed stays when the server refuses it, with the reason underneath.
 */
export function TextSetting({
  id,
  label,
  value,
  maxLength,
  onSave,
  className,
  autoFocus,
}: {
  id: string;
  label: string;
  value: string;
  maxLength: number;
  onSave: (value: string) => Promise<unknown>;
  className?: string;
  autoFocus?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [state, setState] = useState<{ kind: "idle" | "saving" | "saved" } | { kind: "error"; message: string }>({
    kind: "idle",
  });
  const isDirty = draft !== null && draft.trim() !== value;
  const save = async () => {
    if (draft === null || state.kind === "saving") return;
    const next = draft.trim();
    if (next === value) {
      setDraft(null);
      setState({ kind: "idle" });
      return;
    }
    if (!next) return setState({ kind: "error", message: `${label} cannot be empty` });
    setState({ kind: "saving" });
    try {
      await onSave(next);
      // Typing may have gone on while this was on its way.
      setDraft((current) => (current?.trim() === next ? null : current));
      setState({ kind: "saved" });
    } catch (error) {
      setState({ kind: "error", message: problemOf(error, "name") });
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void save();
    } else if (event.key === "Escape" && draft !== null) {
      event.preventDefault();
      event.stopPropagation();
      setDraft(null);
      setState({ kind: "idle" });
    }
  };
  const note = `${id}-note`;
  return (
    <div className={cn("flex w-64 max-w-full flex-col gap-1", className)}>
      <Input
        id={id}
        value={draft ?? value}
        maxLength={maxLength}
        autoComplete="off"
        // Only when the person just asked to edit this.
        autoFocus={autoFocus}
        aria-invalid={state.kind === "error"}
        aria-describedby={note}
        onChange={(event) => {
          setDraft(event.target.value);
          if (state.kind !== "saving") setState({ kind: "idle" });
        }}
        onBlur={() => void save()}
        onKeyDown={onKeyDown}
      />
      <p id={note} aria-live="polite" className="text-xs text-subtle empty:hidden">
        {state.kind === "error" ? (
          <span className="text-bad">{state.message}</span>
        ) : state.kind === "saving" ? (
          "Saving"
        ) : isDirty ? (
          "Not saved yet. Enter saves, Esc undoes."
        ) : state.kind === "saved" ? (
          "Saved"
        ) : null}
      </p>
    </div>
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    toast({
      tone: "error",
      message: "The browser did not allow copying",
      detail: "Select the text and copy it with the keyboard.",
    });
    return false;
  }
}

/** Something HELIX shows once and then forgets. It stays until the person says they have it. */
export function ShownOnce({
  title,
  value,
  label,
  children,
  onDone,
}: {
  title: string;
  value: string;
  /** Names the field for screen readers. */
  label: string;
  children: ReactNode;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  return (
    <div
      role="status"
      className="mb-6 rounded-lg bg-sunken p-3 shadow-[inset_0_0_0_1px_var(--hx-line-strong)] @xl/settings:p-4"
    >
      <p className="font-medium">{title}</p>
      <div className="mt-0.5 max-w-[68ch] text-xs text-muted">{children}</div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Input
          ref={field}
          readOnly
          aria-label={label}
          value={value}
          onFocus={(event) => event.target.select()}
          className="min-w-0 flex-1 basis-56 font-mono text-xs"
        />
        <Button
          variant="primary"
          size="md"
          onClick={() => void copyText(value).then((ok) => setCopied((before) => ok || before))}
        >
          {copied ? <Check /> : <Copy />}
          {copied ? "Copied" : "Copy"}
        </Button>
        <Button size="md" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

/** For the native select, which works best with a keyboard, a screen reader and a phone. */
export const selectClass =
  "h-8 min-w-0 cursor-pointer rounded-md bg-raised px-2 text-sm text-ink shadow-control outline-none pointer-coarse:h-(--hx-control) hover:bg-hover focus-visible:shadow-[0_0_0_1.5px_var(--hx-agent)] disabled:opacity-60";
