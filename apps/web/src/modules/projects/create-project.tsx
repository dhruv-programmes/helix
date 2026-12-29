import { useState } from "react";
import { peopleOptions } from "@/commands/core.tsx";
import { Avatar, Button, Field, Input, ProjectMark, Textarea } from "@/components/ui/basics.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { useMyId } from "@/data/access.ts";
import { useRow, useTable } from "@/data/hooks.ts";
import { mutate } from "@/data/mutate.ts";
import { catchUp } from "@/data/sync.ts";
import { ApiError } from "@/lib/api.ts";
import { navigate } from "@/nav/router.ts";
import { freeHue, PROJECT_KEY, suggestKey } from "./facts.ts";
import { HuePicker } from "./parts.tsx";

const FORM = "create-project";

/** Creating a project needs the server's answer, because its key must be free and is part of every address. */
export function CreateProject({ onClose }: { onClose: () => void }) {
  const projects = useTable("projects");
  const me = useMyId();
  const [name, setName] = useState("");
  /** Null while the key follows the name. */
  const [ownKey, setOwnKey] = useState<string | null>(null);
  const [description, setDescription] = useState("");
  const [ownHue, setOwnHue] = useState<number | null>(null);
  const [leadId, setLeadId] = useState<string | null>(me);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const lead = useRow("users", leadId);

  const taken = new Map(projects.map((project) => [project.key, project]));
  const key = ownKey ?? suggestKey(name, new Set(taken.keys()));
  const hue = ownHue ?? freeHue(projects.map((project) => project.hue));
  const owner = taken.get(key);
  const keyProblem = owner
    ? `${owner.name}${owner.archivedAt ? ", which is archived," : ""} already uses ${key}`
    : problems.key;

  const submit = async () => {
    const wrong: Record<string, string> = {
      ...(name.trim() ? {} : { name: "Give the project a name" }),
      ...(PROJECT_KEY.test(key) ? {} : { key: "2 to 6 capital letters or digits, starting with a letter" }),
    };
    setProblems(wrong);
    if (Object.keys(wrong).length > 0 || owner || saving) {
      document.getElementById(wrong.name ? `${FORM}-name` : `${FORM}-key`)?.focus();
      return;
    }
    setSaving(true);
    try {
      const project = await mutate(
        "projects.create",
        { body: { name: name.trim(), key, description: description.trim(), hue, leadId } },
        { failure: null },
      );
      // The page reads the project from memory, so it must have arrived there first.
      await catchUp().catch(() => {});
      navigate(`/projects/${project?.key ?? key}`, { replace: true });
    } catch (error) {
      setSaving(false);
      const fields = error instanceof ApiError ? error.fields : {};
      setProblems({
        ...fields,
        ...(Object.keys(fields).length === 0
          ? { form: error instanceof Error ? error.message : "The project could not be created. Try again." }
          : {}),
      });
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Create a project"
      className="max-w-md"
      footer={
        <>
          {problems.form && (
            <p role="alert" className="min-w-0 flex-1 text-xs text-bad">
              {problems.form}
            </p>
          )}
          <span className="ml-auto flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" form={FORM} disabled={saving || !name.trim()}>
              {saving ? "Creating" : "Create project"}
            </Button>
          </span>
        </>
      }
    >
      <form
        id={FORM}
        className="flex flex-col gap-4 px-4 pt-1 pb-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label="Name" htmlFor={`${FORM}-name`} error={problems.name}>
          <Input
            id={`${FORM}-name`}
            // The dialog was just opened to type this.
            autoFocus
            maxLength={80}
            placeholder="Storefront"
            value={name}
            aria-invalid={Boolean(problems.name)}
            onChange={(event) => {
              setName(event.target.value);
              setProblems(({ name: _name, ...rest }) => rest);
            }}
          />
        </Field>
        <Field
          label="Key"
          htmlFor={`${FORM}-key`}
          error={keyProblem}
          help={
            PROJECT_KEY.test(key)
              ? `Issues will be called ${key}-1, ${key}-2 and so on. The key cannot be changed later.`
              : "Starts the name of every issue. It cannot be changed later."
          }
        >
          <Input
            id={`${FORM}-key`}
            maxLength={6}
            spellCheck={false}
            autoComplete="off"
            value={key}
            aria-invalid={Boolean(keyProblem)}
            onChange={(event) => {
              const next = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
              // Emptying the field lets the name decide again.
              setOwnKey(next || null);
              setProblems(({ key: _key, ...rest }) => rest);
            }}
            className="w-32 font-mono"
          />
        </Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium">Colour</span>
          <span className="flex items-center gap-3">
            <ProjectMark project={{ hue, key: key || "?" }} size={28} className="rounded-md" />
            <HuePicker value={hue} onChange={setOwnHue} />
          </span>
        </div>
        <Field label="What it is about" htmlFor={`${FORM}-description`} optional error={problems.description}>
          <Textarea
            id={`${FORM}-description`}
            maxLength={2000}
            placeholder="The web shop: catalogue, search, basket and checkout."
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium">Lead</span>
          <Picker
            label="Who leads the project"
            options={() => peopleOptions(setLeadId, leadId, "Nobody yet")}
            className="h-8 self-start bg-raised px-2 shadow-control"
          >
            <Avatar user={lead} size={16} /> {lead?.name ?? "Nobody yet"}
          </Picker>
          {problems.leadId && (
            <p role="alert" className="text-xs text-bad">
              {problems.leadId}
            </p>
          )}
        </div>
      </form>
    </Dialog>
  );
}
