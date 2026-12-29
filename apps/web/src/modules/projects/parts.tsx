import type { Analytics, Application, ObjectRef } from "@helix/contracts";
import { Check } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from "react";
import { HEALTH } from "@/components/charts/health.tsx";
import { Input, Skeleton, Textarea } from "@/components/ui/basics.tsx";
import { useDerived, useRelated } from "@/data/hooks.ts";
import { hrefFor, refKey, useTitle } from "@/data/objects.ts";
import { useApi } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { ApiError } from "@/lib/api.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { HUES, type ProjectFacts, projectFacts } from "./facts.ts";

/** The one that customers use comes first, on every tab. */
export const useApplications = (projectId: string): Application[] =>
  [...useRelated("applications", "projectId", projectId)].sort(
    (a, b) =>
      Number(b.environment === "production") - Number(a.environment === "production") ||
      a.createdAt.localeCompare(b.createdAt),
  );

/* ── Layout ── */

export function Section({
  title,
  note,
  action,
  children,
  className,
}: {
  title: string;
  note?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={className}>
      <header className="mb-2 flex min-h-6 flex-wrap items-center gap-x-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {note && <span className="min-w-0 truncate text-xs text-subtle">{note}</span>}
        {action && <span className="ml-auto flex items-center gap-1">{action}</span>}
      </header>
      {children}
    </section>
  );
}
/** One surface for rows that belong together. */
export const Box = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={cn("overflow-hidden rounded-[10px] bg-raised shadow-control", className)}>{children}</div>
);
/** A row that leads to its object, for short lists outside the main list. Controls inside need `relative z-[1]`. */
export function ObjectRow({ target, children }: { target: ObjectRef; children: ReactNode }) {
  const title = useTitle(target);
  return (
    <li className="relative flex h-9 items-center gap-2.5 border-b border-line px-3 text-sm last:border-0 hover:bg-hover pointer-coarse:h-11">
      <Link href={hrefFor(target)} data-obj={refKey(target)} className="absolute inset-0 -outline-offset-2">
        <span className="sr-only">{title ?? "Open"}</span>
      </Link>
      {children}
    </li>
  );
}
export const Quiet = ({ children }: { children: ReactNode }) => <p className="text-sm text-subtle">{children}</p>;
export const TextLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <Link
    href={href}
    className="relative text-xs text-muted pointer-coarse:after:absolute pointer-coarse:after:-inset-y-3 pointer-coarse:after:inset-x-0 hover:text-ink hover:underline hover:underline-offset-3"
  >
    {children}
  </Link>
);

/* ── What is known about a project ── */

export function useProjectFacts(projectId: string): ProjectFacts {
  return useDerived(
    ["issues", "feedback", "executions", "pullRequests", "documents"],
    () =>
      projectFacts({
        issues: store.by("issues", "projectId", projectId),
        feedback: store.by("feedback", "projectId", projectId),
        executions: store.by("executions", "projectId", projectId),
        pullRequests: store.by("pullRequests", "projectId", projectId),
        documents: store.by("documents", "projectId", projectId),
      }),
    [projectId],
  );
}

type ProjectMetrics = Analytics["projects"][number];
/** All live projects in one request, so the list and the page share the answer. */
export function useHealth(projectId: string): {
  metrics: ProjectMetrics | undefined;
  isPending: boolean;
  error: Error | null;
  retry: () => void;
} {
  const { data, isPending, error, refetch } = useApi(
    "analytics.get",
    { query: { range: "30d" } },
    { staleTime: 60_000 },
  );
  return {
    metrics: data?.projects.find((each) => each.projectId === projectId),
    isPending,
    error,
    retry: () => void refetch(),
  };
}
const HEALTH_TEXT = { good: "text-good", warn: "text-warn", bad: "text-bad" } as const;
export const HealthWord = ({ health, className }: { health: ProjectMetrics["health"]; className?: string }) => (
  <span className={cn("shrink-0 font-medium", HEALTH_TEXT[HEALTH[health].tone], className)}>
    {HEALTH[health].label}
  </span>
);
/** The verdict and what led to it, on one line. Never a verdict without its reasons. */
export function HealthLine({ projectId }: { projectId: string }) {
  const { metrics, isPending, error } = useHealth(projectId);
  if (metrics)
    return (
      <span className="block truncate text-xs text-subtle">
        <HealthWord health={metrics.health} />: {metrics.reasons.join(", ")}
      </span>
    );
  if (isPending) return <Skeleton lines={1} className="h-4 w-48 justify-center" />;
  return <span className="block truncate text-xs text-subtle">{error ? "Health could not be loaded" : ""}</span>;
}

/* ── Settings that save themselves ── */

const messageOf = (error: unknown) => {
  if (!(error instanceof ApiError)) return error instanceof Error ? error.message : "It could not be saved. Try again.";
  return Object.values(error.fields)[0] ?? error.message;
};
type Saver = (text: string) => Promise<unknown>;

