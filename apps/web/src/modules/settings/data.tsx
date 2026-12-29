import { Download, TriangleAlert } from "lucide-react";
import { type FormEvent, useState } from "react";
import { create } from "zustand";
import { Button, Input } from "@/components/ui/basics.tsx";
import { confirmAction } from "@/components/ui/dialog.tsx";
import { useCan } from "@/data/access.ts";
import { useSession } from "@/data/sync.ts";
import { ApiError, api } from "@/lib/api.ts";
import { useNow } from "@/lib/clock.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { Fact, Group, Locked, problemOf, Setting } from "./parts.tsx";
import { useLeaveWarning } from "./personal.tsx";
import { RETENTION, type RetentionDraft, type RetentionKey, reviewRetention } from "./retention.ts";
import { saveWorkspace } from "./workspace-settings.ts";

/** Kept outside the form, so looking something up in another section does not throw away what was typed. */
const useDraft = create<{ draft: RetentionDraft }>()(() => ({ draft: {} }));
const setDraft = (draft: RetentionDraft) => useDraft.setState({ draft });
export function useHasRetentionDraft(): boolean {
  const saved = useSession((session) => session.workspace?.settings.retention);
  const draft = useDraft((state) => state.draft);
  return saved ? reviewRetention(saved, draft, 0).isDirty : false;
}

export function DataAndPrivacy() {
  const canChange = useCan("workspace.manage");
  const canErase = useCan("projects.manage");
  return (
    <>
      {!canChange && (
        <Locked needs="workspace.manage" action="change these settings">
          You can read how long data is kept.
        </Locked>
      )}
      <Retention canChange={canChange} />
      {canChange && <Export />}
      <Group title="Personal data">
        <Setting
          id="erase"
          label="Erase a customer"
          help={
            canErase
              ? "Open the customer and erase them there. Their details, recordings, screenshots and diagnostics are deleted. Their reports stay, without name and email."
              : "Admins and owners can do this from the customer's page. Their details, recordings, screenshots and diagnostics are deleted. Their reports stay, without name and email."
          }
        >
          <Button asChild>
            <Link href="/customers">Open customers</Link>
          </Button>
        </Setting>
      </Group>
    </>
  );
}

const longDate = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long", year: "numeric" });

