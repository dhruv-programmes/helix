import { createId, type Label } from "@helix/contracts";
import { Plus, Trash2 } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import {
  DashboardPopover,
  DashboardPopoverContent,
  DashboardPopoverTrigger,
} from "@/components/obsidian/dashboard-shell.tsx";
import { Button, EmptyState, IconButton, Input } from "@/components/ui/basics.tsx";
import { confirmAction } from "@/components/ui/dialog.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useTable } from "@/data/hooks.ts";
import { change, mutate } from "@/data/mutate.ts";
import { hrefFor } from "@/data/objects.ts";
import { store } from "@/data/store.ts";
import { useSession } from "@/data/sync.ts";
import { plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { Group, Locked, problemOf, TextSetting } from "./parts.tsx";

/** Evenly spread, so that two labels are easy to tell apart. */
const HUES: { hue: number; name: string }[] = [
  { hue: 4, name: "Red" },
  { hue: 32, name: "Orange" },
  { hue: 60, name: "Amber" },
  { hue: 96, name: "Olive" },
  { hue: 132, name: "Green" },
  { hue: 165, name: "Mint" },
  { hue: 190, name: "Teal" },
  { hue: 225, name: "Sky" },
  { hue: 260, name: "Blue" },
  { hue: 290, name: "Violet" },
  { hue: 320, name: "Purple" },
  { hue: 348, name: "Pink" },
];
const colour = (hue: number) => `oklch(0.65 0.15 ${hue})`;
const distance = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
/** The colour the fewest labels are close to. */
function freshHue(labels: readonly Label[]): number {
  const crowd = (hue: number) => labels.filter((label) => distance(label.hue, hue) < 15).length;
  return [...HUES].sort((a, b) => crowd(a.hue) - crowd(b.hue))[0]?.hue ?? 260;
}

export function Labels() {
  const labels = useTable("labels");
  const canChange = useCan("issues.write");
  // Old issues may be left out of memory, and then the numbers are a lower bound.
  const isPartial = useSession((session) => session.truncated.includes("issues"));
  const counts = useDerived(["issues"], () => {
    const all = new Map<string, number>();
    for (const issue of store.all("issues")) for (const id of issue.labelIds) all.set(id, (all.get(id) ?? 0) + 1);
    return JSON.stringify([...all]);
  });
  const uses = useMemo(() => new Map(JSON.parse(counts) as [string, number][]), [counts]);
  const sorted = useMemo(() => [...labels].sort((a, b) => a.name.localeCompare(b.name)), [labels]);
  return (
    <>
      {!canChange && (
        <Locked needs="issues.write" action="change them">
          You can see the labels.
        </Locked>
      )}
      <Group
        id="labels"
        title={plural(labels.length, "label")}
        note={
          canChange
            ? "Shared by every project. A change shows on all issues that have the label."
            : "Shared by every project."
        }
      >
        {canChange && <NewLabel labels={labels} />}
        {sorted.length === 0 ? (
          <EmptyState title="No labels yet" className="py-10">
            Labels sort issues by topic, such as an area of your product.
          </EmptyState>
        ) : (
          <ul>
            {sorted.map((label) => (
              <Row
                key={label.id}
                label={label}
                uses={uses.get(label.id) ?? 0}
                isPartial={isPartial}
                canChange={canChange}
              />
            ))}
          </ul>
        )}
      </Group>
    </>
  );
}

function NewLabel({ labels }: { labels: readonly Label[] }) {
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hue = picked ?? freshHue(labels);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const wanted = name.trim();
    if (!wanted) return setError("Enter a name for the label");
    if (labels.some((label) => label.name.toLowerCase() === wanted.toLowerCase()))
      return setError(`There is already a label called ${wanted}`);
    const id = createId("label");
    setName("");
    setPicked(null);
    setError(null);
    mutate(
      "labels.create",
      { body: { id, name: wanted, hue } },
      {
        optimistic: [
          { collection: "labels", id, change: { id, name: wanted, hue, createdAt: new Date().toISOString() } },
        ],
        failure: null,
      },
    ).catch((problem: unknown) => {
      // What was typed comes back, unless the next label is already being typed.
      setName((current) => current || wanted);
      setPicked(hue);
      setError(problemOf(problem, "name"));
    });
  };
  return (
    <form onSubmit={submit} noValidate className="border-t border-line py-2.5">
      <div className="flex items-center gap-2">
        <Swatches hue={hue} label="Colour of the new label" onChange={setPicked} />
        <Input
          aria-label="Name of the new label"
          placeholder="New label"
          value={name}
          maxLength={40}
          autoComplete="off"
          aria-invalid={error !== null}
          aria-describedby={error ? "new-label-error" : undefined}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          className="max-w-64 flex-1"
        />
        <Button type="submit" size="md" disabled={!name.trim()}>
          <Plus />
          Create
        </Button>
      </div>
      {error && (
        <p id="new-label-error" role="alert" className="mt-1.5 pl-9 text-xs text-bad">
          {error}
        </p>
      )}
    </form>
  );
}

