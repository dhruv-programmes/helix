import type { FileLink } from "@helix/contracts";
import { create } from "zustand";
import { toast } from "@/components/ui/toast.tsx";
import { ApiError, api } from "@/lib/api.ts";
import { acceptable, type Incoming, isPicture, linkTo, MAX_FILES } from "@/lib/files.ts";
import { bytes } from "@/lib/format.ts";
import { randomId } from "@/lib/random-id.ts";
import { uploadFile } from "@/lib/upload.ts";
import { keepUnfinished, onForget, readUnfinished } from "./unfinished.ts";

/**
 * The files next to a text that is being written, in "trays". A tray has the name its unfinished text is kept under. It
 * lives here and not in the field, so that uploads go on when somebody looks at another page and comes back.
 */
export interface TrayFile {
  key: string;
  name: string;
  /** For people: "182 KB". */
  note: string;
  isImage: boolean;
  /** The picture on this computer, which can be shown before it is uploaded. */
  local: string | null;
  state: "waiting" | "uploading" | "stored" | "failed";
  /** From 0 to 1. */
  progress: number;
  problem: string | null;
  link: FileLink | null;
  /** Uploaded for this text, so nothing else needs it when it is taken out. */
  isNew: boolean;
}

const NONE: TrayFile[] = [];
const useTrays = create<Record<string, TrayFile[]>>()(() => ({}));
/** What an upload needs, by the key of its file. */
const work = new Map<string, { tray: string; file: File; stop: AbortController; isOffline: boolean }>();

/* ── Reading ── */

const fromLink = (link: FileLink, isNew: boolean): TrayFile => ({
  key: link.id,
  name: link.name,
  note: link.note,
  isImage: link.isImage,
  local: null,
  state: "stored",
  progress: 1,
  problem: null,
  link,
  isNew,
});
/** Files that were stored before the page was reloaded. The same list as long as the same text is kept. */
const restored = new Map<string, { raw: string; files: TrayFile[] }>();
function restore(name: string): TrayFile[] {
  const raw = readUnfinished(`${name}.files`);
  if (!raw) return NONE;
  const known = restored.get(name);
  if (known?.raw === raw) return known.files;
  let files = NONE;
  try {
    files = (JSON.parse(raw) as (FileLink & { isNew: boolean })[]).map(({ isNew, ...link }) => fromLink(link, isNew));
  } catch {
    // Written by an older version. The text is still there.
  }
  restored.set(name, { raw, files });
  return files;
}
export const trayOf = (name: string): TrayFile[] => useTrays.getState()[name] ?? restore(name);
export const useTray = (name: string): TrayFile[] => useTrays((trays) => trays[name] ?? restore(name));

/* ── Changing ── */

function set(name: string, files: TrayFile[]): void {
  useTrays.setState({ [name]: files });
  const stored = files.flatMap(({ link, isNew }) => (link ? [{ ...link, isNew }] : []));
  keepUnfinished(`${name}.files`, stored.length > 0 ? JSON.stringify(stored) : "");
}
function patch(key: string, change: Partial<TrayFile>): void {
  const name = work.get(key)?.tray;
  if (name)
    set(
      name,
      trayOf(name).map((file) => (file.key === key ? { ...file, ...change } : file)),
    );
}
function drop({ key, local }: TrayFile): void {
  work.get(key)?.stop.abort();
  work.delete(key);
  if (local) URL.revokeObjectURL(local);
}
/** Deletes a file nobody will use. When that fails the server does it a few days later. */
export const discardFile = (id: string) => void api("files.discard", { params: { id } }).catch(() => {});

export function attach(name: string, incoming: Incoming): void {
  const { files, problem } = acceptable(incoming, MAX_FILES - trayOf(name).length);
  if (problem) toast({ tone: "error", message: "Not everything was attached", detail: problem });
  if (files.length === 0) return;
  const added = files.map((file): TrayFile => {
    const isImage = isPicture(file.type);
    const key = randomId();
    work.set(key, { tray: name, file, stop: new AbortController(), isOffline: false });
    return {
      key,
      name: file.name,
      note: bytes(file.size),
      isImage,
      local: isImage ? URL.createObjectURL(file) : null,
      state: "waiting",
      progress: 0,
      problem: null,
      link: null,
      isNew: true,
    };
  });
  set(name, [...trayOf(name), ...added]);
  for (const { key } of added) void upload(key);
}

