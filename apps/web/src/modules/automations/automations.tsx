import type { Automation } from "@helix/contracts";
import { MoreHorizontal, Plus, Save, Workflow } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { openContextMenu } from "@/commands/context-menu.tsx";
import { type Command, useCommands } from "@/commands/registry.ts";
import { ObjectList } from "@/components/list.tsx";
import { Page, TitleNote } from "@/components/page.tsx";
import { Badge, Button, EmptyState, IconButton, Input, Kbd, Switch, Time } from "@/components/ui/basics.tsx";
import { InlineText } from "@/components/ui/inline-text.tsx";
import { ObjectLink } from "@/components/ui/object-link.tsx";
import { toast } from "@/components/ui/toast.tsx";
import { useCan, useMyId } from "@/data/access.ts";
import { useDerived, useRow, useTable } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";
import { ApiError } from "@/lib/api.ts";
import { useNow } from "@/lib/clock.ts";
import { money, plural } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { navigate } from "@/nav/router.ts";
import { exists, rename, saveRule, setEnabled } from "./actions.ts";
import { RULE_COMMANDS } from "./commands.ts";
import { type Draft, definitionOf, lineOfField, problemsOf } from "./draft.ts";
import { RuleEditor } from "./editor.tsx";
import { draftFromExample, EXAMPLES } from "./examples.ts";
import { History, ResultIcon } from "./history.tsx";
import { type Editing, keep, useEditing, useIsKept } from "./kept.ts";
import { RESULT_TEXT, useNames, useRulePieces, useRuns } from "./lookup.ts";
import { PREVIEW_DAYS, previewOf } from "./preview.ts";
import { suggestedName } from "./sentence.ts";
import { SentenceText } from "./sentence-text.tsx";
import { TRIGGERS } from "./vocabulary.ts";

/* ── The list ── */

const renderRule = (rule: Automation) => <RuleRow rule={rule} />;

export function AutomationsPage(_props: { params: Record<string, string> }) {
  const rules = useTable("automations");
  const canManage = useCan("automations.manage");
  const started = useIsKept("new");
  // The order the engine applies them in when one event starts several.
  const groups = useMemo(
    () => [
      {
        key: "all",
        items: [...rules].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
      },
    ],
    [rules],
  );
  useCommands(RULE_COMMANDS);
  const on = rules.filter((rule) => rule.enabled).length;
  return (
    <Page
      title="Automations"
      status={
        rules.length > 0 && <TitleNote>{on === rules.length ? `${on} on` : `${on} of ${rules.length} on`}</TitleNote>
      }
      headerActions={
        canManage && (
          <Button variant="primary" asChild>
            <Link href="/automations/new">
              <Plus /> New rule
            </Link>
          </Button>
        )
      }
      scroll={rules.length === 0}
    >
      {canManage && started && (
        <Link
          href="/automations/new"
          className="flex shrink-0 items-center gap-2 border-b border-line bg-canvas px-4 py-2 text-sm hover:bg-hover"
        >
          <span className="font-medium">You started a rule and did not save it.</span>
          <span className="text-muted">Continue</span>
        </Link>
      )}
      {rules.length === 0 ? (
        <NoRules canManage={canManage} />
      ) : (
        <ObjectList
          id="automations"
          type="automation"
          label="Rules, in the order they run"
          groups={groups}
          renderRow={renderRule}
          selectable={false}
          lines={2}
        />
      )}
    </Page>
  );
}

function NoRules({ canManage }: { canManage: boolean }) {
  return (
    <div className="mx-auto max-w-2xl px-5 pb-16">
      <EmptyState icon={<Workflow />} title="No rules yet" className="pb-6">
        A rule waits for something to happen, checks your conditions, and then does what you would have done by hand.
        {!canManage && " An admin can add one."}
      </EmptyState>
      {canManage && <Examples />}
    </div>
  );
}