function Row({
  label,
  uses,
  isPartial,
  canChange,
}: {
  label: Label;
  uses: number;
  isPartial: boolean;
  canChange: boolean;
}) {
  const many = `${isPartial ? "At least " : ""}${plural(uses, "issue")}`;
  const save = (patch: Partial<Pick<Label, "name" | "hue">>, failure: string | null) =>
    mutate(
      "labels.update",
      { params: { id: label.id }, body: patch },
      { optimistic: [{ collection: "labels", id: label.id, change: patch }], failure },
    );
  const remove = () => {
    const run = () =>
      change(
        "labels.delete",
        { params: { id: label.id } },
        {
          optimistic: [
            { collection: "labels", id: label.id, change: null },
            ...store
              .all("issues")
              .filter((issue) => issue.labelIds.includes(label.id))
              .map((issue) => ({
                collection: "issues" as const,
                id: issue.id,
                change: { labelIds: issue.labelIds.filter((id) => id !== label.id) },
              })),
          ],
          failure: `delete the label ${label.name}`,
        },
      );
    confirmAction({
      title: `Delete the label ${label.name}?`,
      description:
        uses > 0
          ? `${many} will lose it. This cannot be undone.`
          : "No issue has it. This cannot be undone, but you can create it again.",
      confirmLabel: "Delete label",
      tone: "danger",
      onConfirm: run,
    });
  };
  return (
    <li className="flex min-h-10 items-start gap-2 border-t border-line py-1">
      {canChange ? (
        <>
          <Swatches
            hue={label.hue}
            label={`Colour of ${label.name}`}
            onChange={(hue) => void save({ hue }, `change the colour of ${label.name}`).catch(() => {})}
          />
          <div className="min-w-0 flex-1">
            <TextSetting
              id={`label-${label.id}`}
              label="The name"
              value={label.name}
              maxLength={40}
              onSave={(name) => save({ name }, null)}
              className="w-full max-w-64 [&_input:not(:focus):not([aria-invalid=true])]:bg-transparent [&_input:not(:focus):not([aria-invalid=true])]:shadow-none [&_input:not(:focus):hover]:bg-hover"
            />
          </div>
        </>
      ) : (
        <span className="flex h-8 min-w-0 flex-1 items-center gap-2.5 pl-2">
          <span
            aria-hidden="true"
            className="size-2.5 shrink-0 rounded-full"
            style={{ background: colour(label.hue) }}
          />
          <span className="truncate">{label.name}</span>
        </span>
      )}
      {/* The preview belongs to the number: over the whole row it would cover the name while someone edits it. */}
      <Link
        data-obj={`label:${label.id}`}
        href={hrefFor({ type: "label", id: label.id }).replace("is%3Aopen%20", "")}
        className={cn(
          "flex h-8 shrink-0 items-center rounded-md px-2 text-xs tabular-nums text-subtle pointer-coarse:h-10 hover:bg-hover hover:text-ink",
          uses === 0 && "pointer-events-none",
        )}
        {...(uses === 0 ? { tabIndex: -1, "aria-disabled": true } : {})}
      >
        {uses === 0 ? "Not used" : many}
      </Link>
      {canChange && (
        <IconButton label={`Delete ${label.name}`} onClick={remove} className="my-0.5">
          <Trash2 />
        </IconButton>
      )}
    </li>
  );
}

function Swatches({ hue, label, onChange }: { hue: number; label: string; onChange: (hue: number) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <DashboardPopover open={open} onOpenChange={setOpen}>
      <DashboardPopoverTrigger asChild>
        <IconButton label={label} className="my-0.5">
          <span aria-hidden="true" className="size-3 rounded-full" style={{ background: colour(hue) }} />
        </IconButton>
      </DashboardPopoverTrigger>
      <DashboardPopoverContent align="start" className="w-auto p-2">
        <div role="radiogroup" aria-label={label} className="grid grid-cols-6 gap-1">
          {HUES.map((each) => (
            // biome-ignore lint/a11y/useSemanticElements: a colour button that says whether it is chosen
            <button
              key={each.hue}
              type="button"
              role="radio"
              aria-checked={each.hue === hue}
              aria-label={each.name}
              data-tip={each.name}
              onClick={() => {
                if (each.hue !== hue) onChange(each.hue);
                setOpen(false);
              }}
              className="grid size-7 place-items-center rounded-md hover:bg-hover aria-checked:shadow-[inset_0_0_0_1.5px_var(--hx-ink)] pointer-coarse:size-9"
            >
              <span aria-hidden="true" className="size-3.5 rounded-full" style={{ background: colour(each.hue) }} />
            </button>
          ))}
        </div>
      </DashboardPopoverContent>
    </DashboardPopover>
  );
}
