import { FEEDBACK_KIND_LABEL, type FeedbackKind } from "@helix/contracts";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { projectOptions } from "@/commands/core.tsx";
import { useSendWithFiles } from "@/components/composer.tsx";
import { AttachButton, Tray } from "@/components/files.tsx";
import { Parts, Segmented } from "@/components/obsidian/analytics/parts.tsx";
import { Button, Field, Input, Kbd, ProjectMark, Textarea } from "@/components/ui/basics.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { DropVeil } from "@/components/ui/drop-veil.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useCan } from "@/data/access.ts";
import { useRow, useTable } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";
import { useSession } from "@/data/sync.ts";
import { keepUnfinished, readUnfinished } from "@/data/unfinished.ts";
import { Link } from "@/nav/link.tsx";
import { createCustomer, customerOptions } from "./customer-options.tsx";
import { CHANNELS, type Channel, recordFeedback } from "./feedback-actions.ts";
import { KindIcon } from "./feedback-parts.tsx";

interface Draft {
  body: string;
  kind: FeedbackKind;
  projectId: string;
  customerId: string | null;
  /** Someone HELIX does not know yet. */
  newName: string;
  email: string;
  channel: Channel | null;
}
/** What was typed and not saved, so closing by accident loses nothing. Its project and customer are of one workspace. */
const draftKey = () => `helix.draft.feedback.${useSession.getState().workspace?.id}`;
function readDraft(key: string): Partial<Draft> | null {
  try {
    return JSON.parse(readUnfinished(key) || "null");
  } catch {
    return null;
  }
}

/** For what customers say by email, on a call or in a chat, so it is counted and answered like everything else. */
export function RecordDialog({
  open,
  customerId,
  onClose,
  onRecorded,
}: {
  open: boolean;
  /** Chosen already when this was opened from a customer. */
  customerId: string | null;
  onClose: () => void;
  onRecorded: (id: string) => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title="Record feedback"
      description="Something a customer told you outside HELIX."
      className="overflow-visible"
    >
      {open && <Form customerId={customerId} onClose={onClose} onRecorded={onRecorded} />}
    </Dialog>
  );
}

