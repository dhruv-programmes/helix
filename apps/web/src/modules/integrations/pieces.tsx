import type { ComponentProps, ReactNode } from "react";
import { CopyButton } from "@/components/code.tsx";
import { Parts, Segmented } from "@/components/obsidian/analytics/parts.tsx";
import { cn } from "@/lib/utils.ts";
import { ShownOnce } from "@/modules/settings/parts.tsx";

/* What the pages of this area are made of. */

export function Head({
  title,
  status,
  actions,
  children,
}: {
  title: string;
  status?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <header>
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="text-lg font-semibold tracking-[-0.01em]">{title}</h2>
        {status}
        {actions && <div className="ml-auto flex items-center gap-1.5">{actions}</div>}
      </div>
      <div className="mt-1 flex max-w-[68ch] flex-col gap-1 text-pretty text-sm text-muted">{children}</div>
    </header>
  );
}
export function Section({
  title,
  note,
  action,
  children,
}: {
  title: string;
  note?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section>
      <header className="mb-2 flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold">{title}</h3>
        {action && <div className="ml-auto flex items-center gap-1.5">{action}</div>}
      </header>
      {note && <div className="-mt-2 mb-2.5 max-w-[68ch] text-pretty text-xs text-muted">{note}</div>}
      {children}
    </section>
  );
}
/** Names and values, one per line. */
export const Facts = ({ children }: { children: ReactNode }) => (
  <dl className="border-t border-line text-sm">{children}</dl>
);
export function Fact({ name, children }: { name: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-0.5 border-b border-line py-1.5">
      <dt className="w-32 shrink-0 text-muted">{name}</dt>
      <dd className="min-w-0 flex-1 basis-48 break-words">{children}</dd>
    </div>
  );
}
/** Something to paste elsewhere. */
export function CopyValue({ value, label }: { value: string; label: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1">
      <code className="min-w-0 break-all font-mono text-xs">{value}</code>
      <CopyButton text={value} label={`Copy the ${label}`} className="size-6 shrink-0" />
    </span>
  );
}
export function State({ tone, children }: { tone: "good" | "bad" | "off"; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-xs",
        tone === "good" ? "text-good" : tone === "bad" ? "text-bad" : "text-muted",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 rounded-full",
          tone === "off" ? "shadow-[inset_0_0_0_1.25px_var(--hx-faint)]" : "bg-current",
        )}
      />
      {children}
    </span>
  );
}

/** One of a few ways to do the same thing. */
export function Choice<T extends string>(props: {
  label: string;
  value: T;
  options: readonly { id: T; label: string; icon?: ReactNode }[];
  onChange: (next: T) => void;
}) {
  return (
    <Parts className="w-fit max-w-full">
      <Segmented {...props} />
    </Parts>
  );
}

/** The box for a secret that is shown once, as in Settings, without the space that page puts below it. */
export const Once = (props: ComponentProps<typeof ShownOnce>) => (
  <div className="[&>div]:mb-0">
    <ShownOnce {...props} />
  </div>
);
