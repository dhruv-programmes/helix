import type { ObjectRef } from "@helix/contracts";
import { createContext, type ReactNode, useContext } from "react";
import { Card } from "@/components/obsidian/analytics/parts.tsx";
import { hrefFor, refKey, useTitle } from "@/data/objects.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";

/** Which entry is open beside the page, and how to open one. */
interface Selected {
  selected: string | null;
  /** The notification it was opened from, when it was. */
  via: string | null;
  select: (ref: ObjectRef, via?: string) => void;
}
export const Selection = createContext<Selected>({ selected: null, via: null, select: () => {} });
export const useSelection = () => useContext(Selection);

/** A panel with a heading, how many there are in all, and the way to the whole list. */
export function Section({
  title,
  count,
  href,
  hrefLabel = "Show all",
  tools,
  children,
}: {
  title: string;
  count?: number;
  href?: string;
  hrefLabel?: string;
  tools?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card
      className="@container/section min-w-0 overflow-hidden pt-2.5 [&>.card-head]:mb-2.5 [&>.card-head]:min-h-7 @max-[430px]/section:[&>.card-head]:flex-wrap @max-[430px]/section:[&>.card-head]:gap-y-1.5 [&_.card-title]:whitespace-nowrap @max-[330px]/section:[&_.seg-btn]:px-2 @max-[330px]/section:[&_.seg-count]:hidden"
      title={
        <>
          {title}
          {count !== undefined && count > 0 && (
            <span className="ml-2 font-normal tabular-nums text-subtle">{count}</span>
          )}
        </>
      }
      action={
        (tools || href) && (
          <span className="flex min-w-0 items-center gap-2">
            {tools}
            {href && (
              <Link href={href} aria-label={`${hrefLabel}: ${title}`} className="link-more shrink-0">
                {hrefLabel}
              </Link>
            )}
          </span>
        )
      }
    >
      {children}
    </Card>
  );
}

/** Rows that reach both edges of the panel. Every item is a stop for j and k. */
export const Entries = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="-mx-4 -mb-3 border-t border-line [&_.pill[data-kind=review]]:text-review! [&_.review-row]:px-4 @max-[600px]/section:[&_.diffstat]:hidden @max-[430px]/section:[&_.pill]:hidden [&_.review-row:last-child]:border-b-0">
    <ul data-entries="" aria-label={label}>
      {children}
    </ul>
  </div>
);

/** One row. The link covers it: a click opens the details here, a modified click opens a tab. */
export function Entry({
  target,
  label,
  onOpen,
  via,
  className,
  children,
}: {
  target: ObjectRef;
  /** Its name for screen readers, when the title of the object is not enough. */
  label?: string;
  onOpen?: () => void;
  /** The id of the notification this row stands for. */
  via?: string;
  className?: string;
  children: ReactNode;
}) {
  const { selected, via: openedVia, select } = useSelection();
  const title = useTitle(target);
  const isSelected = selected === refKey(target) && openedVia === (via ?? null);
  return (
    <li
      data-selected={isSelected}
      className={cn(
        "relative flex min-h-(--hx-row) items-center gap-2.5 border-b border-line px-4 text-sm transition-colors last:border-b-0 focus-within:bg-hover hover:bg-hover data-[selected=true]:bg-selected",
        className,
      )}
    >
      <Link
        href={hrefFor(target)}
        data-obj={refKey(target)}
        data-entry=""
        data-via={via}
        aria-current={isSelected || undefined}
        className="absolute inset-0 -outline-offset-2!"
        onClick={(event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onOpen?.();
          select(target, via);
        }}
      >
        <span className="sr-only">{label ?? title ?? "Open"}</span>
      </Link>
      {children}
    </li>
  );
}

/** What a panel says when there is nothing in it: whether that is good, and what would appear. */
export const Nothing = ({ children }: { children: ReactNode }) => (
  <p className="pb-1.5 text-sm text-pretty text-muted">{children}</p>
);
/** Links inside sentences. */
export const TextLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <Link
    href={href}
    className="font-medium text-ink underline decoration-line-strong underline-offset-3 hover:decoration-ink"
  >
    {children}
  </Link>
);
