import { guard, type Report } from "../guard.ts";
import { addStyles, createButton, createDom, icon, trapTab } from "../ui/dom.ts";
import {
  createHistory,
  type Drawing,
  EMPTY_DRAWING,
  type Point,
  paint,
  type Rect,
  rectBetween,
  type Shape,
  strokeWidth,
} from "./drawing.ts";
import { context2d, createCanvas, decodeImage, exportImage, flatten, grabFrame, thumbnail } from "./image.ts";
import { EDITOR_STRINGS, type EditorStrings } from "./strings.ts";
import { EDITOR_CSS } from "./styles.ts";

const TOOLS = {
  arrow: ["toolArrow", "M4 16 16 4M8 4h8v8"],
  box: ["toolBox", "M4 5h12v10H4z"],
  pen: ["toolPen", "M4 16l1-4 8.5-8.5 3 3L8 15l-4 1Z"],
  text: ["toolText", "M5 5h10M10 5v11"],
  redact: ["toolRedact", "M4 7h12v6H4zM6 7v6M9 7v6M12 7v6"],
  crop: ["toolCrop", "M6 2v12h12M2 6h12v12"],
} as const;
type Tool = keyof typeof TOOLS;

const COLORS = { red: "#e5342b", yellow: "#ffc53d", blue: "#2f6fed", black: "#000000", white: "#ffffff" } as const;
/** Smaller drags, in screen pixels, are slips of the hand. */
const MIN_DRAG = 4;

export interface EditedImage {
  /** Flat and ready to send. */
  blob: Blob;
  /** A small picture for the list. A canvas, because blob: images may be against the page's security policy. */
  preview: HTMLCanvasElement;
  /** Kept in this page only, to open the editor again with the same marks. */
  image: HTMLCanvasElement;
  drawing: Drawing;
}

export interface EditorOptions {
  root: ShadowRoot;
  frame: HTMLElement;
  strings: Partial<EditorStrings>;
  nonce: string | undefined;
  /** The picture has been taken or read. From here on the widget may show again. */
  onImage: () => void;
  report: Report;
}
/** A shared screen to take one frame from, a file, or an earlier result to continue with. */
export type ImageSource = MediaStream | Blob | EditedImage;

const styled = new WeakSet<ShadowRoot>();

/** Resolves with the finished picture, or null when the person cancels. Rejects when there is no picture. */
export async function openEditor(source: ImageSource, options: EditorOptions): Promise<EditedImage | null> {
  if ("drawing" in source) {
    options.onImage();
    return edit(source.image, source.drawing, options);
  }
  const image = source instanceof Blob ? await decodeImage(source) : await grabFrame(source);
  options.onImage();
  return edit(image, EMPTY_DRAWING, options);
}

