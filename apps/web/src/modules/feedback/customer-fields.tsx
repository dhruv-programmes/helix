import type { Customer } from "@helix/contracts";
import { type HTMLAttributes, type KeyboardEvent, type ReactNode, useId, useState } from "react";
import { closePeek } from "@/app/dialogs.ts";
import type { CommandOption } from "@/commands/registry.ts";
import { confirmAction } from "@/components/ui/dialog.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { change, mutate } from "@/data/mutate.ts";
import { store } from "@/data/store.ts";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { getLocation, navigate } from "@/nav/router.ts";

export type CustomerFields = Pick<Customer, "name" | "email" | "company" | "plan" | "value" | "externalId">;

export function updateCustomer(id: string, patch: Partial<CustomerFields>): Promise<boolean> {
  return change(
    "customers.update",
    { params: { id }, body: patch },
    {
      optimistic: [{ collection: "customers", id, change: patch }],
      failure: `change ${store.get("customers", id)?.name ?? "the customer"}`,
    },
  );
}

/** The plans in use. A plan is only a word, so a new one is made by typing it. */
export function planOptions(choose: (plan: string | null) => void, current: string | null): CommandOption[] {
  const counts = new Map<string, number>();
  for (const { plan } of store.all("customers")) if (plan) counts.set(plan, (counts.get(plan) ?? 0) + 1);
  return [
    ...[...counts]
      .sort((a, b) => b[1] - a[1])
      .map(([plan, count]) => ({
        id: `plan:${plan}`,
        title: plan,
        hint: plural(count, "customer"),
        selected: plan === current,
        run: () => choose(plan),
      })),
    ...(current ? [{ id: "none", title: "No plan", run: () => choose(null) }] : []),
  ];
}

/** Returns what is wrong with a text, or null. The server checks again; this only answers sooner. */
export const problemWith = {
  email: (text: string) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? null : "This is not an email address"),
  value: (text: string) => (numberIn(text) === null ? "Write a number, such as 12000" : null),
};
/** "12,000", "$12 000" and "12000" all mean the same. Null when it is no amount. */
export function numberIn(text: string): number | null {
  const digits = text.replace(/[\s,$€£]/g, "");
  return /^\d+(\.\d+)?$/.test(digits) ? Number(digits) : null;
}

/** A value edited where it stands, that may also be emptied. Enter or leaving saves, Escape puts it back. */
export function ValueField({
  label,
  value,
  shown,
  onSave,
  check,
  inputMode,
  maxLength,
  disabled,
}: {
  label: string;
  value: string;
  /** How it reads while nobody edits it, such as an amount with its currency. */
  shown?: string;
  /** Receives null for an emptied field. */
  onSave: (value: string | null) => void;
  check?: (text: string) => string | null;
  inputMode?: HTMLAttributes<HTMLInputElement>["inputMode"];
  maxLength: number;
  disabled: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const save = () => {
    if (draft === null) return;
    const next = draft.trim();
    const wrong = next && next !== value ? (check?.(next) ?? null) : null;
    setProblem(wrong);
    // What was typed stays in the field until it is right or taken back.
    if (wrong) return;
    if (next !== value) onSave(next || null);
    setDraft(null);
  };
  return (
    <div className="text-sm">
      <div className="flex min-h-7 items-center gap-2">
        <label htmlFor={id} className="w-20 shrink-0 text-xs text-subtle">
          {label}
        </label>
        {disabled ? (
          <span className={cn("min-w-0 truncate", !value && "text-subtle")}>{(shown ?? value) || "Not known"}</span>
        ) : (
          <input
            id={id}
            autoComplete="off"
            spellCheck={false}
            inputMode={inputMode}
            maxLength={maxLength}
            placeholder="Add"
            aria-invalid={problem !== null}
            aria-describedby={problem ? `${id}-problem` : undefined}
            value={draft ?? shown ?? value}
            onFocus={(event) => {
              setDraft((current) => current ?? value);
              const field = event.currentTarget;
              requestAnimationFrame(() => field.select());
            }}
            onChange={(event) => {
              setDraft(event.target.value);
              setProblem(null);
            }}
            onBlur={save}
            onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (draft?.trim() && check?.(draft.trim()) && draft.trim() !== value) save();
                else event.currentTarget.blur();
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setDraft(null);
                setProblem(null);
                event.currentTarget.blur();
              }
            }}
            className="-ml-1.5 h-7 w-0 min-w-0 flex-1 truncate pointer-coarse:h-10 rounded-md bg-transparent px-1.5 outline-none transition-colors hover:bg-hover focus:bg-hover focus:shadow-[0_0_0_1.5px_var(--hx-agent)] aria-[invalid=true]:shadow-[0_0_0_1.5px_var(--hx-bad)]"
          />
        )}
      </div>
      {problem && (
        <p id={`${id}-problem`} role="alert" className="pb-1 pl-[88px] text-xs text-bad">
          {problem}
        </p>
      )}
    </div>
  );
}

/**
 * Erasing cannot be undone, so it names what goes and what stays, and nothing on screen changes until the server has
 * done it.
 */
export function askToErase(customer: Customer): void {
  const reports = store.by("feedback", "customerId", customer.id);
  const known = [
    "name",
    customer.email && "email",
    customer.company && "company",
    customer.plan && "plan",
    customer.value !== null && "value",
  ].filter(Boolean) as string[];
  const facts = known.length > 1 ? `${known.slice(0, -1).join(", ")} and ${known.at(-1)}` : (known[0] ?? "name");
  confirmAction({
    title: `Erase ${customer.name}?`,
    description: `This deletes their ${facts}, every recording of their sessions${
      reports.length > 0
        ? `, and the files, diagnostics and page details of their ${plural(reports.length, "report")}. What they wrote stays as text, with their name and addresses removed, and nobody can be told when it is fixed`
        : ""
    }. It cannot be undone.`,
    confirmLabel: "Erase customer",
    tone: "danger",
    onConfirm: () => {
      mutate("customers.delete", { params: { id: customer.id } }, { failure: `erase ${customer.name}` }).then(
        () => {
          toast({ message: "Customer erased" });
          closePeek();
          if (getLocation().path === `/customers/${customer.id}`) navigate("/customers", { replace: true });
        },
        () => {},
      );
    },
  });
}

export const FieldRow = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex min-h-7 items-center gap-2 text-sm">
    <span className="w-20 shrink-0 text-xs text-subtle">{label}</span>
    <span className="min-w-0 flex-1 truncate">{children}</span>
  </div>
);
