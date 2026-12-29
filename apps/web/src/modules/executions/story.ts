import type { ExecutionEvent } from "@helix/contracts";

/**
 * Turns the recorded events of a run into the story a person reads: what the agent said, the commands with what they
 * printed, the files it changed, and the checks HELIX ran. A command and its result are two events and one entry.
 */
export type Level = ExecutionEvent["level"];
export type Progress = "running" | "passed" | "failed";
interface Base {
  /** Position of the first event, which never changes, so an entry keeps its place while it grows. */
  key: number;
  at: string;
}
export interface Step {
  label: string;
  failed: string | null;
}
export type StoryItem =
  | (Base & { kind: "message"; text: string })
  | (Base & {
      kind: "command";
      command: string;
      state: Progress;
      /** Null when the agent did not report one. */
      exitCode: number | null;
      durationMs: number | null;
      output: string;
    })
  | (Base & { kind: "steps"; steps: Step[] })
  | (Base & { kind: "edits"; paths: string[] })
  | (Base & {
      kind: "check";
      name: string;
      command: string;
      state: Progress;
      exitCode: number | null;
      durationMs: number | null;
      output: string;
    })
  | (Base & { kind: "output"; text: string; level: Level })
  | (Base & { kind: "state" | "error" | "usage" | "review"; title: string; detail: string | null; level: Level });
export type StoryKind = StoryItem["kind"];

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const number = (value: unknown): number | null => (typeof value === "number" ? value : null);
const whole = (event: ExecutionEvent) => event.detail ?? event.title;
const EDIT_TOOL = /^(edit|multiedit|write|notebookedit|delete|applypatch)$/i;

type Growing<K extends StoryKind> = Extract<StoryItem, { kind: K }>;

export function tellStory(events: readonly ExecutionEvent[]): StoryItem[] {
  const story: StoryItem[] = [];
  const calls = new Map<string, Growing<"command"> | Step>();
  const checks = new Map<string, Growing<"check">>();
  const printed = new Map<Growing<"check">, string[]>();
  const last = <K extends StoryKind>(kind: K): Growing<K> | null => {
    const item = story.at(-1);
    return item?.kind === kind ? (item as Growing<K>) : null;
  };

  for (const event of events) {
    const base = { key: event.seq, at: event.at };
    const { data } = event;
    const callId = text(data.callId);
    const finished = data.phase === "finished";
    switch (event.kind) {
      case "message":
        story.push({ ...base, kind: "message", text: whole(event) });
        break;

      case "command": {
        const open = callId ? calls.get(callId) : undefined;
        const command: Growing<"command"> =
          open && "command" in open
            ? open
            : {
                ...base,
                kind: "command",
                command: text(data.target) ?? event.title,
                state: "running",
                exitCode: null,
                durationMs: null,
                output: "",
              };
        if (command !== open) story.push(command);
        if (finished) {
          command.exitCode = number(data.exitCode);
          command.durationMs = number(data.durationMs);
          command.output = event.detail?.trimEnd() ?? "";
          command.state = data.ok === false || (command.exitCode ?? 0) !== 0 ? "failed" : "passed";
        } else if (callId) calls.set(callId, command);
        break;
      }

      case "tool": {
        const open = callId ? calls.get(callId) : undefined;
        if (finished) {
          const why = whole(event);
          if (open && "label" in open) open.failed = why;
          else story.push({ ...base, kind: "steps", steps: [{ label: event.title, failed: why }] });
          break;
        }
        const step: Step = { label: event.title, failed: null };
        const group = last("steps");
        if (group) group.steps.push(step);
        else story.push({ ...base, kind: "steps", steps: [step] });
        if (callId) calls.set(callId, step);
        break;
      }

      case "file": {
        const path = text(data.path) ?? event.title;
        // The call that made the edit says the same with fewer words.
        const before = last("steps");
        const call = before?.steps.at(-1);
        if (
          before &&
          call &&
          !call.failed &&
          EDIT_TOOL.test(call.label.split(" ")[0] ?? "") &&
          call.label.endsWith(path)
        ) {
          before.steps.pop();
          if (before.steps.length === 0) story.pop();
        }
        const group = last("edits");
        if (!group) story.push({ ...base, kind: "edits", paths: [path] });
        else if (!group.paths.includes(path)) group.paths.push(path);
        break;
      }

      case "check": {
        const id = `${data.check}|${data.where ?? ""}|${data.command}`;
        const started = data.phase === "started" || !checks.has(id);
        if (started) {
          const command = text(data.command) ?? "";
          const name = event.title.endsWith(`: ${command}`) ? event.title.slice(0, -command.length - 2) : event.title;
          const check: Growing<"check"> = {
            ...base,
            kind: "check",
            name,
            command,
            state: "running",
            exitCode: null,
            durationMs: null,
            output: "",
          };
          checks.set(id, check);
          printed.set(check, []);
          story.push(check);
        }
        const check = checks.get(id) as Growing<"check">;
        if (data.phase === "output") printed.get(check)?.push(whole(event));
        else if (finished) {
          check.exitCode = number(data.exitCode);
          check.durationMs = number(data.durationMs);
          check.state = check.exitCode === 0 ? "passed" : "failed";
        }
        break;
      }

      case "log": {
        const group = last("output");
        if (group && group.level === event.level && group.text.length < MAX_BLOCK) group.text += `\n${whole(event)}`;
        else story.push({ ...base, kind: "output", text: whole(event), level: event.level });
        break;
      }

      case "usage":
        // Numbers that still grow are for HELIX's own count. The run shows them, and the story tells the last ones.
        if (data.interim === true) break;
        story.push({ ...base, kind: "usage", title: event.title, detail: event.detail, level: event.level });
        break;

      default:
        story.push({ ...base, kind: event.kind, title: event.title, detail: event.detail, level: event.level });
    }
  }
  for (const [check, lines] of printed) check.output = lines.join("\n").trimEnd();
  return story;
}
/** Raw output is cut into blocks of this size, so that one entry never becomes most of the page. */
const MAX_BLOCK = 24_000;

