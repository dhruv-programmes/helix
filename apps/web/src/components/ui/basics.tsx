import type { Label, User } from "@helix/contracts";
import { Slot } from "@radix-ui/react-slot";
import { Check } from "lucide-react";
import { type ComponentProps, Fragment, type ReactNode } from "react";
import { keyCaps } from "@/commands/keys.ts";
import { useShortcut } from "@/commands/registry.ts";
import { useNow } from "@/lib/clock.ts";
import { ago, dateTime, initials } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";

export { DashboardButton as Button, type DashboardButtonProps as ButtonProps } from "../obsidian/dashboard-shell.tsx";

/** "g i" as key caps. */
export function Kbd({ keys, className }: { keys: string; className?: string }) {
  return (
    <span
      // On a filled button the hint takes the button's text colour, see the button variants.
      data-keys=""
      className={cn(
        "inline-flex shrink-0 items-center gap-1 font-sans text-2xs text-muted pointer-coarse:hidden",
        className,
      )}
    >
      {keyCaps(keys).map((chord, i) => (
        <Fragment key={i}>
          {i > 0 && <span>then</span>}
          {chord.map((key) => (
            <kbd
              key={key}
              className="inline-grid h-[17px] min-w-[17px] place-items-center rounded bg-[color-mix(in_oklab,currentColor_12%,transparent)] px-1 font-sans text-2xs leading-none"
            >
              {key}
            </kbd>
          ))}
        </Fragment>
      ))}
    </span>
  );
}
/** The keys of a command as they are currently set. */
export function CommandKeys({ id, className }: { id: string; className?: string }) {
  const keys = useShortcut(id);
  return keys ? <Kbd keys={keys} {...(className ? { className } : {})} /> : null;
}

/** An icon button. The label is its tooltip and its accessible name. */
export function IconButton({
  label,
  shortcut,
  className,
  asChild,
  ...props
}: ComponentProps<"button"> & { label: string; shortcut?: string | undefined; asChild?: boolean }) {
  const Component = asChild ? Slot : "button";
  return (
    <Component
      {...(asChild ? {} : { type: "button" })}
      aria-label={label}
      data-tip={label}
      data-shortcut={shortcut}
      className={cn(
        "inline-grid size-(--hx-control) shrink-0 cursor-pointer place-items-center rounded-md text-muted transition-[background-color,color,scale] pointer-coarse:min-h-10 pointer-coarse:min-w-10 hover:bg-hover hover:text-ink active:scale-[0.96] disabled:pointer-events-none disabled:opacity-45 data-[state=open]:bg-active data-[state=open]:text-ink [&_svg]:size-4",
        className,
      )}
      {...props}
    />
  );
}

