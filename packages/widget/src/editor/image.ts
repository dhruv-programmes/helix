import { INGEST_LIMITS } from "../constants.ts";
import { type Drawing, paint } from "./drawing.ts";

/** More detail than any report needs, and a size every browser can draw. */
const MAX_SIDE = 4096;

type CreateCanvas = (width: number, height: number) => HTMLCanvasElement;

export const createCanvas: CreateCanvas = (width, height) => {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
};

export function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser cannot draw images");
  return ctx;
}

function resized(source: HTMLCanvasElement, scale: number, create: CreateCanvas): HTMLCanvasElement {
  if (scale >= 1) return source;
  const canvas = create(source.width * scale, source.height * scale);
  const ctx = context2d(canvas);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Takes one frame and ends the sharing at once. */
export async function grabFrame(stream: MediaStream): Promise<HTMLCanvasElement> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  try {
    await video.play();
    // The first frame may still show the browser's own sharing prompt or our panel, so wait for a later one.
    await new Promise<void>((resolve) => {
      if (video.requestVideoFrameCallback) {
        // A page that does not change may never produce a second frame.
        const fallback = setTimeout(resolve, 400);
        video.requestVideoFrameCallback(() =>
          video.requestVideoFrameCallback(() => {
            clearTimeout(fallback);
            resolve();
          }),
        );
      } else setTimeout(resolve, 200);
    });
    const canvas = createCanvas(video.videoWidth, video.videoHeight);
    context2d(canvas).drawImage(video, 0, 0);
    return resized(canvas, MAX_SIDE / Math.max(canvas.width, canvas.height), createCanvas);
  } finally {
    video.srcObject = null;
    for (const track of stream.getTracks()) track.stop();
  }
}

/** Decodes a picked or pasted image. Drawing it again also drops its metadata, such as where a photo was taken. */
export async function decodeImage(file: Blob): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = createCanvas(bitmap.width * scale, bitmap.height * scale);
    context2d(canvas).drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    bitmap.close();
  }
}

/** One flat picture: marks and redactions become its pixels, and nothing outside the crop is kept. */
export function flatten(
  image: HTMLCanvasElement,
  drawing: Drawing,
  create: CreateCanvas = createCanvas,
): HTMLCanvasElement {
  const { w, h } = drawing.crop ?? { w: image.width, h: image.height };
  const canvas = create(w, h);
  paint(context2d(canvas), image, drawing);
  return canvas;
}

export function thumbnail(flat: HTMLCanvasElement): HTMLCanvasElement {
  const canvas = createCanvas(112, 72);
  const scale = Math.max(canvas.width / flat.width, canvas.height / flat.height);
  context2d(canvas).drawImage(flat, 0, 0, flat.width * scale, flat.height * scale);
  canvas.setAttribute("aria-hidden", "true");
  return canvas;
}

const encode = (canvas: HTMLCanvasElement, type: string) =>
  new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The image could not be saved"))), type, 0.9);
  });

/**
 * WebP, or PNG in browsers that cannot write WebP, made smaller until it fits the upload limit. Takes a picture
 * that is already flat, so pixels under a redaction never take part in the scaling.
 */
export async function exportImage(
  flat: HTMLCanvasElement,
  maxBytes: number = INGEST_LIMITS.screenshotBytes,
  create: CreateCanvas = createCanvas,
): Promise<Blob> {
  let scale = 1;
  for (;;) {
    const blob = await encode(resized(flat, scale, create), "image/webp");
    if (blob.size <= maxBytes) return blob;
    scale *= Math.min(0.85, Math.sqrt(maxBytes / blob.size));
    if (scale * Math.max(flat.width, flat.height) < 16) throw new Error("The image could not be made small enough");
  }
}
