import type { ChangedFile } from "@helix/contracts";
import { FlaskConical, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils.ts";

const STATUS: Record<ChangedFile["status"], { letter: string; label: string; tone: string }> = {
  added: { letter: "A", label: "Added", tone: "text-good" },
  modified: { letter: "M", label: "Modified", tone: "text-muted" },
  deleted: { letter: "D", label: "Deleted", tone: "text-bad" },
  renamed: { letter: "R", label: "Renamed", tone: "text-info" },
};
/** The letter says what happened. The colour only repeats it. */
export function StatusMark({ status, className }: { status: ChangedFile["status"]; className?: string }) {
  const { letter, label, tone } = STATUS[status];
  return (
    <span
      role="img"
      aria-label={label}
      data-tip={label}
      className={cn(
        "inline-grid size-4 shrink-0 place-items-center rounded-[4px] bg-[color-mix(in_oklab,currentColor_12%,transparent)] font-mono text-[10px] font-semibold leading-none",
        tone,
        className,
      )}
    >
      {letter}
    </span>
  );
}
export const OUTSIDE = "Outside the paths this agent may change";
export const OutsideIcon = () => (
  <span role="img" aria-label={OUTSIDE} data-tip={OUTSIDE} className="shrink-0 text-warn">
    <TriangleAlert className="size-3.5" />
  </span>
);
export const TestIcon = () => (
  <span role="img" aria-label="Test" data-tip="Test" className="shrink-0 text-subtle">
    <FlaskConical className="size-3.5" />
  </span>
);
/** Lines added and removed. A side without any is left out, so a new file reads as only new. */
export const Counts = ({
  additions,
  deletions,
  className,
}: {
  additions: number;
  deletions: number;
  className?: string;
}) =>
  additions + deletions > 0 && (
    <span className={cn("shrink-0 whitespace-nowrap tabular-nums", className)}>
      {additions > 0 && <span className="text-good">+{additions.toLocaleString("en")}</span>}{" "}
      {deletions > 0 && <span className="text-bad">−{deletions.toLocaleString("en")}</span>}
    </span>
  );

/** What to say about a file whose lines are not there to show, or null. */
export function explain(file: ChangedFile, hasLines: boolean, mode: { from: string; to: string } | null): string[] {
  const notes: string[] = [];
  if (mode?.from) notes.push(`Permissions changed from ${mode.from} to ${mode.to}.`);
  if (hasLines) return notes;
  if (file.binary) notes.push("A binary file, such as a picture. Its contents cannot be compared as text.");
  else if (file.truncated)
    notes.push("This difference is too large to keep. Open the file in the repository to see it.");
  else if (file.status === "renamed") notes.push("Renamed without other changes.");
  else if (file.status === "added") notes.push("An empty file.");
  else if (file.status === "deleted") notes.push("An empty file was deleted.");
  else if (notes.length === 0) notes.push("No difference in the text of this file was recorded.");
  return notes;
}
