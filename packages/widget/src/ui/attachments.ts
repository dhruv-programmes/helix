import { INGEST_LIMITS } from "../constants.ts";
import type { EditedImage } from "../editor/editor.ts";
import { fill, type HelixStrings } from "../strings.ts";
import { createButton, formatBytes, type H, icon } from "./dom.ts";

export const CROSS = "M5 5l10 10M15 5 5 15";
const PENCIL = "M4 16l1-4 8.5-8.5 3 3L8 15l-4 1Z";

interface AttachmentsOptions {
  h: H;
  strings: HelixStrings;
  onEdit: (current: EditedImage) => unknown;
  onChange: () => void;
  onProblem: (message: string) => void;
}

/** The list of files and the screenshot that will go with a report. */
export function createAttachments({ h, strings, onEdit, onChange, onProblem }: AttachmentsOptions) {
  const list = h("ul", { class: "files", hidden: true });
  let files: File[] = [];
  let screenshot: EditedImage | null = null;

  const removeButton = (label: string, remove: () => void) =>
    createButton(h, { "aria-label": label }, remove, icon(CROSS));

  function render() {
    const rows = files.map((file, index) =>
      h(
        "li",
        { class: "file" },
        h("span", { class: "name", title: file.name }, file.name),
        h("span", { class: "note" }, formatBytes(file.size)),
        removeButton(fill(strings.removeFile, { name: file.name }), () => {
          files.splice(index, 1);
          render();
          // The button that had the focus is gone. The next one takes over, so the keyboard stays in the list.
          const buttons = list.querySelectorAll<HTMLButtonElement>("li button");
          buttons[Math.min(index, buttons.length - 1)]?.focus();
        }),
      ),
    );
    if (screenshot) {
      const current = screenshot;
      rows.unshift(
        h(
          "li",
          { class: "file" },
          current.preview,
          h("span", { class: "name" }, strings.screenshotName),
          h("span", { class: "note" }, formatBytes(current.blob.size)),
          createButton(h, { "aria-label": strings.editScreenshot }, () => onEdit(current), icon(PENCIL)),
          removeButton(strings.removeScreenshot, () => setScreenshot(null)),
        ),
      );
    }
    list.replaceChildren(...rows);
    list.hidden = rows.length === 0;
    onChange();
  }

  function setScreenshot(next: EditedImage | null) {
    screenshot = next;
    render();
  }

  return {
    list,
    files: (): readonly File[] => files,
    screenshot: () => screenshot,
    setScreenshot,
    add(incoming: readonly File[]) {
      let problem: string | null = null;
      for (const file of incoming) {
        if (files.length >= INGEST_LIMITS.files) problem = fill(strings.tooManyFiles, { count: INGEST_LIMITS.files });
        else if (file.size > INGEST_LIMITS.fileBytes) {
          problem = fill(strings.fileTooLarge, { name: file.name, size: formatBytes(INGEST_LIMITS.fileBytes) });
        } else files.push(file);
      }
      render();
      if (problem) onProblem(problem);
    },
    clear() {
      files = [];
      screenshot = null;
      render();
    },
  };
}
