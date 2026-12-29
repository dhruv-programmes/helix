import type { CapturedDiagnostic, FeedbackSubmission } from "@helix/contracts";
import { fill, type HelixStrings } from "../strings.ts";
import type { Snapshot } from "../types.ts";
import type { H } from "./dom.ts";

type Group = "sentConsole" | "sentNetwork" | "sentActivity" | "sentErrors" | "sentContext";

const GROUP_OF: Record<CapturedDiagnostic["kind"], Group> = {
  console: "sentConsole",
  network: "sentNetwork",
  interaction: "sentActivity",
  navigation: "sentActivity",
  exception: "sentErrors",
};
const GROUPS: Group[] = ["sentErrors", "sentConsole", "sentNetwork", "sentActivity", "sentContext"];

const listed = (...parts: (string | null | undefined)[]) => parts.filter((part) => part).join(", ");

interface DisclosureOptions {
  h: H;
  strings: HelixStrings;
  /** Builds the report exactly as sending it now would. */
  preview: () => { payload: FeedbackSubmission; parts: string[] };
}

/** "What will be sent": the page details, a switch for each kind of diagnostics, and the raw data. */
export function createDisclosure({ h, strings, preview }: DisclosureOptions) {
  const removed = new Set<Group>();
  const raw = h("pre", { tabindex: 0, "aria-label": strings.sentRaw });
  const rawDetails = h("details", { ontoggle: () => refresh() }, h("summary", {}, strings.sentRaw), raw);
  const content = h("div");
  const onToggle = () => {
    refresh();
    // It opens below the edge of the panel, where nobody would notice it.
    if (element.open) element.scrollIntoView();
  };
  const element = h("details", { ontoggle: onToggle }, h("summary", {}, strings.whatIsSent), content);
  let snapshot: Snapshot | null = null;

  const entries = (): [Group, CapturedDiagnostic][] => {
    if (!snapshot) return [];
    const known = snapshot.diagnostics.map((item): [Group, CapturedDiagnostic] => [GROUP_OF[item.kind], item]);
    return snapshot.context ? [...known, ["sentContext", snapshot.context]] : known;
  };

  /** Only does work while someone is looking. */
  function refresh() {
    if (!element.open || !rawDetails.open) return;
    const { payload, parts } = preview();
    raw.textContent = [JSON.stringify(payload, null, 2), ...parts].join("\n\n");
  }

  function show(next: Snapshot) {
    snapshot = next;
    const { environment: env, user } = next;
    const facts: [string, string][] = [
      [strings.sentPage, env.url ?? ""],
      [strings.sentDevice, listed(env.browser, env.os, env.device, env.viewport, env.locale)],
      [strings.sentVersion, listed(env.environment, env.release)],
      [strings.sentUser, listed(user?.name, user?.email, user?.id, user?.company, user?.plan)],
    ];
    const counts = new Map<Group, number>();
    for (const [group] of entries()) counts.set(group, (counts.get(group) ?? 0) + 1);
    const switches = GROUPS.filter((group) => counts.has(group)).map((group) =>
      h(
        "label",
        { class: "check" },
        h("input", {
          type: "checkbox",
          name: group,
          checked: !removed.has(group),
          onchange: (event: Event) => {
            if ((event.target as HTMLInputElement).checked) removed.delete(group);
            else removed.add(group);
            refresh();
          },
        }),
        h("span", {}, fill(strings[group], { count: counts.get(group) ?? 0 })),
      ),
    );
    content.replaceChildren(
      h(
        "dl",
        {},
        ...facts.filter(([, value]) => value).flatMap(([name, value]) => [h("dt", {}, name), h("dd", {}, value)]),
      ),
      ...(switches.length > 0 ? [h("fieldset", {}, h("legend", {}, strings.sentInclude), ...switches)] : []),
      rawDetails,
    );
    refresh();
  }

  return {
    element,
    show,
    refresh,
    /** What the person left switched on. */
    diagnostics: () =>
      entries()
        .filter(([group]) => !removed.has(group))
        .map(([, item]) => item),
    reset: () => removed.clear(),
  };
}
