export interface Point {
  x: number;
  y: number;
}
export interface Rect extends Point {
  w: number;
  h: number;
}

/** Everything in image pixels, so marks stay in place whatever size the editor is shown at. */
export type Shape =
  | { tool: "arrow"; from: Point; to: Point; color: string }
  | { tool: "box"; rect: Rect; color: string }
  | { tool: "pen"; points: readonly Point[]; color: string }
  | { tool: "text"; at: Point; text: string; color: string }
  | { tool: "redact"; rect: Rect };

export interface Drawing {
  shapes: readonly Shape[];
  /** The visible part of the image. Null means all of it. */
  crop: Rect | null;
}
export const EMPTY_DRAWING: Drawing = { shapes: [], crop: null };

export const REDACTION_COLOR = "#000000";

/** The parts of a 2D context that painting needs, so tests can supply their own pixels. */
export type Painter = Pick<
  CanvasRenderingContext2D,
  | "drawImage"
  | "fillRect"
  | "strokeRect"
  | "beginPath"
  | "moveTo"
  | "lineTo"
  | "closePath"
  | "stroke"
  | "fill"
  | "strokeText"
  | "fillText"
  | "save"
  | "restore"
  | "translate"
  | "fillStyle"
  | "strokeStyle"
  | "lineWidth"
  | "lineCap"
  | "lineJoin"
  | "font"
  | "textBaseline"
>;

/** The smallest whole-pixel rectangle around two corners, kept inside the image. */
export function rectBetween(a: Point, b: Point, image: { width: number; height: number }): Rect {
  const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));
  const x = Math.floor(clamp(Math.min(a.x, b.x), image.width));
  const y = Math.floor(clamp(Math.min(a.y, b.y), image.height));
  return {
    x,
    y,
    w: Math.ceil(clamp(Math.max(a.x, b.x), image.width)) - x,
    h: Math.ceil(clamp(Math.max(a.y, b.y), image.height)) - y,
  };
}

/** Line and text sizes follow the image, so marks look the same on a phone and on a 4K screen. */
export const strokeWidth = (image: { width: number; height: number }) =>
  Math.max(2, Math.round(Math.max(image.width, image.height) / 320));
function paintArrow(ctx: Painter, from: Point, to: Point, width: number) {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const head = Math.min(width * 5, Math.hypot(to.x - from.x, to.y - from.y));
  const corner = (turn: number) => ({
    x: to.x - head * Math.cos(angle + turn),
    y: to.y - head * Math.sin(angle + turn),
  });
  const [left, right] = [corner(-0.5), corner(0.5)];
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x - head * 0.6 * Math.cos(angle), to.y - head * 0.6 * Math.sin(angle));
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(left.x, left.y);
  ctx.lineTo(right.x, right.y);
  ctx.closePath();
  ctx.fill();
}

export function paintShape(ctx: Painter, shape: Shape, width: number): void {
  ctx.save();
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (shape.tool === "redact") {
    // Solid and on whole pixels: nothing of what was underneath is blended in or left at the edges.
    ctx.fillStyle = REDACTION_COLOR;
    ctx.fillRect(shape.rect.x, shape.rect.y, shape.rect.w, shape.rect.h);
  } else {
    ctx.strokeStyle = shape.color;
    ctx.fillStyle = shape.color;
    if (shape.tool === "arrow") paintArrow(ctx, shape.from, shape.to, width);
    if (shape.tool === "box") ctx.strokeRect(shape.rect.x, shape.rect.y, shape.rect.w, shape.rect.h);
    if (shape.tool === "pen") {
      ctx.beginPath();
      shape.points.forEach((point, index) => {
        if (index === 0) ctx.moveTo(point.x, point.y);
        ctx.lineTo(point.x, point.y);
      });
      ctx.stroke();
    }
    if (shape.tool === "text") {
      ctx.font = `600 ${width * 6}px system-ui, sans-serif`;
      ctx.textBaseline = "top";
      // An outline keeps the text readable on any part of a screenshot.
      ctx.strokeStyle = shape.color === "#ffffff" ? "#000000" : "#ffffff";
      ctx.strokeText(shape.text, shape.at.x, shape.at.y);
      ctx.fillText(shape.text, shape.at.x, shape.at.y);
    }
  }
  ctx.restore();
}

/** Paints the visible part of the image and its marks, in the order they were made. */
export function paint(
  ctx: Painter,
  image: CanvasImageSource & { width: number; height: number },
  drawing: Drawing,
): void {
  const { x, y } = drawing.crop ?? { x: 0, y: 0 };
  const width = strokeWidth(image);
  ctx.save();
  ctx.translate(-x, -y);
  ctx.drawImage(image, 0, 0);
  for (const shape of drawing.shapes) paintShape(ctx, shape, width);
  ctx.restore();
}

export function createHistory(initial: Drawing) {
  let states = [initial];
  let index = 0;
  return {
    current: () => states[index] as Drawing,
    push(next: Drawing) {
      states = [...states.slice(0, index + 1), next];
      index++;
    },
    undo: () => {
      index = Math.max(0, index - 1);
    },
    redo: () => {
      index = Math.min(states.length - 1, index + 1);
    },
    canUndo: () => index > 0,
    canRedo: () => index < states.length - 1,
  };
}
