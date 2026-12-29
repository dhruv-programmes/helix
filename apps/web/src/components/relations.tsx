import type { LinkKind, ObjectRef, Link as ObjectRelation } from "@helix/contracts";
import { X } from "lucide-react";
import { unlink } from "@/actions/issues.ts";
import { useCan } from "@/data/access.ts";
import { useDerived } from "@/data/hooks.ts";
import { refKey } from "@/data/objects.ts";
import { store } from "@/data/store.ts";
import { IconButton } from "./ui/basics.tsx";
import { ObjectLink } from "./ui/object-link.tsx";

const WORDS: Record<LinkKind, [outgoing: string, incoming: string]> = {
  blocks: ["Blocks", "Blocked by"],
  duplicates: ["Duplicates", "Duplicated by"],
  implements: ["Implements", "Implemented by"],
  relates: ["Related", "Related"],
  mentions: ["Mentions", "Mentioned in"],
};
/** What stops work first, passing mentions last. */
const ORDER = [
  "Blocked by",
  "Blocks",
  "Duplicates",
  "Duplicated by",
  "Implements",
  "Implemented by",
  "Related",
  "Mentions",
  "Mentioned in",
];

export function useRelations(
  target: ObjectRef,
): { label: string; links: { link: ObjectRelation; other: ObjectRef }[] }[] {
  return useDerived(["links"], () => {
    const groups = new Map<string, { link: ObjectRelation; other: ObjectRef }[]>();
    const add = (label: string, link: ObjectRelation, other: ObjectRef) => {
      const group = groups.get(label) ?? [];
      if (!group.some((each) => refKey(each.other) === refKey(other))) group.push({ link, other });
      groups.set(label, group);
    };
    for (const link of store.by("links", "sourceId", target.id))
      add(WORDS[link.kind][0], link, { type: link.targetType, id: link.targetId });
    for (const link of store.by("links", "targetId", target.id))
      add(WORDS[link.kind][1], link, { type: link.sourceType, id: link.sourceId });
    // A passing mention adds nothing about something that is already related in a stronger way.
    const listed = new Set<string>();
    return ORDER.flatMap((label) => {
      const links = (groups.get(label) ?? []).filter(
        ({ link, other }) => link.kind !== "mentions" || !listed.has(refKey(other)),
      );
      for (const { other } of links) listed.add(refKey(other));
      return links.length > 0 ? [{ label, links }] : [];
    });
  }, [target.id]);
}

/** Everything this object is connected to, in both directions. */
export function Relations({ target }: { target: ObjectRef }) {
  const groups = useRelations(target);
  const canEdit = useCan("issues.write");
  if (groups.length === 0) return null;
  return (
    <dl className="flex flex-col gap-2.5 text-sm">
      {groups.map(({ label, links }) => (
        <div key={label} className="flex flex-col gap-0.5">
          <dt className="text-xs text-subtle">{label}</dt>
          {links.map(({ link, other }) => (
            <dd key={link.id} className="group/link flex h-6 items-center gap-1 pointer-coarse:h-10">
              <ObjectLink target={other} className="flex-1 pointer-coarse:h-full" />
              {canEdit && link.kind !== "mentions" && (
                <IconButton
                  label="Remove this relation"
                  className="size-5 opacity-0 group-hover/link:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                  onClick={() => unlink(link.id)}
                >
                  <X className="size-3!" />
                </IconButton>
              )}
            </dd>
          ))}
        </div>
      ))}
    </dl>
  );
}
