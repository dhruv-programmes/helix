import { afterEach, describe, expect, it, vi } from "vitest";
import { createHistory, type Drawing, EMPTY_DRAWING, rectBetween, type Shape } from "../src/editor/drawing.ts";
import { type EditedImage, openEditor } from "../src/editor/editor.ts";
import { exportImage, flatten } from "../src/editor/image.ts";
import { press, settle } from "./helpers.ts";

type Rgba = [number, number, number, number];

/** A canvas with real pixels and just enough of a 2D context to paint images and rectangles. */
class PixelCanvas {
  pixels = new Uint8ClampedArray();
  constructor(
    public width: number,
    public height: number,
  ) {
    this.pixels = new Uint8ClampedArray(width * height * 4);
  }
  at(x: number, y: number): Rgba {
    return [...this.pixels.slice((y * this.width + x) * 4, (y * this.width + x) * 4 + 4)] as Rgba;
  }
  set(x: number, y: number, color: Rgba) {
    if (x >= 0 && y >= 0 && x < this.width && y < this.height) this.pixels.set(color, (y * this.width + x) * 4);
  }
  getContext() {
    let origin = { x: 0, y: 0 };
    const saved: (typeof origin)[] = [];
    const nothing = () => {};
    const ctx = {
      fillStyle: "#000000",
      save: () => saved.push({ ...origin }),
      restore: () => {
        origin = saved.pop() ?? { x: 0, y: 0 };
      },
      translate: (x: number, y: number) => {
        origin = { x: origin.x + x, y: origin.y + y };
      },
      fillRect: (x: number, y: number, w: number, h: number) => {
        const color: Rgba = [1, 3, 5]
          .map((i) => Number.parseInt(ctx.fillStyle.slice(i, i + 2), 16))
          .concat(255) as Rgba;
        // A fractional edge would blend with what is underneath, so painting has to use whole pixels.
        for (const value of [x, y, w, h]) expect(Number.isInteger(value)).toBe(true);
        for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(origin.x + x + i, origin.y + y + j, color);
      },
      drawImage: (image: PixelCanvas, x: number, y: number, w = image.width, h = image.height) => {
        for (let j = 0; j < h; j++)
          for (let i = 0; i < w; i++) {
            const source = image.at(Math.floor((i * image.width) / w), Math.floor((j * image.height) / h));
            this.set(origin.x + x + i, origin.y + y + j, source);
          }
      },
      ...{ beginPath: nothing, moveTo: nothing, lineTo: nothing, closePath: nothing, stroke: nothing, fill: nothing },
      ...{ strokeRect: nothing, strokeText: nothing, fillText: nothing },
    };
    return ctx;
  }
  toBlob(done: (blob: Blob) => void, type: string) {
    done(new Blob([this.pixels], { type }));
  }
}
const create = ((width: number, height: number) =>
  new PixelCanvas(Math.round(width), Math.round(height))) as unknown as (w: number, h: number) => HTMLCanvasElement;
const pixels = (canvas: HTMLCanvasElement) => canvas as unknown as PixelCanvas;

const SECRET: Rgba = [200, 30, 60, 255];
const PLAIN: Rgba = [240, 240, 240, 255];
const BLACK: Rgba = [0, 0, 0, 255];
const isSecret = (color: Rgba) => color.join() === SECRET.join();

/** 40x20 with a "secret" block at 10,5 of 12x6. */
function picture(): HTMLCanvasElement {
  const canvas = new PixelCanvas(40, 20);
  for (let y = 0; y < 20; y++)
    for (let x = 0; x < 40; x++) canvas.set(x, y, x >= 10 && x < 22 && y >= 5 && y < 11 ? SECRET : PLAIN);
  return canvas as unknown as HTMLCanvasElement;
}
const redaction = (image: HTMLCanvasElement): Shape => ({
  tool: "redact",
  rect: rectBetween({ x: 21.4, y: 10.3 }, { x: 10.2, y: 5.6 }, image),
});
const count = (canvas: PixelCanvas, test: (color: Rgba) => boolean) => {
  let total = 0;
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) if (test(canvas.at(x, y))) total++;
  return total;
};

describe("blacking out", () => {
  it("destroys every pixel it covers and no others", () => {
    const image = picture();
    expect(count(pixels(image), isSecret)).toBe(72);
    const flat = pixels(flatten(image, { shapes: [redaction(image)], crop: null }, create));
    expect(count(flat, isSecret)).toBe(0);
    expect(count(flat, (color) => color.join() === BLACK.join())).toBe(72);
    expect(flat.at(9, 5)).toEqual(PLAIN);
    expect(flat.at(22, 10)).toEqual(PLAIN);
  });

  it("leaves no trace in the exported bytes, also after cropping and scaling down", async () => {
    const image = picture();
    const drawing: Drawing = { shapes: [redaction(image)], crop: { x: 4, y: 2, w: 30, h: 16 } };
    const flat = flatten(image, drawing, create);
    for (const limit of [10_000, 900]) {
      const blob = await exportImage(flat, limit, create);
      expect(blob.size).toBeLessThanOrEqual(limit);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const found = Array.from({ length: bytes.length / 4 }, (_, i) => [...bytes.slice(i * 4, i * 4 + 4)] as Rgba);
      expect(found.some(isSecret)).toBe(false);
      expect(found.some((color) => color.join() === BLACK.join())).toBe(true);
    }
  });

  it("keeps nothing outside the crop", () => {
    const flat = pixels(flatten(picture(), { shapes: [], crop: { x: 22, y: 0, w: 18, h: 20 } }, create));
    expect([flat.width, flat.height, count(flat, isSecret)]).toEqual([18, 20, 0]);
  });
});