/** Initials on the person's own hue. No image service needed. */
export function Avatar({
  user,
  size = 18,
  className,
}: {
  user: Pick<User, "name" | "hue"> | undefined;
  size?: number;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-grid shrink-0 select-none place-items-center rounded-full font-semibold leading-none text-white",
        // Nobody yet: an empty place, not a grey person.
        !user && "border border-dashed border-faint",
        className,
      )}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(8, Math.round(size * 0.42)),
        background: user ? `oklch(0.52 0.11 ${user.hue})` : undefined,
      }}
    >
      {user ? initials(user.name) : ""}
    </span>
  );
}
/** Square, so a project never looks like a person. */
export function ProjectMark({
  project,
  size = 16,
  className,
}: {
  project: { hue: number; key: string } | undefined;
  size?: number;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-grid shrink-0 place-items-center rounded-[4px] font-semibold leading-none text-white",
        className,
      )}
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.55),
        background: `oklch(0.55 0.1 ${project?.hue ?? 0})`,
      }}
    >
      {project?.key[0]}
    </span>
  );
}
export function LabelChip({ label, className }: { label: Pick<Label, "name" | "hue">; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-[18px] max-w-36 shrink-0 items-center gap-1.5 rounded-full border border-line-strong px-2 text-2xs text-muted",
        className,
      )}
    >
      <span className="size-1.5 shrink-0 rounded-full" style={{ background: `oklch(0.65 0.15 ${label.hue})` }} />
      <span className="truncate">{label.name}</span>
    </span>
  );
}
export function Badge({
  children,
  tone = "neutral",
  className,
}: {
  children: ReactNode;
  tone?: "neutral" | "good" | "warn" | "bad" | "agent" | "review" | "info";
  className?: string;
}) {
  const tones = {
    neutral: "text-muted",
    good: "text-good",
    warn: "text-warn",
    bad: "text-bad",
    agent: "text-agent",
    review: "text-review",
    info: "text-info",
  };
  return (
    <span
      className={cn(
        "inline-flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[5px] bg-[color-mix(in_oklab,currentColor_11%,transparent)] px-1.5 text-2xs font-medium",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** A relative time that keeps itself current. The exact time is one hover away. */
export function Time({ iso, className }: { iso: string | null; className?: string }) {
  const now = useNow();
  if (!iso) return null;
  return (
    <time dateTime={iso} data-tip={dateTime(iso)} className={cn("whitespace-nowrap tabular-nums", className)}>
      {ago(iso, now)}
    </time>
  );
}

export function Checkbox({
  checked,
  onChange,
  label,
  className,
  disabled,
}: {
  checked: boolean | "mixed";
  onChange: (event: { shiftKey: boolean }) => void;
  label: string;
  className?: string;
  disabled?: boolean;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: rows need shift-click and a mixed state on one element
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onChange({ shiftKey: event.shiftKey });
      }}
      className={cn(
        "relative inline-grid size-3.5 shrink-0 place-items-center rounded-[4px] shadow-[inset_0_0_0_1.25px_var(--hx-faint)] transition-colors after:absolute after:-inset-2 hover:shadow-[inset_0_0_0_1.25px_var(--hx-muted)] disabled:opacity-45",
        checked && "bg-ink text-invert shadow-none hover:shadow-none",
        className,
      )}
    >
      {checked === "mixed" ? (
        <span className="h-[1.5px] w-2 rounded bg-current" />
      ) : checked ? (
        <Check className="size-2.5" strokeWidth={3.5} />
      ) : null}
    </button>
  );
}
export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-[18px] w-[30px] shrink-0 rounded-full transition-colors disabled:opacity-45 pointer-coarse:after:absolute pointer-coarse:after:-inset-x-[5px] pointer-coarse:after:-inset-y-[11px]",
        checked ? "bg-ink" : "bg-line-strong",
      )}
    >
      <span
        className={cn(
          "absolute left-0.5 top-0.5 size-3.5 rounded-full bg-surface shadow-sm transition-transform duration-150",
          checked && "translate-x-3",
        )}
      />
    </button>
  );
}

export const inputClass =
  "h-8 w-full min-w-0 rounded-md bg-raised px-2.5 text-sm shadow-control outline-none transition-shadow pointer-coarse:h-(--hx-control) focus-visible:shadow-[0_0_0_1.5px_var(--hx-agent)] disabled:opacity-60 aria-[invalid=true]:shadow-[0_0_0_1.5px_var(--hx-bad)]";
export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={cn(inputClass, className)} {...props} />;
}
export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return (
    <textarea
      className={cn(
        inputClass,
        "field-sizing-content h-auto min-h-16 resize-y py-2 leading-relaxed pointer-coarse:h-auto",
        className,
      )}
      {...props}
    />
  );
}
/** Label, control, help and error in one place, wired together for screen readers. */
export function Field({
  label,
  help,
  error,
  children,
  htmlFor,
  optional,
}: {
  label: string;
  help?: ReactNode;
  error?: string | undefined;
  children: ReactNode;
  htmlFor: string;
  optional?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-xs font-medium">
        {label}
        {optional && <span className="font-normal text-subtle"> (optional)</span>}
      </label>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} role="alert" className="text-xs text-bad">
          {error}
        </p>
      ) : (
        help && <p className="text-xs text-subtle">{help}</p>
      )}
    </div>
  );
}

/** Says what belongs here and how to start. */
export function EmptyState({
  icon,
  title,
  children,
  action,
  className,
}: {
  icon?: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mx-auto flex max-w-sm flex-col items-center gap-2 px-6 py-14 text-center", className)}>
      {icon && <span className="mb-1 text-faint [&_svg]:size-6">{icon}</span>}
      <p className="text-base font-medium">{title}</p>
      {children && <div className="text-sm text-muted">{children}</div>}
      {action && <div className="mt-2 flex items-center gap-2">{action}</div>}
    </div>
  );
}
/** Grey lines in the shape of what is coming. */
export function Skeleton({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <div aria-hidden="true" className={cn("flex flex-col gap-2.5", className)}>
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="hx-skeleton h-3" style={{ width: `${[92, 78, 85, 60, 88][i % 5]}%` }} />
      ))}
    </div>
  );
}
/** A failed request, with a way out. */
export function LoadError({ error, retry, what }: { error: Error; retry?: () => void; what: string }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm">
      <span className="font-medium text-bad">Could not load {what}.</span>
      <span className="text-muted">{error.message}</span>
      {retry && (
        <button type="button" onClick={retry} className="font-medium underline underline-offset-2">
          Try again
        </button>
      )}
    </div>
  );
}