interface SettingProps {
  label: string;
  help?: ReactNode;
  value: string;
  /** Sends the change. The text stays in the field, with the reason beneath it, if this rejects. */
  onSave: Saver;
  /** Returns what is wrong, or null. */
  check?: (text: string) => string | null;
  canEdit: boolean;
  placeholder?: string;
  /** Shown to people who cannot edit when there is no value. */
  empty?: string;
  mono?: boolean;
  rows?: "one" | "many";
  className?: string;
  maxLength?: number;
}
/** A field that saves when it is left or on Enter, and says so once the server has it. Escape puts the old text back. */
export function Setting({
  label,
  help,
  value,
  onSave,
  check,
  canEdit,
  placeholder,
  empty = "Not set",
  mono,
  rows = "one",
  className,
  maxLength,
}: SettingProps) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { state, track } = useSaved();
  if (!canEdit)
    return (
      <div className={cn("flex flex-col gap-1", className)}>
        <span className="text-xs font-medium">{label}</span>
        <span
          className={cn(
            "text-sm whitespace-pre-wrap [overflow-wrap:anywhere]",
            mono && "font-mono text-xs",
            !value && "text-subtle",
          )}
        >
          {value || empty}
        </span>
      </div>
    );
  const save = async () => {
    if (draft === null) return;
    const text = draft.trim();
    if (text === value) {
      setDraft(null);
      setProblem(null);
      return;
    }
    const wrong = check?.(text) ?? null;
    setProblem(wrong);
    if (wrong) return;
    try {
      await track(onSave(text));
      setDraft((current) => (current === draft ? null : current));
    } catch (error) {
      setProblem(messageOf(error));
    }
  };
  const field = {
    id,
    value: draft ?? value,
    placeholder,
    maxLength,
    spellCheck: !mono,
    "aria-invalid": problem !== null,
    "aria-describedby": `${id}-note`,
    onBlur: () => void save(),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === "Escape" && draft !== null) {
        event.preventDefault();
        setDraft(null);
        setProblem(null);
      } else if (
        event.key === "Enter" &&
        !event.nativeEvent.isComposing &&
        (rows === "one" || event.metaKey || event.ctrlKey)
      ) {
        event.preventDefault();
        void save();
      }
    },
    className: cn(mono && "font-mono text-xs"),
  };
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <span className="flex h-4 items-center justify-between gap-3">
        <label htmlFor={id} className="text-xs font-medium">
          {label}
        </label>
        <SaveState state={state} />
      </span>
      {rows === "one" ? (
        <Input {...field} onChange={(event) => setDraft(event.target.value)} />
      ) : (
        <Textarea {...field} onChange={(event) => setDraft(event.target.value)} />
      )}
      <p
        id={`${id}-note`}
        role={problem ? "alert" : undefined}
        className={cn("text-xs", problem ? "text-bad" : "text-subtle")}
      >
        {problem ?? help}
      </p>
    </div>
  );
}

/** "Saved" appears only after the server has answered. */
export function useSaved() {
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  useEffect(() => {
    if (state !== "saved") return;
    const timer = setTimeout(() => setState("idle"), 1800);
    return () => clearTimeout(timer);
  }, [state]);
  const track = async (work: Promise<unknown>) => {
    setState("saving");
    try {
      await work;
      setState("saved");
    } catch (error) {
      setState("idle");
      throw error;
    }
  };
  return { state, track };
}
export const SaveState = ({ state }: { state: "idle" | "saving" | "saved" }) => (
  <span role="status" className="flex h-4 items-center gap-1 text-xs text-subtle">
    {state === "saving" && "Saving"}
    {state === "saved" && (
      <>
        <Check className="size-3 text-good" /> Saved
      </>
    )}
  </span>
);

/** A row with a name, an explanation and a control on the right. */
export function Option({ label, help, children }: { label: string; help?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-line py-2.5 last:border-0">
      {/* A wide control goes below its explanation before the explanation becomes a narrow column. */}
      <span className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
        <span className="text-sm">{label}</span>
        {help && <span className="text-xs text-subtle">{help}</span>}
      </span>
      <span className="flex min-h-5 shrink-0 items-center">{children}</span>
    </div>
  );
}

const HUE_NAMES: Record<number, string> = {
  28: "Red",
  60: "Brown",
  95: "Olive",
  130: "Green",
  158: "Teal green",
  190: "Teal",
  212: "Blue green",
  255: "Blue",
  290: "Violet",
  330: "Pink",
};
export function HuePicker({ value, onChange }: { value: number; onChange: (hue: number) => void }) {
  // A project made through the API can have any colour; it stays available here.
  const hues = HUES.some((hue) => hue === value) ? HUES : [value, ...HUES];
  const name = useId();
  return (
    <fieldset className="flex flex-wrap gap-1.5">
      <legend className="sr-only">Colour</legend>
      {hues.map((hue) => (
        <label
          key={hue}
          data-tip={HUE_NAMES[hue] ?? "Current colour"}
          className="relative grid size-7 cursor-pointer place-items-center rounded-md pointer-coarse:size-10 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-agent"
        >
          <input
            type="radio"
            name={name}
            checked={hue === value}
            onChange={() => onChange(hue)}
            aria-label={HUE_NAMES[hue] ?? "Current colour"}
            className="absolute inset-0 cursor-pointer opacity-0"
          />
          <span
            className="grid size-5 place-items-center rounded-[5px] text-white"
            style={{ background: `oklch(0.55 0.1 ${hue})` }}
          >
            {hue === value && <Check className="size-3" strokeWidth={3} />}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