it("clamps rectangles to the image", () => {
  const image = { width: 40, height: 20 };
  expect(rectBetween({ x: -5, y: 30 }, { x: 60, y: 4.5 }, image)).toEqual({ x: 0, y: 4, w: 40, h: 16 });
});

it("undoes and redoes, and forgets the redone branch after a new mark", () => {
  const history = createHistory(EMPTY_DRAWING);
  const mark = (text: string): Drawing => ({
    shapes: [{ tool: "text", at: { x: 0, y: 0 }, text, color: "#000000" }],
    crop: null,
  });
  history.push(mark("a"));
  history.push(mark("b"));
  history.undo();
  expect([history.current(), history.canRedo()]).toEqual([mark("a"), true]);
  history.push(mark("c"));
  history.redo();
  expect([history.current(), history.canRedo()]).toEqual([mark("c"), false]);
  for (let i = 0; i < 5; i++) history.undo();
  expect([history.current(), history.canUndo()]).toEqual([EMPTY_DRAWING, false]);
});

describe("the editor", () => {
  const nativeCreate = document.createElement.bind(document);
  /** Real <canvas> elements, painted by the pixel context above. */
  function open(source?: EditedImage) {
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const element = nativeCreate(tag);
      if (tag !== "canvas") return element;
      let backing = new PixelCanvas(1, 1);
      const canvas = element as HTMLCanvasElement;
      const resize = () => {
        backing = new PixelCanvas(canvas.width, canvas.height);
      };
      let [width, height] = [1, 1];
      Object.defineProperties(canvas, {
        width: {
          get: () => width,
          set(value: number) {
            width = value;
            resize();
          },
        },
        height: {
          get: () => height,
          set(value: number) {
            height = value;
            resize();
          },
        },
        at: { value: (x: number, y: number) => backing.at(x, y) },
        getContext: { value: () => backing.getContext() },
        toBlob: { value: (done: (blob: Blob) => void, type: string) => backing.toBlob(done, type) },
        setPointerCapture: { value: () => {} },
      });
      return canvas;
    }) as typeof document.createElement);
    const image = picture();
    const root = nativeCreate("div").attachShadow({ mode: "open" });
    const frame = nativeCreate("div");
    root.append(frame);
    document.body.append(root.host);
    const report = vi.fn();
    const result = openEditor(source ?? { image, drawing: EMPTY_DRAWING, blob: new Blob(), preview: image }, {
      root,
      frame,
      strings: { toolRedact: "Hide" },
      nonce: undefined,
      onImage: () => {},
      report,
    });
    const canvas = frame.querySelector<HTMLCanvasElement>(".stage canvas")!;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: canvas.width, height: canvas.height }) as DOMRect;
    const pointer = (type: string, clientX: number, clientY: number) =>
      canvas.dispatchEvent(new PointerEvent(type, { clientX, clientY, isPrimary: true, button: 0, bubbles: true }));
    return {
      result,
      frame,
      canvas,
      report,
      choose: (value: string) => frame.querySelector<HTMLInputElement>(`input[value=${value}]`)!.click(),
      drag(from: [number, number], to: [number, number]) {
        pointer("pointerdown", ...from);
        pointer("pointermove", ...to);
        pointer("pointerup", ...to);
      },
      button: (label: string) => [...frame.querySelectorAll("button")].find((b) => b.textContent === label)!,
    };
  }
  afterEach(() => document.body.replaceChildren());

  it("turns a drag into a redaction that is part of the result", async () => {
    const editor = open();
    expect(editor.frame.textContent).toContain("Hide");
    editor.choose("redact");
    editor.drag([10, 5], [22, 11]);
    editor.drag([30, 15], [31, 15]);
    editor.button("Use screenshot").click();
    const result = await editor.result;
    expect(result?.drawing.shapes).toEqual([{ tool: "redact", rect: { x: 10, y: 5, w: 12, h: 6 } }]);
    const bytes = new Uint8Array(await result!.blob.arrayBuffer());
    expect(Array.from({ length: bytes.length / 4 }, (_, i) => bytes[i * 4]).includes(SECRET[0])).toBe(false);
    expect(editor.frame.querySelector(".editor")).toBeNull();
    expect(editor.report).not.toHaveBeenCalled();
  });

  it("works with the keyboard alone", async () => {
    const editor = open();
    editor.choose("box");
    editor.canvas.focus();
    press(editor.canvas, "ArrowLeft");
    press(editor.canvas, "Enter");
    press(editor.canvas, "ArrowRight");
    press(editor.canvas, "ArrowDown", { shiftKey: true });
    press(editor.canvas, "Enter");
    press(editor.canvas, "z", { ctrlKey: true });
    press(editor.canvas, "z", { ctrlKey: true, shiftKey: true });
    editor.button("Use screenshot").click();
    const result = await editor.result;
    expect(result?.drawing.shapes).toMatchObject([{ tool: "box", rect: { x: 8, y: 10, w: 12, h: 1 } }]);
  });

  it("adds text and cancels with Escape", async () => {
    const editor = open();
    editor.choose("text");
    editor.drag([5, 5], [5, 5]);
    const input = editor.frame.querySelector<HTMLInputElement>(".stage input")!;
    input.value = "Here";
    press(input, "Enter");
    expect(editor.frame.querySelector(".stage input")).toBeNull();
    expect(editor.button("Undo").getAttribute("aria-disabled")).toBe("false");
    press(editor.canvas, "Escape");
    expect(await editor.result).toBeNull();
    await settle();
  });
});