function Form({
  customerId,
  onClose,
  onRecorded,
}: {
  customerId: string | null;
  onClose: () => void;
  onRecorded: (id: string) => void;
}) {
  const id = useId();
  const projects = useTable("projects");
  const canComment = useCan("issues.write");
  const [tray] = useState(draftKey);
  const [draft, setDraft] = useState<Draft>(() => {
    // Somebody who wrote about one product usually writes about it again.
    const wrote = store.by("feedback", "customerId", customerId).at(-1)?.projectId;
    const usable = projects.filter((project) => !project.archivedAt);
    const first = usable.find((project) => project.id === wrote) ?? usable[0];
    const fresh: Draft = {
      body: "",
      kind: "bug",
      projectId: first?.id ?? "",
      customerId: null,
      newName: "",
      email: "",
      channel: null,
    };
    return { ...fresh, ...readDraft(tray), ...(customerId ? { customerId, newName: "" } : {}) };
  });
  const [state, setState] = useState<"writing" | "saving">("writing");
  const [problem, setProblem] = useState<string | null>(null);
  const project = useRow("projects", draft.projectId);
  const customer = useRow("customers", draft.customerId);
  const set = (change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change }));
  /** Set once it is saved, when nothing may be kept any more. */
  const isSaved = useRef(false);
  useEffect(() => {
    if (!isSaved.current) keepUnfinished(tray, draft.body.trim() ? JSON.stringify(draft) : "");
  }, [tray, draft]);
  const valid = draft.body.trim() !== "" && Boolean(project);
  const { send, isWaiting } = useSendWithFiles(tray, async (links, isOpen) => {
    setState("saving");
    setProblem(null);
    try {
      let who = draft.customerId;
      if (draft.newName) {
        const created = await createCustomer({
          name: draft.newName,
          ...(draft.email.trim() ? { email: draft.email.trim() } : {}),
        });
        who = created.id;
        // If the report fails now, trying again must not add the person twice.
        set({ customerId: created.id, newName: "", email: "" });
      }
      const { body, kind, projectId, channel } = draft;
      const saved = await recordFeedback({ body, kind, projectId, channel, customerId: who, files: links });
      isSaved.current = true;
      keepUnfinished(tray, "");
      if (isOpen) onRecorded(saved);
      else toast({ message: "Feedback recorded" });
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "The feedback could not be saved. Try again.");
      setState("writing");
      throw error;
    }
  });
  const submit = () => {
    if (valid && state !== "saving") send();
  };
  if (projects.length === 0)
    return (
      <p className="px-4 pb-5 text-sm text-muted">
        Feedback belongs to a project.{" "}
        <Link href="/projects?new=1" className="font-medium text-ink underline underline-offset-3">
          Create the first one
        </Link>
        , then come back.
      </p>
    );
  const chip = "h-8 w-full rounded-md bg-raised px-2.5 text-sm shadow-control";
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      data-tray={tray}
      className="relative"
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        submit();
      }}
    >
      <div className="flex flex-col gap-4 px-4 pb-4">
        <Field label="What they said" htmlFor={`${id}-body`}>
          <Textarea
            id={`${id}-body`}
            autoFocus
            rows={4}
            maxLength={20_000}
            placeholder="In their words, as closely as you can. Paste or drop what they sent."
            value={draft.body}
            onChange={(event) => set({ body: event.target.value })}
          />
          <Tray name={tray} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Labelled label="Who">
            <Picker
              label="Who said it"
              width={300}
              placeholder="Find or add a person"
              options={() =>
                customerOptions(
                  (chosen) => set({ customerId: chosen, newName: "", email: "" }),
                  draft.customerId,
                  "Nobody known",
                )
              }
              create={{
                label: (text) => `Add ${text}`,
                run: (text) => set({ newName: text, customerId: null }),
              }}
              className={chip}
            >
              <span className="min-w-0 truncate">
                {customer?.name ?? (draft.newName ? `${draft.newName} (new)` : "Nobody known")}
              </span>
              {customer?.company && <span className="min-w-0 truncate text-subtle">{customer.company}</span>}
            </Picker>
          </Labelled>
          <Labelled label="Project">
            <Picker
              label="Project"
              options={() => projectOptions((projectId) => set({ projectId }), draft.projectId)}
              className={chip}
            >
              <ProjectMark project={project} />
              <span className="truncate">{project?.name ?? "Choose a project"}</span>
            </Picker>
          </Labelled>
        </div>
        {draft.newName && (
          <Field
            label={`Email of ${draft.newName}`}
            htmlFor={`${id}-email`}
            optional
            help="Without it, nobody can write to them when this is fixed."
          >
            <Input
              id={`${id}-email`}
              type="email"
              autoComplete="off"
              value={draft.email}
              onChange={(event) => set({ email: event.target.value })}
            />
          </Field>
        )}
        <Labelled label="What it is">
          <Parts>
            <Segmented
              label="Kind"
              value={draft.kind}
              options={(["bug", "feature", "general"] as const).map((kind) => ({
                id: kind,
                label: FEEDBACK_KIND_LABEL[kind],
              }))}
              onChange={(kind) => set({ kind })}
            />
          </Parts>
        </Labelled>
        {canComment && (
          <Labelled label="How it arrived" note="Kept as the first note on the report">
            <div className="flex flex-wrap gap-1.5">
              {CHANNELS.map((each) => (
                <Button
                  key={each.id}
                  variant={draft.channel === each.id ? "muted" : "secondary"}
                  aria-pressed={draft.channel === each.id}
                  onClick={() => set({ channel: draft.channel === each.id ? null : each.id })}
                >
                  {each.label}
                </Button>
              ))}
            </div>
          </Labelled>
        )}
        {problem && (
          <p role="alert" className="text-sm text-bad">
            {problem}
          </p>
        )}
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-2.5">
        <AttachButton name={tray} className="mr-auto -ml-1.5" />
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!valid || isWaiting || state === "saving"}>
          <KindIcon kind={draft.kind} />{" "}
          {isWaiting ? "Uploading files" : state === "saving" ? "Saving" : "Record feedback"}
          <Kbd keys="mod+enter" className="text-current opacity-70" />
        </Button>
      </div>
      <DropVeil name={tray} className="inset-x-3 top-0 bottom-3" />
    </form>
  );
}
const Labelled = ({ label, note, children }: { label: string; note?: string; children: ReactNode }) => (
  <div className="flex min-w-0 flex-col items-start gap-1.5">
    <span className="text-xs font-medium">
      {label}
      {note && <span className="font-normal text-subtle"> ({note.toLowerCase()})</span>}
    </span>
    {children}
  </div>
);
