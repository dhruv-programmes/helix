/* Reading the stack trace of an error. It is a text from a browser or a server, in the format of its engine. */

export interface Frame {
  /** The line as it came. */
  raw: string;
  /** Null for code without a name, such as an arrow function. */
  name: string | null;
  /** Where the file is, without the origin: "/assets/checkout/pay.js". Null when the engine does not say. */
  path: string | null;
  line: number | null;
  column: number | null;
  /** Written by the people who own the application, as opposed to a library, the browser or Node.js. */
  own: boolean;
}
export interface Trace {
  /** What stands before the first frame, normally the type and the message again. */
  head: string;
  frames: Frame[];
}

/** The API leaves the same places out when it names where an error starts. Here "vendor" bundles count as well. */
const NOT_OWN = /node_modules|-extension:|^node:|<anonymous>|\[native code\]|\[as |^native$|[/\\]vendors?[/\\.~-]/;

/** "https://shop.test/assets/a.js:48:31" in its parts. */
function readPlace(place: string): Pick<Frame, "path" | "line" | "column"> {
  const match = /^(.*?)(?::(\d+))?(?::(\d+))?$/.exec(place);
  const file = match?.[1] ?? place;
  const known = file !== "" && !/^(?:<anonymous>|native|\[native code\]|index \d+)$/.test(file);
  return {
    path: known ? file.replace(/^[a-z][\w+.-]*:\/\/[^/]*(?=\/)/i, "").replace(/[?#].*$/, "") || file : null,
    line: match?.[2] ? Number(match[2]) : null,
    column: match?.[3] ? Number(match[3]) : null,
  };
}

function readFrame(line: string): Frame | null {
  const raw = line.trim();
  // V8: "at name (place)", "at async name (place)", "at place".
  const named = /^at (?:async )?(.+?) \((.*)\)$/.exec(raw);
  const bare = named ? null : /^at (?:async )?(\S+)$/.exec(raw);
  // Firefox and Safari: "name@place", "@place", and "name@[native code]".
  const other = named || bare ? null : /^([^@]*)@(\S+:\d+|\[native code\])$/.exec(raw);
  const place = named?.[2] ?? bare?.[1] ?? other?.[2];
  if (place === undefined) return null;
  const name = named?.[1] ?? (other?.[1] || null);
  return { raw, name, ...readPlace(place), own: !NOT_OWN.test(place) };
}

export function readTrace(stack: string): Trace {
  const lines = stack.slice(0, 200_000).split(/\r?\n/);
  const first = lines.findIndex((line) => readFrame(line) !== null);
  if (first < 0) return { head: stack.trim(), frames: [] };
  const frames = lines.slice(first).flatMap((line): Frame[] => {
    if (!line.trim()) return [];
    // "Caused by: ..." and anything else an engine adds is kept, so nothing goes missing without a word.
    return [
      readFrame(line) ?? { raw: line.trim(), name: line.trim(), path: null, line: null, column: null, own: true },
    ];
  });
  return { head: lines.slice(0, first).join("\n").trim(), frames };
}

export type Section = { own: true; frame: Frame } | { own: false; frames: Frame[] };
/** Joins neighbouring library frames into one line that can be opened. One alone takes no more room than the line. */
export function foldLibraries(frames: readonly Frame[]): Section[] {
  // With nothing of their own in it, the library frames are all there is to read.
  if (!frames.some((frame) => frame.own)) return frames.map((frame) => ({ own: true, frame }));
  const sections: Section[] = [];
  for (const frame of frames) {
    const last = sections.at(-1);
    if (frame.own) sections.push({ own: true, frame });
    else if (last && !last.own) last.frames.push(frame);
    else sections.push({ own: false, frames: [frame] });
  }
  return sections;
}

/** "react-dom" for "/node_modules/.pnpm/react-dom@19/node_modules/react-dom/cjs/x.js". */
export function libraryOf(frame: Frame): string | null {
  if (/^node:|^\(?node:/.test(frame.path ?? "")) return "Node.js";
  const inModules = /.*node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(frame.path ?? "");
  if (inModules?.[1]) return inModules[1];
  if (/-extension:/.test(frame.raw)) return "a browser extension";
  if (frame.path === null) return "the browser";
  return (
    frame.path
      .split("/")
      .at(-1)
      ?.replace(/(?:\.min)?\.\w+$/, "") || null
  );
}
/** "react-dom and Node.js", for the folded line. */
export function librariesOf(frames: readonly Frame[]): string {
  const names = [...new Set(frames.flatMap((frame) => libraryOf(frame) ?? []))];
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} and others`;
}

/** "TypeError: x is undefined" in its two parts. Not every message starts with a type. */
export function splitTitle(title: string): { type: string | null; message: string } {
  const match = /^((?:[A-Z][\w$]*\.)*[A-Z][\w$]*): (.+)$/s.exec(title);
  return match?.[1] && match[2] ? { type: match[1], message: match[2] } : { type: null, message: title };
}
