import type { Actor, ObjectRef } from "@helix/contracts";
import type { ReactNode } from "react";
import { useRow } from "@/data/hooks.ts";
import { collectionOf, hrefFor, refKey, useTitle } from "@/data/objects.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { Avatar } from "./basics.tsx";
import { AgentMark, RepositoryMark } from "./brands.tsx";
import { ExecutionIcon, OBJECT_ICON, PullRequestIcon, StatusIcon } from "./icons.tsx";

/** The mark that identifies an object at a glance: an issue shows its status, a person their avatar. */
export function ObjectMark({ target, className }: { target: ObjectRef; className?: string }) {
  const row = useRow(collectionOf(target.type) ?? "issues", collectionOf(target.type) ? target.id : null) as
    | Record<string, unknown>
    | undefined;
  if (row && target.type === "issue") return <StatusIcon status={row.status as never} className={className} />;
  if (row && target.type === "execution") return <ExecutionIcon state={row.state as never} className={className} />;
  if (row && target.type === "pull_request")
    return <PullRequestIcon state={row.state as never} className={className} />;
  if (row && target.type === "user")
    return <Avatar user={row as { name: string; hue: number }} size={16} {...(className ? { className } : {})} />;
  if (row && target.type === "agent") return <AgentMark kind={row.kind as never} className={cn("size-4", className)} />;
  if (row && target.type === "repository")
    return <RepositoryMark provider={String(row.provider)} className={className} />;
  const Icon = OBJECT_ICON[target.type];
  return <Icon className={cn("size-3.5 shrink-0 text-subtle", className)} />;
}

/** Any object, inline: its mark, its name, its preview on hover. Use this wherever one object mentions another. */
export function ObjectLink({
  target,
  children,
  className,
  mark = true,
}: {
  target: ObjectRef;
  children?: ReactNode;
  className?: string;
  mark?: boolean;
}) {
  // Subscribes to the object, so a renamed issue is renamed everywhere.
  const row = useRow(collectionOf(target.type) ?? "issues", collectionOf(target.type) ? target.id : null);
  const missing = collectionOf(target.type) !== null && !row;
  const identifier = target.type === "issue" && row && "identifier" in row ? row.identifier : null;
  const title = useTitle(target);
  const label = children ?? title;
  if (missing && !children) return <span className={cn("text-subtle", className)}>Not available</span>;
  return (
    <Link
      href={hrefFor(target)}
      data-obj={refKey(target)}
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-sm align-bottom hover:underline hover:decoration-line-strong hover:underline-offset-3",
        className,
      )}
    >
      {mark && <ObjectMark target={target} />}
      {identifier && !children && <span className="shrink-0 tabular-nums text-subtle">{identifier}</span>}
      <span dir="auto" className="truncate">
        {label}
      </span>
    </Link>
  );
}

/** Who did it. People and agents link; systems and automations are named. */
export function ActorName({ actor, className }: { actor: Actor; className?: string }) {
  const type =
    actor.type === "user" || actor.type === "agent" || actor.type === "customer" || actor.type === "automation"
      ? actor.type
      : null;
  if (!type || !actor.id) return <span className={cn("font-medium", className)}>{actor.name}</span>;
  return (
    <span data-obj={`${type}:${actor.id}`} className={cn("font-medium", className)}>
      {actor.name}
    </span>
  );
}