function RuleRow({ rule }: { rule: Automation }) {
  const pieces = useRulePieces(rule);
  const unsaved = useIsKept(rule.id);
  const canManage = useCan("automations.manage");
  return (
    <>
      {/* Dimmed by colour: opacity would lift the text above the link that covers the row. */}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className={cn("truncate font-medium", !rule.enabled && "text-muted")}>{rule.name}</span>
          {unsaved && <Badge tone="info">Unsaved changes</Badge>}
        </span>
        <SentenceText pieces={pieces} quiet={!rule.enabled} className="mt-0.5 block truncate text-xs" />
      </span>
      <LastRun rule={rule} />
      <span className="relative z-[1] flex w-[34px] shrink-0 justify-end">
        {canManage ? (
          <Switch
            checked={rule.enabled}
            label={`${rule.name}: ${rule.enabled ? "on" : "off"}`}
            onChange={(enabled) => setEnabled([rule.id], enabled)}
          />
        ) : (
          <span className="text-xs text-muted">{rule.enabled ? "On" : "Off"}</span>
        )}
      </span>
    </>
  );
}
/** The time comes from memory. The result needs a request, and fills in when it is there. */
function LastRun({ rule }: { rule: Automation }) {
  const { data } = useRuns(rule);
  const last = data?.[0];
  const at = last?.createdAt ?? rule.lastRunAt;
  return (
    <Link
      href={`/automations/${rule.id}`}
      tabIndex={-1}
      className="relative z-[1] w-20 shrink-0 text-right text-xs text-muted"
    >
      {at ? (
        <>
          <span
            className="flex items-center justify-end gap-1.5"
            data-tip={last ? `${RESULT_TEXT[last.status]}. ${last.detail}` : undefined}
          >
            {last && <ResultIcon status={last.status} />}
            <Time iso={at} />
          </span>
          {rule.runCount > 0 && (
            <span className="mt-0.5 block tabular-nums text-subtle">{plural(rule.runCount, "time")}</span>
          )}
        </>
      ) : (
        <span className="text-subtle">Never ran</span>
      )}
    </Link>
  );
}

/* ── One rule ── */

export function AutomationPage({ params }: { params: Record<string, string> }) {
  const id = params.id ?? "";
  const rule = useRow("automations", id === "new" ? null : id);
  const canManage = useCan("automations.manage");
  if (id === "new") return canManage ? <NewRule /> : <NotAllowed />;
  if (!rule)
    return (
      <Page title="Automation">
        <EmptyState
          title="This rule does not exist"
          action={
            <Button asChild>
              <Link href="/automations">Show all rules</Link>
            </Button>
          }
        >
          It was deleted, or the address is wrong.
        </EmptyState>
      </Page>
    );
  return <ExistingRule key={rule.id} rule={rule} canManage={canManage} />;
}
const NotAllowed = () => (
  <Page title="New rule">
    <EmptyState
      title="Only admins can add rules"
      action={
        <Button asChild>
          <Link href="/automations">Show all rules</Link>
        </Button>
      }
    >
      A rule acts for the whole workspace. Ask an admin to add it, or to change your role.
    </EmptyState>
  </Page>
);

/** The same rule for the side panel: what it does and what it did. */
export function AutomationDetail({ id }: { id: string }) {
  const rule = useRow("automations", id);
  if (!rule) return <EmptyState title="This rule is not available" />;
  return (
    <div className="flex flex-col gap-6 p-5">
      <div>
        <h2 className="text-base font-semibold">{rule.name}</h2>
        <RuleInWords rule={rule} />
      </div>
      <History rule={rule} />
    </div>
  );
}
function RuleInWords({ rule }: { rule: Automation }) {
  const pieces = useRulePieces(rule);
  // What it writes is too long for the sentence, and worth knowing before someone turns it on.
  const texts = rule.actions.flatMap((action) =>
    action.type === "notify" && action.message
      ? [{ name: "The message", text: action.message }]
      : action.type === "add_comment"
        ? [{ name: "The comment", text: action.body }]
        : [],
  );
  return (
    <div className="flex max-w-[68ch] flex-col gap-2 text-sm">
      <p className="mt-1.5 text-pretty leading-relaxed">
        <SentenceText pieces={pieces} links />.
      </p>
      {texts.map(({ name, text }, i) => (
        <p key={i} className="whitespace-pre-wrap break-words text-muted">
          {name}: <span className="text-ink">{text}</span>
        </p>
      ))}
    </div>
  );
}

