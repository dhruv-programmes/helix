import type { CapturedDiagnostic } from "@helix/contracts";
import { closestComposed } from "../composed.ts";
import { WIDGET_ATTRIBUTE } from "../constants.ts";
import { cleanups, listen, type Report } from "../guard.ts";
import { patch } from "../patch.ts";
import type { Privacy } from "../privacy.ts";
import { clip, redactText, stripUrl } from "../redact.ts";
import type { Ring } from "./ring.ts";

interface ActivityOptions {
  ring: Ring<CapturedDiagnostic>;
  privacy: Privacy;
  report: Report;
}

const INTERACTIVE =
  'a[href],button,input,select,textarea,summary,label,[role="button"],[role="link"],[role="tab"],[role^="menuitem"],[role="switch"],[role="checkbox"]';
const EDITABLE = '[contenteditable],[role="textbox"]';
const FIELD = `input,select,textarea,${EDITABLE}`;

const ROLES: Record<string, string> = { a: "link", select: "dropdown", textarea: "text field" };

function roleOf(element: Element): string {
  if (element instanceof HTMLInputElement) {
    if (["submit", "button", "reset", "image"].includes(element.type)) return "button";
    return ["checkbox", "radio"].includes(element.type) ? element.type : `${element.type} field`;
  }
  if (element.matches(EDITABLE)) return "text field";
  return element.getAttribute("role") ?? ROLES[element.localName] ?? element.localName;
}

/** The visible name of a control. Fields are named by their label: what is typed in them is never read. */
function nameOf(element: Element): string {
  // The label of a radio button is what the person chose. An option of a list is not in INTERACTIVE for that reason.
  if ((((element as HTMLLabelElement).control ?? element) as HTMLInputElement).type === "radio") return "";
  const label = element.getAttribute("aria-label");
  if (label) return label;
  if (element instanceof HTMLInputElement && roleOf(element) === "button") return element.value;
  if (element.matches(FIELD)) {
    const labels = (element as HTMLInputElement).labels;
    return labels?.[0]?.textContent || element.getAttribute("placeholder") || element.getAttribute("name") || "";
  }
  return element.matches(INTERACTIVE) ? (element.textContent ?? "") : "";
}

/** Describes what was used, such as `button "Pay now"`. Null when the element may not be recorded at all. */
export function describeElement(
  target: Element,
  privacy: Privacy,
): { message: string; data: Record<string, unknown> } | null {
  if (closestComposed(target, privacy.blockSelector)) return null;
  // Inside an editor even a link is something the person wrote.
  const element = closestComposed(target, EDITABLE) ?? target.closest(INTERACTIVE) ?? target;
  const role = roleOf(element);
  const testId = element.getAttribute("data-testid");
  const data = { element: element.localName, ...(element.id && { id: element.id }), ...(testId && { testId }) };
  // A label can wrap a masked field and the other way round, so both directions count.
  const masked =
    privacy.maskAll || closestComposed(target, privacy.maskSelector) || element.querySelector(privacy.maskSelector);
  if (masked) return { message: `${role} (text hidden)`, data };
  const name = clip(redactText(nameOf(element).replace(/\s+/g, " ").trim(), 200), 60);
  return { message: name ? `${role} "${name}"` : element.id ? `${role} #${element.id}` : role, data };
}

const VERBS = { click: "Clicked", change: "Changed", submit: "Submitted" } as const;

/** Records clicks, changed fields, submitted forms and navigation. */
export function startActivity({ ring, privacy, report }: ActivityOptions): () => void {
  const stop = cleanups(report);

  for (const type of Object.keys(VERBS) as (keyof typeof VERBS)[]) {
    const record = (event: Event) => {
      const target = event.composedPath()[0];
      if (!(target instanceof Element)) return;
      if (event.composedPath().some((node) => node instanceof Element && node.hasAttribute(WIDGET_ATTRIBUTE))) return;
      const described = describeElement(target, privacy);
      if (!described) return;
      ring.push({
        kind: "interaction",
        level: "info",
        message: `${VERBS[type]} ${described.message}`,
        data: { type, ...described.data },
        at: Date.now(),
      });
    };
    stop.add(listen(document, type, report, record, { capture: true, passive: true }));
  }

  let current = "";
  const navigated = () => {
    const url = stripUrl(location.href, privacy.keepQueryParams);
    if (url === current) return;
    ring.push({
      kind: "navigation",
      level: "info",
      message: `${current ? "Went to" : "Opened"} ${url}`,
      data: { from: current || null, to: url },
      at: Date.now(),
    });
    current = url;
  };
  navigated();
  for (const method of ["pushState", "replaceState"] as const) {
    stop.add(
      patch(history, method, (call) => {
        const result = call();
        try {
          navigated();
        } catch (error) {
          report(error);
        }
        return result;
      }),
    );
  }
  stop.add(listen(window, "popstate", report, navigated));
  stop.add(listen(window, "hashchange", report, navigated));
  return stop.run;
}