function Retention({ canChange }: { canChange: boolean }) {
  const saved = useSession((session) => session.workspace?.settings.retention);
  const draft = useDraft((state) => state.draft);
  const now = useNow();
  const [isSaving, setSaving] = useState(false);
  const [refused, setRefused] = useState<{ field: RetentionKey | null; message: string } | null>(null);
  const [isSaved, setSaved] = useState(false);
  const review = saved ? reviewRetention(saved, draft, now) : null;
  useLeaveWarning(review?.isDirty ?? false);
  if (!saved || !review) return null;
  const { changes, errors, deletes, isDirty } = review;
  const hasErrors = Object.keys(errors).length > 0;

  const save = async () => {
    setSaving(true);
    setRefused(null);
    try {
      await saveWorkspace({ settings: { retention: changes } });
      setDraft({});
      setSaved(true);
    } catch (error) {
      const fields = error instanceof ApiError ? Object.keys(error.fields) : [];
      const field = RETENTION.find(({ key }) => fields.some((path) => path.endsWith(key)))?.key ?? null;
      setRefused({ field, message: problemOf(error, field ?? "") });
    } finally {
      setSaving(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (hasErrors || !isDirty || isSaving) return;
    if (deletes.length === 0) return void save();
    confirmAction({
      title: "Delete older data?",
      description: `${deletes
        .map(({ what, before }) => `${what} from before ${longDate.format(before)}`)
        .join(", and ")
        .replace(/^./, (letter) => letter.toUpperCase())} will be deleted within a day. This cannot be undone.`,
      confirmLabel: "Save and delete",
      tone: "danger",
      onConfirm: () => void save(),
    });
  };
  return (
    <Group
      title="How long data is kept"
      note="Older data is deleted once a day. Issues, feedback, comments and documents stay until someone deletes them."
    >
      <form noValidate onSubmit={submit}>
        {RETENTION.map(({ key, id, label, help }) => {
          const error = errors[key] ?? (refused?.field === key ? refused.message : undefined);
          const isChanged = changes[key] !== undefined || errors[key] !== undefined;
          return (
            <Setting key={key} id={id} label={label} help={help} htmlFor={`retention-${key}`}>
              {canChange ? (
                <div className="flex flex-col items-end gap-1">
                  <div className="flex items-center gap-2">
                    {isChanged && <span className="text-xs text-subtle">was {saved[key]}</span>}
                    <Input
                      id={`retention-${key}`}
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={6}
                      value={draft[key] ?? String(saved[key])}
                      aria-invalid={error !== undefined}
                      aria-describedby={error ? `retention-${key}-error` : undefined}
                      onChange={(event) => {
                        setDraft({ ...draft, [key]: event.target.value });
                        setRefused(null);
                        setSaved(false);
                      }}
                      className="w-20 text-right tabular-nums"
                    />
                    <span className="text-muted">days</span>
                  </div>
                  {error && (
                    <p id={`retention-${key}-error`} role="alert" className="text-xs text-bad">
                      {error}
                    </p>
                  )}
                </div>
              ) : (
                <Fact className="tabular-nums text-ink">{saved[key]} days</Fact>
              )}
            </Setting>
          );
        })}
        {canChange && (
          <div className={cn("border-t border-line py-3", !isDirty && !isSaved && "hidden")}>
            {deletes.length > 0 && !hasErrors && (
              <ul className="mb-3 space-y-1 text-warn">
                {deletes.map(({ key, what, before }) => (
                  <li key={key} className="flex items-start gap-2">
                    <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
                    {what} from before {longDate.format(before)} will be deleted.
                  </li>
                ))}
              </ul>
            )}
            {refused && refused.field === null && (
              <p role="alert" className="mb-3 text-bad">
                {refused.message}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {isDirty && (
                <>
                  <Button type="submit" variant="primary" disabled={hasErrors || isSaving}>
                    {isSaving ? "Saving" : "Save changes"}
                  </Button>
                  <Button variant="ghost" disabled={isSaving} onClick={() => setDraft({})}>
                    Undo
                  </Button>
                </>
              )}
              <span role="status" className="text-xs text-subtle">
                {isDirty ? "Not saved yet" : isSaved ? "Saved" : ""}
              </span>
            </div>
          </div>
        )}
      </form>
    </Group>
  );
}

function Export() {
  const [state, setState] = useState<
    { kind: "idle" } | { kind: "writing" } | { kind: "ready"; url: string } | { kind: "failed"; message: string }
  >({ kind: "idle" });
  const start = async () => {
    setState({ kind: "writing" });
    try {
      const { url } = await api("system.export");
      setState({ kind: "ready", url });
    } catch (error) {
      setState({ kind: "failed", message: problemOf(error, "") });
    }
  };
  return (
    <Group title="Export">
      <Setting
        id="export"
        label="Export everything"
        help="One JSON file with all issues, feedback, customers, documents, runs and settings. Passwords and stored credentials are left out. Screenshots, attachments and recordings are listed without their files."
      >
        {state.kind === "ready" ? (
          <Button variant="primary" asChild>
            <a href={state.url} download>
              <Download />
              Download
            </a>
          </Button>
        ) : (
          <Button disabled={state.kind === "writing"} onClick={() => void start()}>
            {state.kind === "writing" ? "Writing the file" : "Create export"}
          </Button>
        )}
      </Setting>
      <p role="status" className="pb-2.5 text-xs text-subtle empty:hidden">
        {state.kind === "writing" ? (
          "This can take a minute in a large workspace. Stay on this page."
        ) : state.kind === "ready" ? (
          "Ready. The link works for 24 hours, for owners only. The file holds personal data, so keep it somewhere safe."
        ) : state.kind === "failed" ? (
          <span className="text-bad">{state.message}</span>
        ) : null}
      </p>
    </Group>
  );
}
