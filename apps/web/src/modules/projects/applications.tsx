import type { Application, FeedbackKind, Project, WidgetConfig } from "@helix/contracts";
import { AppWindow, Plus, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { CodeBlock, CopyButton } from "@/components/code.tsx";
import { Parts, Segmented } from "@/components/obsidian/analytics/parts.tsx";
import { Badge, Button, Checkbox, EmptyState, Field, IconButton, Input, Switch } from "@/components/ui/basics.tsx";
import { confirmAction, Dialog } from "@/components/ui/dialog.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useCan } from "@/data/access.ts";
import { change, mutate } from "@/data/mutate.ts";
import { ApiError } from "@/lib/api.ts";
import { useNow } from "@/lib/clock.ts";
import { agoLong } from "@/lib/format.ts";
import { setQuery, useQueryParam } from "@/nav/router.ts";
import { updateApplication, updateWidget } from "./actions.ts";
import { fieldKey, readLines, readOrigin, widgetSnippet } from "./facts.ts";
import { Option, Setting, useApplications } from "./parts.tsx";
import { WidgetPreview } from "./widget-preview.tsx";

/** The sites and apps that send feedback and errors to a project. */
export function ApplicationsTab({ project }: { project: Project }) {
  const canManage = useCan("projects.manage");
  const canAdd = canManage && project.archivedAt === null;
  const applications = useApplications(project.id);
  const asked = useQueryParam("application");
  const connecting = useQueryParam("connect") === "1";
  const current = applications.find((application) => application.id === asked) ?? applications[0];
  return (
    <div className="@container flex min-h-full w-full flex-col">
      {current ? (
        <div className="flex flex-1 flex-col @3xl:flex-row">
          <nav
            aria-label="Applications"
            className="flex shrink-0 gap-1 overflow-x-auto border-b border-line p-2 @3xl:w-56 @3xl:flex-col @3xl:border-r @3xl:border-b-0 @3xl:p-3"
          >
            {applications.map((application) => (
              <button
                key={application.id}
                type="button"
                aria-current={application.id === current.id}
                data-obj={`application:${application.id}`}
                onClick={() => setQuery({ application: application.id })}
                className="flex shrink-0 flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-hover aria-[current=true]:bg-active"
              >
                <span className="max-w-48 truncate font-medium">{application.name}</span>
                <span className="text-xs text-subtle">{application.environment}</span>
              </button>
            ))}
            {canAdd && (
              <Button
                variant="ghost"
                className="self-center @3xl:self-start"
                onClick={() => setQuery({ connect: "1" })}
              >
                <Plus /> Connect another
              </Button>
            )}
          </nav>
          <ApplicationSettings key={current.id} application={current} canManage={canManage} />
        </div>
      ) : (
        <EmptyState
          icon={<AppWindow />}
          title="No application is connected"
          action={
            canAdd && (
              <Button variant="primary" onClick={() => setQuery({ connect: "1" })}>
                Connect an application
              </Button>
            )
          }
        >
          {canAdd
            ? "Connect a site to give it a feedback button. Reports arrive here with the errors, requests and clicks that led to them."
            : "Someone with the admin role can connect the site or app this project is about."}
        </EmptyState>
      )}
      {connecting && canAdd && <Connect project={project} onClose={() => setQuery({ connect: null })} />}
    </div>
  );
}

const FORM = "connect-application";
const ENVIRONMENTS = ["production", "staging", "development"];
function Connect({ project, onClose }: { project: Project; onClose: () => void }) {
  const [name, setName] = useState(project.name);
  const [environment, setEnvironment] = useState("production");
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    const wrong: Record<string, string> = {
      ...(name.trim() ? {} : { name: "Give the application a name" }),
      ...(environment.trim() ? {} : { environment: "Enter an environment, such as production" }),
    };
    setProblems(wrong);
    if (Object.keys(wrong).length > 0 || saving) return;
    setSaving(true);
    try {
      const application = await mutate(
        "applications.create",
        { params: { id: project.id }, body: { name: name.trim(), environment: environment.trim() } },
        { failure: null },
      );
      setQuery({ connect: null, application: application?.id ?? null });
    } catch (error) {
      setSaving(false);
      const fields = error instanceof ApiError ? error.fields : {};
      setProblems(
        Object.keys(fields).length > 0
          ? fields
          : { form: error instanceof Error ? error.message : "The application could not be connected. Try again." },
      );
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Connect an application"
      description="Each site and environment gets its own key, so reports can be told apart."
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
              {saving ? "Connecting" : "Connect"}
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
            autoFocus
            maxLength={80}
            value={name}
            aria-invalid={Boolean(problems.name)}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field
          label="Environment"
          htmlFor={`${FORM}-environment`}
          error={problems.environment}
          help="Shown with every report from this application."
        >
          <Input
            id={`${FORM}-environment`}
            list={`${FORM}-environments`}
            maxLength={60}
            value={environment}
            aria-invalid={Boolean(problems.environment)}
            onChange={(event) => setEnvironment(event.target.value)}
          />
          <datalist id={`${FORM}-environments`}>
            {ENVIRONMENTS.map((value) => (
              <option key={value} value={value} />
            ))}
          </datalist>
        </Field>
      </form>
    </Dialog>
  );
}

const Group = ({ title, text, children }: { title: string; text?: ReactNode; children: ReactNode }) => (
  <section>
    <h2 className="text-sm font-semibold">{title}</h2>
    {text && <p className="mt-0.5 text-sm text-muted">{text}</p>}
    <div className="mt-3">{children}</div>
  </section>
);
const cap = (text: string, limit: number, each: number, noun: string) => {
  const lines = readLines(text);
  if (lines.length > limit) return `Use at most ${limit} ${noun}`;
  const long = lines.find((line) => line.length > each);
  return long ? `“${long.slice(0, 30)}…” is longer than ${each} characters` : null;
};

function ApplicationSettings({ application, canManage }: { application: Application; canManage: boolean }) {
  const { id, widget } = application;
  const set = (patch: Partial<WidgetConfig>) => void updateWidget(id, patch);
  const save = (patch: Partial<WidgetConfig>) => updateWidget(id, patch, { quiet: true });
  const setPrivacy = (patch: Partial<WidgetConfig["privacy"]>) =>
    updateWidget(id, { privacy: { ...widget.privacy, ...patch } }, { quiet: true });
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-9 px-5 py-5">
      <div className="flex max-w-3xl flex-col gap-9">
        <Install application={application} canManage={canManage} />
        <Group title="Where it may be used">
          <Setting
            label="Allowed sites"
            help="One per line, such as https://shop.example.com. Use https://*.example.com for all subdomains."
            rows="many"
            mono
            value={widget.allowedOrigins.join("\n")}
            empty="Any site"
            placeholder="https://shop.example.com"
            canEdit={canManage}
            check={(text) => {
              for (const line of readLines(text)) {
                const read = readOrigin(line);
                if ("problem" in read) return read.problem;
              }
              return cap(text, 50, 300, "sites");
            }}
            onSave={(text) =>
              save({
                allowedOrigins: [
                  ...new Set(
                    readLines(text).flatMap((line) => {
                      const read = readOrigin(line);
                      return "origin" in read ? [read.origin] : [];
                    }),
                  ),
                ],
              })
            }
          />
          {widget.allowedOrigins.length === 0 && (
            <p className="mt-2 flex items-start gap-2 text-sm text-warn">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              Any site that copies the key can send reports to this project. List your own sites to prevent that.
            </p>
          )}
        </Group>
      </div>

      <section>
        <h2 className="text-sm font-semibold">Button and form</h2>
        <p className="mt-0.5 text-sm text-muted">Changes reach your site by themselves. The snippet stays the same.</p>
        <div className="mt-3 grid max-w-5xl gap-x-10 gap-y-6 @4xl:grid-cols-[minmax(0,1fr)_372px]">
          <Appearance widget={widget} canManage={canManage} set={set} save={save} />
          <div className="@4xl:sticky @4xl:top-5 @4xl:self-start">
            <WidgetPreview widget={widget} />
          </div>
        </div>
      </section>

      <div className="flex max-w-3xl flex-col gap-9">
        <Group
          title="Privacy and recording"
          text="Everything captured stays in the visitor's page until they press Send. Only errors are sent on their own. What people type is never recorded, and this cannot be turned off."
        >
          <Option label="Session recording" help={RECORDING[widget.recording]}>
            <Choice
              label="Session recording"
              value={widget.recording}
              canManage={canManage}
              options={{ off: "Off", ask: "Ask first", always: "Always" }}
              onChange={(recording) => set({ recording })}
            />
          </Option>
          <Toggle
            label="Errors"
            help="Sent when they happen, also without a report, so problems nobody mentions are found."
            checked={widget.captureExceptions}
            canManage={canManage}
            onChange={(captureExceptions) => set({ captureExceptions })}
          />
          <Toggle
            label="Messages in the browser's console"
            help="The last 200, without values that look like passwords, tokens or card numbers."
            checked={widget.captureConsole}
            canManage={canManage}
            onChange={(captureConsole) => set({ captureConsole })}
          />
          <Toggle
            label="Requests the page made"
            help="Address, status and duration of the last 100. Never their headers or content."
            checked={widget.captureNetwork}
            canManage={canManage}
            onChange={(captureNetwork) => set({ captureNetwork })}
          />
          <Toggle
            label="Hide all text in recordings"
            help="Shapes and clicks stay visible. For pages that show health, money or messages."
            checked={widget.privacy.maskAllText}
            canManage={canManage}
            onChange={(maskAllText) => void updateWidget(id, { privacy: { ...widget.privacy, maskAllText } })}
          />
          <div className="mt-4 grid gap-x-5 gap-y-4 sm:grid-cols-2">
            <Setting
              label="Replace the text of"
              help="CSS selectors, one per line. The text is unreadable in recordings."
              rows="many"
              mono
              value={widget.privacy.maskSelectors.join("\n")}
              empty="Nothing in addition"
              placeholder=".customer-name"
              canEdit={canManage}
              check={checkSelectors}
              onSave={(text) => setPrivacy({ maskSelectors: readLines(text) })}
            />
            <Setting
              label="Leave out completely"
              help="CSS selectors, one per line. Recordings show an empty box instead."
              rows="many"
              mono
              value={widget.privacy.blockSelectors.join("\n")}
              empty="Nothing in addition"
              placeholder="#medical-notes"
              canEdit={canManage}
              check={checkSelectors}
              onSave={(text) => setPrivacy({ blockSelectors: readLines(text) })}
            />
            <Setting
              label="Keep these query parameters"
              help="All others are removed from every address. One name per line."
              rows="many"
              mono
              value={widget.privacy.keepQueryParams.join("\n")}
              empty="None"
              placeholder="page"
              canEdit={canManage}
              check={(text) => cap(text, 50, 100, "names")}
              onSave={(text) => setPrivacy({ keepQueryParams: readLines(text) })}
            />
            <Setting
              label="Notice in the form"
              help="Shown above the Send button. Leave it empty to show none."
              rows="many"
              value={widget.privacy.notice}
              maxLength={500}
              canEdit={canManage}
              empty="None"
              onSave={(notice) => setPrivacy({ notice })}
            />
          </div>
        </Group>
        {canManage && <Danger application={application} />}
      </div>
    </div>
  );
}
const RECORDING: Record<WidgetConfig["recording"], string> = {
  off: "Nothing is recorded.",
  ask: "Recording starts only when a visitor ticks a box in the form. The last minute is sent with their report.",
  always: "The last minute is kept in the visitor's page and sent only with a report, where they can leave it out.",
};
/** A selector the browser cannot read makes the widget hide all text and stop recording, so it is refused here. */
function checkSelectors(text: string): string | null {
  const probe = document.createDocumentFragment();
  for (const line of readLines(text)) {
    try {
      probe.querySelector(line);
    } catch {
      return `“${line.slice(0, 40)}” is not a CSS selector. Write it like .class or #id`;
    }
  }
  return cap(text, 50, 200, "selectors");
}

