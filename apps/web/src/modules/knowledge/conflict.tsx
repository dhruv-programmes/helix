import { useState } from "react";
import { Markdown } from "@/components/markdown.tsx";
import { Button, Checkbox } from "@/components/ui/basics.tsx";
import { useMyId } from "@/data/access.ts";
import { cn } from "@/lib/utils.ts";
import { whoChanged } from "./documents.ts";
import type { Choice } from "./merge.ts";
import type { DocumentSession, SessionState } from "./session.ts";

/**
 * Two people changed the same lines. Everything else is combined already; only these places are asked about, and both
 * texts are kept unless someone says otherwise.
 */
export function ConflictPanel({
  open: { session, state },
}: {
  open: { session: DocumentSession; state: SessionState };
}) {
  // The question follows the text, which can still be edited below.
  const { theirs, body } = state;
  const overlaps = theirs && body !== undefined ? (session.conflict()?.overlaps ?? []) : [];
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const me = useMyId();
  if (!theirs) return null;
  const who = whoChanged(theirs.by, me);
  const isMe = theirs.by.id === me;
  return (
    <section
      role="alert"
      data-conflict=""
      aria-label="Two versions of the same lines"
      className="overflow-hidden rounded-[10px] bg-raised text-sm shadow-control"
    >
      <header className="px-3.5 pt-3 pb-2.5">
        <h3 className="font-semibold">
          {who} changed the same {overlaps.length > 1 ? "lines in several places" : "lines"} while you were writing
        </h3>
        <p className="mt-0.5 text-pretty text-muted">
          Nothing is lost. Choose what the document keeps. The rest of both changes is combined already.
        </p>
      </header>
      <ol>
        {overlaps.map((overlap, i) => {
          const choice = choices[i] ?? "both";
          const set = (side: "mine" | "theirs", keep: boolean) => {
            const other = side === "mine" ? "theirs" : "mine";
            setChoices({ ...choices, [i]: keep ? "both" : other });
          };
          return (
            <li key={i} className="grid gap-px border-t border-line bg-line @xl/document:grid-cols-2">
              <Side
                label={isMe ? "From this window" : "Yours"}
                text={overlap.mine}
                isKept={choice !== "theirs"}
                onChange={(keep) => set("mine", keep)}
              />
              <Side
                label={isMe ? "From the other window" : theirs.by.name}
                text={overlap.theirs}
                isKept={choice !== "mine"}
                onChange={(keep) => set("theirs", keep)}
              />
            </li>
          );
        })}
      </ol>
      <footer className="flex items-center gap-3 border-t border-line px-3.5 py-2.5">
        <Button
          variant="primary"
          size="sm"
          onClick={() => session.resolve(overlaps.map((_, i) => choices[i] ?? "both"))}
        >
          Keep and save
        </Button>
        <span className={cn("text-xs", state.isKept ? "text-subtle" : "text-bad")}>
          {state.isKept ? "Until then your text stays on this device." : "Your text is not saved. Keep this page open."}
        </span>
      </footer>
    </section>
  );
}

function Side({
  label,
  text,
  isKept,
  onChange,
}: {
  label: string;
  text: string;
  isKept: boolean;
  onChange: (keep: boolean) => void;
}) {
  return (
    <div className="min-w-0 bg-raised px-3.5 py-3">
      <div className="mb-1.5 flex items-center gap-2">
        <Checkbox checked={isKept} label={`Keep this text: ${label}`} onChange={() => onChange(!isKept)} />
        <span className="text-xs font-medium">{label}</span>
      </div>
      <div className={cn("transition-opacity", !isKept && "opacity-45")}>
        {text.trim() ? <Markdown source={text} /> : <p className="text-subtle">These lines were removed.</p>}
      </div>
    </div>
  );
}
