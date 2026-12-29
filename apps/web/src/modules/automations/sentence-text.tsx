import { ObjectLink } from "@/components/ui/object-link.tsx";
import { cn } from "@/lib/utils.ts";
import type { Piece } from "./sentence.ts";

/** A rule in words. The parts someone chose are darker than the words between them. */
export function SentenceText({
  pieces,
  className,
  links = false,
  quiet = false,
}: {
  pieces: readonly Piece[];
  className?: string;
  /** Names lead to what they name. Leave it out where the whole line is already a link. */
  links?: boolean;
  /** Nothing stands out, for a rule that is off. */
  quiet?: boolean;
}) {
  return (
    <span className={cn(quiet ? "text-subtle" : "text-muted", className)}>
      {pieces.map((piece, i) =>
        piece.missing ? (
          <span key={i} className="text-bad">
            {piece.text}
          </span>
        ) : links && piece.ref ? (
          <ObjectLink key={i} target={piece.ref} mark={false} className="text-ink">
            {piece.text}
          </ObjectLink>
        ) : (
          <span key={i} className={cn(piece.value && !quiet && "text-ink")}>
            {piece.text}
          </span>
        ),
      )}
    </span>
  );
}