function ExistingRule({ rule, canManage }: { rule: Automation; canManage: boolean }) {
  const target = { type: "automation", id: rule.id } as const;
  const editing = useEditing(rule.id, rule);
  const saving = useSaving(rule.id, editing, rule.name, rule.enabled);
  useCommands(RULE_COMMANDS);
  return (
    <Page
      target={target}
      label={rule.name}
      documentTitle={rule.name}
      title={
        <span className="flex min-w-0 items-center gap-2 font-normal">
          <Link href="/automations" className="hidden text-muted hover:text-ink @lg/dashboard-shell:inline">
            Automations
          </Link>
          <span className="hidden text-faint @lg/dashboard-shell:inline">/</span>
          <span className="truncate font-semibold">{rule.name}</span>
        </span>
      }
      headerActions={
        canManage ? (
          <>
            <span className="text-xs text-muted">{rule.enabled ? "On" : "Off"}</span>
            <Switch
              checked={rule.enabled}
              label={`${rule.name}: ${rule.enabled ? "on" : "off"}`}
              onChange={(enabled) => setEnabled([rule.id], enabled)}
            />
            <IconButton label="More actions" onClick={(event) => openContextMenu(target, event.currentTarget)}>
              <MoreHorizontal />
            </IconButton>
          </>
        ) : (
          <TitleNote>{rule.enabled ? "On" : "Off"}</TitleNote>
        )
      }
    >
      <div className="@container/rule flex min-h-full flex-col">
        <Columns
          aside={<Preview draft={editing.draft} />}
          main={
            <>
              <InlineText
                value={rule.name}
                label="Name of the rule"
                disabled={!canManage}
                className="text-xl font-semibold leading-snug tracking-[-0.01em]"
                onSave={(name) => rename(rule.id, name.slice(0, 120))}
              />
              {canManage ? (
                <RuleEditor ruleId={rule.id} draft={editing.draft} problems={saving.problems} change={editing.change} />
              ) : (
                <RuleInWords rule={rule} />
              )}
              <History rule={rule} />
            </>
          }
        />
        {canManage && editing.dirty && (
          <SaveBar
            note={
              saving.problems.form ??
              (editing.outdated
                ? "This rule was changed after you started. Saving replaces that version with yours."
                : rule.enabled
                  ? "Not saved yet. The rule keeps running as it was until you save."
                  : "Not saved yet.")
            }
            tone={saving.problems.form ? "bad" : editing.outdated ? "warn" : "plain"}
          >
            <Button variant="ghost" onClick={() => discard(editing, rule.id)}>
              {editing.outdated ? "Drop mine" : "Discard"}
            </Button>
            <Button variant="primary" disabled={saving.busy} onClick={saving.save}>
              Save changes <Kbd keys="mod+s" className="-mr-1 text-current opacity-70" />
            </Button>
          </SaveBar>
        )}
      </div>
    </Page>
  );
}

function NewRule() {
  const editing = useEditing("new", null);
  const { draft } = editing;
  const names = useNames();
  const suggestion = suggestedName(definitionOf(draft), names.nameOf);
  const [enabled, setOn] = useState(true);
  const saving = useSaving("new", editing, draft.name.trim() || suggestion, enabled);
  return (
    <Page
      title={
        <span className="flex min-w-0 items-center gap-2 font-normal">
          <Link href="/automations" className="text-muted hover:text-ink">
            Automations
          </Link>
          <span className="text-faint">/</span>
          <span className="font-semibold">New rule</span>
        </span>
      }
      label="New rule"
    >
      <div className="@container/rule flex min-h-full flex-col">
        <Columns
          aside={<Preview draft={draft} />}
          main={
            <>
              <Input
                aria-label="Name of the rule"
                value={draft.name}
                maxLength={120}
                placeholder={suggestion || "Name (optional)"}
                onChange={(event) => editing.change({ name: event.target.value })}
                className="-ml-2.5 h-9 w-[calc(100%+10px)] bg-transparent text-xl font-semibold tracking-[-0.01em] shadow-none placeholder:text-faint hover:bg-hover"
              />
              <RuleEditor ruleId={null} draft={draft} problems={saving.problems} change={editing.change} />
              {!editing.dirty && <Examples />}
            </>
          }
        />
        {editing.dirty && (
          <SaveBar
            note={
              saving.problems.form ?? (
                // biome-ignore lint/a11y/noLabelWithoutControl: the switch is the child
                <label className="flex w-fit cursor-pointer items-center gap-2">
                  <Switch checked={enabled} label="Turn it on when it is saved" onChange={setOn} />
                  {enabled ? "Starts working as soon as it is saved" : "Saved, but off until you turn it on"}
                </label>
              )
            }
            tone={saving.problems.form ? "bad" : "plain"}
          >
            <Button variant="ghost" onClick={() => discard(editing, "new")}>
              Discard
            </Button>
            <Button variant="primary" disabled={saving.busy} onClick={saving.save}>
              Create rule <Kbd keys="mod+s" className="-mr-1 text-current opacity-70" />
            </Button>
          </SaveBar>
        )}
      </div>
    </Page>
  );
}