function edit(image: HTMLCanvasElement, drawing: Drawing, options: EditorOptions): Promise<EditedImage | null> {
  const { root, frame, nonce, report } = options;
  const text = { ...EDITOR_STRINGS, ...options.strings };
  const h = createDom(report);
  if (!styled.has(root)) {
    addStyles(root, EDITOR_CSS, nonce);
    styled.add(root);
  }

  return new Promise((resolve) => {
    const history = createHistory(drawing);
    const full: Rect = { x: 0, y: 0, w: image.width, h: image.height };
    let tool: Tool = "arrow";
    let color: string = COLORS.red;
    let from: Point | null = null;
    let draft: Shape | null = null;
    let cropDraft: Rect | null = null;
    /** Where the keyboard pointer is. Null until an arrow key is used. */
    let cursor: Point | null = null;
    let textInput: HTMLInputElement | null = null;

    const canvas = createCanvas(image.width, image.height);
    canvas.tabIndex = 0;
    canvas.setAttribute("role", "application");
    canvas.setAttribute("aria-label", text.editorCanvas);
    const ctx = context2d(canvas);

    const view = (): Rect => (tool === "crop" ? full : (history.current().crop ?? full));

    function render() {
      const { shapes, crop } = history.current();
      const area = view();
      if (canvas.width !== area.w || canvas.height !== area.h) Object.assign(canvas, { width: area.w, height: area.h });
      paint(ctx, image, { shapes: draft ? [...shapes, draft] : shapes, crop: area });
      const kept = tool === "crop" ? (cropDraft ?? crop) : null;
      if (kept) {
        ctx.fillStyle = "rgb(0 0 0 / 60%)";
        ctx.fillRect(0, 0, full.w, kept.y);
        ctx.fillRect(0, kept.y + kept.h, full.w, full.h);
        ctx.fillRect(0, kept.y, kept.x, kept.h);
        ctx.fillRect(kept.x + kept.w, kept.y, full.w, kept.h);
      }
      if (cursor) paintCursor(cursor.x - area.x, cursor.y - area.y);
      undo.setAttribute("aria-disabled", String(!history.canUndo()));
      redo.setAttribute("aria-disabled", String(!history.canRedo()));
    }

    function paintCursor(x: number, y: number) {
      const size = strokeWidth(image) * 4;
      for (const [style, width] of [
        ["#ffffff", 3],
        ["#000000", 1],
      ] as const) {
        ctx.strokeStyle = style;
        ctx.lineWidth = (strokeWidth(image) / 2) * width;
        ctx.beginPath();
        ctx.moveTo(x - size, y);
        ctx.lineTo(x + size, y);
        ctx.moveTo(x, y - size);
        ctx.lineTo(x, y + size);
        ctx.stroke();
      }
    }

    /** Screen pixels per image pixel. */
    const scale = () => (canvas.getBoundingClientRect().width || canvas.width) / canvas.width;
    const toImage = (event: MouseEvent): Point => {
      const bounds = canvas.getBoundingClientRect();
      const area = view();
      return {
        x: area.x + (event.clientX - bounds.left) / scale(),
        y: area.y + (event.clientY - bounds.top) / scale(),
      };
    };

    const add = (shape: Shape) => {
      const { shapes, crop } = history.current();
      history.push({ shapes: [...shapes, shape], crop });
    };

    function begin(point: Point) {
      commitText();
      if (tool === "text") return askForText(point);
      from = point;
      move(point);
    }

    function move(point: Point) {
      if (!from) return;
      if (tool === "arrow") draft = { tool, from, to: point, color };
      if (tool === "box") draft = { tool, rect: rectBetween(from, point, image), color };
      if (tool === "redact") draft = { tool, rect: rectBetween(from, point, image) };
      if (tool === "pen") draft = { tool, points: [...(draft?.tool === "pen" ? draft.points : []), point], color };
      if (tool === "crop") cropDraft = rectBetween(from, point, image);
      render();
    }

    function end(point: Point) {
      if (!from) return;
      move(point);
      const slip = Math.hypot(point.x - from.x, point.y - from.y) * scale() < MIN_DRAG;
      // A freehand mark may end where it began, so only a single dot counts as a slip.
      const keep = draft?.tool === "pen" ? draft.points.length > 2 : !slip;
      if (keep && draft) add(draft);
      if (keep && cropDraft) history.push({ ...history.current(), crop: cropDraft });
      cancelDraft();
    }

    function cancelDraft() {
      from = null;
      draft = null;
      cropDraft = null;
      render();
    }

    function askForText(point: Point) {
      const area = view();
      const bounds = canvas.getBoundingClientRect();
      const stageBounds = stage.getBoundingClientRect();
      const input = h("input", {
        type: "text",
        maxlength: 200,
        "aria-label": text.textInput,
        autocomplete: "off",
        onkeydown: (event: KeyboardEvent) => {
          if (event.key !== "Enter" && event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") input.value = "";
          commitText();
          canvas.focus();
        },
        onblur: () => commitText(),
      });
      input.dataset.x = String(point.x);
      input.dataset.y = String(point.y);
      input.style.left = `${bounds.left - stageBounds.left + (point.x - area.x) * scale()}px`;
      input.style.top = `${bounds.top - stageBounds.top + (point.y - area.y) * scale()}px`;
      textInput = input;
      stage.append(input);
      input.focus();
    }

    function commitText() {
      const input = textInput;
      if (!input) return;
      // Cleared first: removing a focused input fires blur, which calls this again.
      textInput = null;
      const value = input.value.trim();
      const at = { x: Number(input.dataset.x), y: Number(input.dataset.y) };
      input.remove();
      if (value) add({ tool: "text", at, text: value, color });
      render();
    }

    const step = (go: () => void) => {
      commitText();
      cancelDraft();
      go();
      render();
    };

    const canvasEvents: Record<string, (event: never) => void> = {
      pointerdown: (event: PointerEvent) => {
        if (!event.isPrimary || event.button !== 0) return;
        // Keeps the focus where begin() puts it, which matters for the text tool.
        event.preventDefault();
        cursor = null;
        canvas.focus();
        canvas.setPointerCapture(event.pointerId);
        begin(toImage(event));
      },
      pointermove: (event: PointerEvent) => {
        if (event.isPrimary) move(toImage(event));
      },
      pointerup: (event: PointerEvent) => {
        if (event.isPrimary) end(toImage(event));
      },
      pointercancel: () => cancelDraft(),
      keydown: (event: KeyboardEvent) => {
        const area = view();
        const pixels = event.shiftKey ? 1 : 12;
        const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
        const isEnter = event.key === "Enter" || event.key === " ";
        if (!direction && !isEnter) return;
        event.preventDefault();
        cursor ??= { x: area.x + area.w / 2, y: area.y + area.h / 2 };
        if (direction) {
          const [dx = 0, dy = 0] = direction;
          cursor = {
            x: Math.min(area.x + area.w, Math.max(area.x, cursor.x + (dx * pixels) / scale())),
            y: Math.min(area.y + area.h, Math.max(area.y, cursor.y + (dy * pixels) / scale())),
          };
          if (from) move(cursor);
          else render();
        } else if (from) end(cursor);
        else begin(cursor);
      },
    };
    for (const [type, handler] of Object.entries(canvasEvents)) {
      canvas.addEventListener(type, guard(report, handler as (event: Event) => void));
    }

    const choice = (name: string, value: string, checked: boolean, content: HTMLElement, choose: () => void) =>
      h("label", { class: "pick" }, h("input", { type: "radio", name, value, checked, onchange: choose }), content);

    const tools = (Object.keys(TOOLS) as Tool[]).map((name) => {
      const [label, path] = TOOLS[name];
      return choice("helix-tool", name, name === tool, h("span", {}, icon(path), text[label]), () => {
        commitText();
        tool = name;
        cancelDraft();
      });
    });
    const colors = (Object.keys(COLORS) as (keyof typeof COLORS)[]).map((name) => {
      const dot = h("i");
      dot.style.backgroundColor = COLORS[name];
      const label = h("span", { class: "swatch", title: text[name] }, dot, h("b", { class: "sr" }, text[name]));
      return choice("helix-color", name, COLORS[name] === color, label, () => {
        color = COLORS[name];
      });
    });
    const undo = createButton(h, {}, () => step(history.undo), text.undo);
    const redo = createButton(h, {}, () => step(history.redo), text.redo);
    const status = h("span", { class: "status", role: "status", "data-tone": "error" });
    const stage = h("div", { class: "stage" }, canvas);

    let finished = false;
    const finish = (result: EditedImage | null) => {
      finished = true;
      editor.remove();
      resolve(result);
    };
    const done = async () => {
      commitText();
      if (finished) return;
      const result = history.current();
      try {
        const flat = flatten(image, result);
        const blob = await exportImage(flat);
        finish({ blob, preview: thumbnail(flat), image, drawing: result });
      } catch (error) {
        report(error);
        status.textContent = text.editorFailed;
      }
    };

    const editor = h(
      "div",
      {
        class: "editor",
        role: "dialog",
        "aria-modal": "true",
        "aria-label": text.editorTitle,
        onkeydown: (event: KeyboardEvent) => {
          trapTab(editor, event);
          const command = (event.ctrlKey || event.metaKey) && event.target !== textInput;
          if (command && event.key.toLowerCase() === "z") {
            event.preventDefault();
            step(event.shiftKey ? history.redo : history.undo);
          } else if (command && event.key.toLowerCase() === "y") {
            event.preventDefault();
            step(history.redo);
          } else if (event.key === "Escape") {
            event.preventDefault();
            if (from) cancelDraft();
            else finish(null);
          }
        },
      },
      h(
        "div",
        { class: "bar" },
        h("div", { class: "group", role: "radiogroup", "aria-label": text.editorTools }, ...tools),
        h("div", { class: "group", role: "radiogroup", "aria-label": text.colors }, ...colors),
        h("div", { class: "group" }, undo, redo),
      ),
      stage,
      h(
        "div",
        { class: "bar" },
        status,
        createButton(h, { class: "plain" }, () => finish(null), text.editorCancel),
        createButton(h, { class: "primary" }, done, text.editorDone),
      ),
    );
    frame.append(editor);
    render();
    editor.querySelector("input")?.focus();
  });
}
