import type { HelixStrings } from "../strings.ts";
import type { PublicConfig } from "../types.ts";
import type { H } from "./dom.ts";

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export interface Field {
  row: HTMLElement;
  control: Control;
  /** Shows a message next to the field, or removes it. */
  setProblem(message: string | null): void;
}

let nextId = 0;

interface FieldParts {
  label: HTMLElement;
  control: Control;
  required: boolean;
  help?: string;
  /** What to place in the row when the control sits inside something larger. */
  box?: HTMLElement;
}

/** Label, control and room for a problem, connected for screen readers. */
export function createField(h: H, { label, control, required, help, box }: FieldParts): Field {
  const id = `helix-${++nextId}`;
  control.id = id;
  if (required) control.setAttribute("aria-required", "true");
  const isCheckbox = control instanceof HTMLInputElement && control.type === "checkbox";
  const note = help ? h("span", { class: "note", id: `${id}-help` }, help) : null;
  const problem = h("span", { class: "problem", id: `${id}-problem`, hidden: true });
  if (!isCheckbox) label.setAttribute("for", id);
  if (isCheckbox) label.prepend(control);
  const row = isCheckbox
    ? h("div", {}, label, problem)
    : h("div", { class: "field" }, label, box ?? control, note, problem);
  const describe = (withProblem: boolean) => {
    const ids = [note?.id, withProblem && problem.id].filter(Boolean).join(" ");
    if (ids) control.setAttribute("aria-describedby", ids);
    else control.removeAttribute("aria-describedby");
  };
  describe(false);
  return {
    row,
    control,
    setProblem(message) {
      problem.textContent = message;
      problem.hidden = !message;
      if (message) control.setAttribute("aria-invalid", "true");
      else control.removeAttribute("aria-invalid");
      describe(Boolean(message));
    },
  };
}

export function optionalLabel(h: H, strings: HelixStrings, text: string, required: boolean): HTMLLabelElement {
  return h("label", {}, text, !required && h("span", { class: "note" }, ` (${strings.optional})`));
}

/** The fields an administrator added in HELIX. */
export function createCustomFields(h: H, strings: HelixStrings, fields: PublicConfig["customFields"]) {
  const items = fields.map((definition) => {
    const { key, label, type, options, required } = definition;
    const name = `helix-${key}`;
    if (type === "checkbox") {
      const text = h("label", { class: "check" }, h("span", {}, label));
      return { definition, field: createField(h, { label: text, control: h("input", { type, name }), required }) };
    }
    const control =
      type === "select"
        ? h(
            "select",
            { name },
            h("option", { value: "" }, strings.choose),
            ...options.map((option) => h("option", { value: option }, option)),
          )
        : h("input", { type: "text", name, maxlength: 2000, autocomplete: "off" });
    const text = optionalLabel(h, strings, label, required);
    return { definition, field: createField(h, { label: text, control, required }) };
  });

  const answer = (control: Control) =>
    control instanceof HTMLInputElement && control.type === "checkbox" ? control.checked : control.value.trim();

  return {
    items,
    /** Fields left empty are not sent. */
    read: (): Record<string, string | boolean> =>
      Object.fromEntries(
        items.map(({ definition, field }) => [definition.key, answer(field.control)]).filter(([, value]) => value),
      ),
    write(values: Record<string, string | boolean>) {
      for (const { definition, field } of items) {
        const { control } = field;
        const value = values[definition.key];
        if (control instanceof HTMLInputElement && control.type === "checkbox") control.checked = value === true;
        else control.value = typeof value === "string" ? value : "";
      }
    },
  };
}