/** Discarding can be taken back, so it asks nothing. */
function discard(editing: Editing, id: string): void {
  const { draft } = editing;
  editing.discard();
  toast({
    message: id === "new" ? "New rule discarded" : "Changes discarded",
    action: {
      label: "Undo",
      run: () => keep(id, { draft, base: null, at: new Date().toISOString() }),
    },
  });
}

/** Checks, saves, and puts what the server refuses at the line it is about. */
function useSaving(id: string, editing: Editing, name: string, enabled: boolean) {
  const [tried, setTried] = useState(false);
  const [refused, setRefused] = useState<{ draft: Draft; problems: Record<string, string> } | null>(null);
  const [busy, setBusy] = useState(false);
  const { draft, dirty } = editing;
  const names = useNames();
  const problems = {
    ...(tried ? problemsOf(draft, names.exists) : {}),
    // What the server said is about the version it saw.
    ...(refused?.draft === draft ? refused.problems : {}),
  };
  const save = () => {
    if (busy || !dirty) return;
    setTried(true);
    if (Object.keys(problemsOf(draft, exists)).length > 0) {
      requestAnimationFrame(() =>
        document.querySelector("[data-invalid], [role=alert]")?.scrollIntoView({ block: "center" }),
      );
      return;
    }
    setBusy(true);
    saveRule(id, draft, name, enabled)
      .then((saved) => {
        setTried(false);
        if (id === "new") navigate(saved ? `/automations/${saved.id}` : "/automations", { replace: true });
      })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : "The rule could not be saved. Try again.";
        const fields = error instanceof ApiError ? Object.entries(error.fields) : [];
        setRefused({
          draft,
          problems: Object.fromEntries([
            ["form", reason],
            ...fields.map(([field, message]) => [lineOfField(draft, field), message]),
          ]),
        });
      })
      .finally(() => setBusy(false));
  };
  const commands = useMemo(
    (): Command[] => [
      {
        id: "automation.save",
        title: "Save rule",
        group: "Workspace",
        icon: Save,
        shortcut: "mod+s",
        global: true,
        when: () => dirty,
        run: () => save(),
      },
    ],
    // biome-ignore lint/correctness/useExhaustiveDependencies: save reads the rest
    [dirty, save],
  );
  useCommands(commands);
  const { form: said, ...lines } = problems as Record<string, string>;
  // The lines say what is wrong; the bar says why nothing was saved.
  const form = said ?? (Object.keys(lines).length > 0 ? "Not saved. Finish what is marked above." : undefined);
  return { problems: form ? { ...lines, form } : lines, busy, save };
}

function Columns({ main, aside }: { main: ReactNode; aside: ReactNode }) {
  return (
    <div className="mx-auto grid w-full max-w-[1176px] flex-1 grid-cols-1 content-start gap-y-7 @4xl/rule:grid-cols-[minmax(0,1fr)_var(--hx-side)] @4xl/rule:content-stretch">
      <div className="flex min-w-0 flex-col gap-6 px-5 pt-6 @4xl/rule:px-8 @4xl/rule:pb-16">{main}</div>
      <aside className="px-5 pb-16 @4xl/rule:border-l @4xl/rule:border-line @4xl/rule:px-4 @4xl/rule:pt-7">
        {aside}
      </aside>
    </div>
  );
}

function SaveBar({ note, tone, children }: { note: ReactNode; tone: "plain" | "warn" | "bad"; children: ReactNode }) {
  return (
    <div className="sticky bottom-0 z-[2] border-t border-line bg-surface">
      <div className="mx-auto flex w-full max-w-[1176px] flex-wrap items-center gap-x-3 gap-y-2 px-5 py-2.5 @4xl/rule:px-8">
        <div
          aria-live="polite"
          className={cn(
            "min-w-0 flex-1 basis-56 text-xs text-muted",
            tone === "warn" && "text-warn",
            tone === "bad" && "text-bad",
          )}
        >
          {note}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">{children}</div>
      </div>
    </div>
  );
}

