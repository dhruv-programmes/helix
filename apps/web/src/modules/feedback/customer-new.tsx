import { type FormEvent, useId, useState } from "react";
import { Button, Field, Input } from "@/components/ui/basics.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { mutate } from "@/data/mutate.ts";
import { ApiError } from "@/lib/api.ts";
import { numberIn, planOptions, problemWith } from "./customer-fields.tsx";

const EMPTY = { name: "", email: "", company: "", plan: null as string | null, value: "" };

/** Customers normally appear by themselves with their first report. This is for those the team knows already. */
export function NewCustomerDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title="Add a customer"
      description="People who leave their email in the widget are added by themselves."
      className="max-w-md overflow-visible"
    >
      {open && <Form onClose={onClose} onCreated={onCreated} />}
    </Dialog>
  );
}

function Form({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const id = useId();
  const [draft, setDraft] = useState(EMPTY);
  const [errors, setErrors] = useState<{ email?: string; value?: string; all?: string }>({});
  const [saving, setSaving] = useState(false);
  const set = (change: Partial<typeof EMPTY>) => {
    setDraft((current) => ({ ...current, ...change }));
    setErrors({});
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const [name, email, company, value] = [draft.name, draft.email, draft.company, draft.value].map((text) =>
      text.trim(),
    ) as [string, string, string, string];
    const wrong = {
      ...(email && problemWith.email(email) ? { email: problemWith.email(email) as string } : {}),
      ...(value && problemWith.value(value) ? { value: problemWith.value(value) as string } : {}),
    };
    setErrors(wrong);
    if (!name || saving || Object.keys(wrong).length > 0) return;
    setSaving(true);
    try {
      const created = await mutate(
        "customers.create",
        {
          body: {
            name,
            ...(email ? { email } : {}),
            ...(company ? { company } : {}),
            ...(draft.plan ? { plan: draft.plan } : {}),
            ...(value ? { value: numberIn(value) } : {}),
          },
        },
        { failure: null },
      );
      onCreated(created.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The customer could not be added. Try again.";
      setErrors(error instanceof ApiError && error.code === "conflict" ? { email: message } : { all: message });
      setSaving(false);
    }
  };
  return (
    <form noValidate onSubmit={(event) => void submit(event)}>
      <div className="flex flex-col gap-4 px-4 pb-4">
        <Field label="Name" htmlFor={`${id}-name`}>
          <Input
            id={`${id}-name`}
            autoFocus
            autoComplete="off"
            maxLength={200}
            value={draft.name}
            onChange={(event) => set({ name: event.target.value })}
          />
        </Field>
        <Field
          label="Email"
          htmlFor={`${id}-email`}
          optional
          error={errors.email}
          help="Reports from this address are added to them, and answers go here."
        >
          <Input
            id={`${id}-email`}
            type="email"
            autoComplete="off"
            maxLength={320}
            aria-invalid={Boolean(errors.email)}
            value={draft.email}
            onChange={(event) => set({ email: event.target.value })}
          />
        </Field>
        <Field label="Company" htmlFor={`${id}-company`} optional>
          <Input
            id={`${id}-company`}
            autoComplete="off"
            maxLength={200}
            value={draft.company}
            onChange={(event) => set({ company: event.target.value })}
          />
        </Field>
        <div className="grid grid-cols-2 items-start gap-4">
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium">
              Plan <span className="font-normal text-subtle">(optional)</span>
            </span>
            <Picker
              label="Plan"
              placeholder="Find or add a plan"
              options={() => planOptions((plan) => set({ plan }), draft.plan)}
              create={{ label: (text) => `Use ${text}`, run: (plan) => set({ plan }) }}
              className="h-8 w-full rounded-md bg-raised px-2.5 shadow-control"
            >
              <span className="truncate">{draft.plan ?? "None"}</span>
            </Picker>
          </div>
          <Field label="Yearly value" htmlFor={`${id}-value`} optional error={errors.value}>
            <Input
              id={`${id}-value`}
              inputMode="decimal"
              autoComplete="off"
              aria-invalid={Boolean(errors.value)}
              value={draft.value}
              onChange={(event) => set({ value: event.target.value })}
            />
          </Field>
        </div>
        {errors.all && (
          <p role="alert" className="text-sm text-bad">
            {errors.all}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t border-line px-4 py-2.5">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!draft.name.trim() || saving}>
          {saving ? "Adding" : "Add customer"}
        </Button>
      </div>
    </form>
  );
}