/* ── Narrowing it down ── */

export const STORY_FILTERS = [
  { id: "all", label: "Everything", kinds: null },
  { id: "messages", label: "Messages", kinds: ["message", "review"] },
  { id: "commands", label: "Commands", kinds: ["command"] },
  { id: "edits", label: "Edits", kinds: ["edits"] },
  { id: "checks", label: "HELIX's checks", kinds: ["check"] },
  { id: "problems", label: "Problems", kinds: null },
] as const satisfies readonly { id: string; label: string; kinds: readonly StoryKind[] | null }[];
export type StoryFilter = (typeof STORY_FILTERS)[number]["id"];

export function isProblem(item: StoryItem): boolean {
  switch (item.kind) {
    case "command":
    case "check":
      return item.state === "failed";
    case "steps":
      return item.steps.some((step) => step.failed !== null);
    case "message":
    case "edits":
      return false;
    default:
      return item.level === "warn" || item.level === "error";
  }
}
export function inFilter(item: StoryItem, filter: StoryFilter): boolean {
  if (filter === "all") return true;
  if (filter === "problems") return isProblem(item);
  const kinds: readonly StoryKind[] | null = STORY_FILTERS.find((each) => each.id === filter)?.kinds ?? null;
  return kinds?.includes(item.kind) ?? true;
}
export function storyText(item: StoryItem): string {
  switch (item.kind) {
    case "message":
    case "output":
      return item.text;
    case "command":
      return `${item.command}\n${item.output}`;
    case "check":
      return `${item.name}\n${item.command}\n${item.output}`;
    case "steps":
      return item.steps.map((step) => `${step.label}\n${step.failed ?? ""}`).join("\n");
    case "edits":
      return item.paths.join("\n");
    default:
      return `${item.title}\n${item.detail ?? ""}`;
  }
}

/* ── Output ── */

/** "pass 3", "# fail 0" or "Tests: 12 passed", however the line starts. */
const COUNT = /^\W*(?:tests?|pass(?:ed)?|fail(?:ed|ures?)?)[\s:]+\d+\b/i;
/**
 * Where the last lines of a summary begin that say how many tests passed. Some test runners print more numbers after
 * them. Null when the output does not end with such a summary.
 */
function summaryStart(lines: readonly string[], max: number): number | null {
  const start = Math.max(lines.findLastIndex((line) => line.trim() === "") + 1, lines.length - 12);
  const counts = (from: number) => lines.slice(from, from + max).filter((line) => COUNT.test(line)).length;
  let [best, most] = [lines.length - max, counts(lines.length - max)];
  for (let from = best - 1; from >= start; from--) if (counts(from) > most) [best, most] = [from, counts(from)];
  return most > 0 ? best : null;
}

/**
 * The part of an output worth showing before someone asks for all of it: its end, where results stand. With a search,
 * the lines around the first match.
 */
export function outputExcerpt(output: string, max: number, needle = ""): { text: string; hidden: number } {
  const lines = output.split("\n");
  if (lines.length <= max + 1) return { text: output, hidden: 0 };
  const found = needle ? lines.findIndex((line) => line.toLowerCase().includes(needle.toLowerCase())) : -1;
  const from =
    found < 0
      ? (summaryStart(lines, max) ?? lines.length - max)
      : Math.max(0, Math.min(lines.length - max, found - Math.floor(max / 2)));
  return { text: lines.slice(from, from + max).join("\n"), hidden: lines.length - max };
}