function Install({ application, canManage }: { application: Application; canManage: boolean }) {
  const { id, name, environment, ingestKey, lastEventAt } = application;
  const now = useNow();
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return (
    <section>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-base font-semibold">{name}</h2>
        <Badge>{environment}</Badge>
        <span className="text-sm text-muted">
          {lastEventAt ? <>Last report or error {agoLong(lastEventAt, now)}</> : "Nothing has arrived yet"}
        </span>
      </div>
      {canManage && (
        <div className="mt-4 grid gap-x-5 gap-y-4 sm:grid-cols-2">
          <Setting
            label="Name"
            value={name}
            maxLength={80}
            canEdit
            check={(text) => (text ? null : "Give the application a name")}
            onSave={(next) => updateApplication(id, { name: next })}
          />
          <Setting
            label="Environment"
            value={environment}
            maxLength={60}
            canEdit
            check={(text) => (text ? null : "Enter an environment, such as production")}
            onSave={(next) => updateApplication(id, { environment: next })}
          />
        </div>
      )}
      <h3 className="mt-5 text-xs font-medium">Put this before &lt;/body&gt; on every page</h3>
      <CodeBlock
        code={widgetSnippet(origin, application)}
        language="html"
        className="[&_button]:opacity-100 [&_pre]:pr-10 [&_pre]:whitespace-pre-wrap [&_pre]:[overflow-wrap:anywhere]"
      />
      <p className="flex flex-wrap items-center gap-x-1 text-xs text-subtle">
        Public key
        <span className="flex min-w-0 items-center gap-1">
          <code className="min-w-0 font-mono text-ink [overflow-wrap:anywhere]">{ingestKey}</code>
          <CopyButton text={ingestKey} label="Copy the key" />
        </span>
        <span>It may be visible in your pages. It can only send reports, not read anything.</span>
      </p>
      <details className="group mt-2 text-sm">
        <summary className="w-fit cursor-pointer text-muted hover:text-ink">
          Signed-in visitors, security headers, and when no button appears
        </summary>
        <div className="mt-3 flex flex-col gap-4 border-l border-line pl-4">
          <div>
            <p>Say who is signed in, so reports carry their name and the form does not ask for an email address.</p>
            <CodeBlock
              language="html"
              code={`<script>
  window.Helix = window.Helix || [];
  Helix.push(["identify", { id: "u_42", email: "ann@example.com" }]);
</script>`}
            />
          </div>
          <div>
            <p>If your site sends a Content Security Policy, allow HELIX in it.</p>
            <CodeBlock code={`script-src  ${origin};\nconnect-src ${origin};`} />
          </div>
          <p className="pb-1">
            If no button appears, look in the browser's console. The usual reason is that the site is missing from the
            allowed sites below.
          </p>
        </div>
      </details>
    </section>
  );
}

