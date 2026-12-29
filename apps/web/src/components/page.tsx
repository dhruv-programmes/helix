import type { ObjectRef, SyncCollection } from "@helix/contracts";
import { type ReactNode, useEffect } from "react";
import { usePageTarget } from "@/commands/registry.ts";
import { useScrollMemory } from "@/nav/router.ts";
import { DashboardPage, type DashboardPageProps } from "./obsidian/dashboard-shell.tsx";
import { PartialNote } from "./partial.tsx";

/**
 * The frame of every screen: header, tabs, toolbar, content. It names the browser tab, remembers the scroll position
 * of this history entry, and tells commands which object the page is about.
 */
export function Page({
  target = null,
  documentTitle,
  title,
  label,
  madeOf,
  children,
  ...props
}: DashboardPageProps & {
  target?: ObjectRef | null;
  documentTitle?: string;
  /** What the lists and numbers here are made from. When the browser holds only part of it, the page says so. */
  madeOf?: readonly SyncCollection[];
}) {
  usePageTarget(target);
  const name = documentTitle ?? label ?? (typeof title === "string" ? title : undefined);
  useEffect(() => {
    if (name) document.title = `${name} · HELIX`;
  }, [name]);
  const scrollRef = useScrollMemory(name ?? "page");
  return (
    <DashboardPage
      title={title}
      {...(label ? { label } : {})}
      {...(props.scroll === false ? {} : { scrollRef })}
      {...props}
    >
      {madeOf && <PartialNote of={madeOf} />}
      {children}
    </DashboardPage>
  );
}

/** Text beside a page title: a count, a parent. */
export const TitleNote = ({ children }: { children: ReactNode }) => (
  <span className="shrink-0 text-sm tabular-nums text-subtle">{children}</span>
);