/* ── Beside it ── */

/** What the rule would have done lately, from the records in memory. Nothing runs. */
function Preview({ draft }: { draft: Draft }) {
  // By the hour is often enough for "the last 30 days", and does not recompute twice a minute.
  const hour = Math.floor(useNow() / 3600_000);
  const rule = definitionOf(draft);
  const names = useNames();
  const complete = !Object.keys(problemsOf({ ...draft, actions: [] }, names.exists)).some((key) => key !== "actions");
  const preview = useDerived(
    ["issues", "feedback", "customers", "errorGroups", "executions", "pullRequests"],
    () =>
      previewOf(
        rule,
        {
          issues: store.all("issues"),
          issue: (id) => store.get("issues", id),
          feedback: store.all("feedback"),
          customers: store.all("customers"),
          errorGroups: store.all("errorGroups"),
          executions: store.all("executions"),
          pullRequests: store.all("pullRequests"),
        },
        (hour + 1) * 3600_000,
      ),
    [draft, hour],
  );
  const agentId = draft.actions.find((action) => action.type === "dispatch_agent")?.agentId;
  return (
    <section>
      <h2 className="text-sm font-semibold">The last {PREVIEW_DAYS} days</h2>
      <div className="mt-2 flex flex-col gap-2 text-sm text-muted" aria-live="polite">
        {!preview ? (
          <p>There is no preview for {TRIGGERS[draft.trigger].plural}: HELIX keeps no list of them to look back on.</p>
        ) : !complete ? (
          <p>Fill in the conditions to see what they would have matched.</p>
        ) : (
          <>
            <p>
              <span className="font-medium tabular-nums text-ink">{preview.ids.length}</span> of{" "}
              <span className="tabular-nums">{preview.total}</span> {TRIGGERS[draft.trigger].plural} would have matched.
            </p>
            {preview.ids.length > 0 && (
              <ul className="flex flex-col gap-1.5">
                {preview.ids.slice(0, 5).map((id) => (
                  <li key={id} className="flex min-w-0 text-ink">
                    <ObjectLink target={{ type: preview.type, id }} />
                  </li>
                ))}
                {preview.ids.length > 5 && <li className="text-xs text-subtle">and {preview.ids.length - 5} more</li>}
              </ul>
            )}
            {agentId && preview.ids.length > 0 && <Cost agentId={agentId} runs={preview.ids.length} />}
            {rule.conditions.length > 0 && preview.total > 0 && (
              <p className="text-xs text-subtle">Judged by how they look now, not by how they were at that moment.</p>
            )}
          </>
        )}
      </div>
    </section>
  );
}

const ENOUGH_RUNS = 3;
/** What those runs would have cost, from what this agent's earlier runs reported. Says nothing when too few did. */
function Cost({ agentId, runs }: { agentId: string; runs: number }) {
  const agent = useRow("agents", agentId);
  const average = useDerived(["executions"], () => {
    const costs = store.by("executions", "agentId", agentId).flatMap((run) => run.usage.costUsd ?? []);
    return costs.length < ENOUGH_RUNS ? null : costs.reduce((sum, cost) => sum + cost, 0) / costs.length;
  }, [agentId]);
  return (
    <p>
      {runs === 1 ? "That is one agent run." : `That is up to ${runs} agent runs.`}
      {average !== null &&
        ` ${agent?.name ?? "This agent"} reported ${money(average)} per run on average, so about ${money(average * runs)}.`}
    </p>
  );
}

function Examples() {
  const me = useMyId();
  const started = useIsKept("new");
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold">Start from an example</h2>
      <ul className="overflow-hidden rounded-[10px] bg-raised shadow-control">
        {EXAMPLES.map((example) => (
          <li key={example.id} className="border-b border-line last:border-0">
            <button
              type="button"
              disabled={started}
              onClick={() => {
                const draft = draftFromExample(example.id, me);
                if (draft) keep("new", { draft, base: null, at: new Date().toISOString() });
                navigate("/automations/new");
              }}
              className="block w-full px-3 py-2 text-left text-sm transition-colors hover:bg-hover disabled:opacity-60"
            >
              <span className="block font-medium">{example.title}</span>
              <span className="mt-0.5 block text-xs text-muted">{example.about}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