function Appearance({
  widget,
  canManage,
  set,
  save,
}: {
  widget: WidgetConfig;
  canManage: boolean;
  set: (patch: Partial<WidgetConfig>) => void;
  save: (patch: Partial<WidgetConfig>) => Promise<unknown>;
}) {
  return (
    <div className="min-w-0">
      <div className="mb-3 grid gap-x-5 gap-y-4 sm:grid-cols-2">
        <Setting
          label="Text on the button"
          help="Leave it empty to show only the icon."
          value={widget.launcherLabel}
          maxLength={40}
          empty="Only the icon"
          canEdit={canManage}
          onSave={(launcherLabel) => save({ launcherLabel })}
        />
        <div className="relative">
          <Setting
            label="Accent colour"
            help="The button and Send. Text on it turns black or white, whichever reads better."
            value={widget.accent}
            mono
            canEdit={canManage}
            check={(text) => (/^#[0-9a-f]{6}$/i.test(text) ? null : "Write it like #2563eb")}
            onSave={(accent) => save({ accent })}
          />
          {canManage && (
            <input
              type="color"
              aria-label="Choose the accent colour"
              key={widget.accent}
              defaultValue={widget.accent}
              // React reports every step of a drag. The browser's own event comes once, with the colour that was chosen.
              ref={(input) => {
                const pick = () => input && set({ accent: input.value });
                input?.addEventListener("change", pick);
                return () => input?.removeEventListener("change", pick);
              }}
              className="absolute top-[29px] right-1.5 h-5 w-8 cursor-pointer rounded border-0 bg-transparent p-0"
            />
          )}
        </div>
      </div>
      <Option label="Place on the page">
        <Choice
          label="Place on the page"
          value={widget.position}
          canManage={canManage}
          options={{ "bottom-left": "Bottom left", "bottom-right": "Bottom right" }}
          onChange={(position) => set({ position })}
        />
      </Option>
      <Option label="Colours" help={widget.theme === "auto" ? "Follows the visitor's system." : undefined}>
        <Choice
          label="Colours"
          value={widget.theme}
          canManage={canManage}
          options={{ auto: "Automatic", light: "Light", dark: "Dark" }}
          onChange={(theme) => set({ theme })}
        />
      </Option>
      <Option
        label="What people can report"
        help={`${canManage ? "At least one. " : ""}Your team sees an idea as a request, and other as a comment.`}
      >
        {!canManage && (
          <span className="text-sm text-muted">
            {KINDS.filter(([kind]) => widget.kinds.includes(kind))
              .map(([, label]) => label)
              .join(", ")}
          </span>
        )}
        <span className={canManage ? "flex gap-3" : "hidden"}>
          {KINDS.map(([kind, label]) => {
            const on = widget.kinds.includes(kind);
            const isLast = on && widget.kinds.length === 1;
            return (
              <span key={kind} className="flex items-center gap-1.5 text-sm">
                <Checkbox
                  checked={on}
                  label={label}
                  disabled={isLast}
                  onChange={() =>
                    // Kept in one order, because the first is chosen when the form opens.
                    set({
                      kinds: KINDS.map(([each]) => each).filter((each) =>
                        each === kind ? !on : widget.kinds.includes(each),
                      ),
                    })
                  }
                />
                {label}
              </span>
            );
          })}
        </span>
      </Option>
      <Option label="Email address" help="Not asked when the visitor is signed in and your site says who they are.">
        <Choice
          label="Email address"
          value={widget.askEmail}
          canManage={canManage}
          options={{ off: "Do not ask", optional: "Optional", required: "Required" }}
          onChange={(askEmail) => set({ askEmail })}
        />
      </Option>
      <Toggle
        label="Screenshots"
        help="Visitors take one, mark it up and black out what is private."
        checked={widget.screenshots}
        canManage={canManage}
        onChange={(screenshots) => set({ screenshots })}
      />
      <Toggle
        label="Files"
        checked={widget.attachments}
        canManage={canManage}
        onChange={(attachments) => set({ attachments })}
      />
      <Questions fields={widget.customFields} canManage={canManage} save={(customFields) => save({ customFields })} />
    </div>
  );
}
const KINDS: [FeedbackKind, string][] = [
  ["bug", "Problem"],
  ["feature", "Idea"],
  ["general", "Other"],
];

function Toggle({
  label,
  help,
  checked,
  canManage,
  onChange,
}: {
  label: string;
  help?: string;
  checked: boolean;
  canManage: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Option label={label} help={help}>
      {canManage ? (
        <Switch checked={checked} label={label} onChange={onChange} />
      ) : (
        <span className="text-sm text-muted">{checked ? "On" : "Off"}</span>
      )}
    </Option>
  );
}
function Choice<T extends string>({
  label,
  value,
  options,
  canManage,
  onChange,
}: {
  label: string;
  value: T;
  options: Record<T, string>;
  canManage: boolean;
  onChange: (value: T) => void;
}) {
  if (!canManage) return <span className="text-sm text-muted">{options[value]}</span>;
  return (
    <Parts>
      <Segmented
        label={label}
        value={value}
        options={(Object.entries(options) as [T, string][]).map(([key, text]) => ({ id: key, label: text }))}
        onChange={onChange}
      />
    </Parts>
  );
}

/* ── Questions of your own ── */

type CustomField = WidgetConfig["customFields"][number];
const TYPES: Record<CustomField["type"], string> = { text: "Text", select: "Choice", checkbox: "Checkbox" };
function Questions({
  fields,
  canManage,
  save,
}: {
  fields: readonly CustomField[];
  canManage: boolean;
  save: (fields: CustomField[]) => Promise<unknown>;
}) {
  const [adding, setAdding] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!canManage && fields.length === 0) return null;
  const apply = async (next: CustomField[]) => {
    setProblem(null);
    try {
      await save(next);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "It could not be saved. Try again.");
    }
  };
  const replace = (key: string, patch: Partial<CustomField>) =>
    apply(fields.map((field) => (field.key === key ? { ...field, ...patch } : field)));
  return (
    <div className="mt-4">
      <h3 className="text-xs font-medium">Your own questions</h3>
      {fields.length > 0 && (
        <ul className="mt-2 flex flex-col">
          {fields.map((field) => (
            <li
              key={field.key}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line py-2 text-sm"
            >
              <span className="min-w-0 flex-1 basis-40">
                <span className="block truncate">{field.label}</span>
                <span className="block truncate text-xs text-subtle">
                  {TYPES[field.type]}
                  {field.type === "select" && `: ${field.options.join(", ")}`}
                </span>
              </span>
              {canManage ? (
                <>
                  <span className="flex items-center gap-1.5 text-xs text-muted">
                    <Checkbox
                      checked={field.required}
                      label={`${field.label} is required`}
                      onChange={() => void replace(field.key, { required: !field.required })}
                    />
                    Required
                  </span>
                  <IconButton
                    label={`Remove “${field.label}”`}
                    onClick={() => void apply(fields.filter((each) => each.key !== field.key))}
                  >
                    <X className="size-3.5!" />
                  </IconButton>
                </>
              ) : (
                field.required && <span className="text-xs text-subtle">Required</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {problem && (
        <p role="alert" className="mt-2 text-xs text-bad">
          {problem}
        </p>
      )}
      {canManage &&
        (adding ? (
          <NewQuestion
            taken={fields.map((field) => field.key)}
            onCancel={() => setAdding(false)}
            onAdd={(field) => {
              setAdding(false);
              void apply([...fields, field]);
            }}
          />
        ) : fields.length < 10 ? (
          <Button className="mt-2" onClick={() => setAdding(true)}>
            <Plus /> Add a question
          </Button>
        ) : (
          <p className="mt-2 text-xs text-subtle">Ten questions is the most a form can have.</p>
        ))}
    </div>
  );
}
function NewQuestion({
  taken,
  onAdd,
  onCancel,
}: {
  taken: readonly string[];
  onAdd: (field: CustomField) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [label, setLabel] = useState("");
  const [type, setType] = useState<CustomField["type"]>("text");
  const [options, setOptions] = useState("");
  const [problems, setProblems] = useState<{ label?: string; options?: string }>({});
  const submit = () => {
    const choices = readLines(options.replace(/,/g, "\n"));
    const wrong = {
      ...(label.trim() ? {} : { label: "Write the question" }),
      ...(type !== "select"
        ? {}
        : choices.length < 2
          ? { options: "Enter at least two choices" }
          : choices.length > 30 || choices.some((choice) => choice.length > 80)
            ? { options: "Use at most 30 choices of up to 80 characters" }
            : {}),
    };
    setProblems(wrong);
    if (Object.keys(wrong).length > 0) return;
    onAdd({
      key: fieldKey(label, taken),
      label: label.trim(),
      type,
      options: type === "select" ? choices : [],
      required: false,
    });
  };
  return (
    <form
      className="mt-2 flex flex-col gap-3 rounded-lg bg-sunken p-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onCancel();
      }}
    >
      <Field label="Question" htmlFor={`${id}-label`} error={problems.label}>
        <Input
          id={`${id}-label`}
          autoFocus
          maxLength={60}
          value={label}
          placeholder="Order number"
          aria-invalid={Boolean(problems.label)}
          onChange={(event) => setLabel(event.target.value)}
        />
      </Field>
      <Parts>
        <Segmented
          label="Kind of answer"
          value={type}
          options={(Object.entries(TYPES) as [CustomField["type"], string][]).map(([key, text]) => ({
            id: key,
            label: text,
          }))}
          onChange={setType}
        />
      </Parts>
      {type === "select" && (
        <Field label="Choices" htmlFor={`${id}-options`} error={problems.options} help="Separated by commas.">
          <Input
            id={`${id}-options`}
            value={options}
            placeholder="Web, iOS, Android"
            aria-invalid={Boolean(problems.options)}
            onChange={(event) => setOptions(event.target.value)}
          />
        </Field>
      )}
      <span className="flex gap-2">
        <Button type="submit" variant="primary">
          Add question
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </span>
    </form>
  );
}

/* ── Key and disconnecting ── */

function Danger({ application }: { application: Application }) {
  const { id, name } = application;
  const rotate = () =>
    change(
      "applications.update",
      { params: { id }, body: { rotateKey: true } },
      {
        failure: `change the key of ${name}`,
        onSuccess: () =>
          toast({ message: `${name} has a new key`, detail: "Copy the snippet again and update your site." }),
      },
    );
  const disconnect = () => {
    setQuery({ application: null });
    change(
      "applications.delete",
      { params: { id } },
      { optimistic: [{ collection: "applications", id, change: null }], failure: `disconnect ${name}` },
    );
  };
  return (
    <section className="border-t border-line pt-2">
      <Option label="Replace the key" help="For when somebody misuses it. Sites with the old key stop sending at once.">
        <Button
          onClick={() =>
            confirmAction({
              title: `Replace the key of ${name}?`,
              description:
                "Feedback and errors from pages with the old key are refused from now on, until you put the new snippet on your site. The old key cannot be brought back.",
              confirmLabel: "Replace key",
              tone: "danger",
              onConfirm: rotate,
            })
          }
        >
          Replace key
        </Button>
      </Option>
      <Option
        label="Disconnect the application"
        help="Deletes the recordings and errors it captured. What people wrote stays."
      >
        <Button
          className="text-bad"
          onClick={() =>
            confirmAction({
              title: `Disconnect ${name}?`,
              description:
                "The button disappears from your site. All recordings and errors from this application are deleted, which cannot be undone. Feedback stays in the project.",
              confirmLabel: "Disconnect",
              tone: "danger",
              onConfirm: disconnect,
            })
          }
        >
          Disconnect
        </Button>
      </Option>
    </section>
  );
}