async function upload(key: string): Promise<void> {
  const job = work.get(key);
  if (!job) return;
  try {
    const stored = await uploadFile("draft", job.file, {
      kind: "file",
      onStart: () => patch(key, { state: "uploading", progress: 0, problem: null }),
      onProgress: (progress) => patch(key, { progress }),
      signal: job.stop.signal,
    });
    // Taken out in the last moment.
    if (!work.has(key)) return discardFile(stored.id);
    const link = linkTo(stored);
    patch(key, { state: "stored", progress: 1, link, name: link.name, note: link.note, isImage: link.isImage });
    work.delete(key);
    say(`${link.name} is attached`);
  } catch (error) {
    if (!work.has(key)) return;
    job.isOffline = error instanceof ApiError && error.code === "offline";
    patch(key, { state: "failed", problem: error instanceof Error ? error.message : "The file could not be stored." });
  }
}

export function tryAgain(key: string): void {
  patch(key, { state: "waiting", problem: null });
  void upload(key);
}
export function takeAway(name: string, key: string): void {
  const file = trayOf(name).find((each) => each.key === key);
  if (!file) return;
  drop(file);
  if (file.link && file.isNew) discardFile(file.link.id);
  set(
    name,
    trayOf(name).filter((each) => each.key !== key),
  );
  say(`${file.name} is removed`);
}
/** Takes everything out, for a text its writer lets go. If it was waiting to be sent, it is not sent any more. */
export function emptyTray(name: string): void {
  setWaiting(name, false);
  for (const file of trayOf(name)) {
    drop(file);
    if (file.link && file.isNew) discardFile(file.link.id);
  }
  set(name, []);
}
/** Files that are part of a text already, when it is opened to be changed. */
export const fillTray = (name: string, links: readonly FileLink[]): void =>
  set(
    name,
    links.map((link) => fromLink(link, false)),
  );

/* ── Sending ── */

const isBusy = ({ state }: TrayFile) => state === "waiting" || state === "uploading";

export interface Taken {
  links: FileLink[];
  /** Call one of these: the server took the text, or refused it. */
  done: () => void;
  putBack: () => void;
}
/**
 * Hands over the files of a tray to go with its text, and leaves it empty. Null when a file could not be stored: it
 * stays, with the reason next to it.
 */
export async function takeFiles(name: string): Promise<Taken | null> {
  if (trayOf(name).some(isBusy)) {
    setWaiting(name, true);
    await untilStored(name);
    if (!isWaitingToSend(name)) return null;
    setWaiting(name, false);
  }
  return takeStored(name);
}
/** Kept here, so that a field somebody comes back to knows that its text is already on its way. */
const useWaiting = create<Record<string, true>>()(() => ({}));
export const useIsWaiting = (name: string) => useWaiting((waiting) => waiting[name] ?? false);
export const isWaitingToSend = (name: string) => useWaiting.getState()[name] ?? false;
const setWaiting = (name: string, is: boolean) => {
  const { [name]: _, ...others } = useWaiting.getState();
  useWaiting.setState(is ? { ...others, [name]: true } : others, true);
};
/** The same at once, for a tray where nothing is on its way. */
export function takeStored(name: string): Taken | null {
  const files = trayOf(name);
  const failed = files.filter((file) => file.state === "failed");
  if (failed.length > 0) {
    toast({
      tone: "error",
      message: "Not sent yet",
      detail: `${failed.map((file) => file.name).join(", ")} could not be attached. Try again, or remove it.`,
    });
    return null;
  }
  if (files.length > 0) set(name, []);
  return {
    links: files.flatMap((file) => file.link ?? []),
    done: () => files.forEach(drop),
    putBack: () => {
      // Somebody may have opened the text again already, with the same files.
      const others = trayOf(name).filter(({ link }) => !link || !files.some((file) => file.link?.id === link.id));
      if (files.length > 0) set(name, [...files, ...others]);
    },
  };
}
export const isUploading = (files: readonly TrayFile[]) => files.some(isBusy);
const untilStored = (name: string) =>
  new Promise<void>((resolve) => {
    const look = () => {
      if (isWaitingToSend(name) && trayOf(name).some(isBusy)) return;
      for (const stop of stops) stop();
      resolve();
    };
    const stops = [useTrays.subscribe(look), useWaiting.subscribe(look)];
  });

/* ── Telling people who cannot see it ── */

export const useSaid = create<{ text: string }>()(() => ({ text: "" }));
export const say = (text: string) => useSaid.setState({ text });

/* ── */

onForget(() => {
  for (const files of Object.values(useTrays.getState())) for (const file of files) drop(file);
  useTrays.setState({}, true);
  useWaiting.setState({}, true);
  restored.clear();
});
if (typeof window !== "undefined") {
  window.addEventListener("online", () => {
    for (const [key, job] of work) if (job.isOffline) tryAgain(key);
  });
  // What is not stored yet, or could not be, is only in this tab.
  window.addEventListener("beforeunload", (event) => {
    if (work.size > 0) event.preventDefault();
  });
}
