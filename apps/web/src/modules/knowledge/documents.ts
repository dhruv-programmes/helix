import { createId, type Document, type DocumentDetail, excerpt } from "@helix/contracts";
import { useSyncExternalStore } from "react";
import { create } from "zustand";
import { toast } from "@/components/ui/toast.tsx";
import { change, mutate } from "@/data/mutate.ts";
import { keyOf, queryClient } from "@/data/queries.ts";
import { store } from "@/data/store.ts";
import { catchUp, useSession } from "@/data/sync.ts";
import { ApiError, api, endpointUrl, workspaceHeader } from "@/lib/api.ts";
import { navigate } from "@/nav/router.ts";
import { DocumentSession, type Draft, type Port, type Saved, type SessionState, type Text } from "./session.ts";
import { buildShelves, orderAtEnd, type Place, planMove, type Shelf } from "./tree.ts";

/** What can be done with documents, and the ones that are open right now. */

export const nameOf = (title: string) => title.trim() || "Untitled";
const detailKey = (id: string) => keyOf("documents.get", { params: { id } });
const now = () => new Date().toISOString();
function whoIAm(): Document["updatedBy"] {
  const { me } = useSession.getState();
  return { type: "user", id: me?.userId ?? null, name: store.get("users", me?.userId)?.name ?? "You" };
}
export const currentShelves = (): Shelf[] => buildShelves(store.all("documents"), store.all("projects"));

/** The same person can have a document open in two windows. */
export const whoChanged = (by: Document["updatedBy"], me: string) =>
  by.type === "user" && by.id === me ? "You, in another window," : by.name;

/* ── Creating, moving, archiving ── */

export interface NewDocument {
  projectId?: string | null;
  parentId?: string | null;
  title?: string;
  icon?: string | null;
  body?: string;
  sortOrder?: number;
}
/** The document is there at once. Its text can be typed while the server is still storing it. */
function newDocument(input: NewDocument = {}): string {
  const id = createId("document");
  const parentId = input.parentId ?? null;
  const projectId = input.projectId ?? store.get("documents", parentId)?.projectId ?? null;
  const at = now();
  const body = input.body ?? "";
  const row: Document = {
    id,
    projectId,
    parentId,
    title: input.title ?? "",
    icon: input.icon ?? null,
    excerpt: excerpt(body),
    sortOrder: input.sortOrder ?? orderAtEnd(currentShelves(), projectId, parentId),
    updatedBy: whoIAm(),
    archivedAt: null,
    createdAt: at,
    updatedAt: at,
  };
  queryClient.setQueryData<DocumentDetail>(detailKey(id), { ...row, body, version: 1 });
  const { title, icon, sortOrder } = row;
  // Its own edit, and not the request's, so the document does not blink away between two attempts.
  const placeholder = `create:${id}`;
  store.addOptimistic(placeholder, [{ collection: "documents", id, change: row }]);
  const request = { body: { id, projectId, parentId, title, icon, body, sortOrder } };
  const send = (): Promise<void> =>
    mutate(
      "documents.create",
      request,
      // Changes nothing, but makes later changes to this document wait for it.
      { optimistic: [{ collection: "documents", id, change: {} }], failure: null },
    ).then(
      () => void catchUp().finally(() => store.settle(placeholder)),
      (error: unknown) => {
        // Someone may be writing in it already, so it is not given up while the server is away.
        if (isUnreachable(error)) return send();
        store.settle(placeholder);
        queryClient.removeQueries({ queryKey: detailKey(id) });
        toast({
          tone: "error",
          message: "Could not create the document",
          detail: error instanceof Error ? error.message : undefined,
        });
      },
    );
  const created = send().finally(() => {
    useCreating.setState(({ [id]: _done, ...others }) => others, true);
    retryOffline(sessions.get(id));
  });
  useCreating.setState({ [id]: created });
  return id;
}
/** Documents the server does not know yet. Asking it about them would only give errors. */
const useCreating = create<Record<string, Promise<void>>>()(() => ({}));
export const useIsCreating = (id: string) => useCreating((creating) => id in creating);
const CREATE_PATIENCE = 3000;
/** Waits for a new document to be stored. False when that takes so long that the server must be away. */
async function isStored(id: string): Promise<boolean> {
  const creating = useCreating.getState()[id];
  if (!creating) return true;
  return Promise.race([
    creating.then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), CREATE_PATIENCE)),
  ]);
}
const isUnreachable = (error: unknown) =>
  error instanceof ApiError && (error.code === "offline" || error.status >= 500);
/** Creates a document and puts the cursor in its title. */
export function openNewDocument(input: NewDocument = {}): void {
  navigate(`/knowledge/${newDocument(input)}`);
}

export function updateDocument(
  id: string,
  patch: Partial<Pick<Document, "icon" | "parentId" | "projectId" | "sortOrder">>,
  failure = `change ${nameOf(store.get("documents", id)?.title ?? "")}`,
): void {
  change(
    "documents.update",
    { params: { id }, body: patch },
    { optimistic: [{ collection: "documents", id, change: patch }], failure },
  );
}

/** `offerUndo` is for the mouse and for pickers. With the keyboard the opposite key is quicker. */
export function moveDocument(id: string, place: Place, offerUndo = false): void {
  const edits = planMove(currentShelves(), id, place);
  const before = store.get("documents", id);
  if (!before || edits.length === 0) return;
  const name = nameOf(before.title);
  const back = edits.flatMap((edit) => {
    const row = store.get("documents", edit.id);
    if (!row) return [];
    const { parentId, projectId, sortOrder } = row;
    return [{ id: edit.id, patch: { parentId, projectId, sortOrder } }];
  });
  for (const edit of edits) updateDocument(edit.id, edit.patch, `move ${name}`);
  if (!offerUndo) return;
  const into = nameOfPlace(place);
  const isElsewhere = before.parentId !== place.parentId || before.projectId !== place.projectId;
  toast({
    message: isElsewhere ? `${name} moved to ${into}` : `${name} moved`,
    action: {
      label: "Undo",
      run: () => {
        for (const edit of back) updateDocument(edit.id, edit.patch, `move ${name} back`);
      },
    },
  });
}
const nameOfPlace = ({ parentId, projectId }: Place): string => {
  const parent = store.get("documents", parentId);
  return parent ? nameOf(parent.title) : (store.get("projects", projectId)?.name ?? "Workspace");
};

const nestedIn = (id: string): string[] => {
  const ids = [id];
  for (let i = 0; i < ids.length; i++)
    for (const child of store.by("documents", "parentId", ids[i] as string))
      if (!ids.includes(child.id)) ids.push(child.id);
  return ids;
};
export function archiveDocument(id: string): void {
  const document = store.get("documents", id);
  if (!document || document.archivedAt) return;
  const at = now();
  const ids = nestedIn(id).filter((each) => !store.get("documents", each)?.archivedAt);
  change(
    "documents.update",
    { params: { id }, body: { archived: true } },
    {
      optimistic: ids.map((each) => ({ collection: "documents", id: each, change: { archivedAt: at } })),
      failure: `archive ${nameOf(document.title)}`,
      undo: {
        message: `${nameOf(document.title)} archived${ids.length > 1 ? `, with ${ids.length - 1} inside it` : ""}`,
        run: () => restoreDocument(id),
      },
    },
  );
}
export function restoreDocument(id: string): void {
  const document = store.get("documents", id);
  if (!document?.archivedAt) return;
  const { archivedAt, parentId } = document;
  // Its parent may still be archived. Then it comes back on its own.
  const parent = store.get("documents", parentId);
  const alone = parentId !== null && (!parent || parent.archivedAt !== null);
  change(
    "documents.update",
    { params: { id }, body: { archived: false, ...(alone ? { parentId: null } : {}) } },
    {
      optimistic: nestedIn(id)
        .filter((each) => store.get("documents", each)?.archivedAt === archivedAt)
        .map((each) => ({
          collection: "documents",
          id: each,
          change: { archivedAt: null, ...(each === id && alone ? { parentId: null } : {}) },
        })),
      failure: `restore ${nameOf(document.title)}`,
    },
  );
}

export async function duplicateDocument(id: string): Promise<void> {
  const document = store.get("documents", id);
  if (!document) return;
  try {
    const open = sessions.get(id)?.getState();
    const body = open?.body ?? (await readDetail(id)).body;
    const title = `${nameOf(open?.title ?? document.title)} (copy)`;
    const copy = newDocument({
      title,
      body,
      icon: document.icon,
      projectId: document.projectId,
      parentId: document.parentId,
      sortOrder: orderAfter(document),
    });
    navigate(`/knowledge/${copy}`);
  } catch (error) {
    toast({
      tone: "error",
      message: `Could not duplicate ${nameOf(document.title)}`,
      detail: error instanceof Error ? error.message : undefined,
    });
  }
}
/** Between a document and the next one in its list. */
function orderAfter(document: Document): number {
  const next = store
    .all("documents")
    .filter(
      (each) =>
        !each.archivedAt &&
        each.parentId === document.parentId &&
        each.projectId === document.projectId &&
        each.sortOrder > document.sortOrder,
    )
    .reduce((nearest, each) => Math.min(nearest, each.sortOrder), Number.POSITIVE_INFINITY);
  return Number.isFinite(next) ? (document.sortOrder + next) / 2 : document.sortOrder + 1024;
}

/* ── Text on this device ── */

const DRAFTS = "helix:document:";
/** Each window keeps its own copy, so two of them cannot overwrite each other's unsaved text. */
const windowId = Math.random().toString(36).slice(2, 10);
const MONTH = 30 * 24 * 60 * 60 * 1000;
interface StoredDraft extends Draft {
  keptAt: number;
}
const draftPrefix = (userId: string, id = "") => `${DRAFTS}${userId}:${id}`;

function storedDrafts(id = ""): { key: string; documentId: string; draft: StoredDraft }[] {
  const { me } = useSession.getState();
  if (!me) return [];
  const found: { key: string; documentId: string; draft: StoredDraft }[] = [];
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(draftPrefix(me.userId, id)) || key.endsWith(`:${windowId}`)) continue;
      try {
        const draft = JSON.parse(localStorage.getItem(key) ?? "") as StoredDraft;
        const documentId = key.slice(draftPrefix(me.userId).length).split(":")[0] ?? "";
        if (typeof draft.body === "string" && draft.base && Date.now() - draft.keptAt < MONTH)
          found.push({ key, documentId, draft });
        else localStorage.removeItem(key);
      } catch {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // Storage is blocked. Nothing was kept.
  }
  return found.sort((a, b) => a.draft.keptAt - b.draft.keptAt);
}
function keepDraft(userId: string, id: string, draft: Draft | null): boolean {
  const key = `${draftPrefix(userId, id)}:${windowId}`;
  try {
    if (!draft) {
      localStorage.removeItem(key);
      return true;
    }
    const store = (value: Draft) =>
      localStorage.setItem(key, JSON.stringify({ ...value, keptAt: Date.now() } satisfies StoredDraft));
    try {
      store(draft);
    } catch {
      store({ ...draft, sent: [] });
    }
    return true;
  } catch {
    return false;
  }
}

/** Unsaved text of everyone who used this browser, for when someone signs out. */
export function forgetDrafts(): void {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(DRAFTS)) localStorage.removeItem(key);
  } catch {
    // Storage is blocked. Nothing was kept.
  }
}

/* ── Open documents ── */

const sessions = new Map<string, DocumentSession>();
const holders = new Map<string, number>();
const useOpened = create<{ count: number }>()(() => ({ count: 0 }));

const savedFrom = (detail: DocumentDetail): Saved => ({
  title: detail.title,
  body: detail.body,
  version: detail.version,
  by: detail.updatedBy,
  at: detail.updatedAt,
});
const readDetail = async (id: string): Promise<DocumentDetail> => {
  const detail = await api("documents.get", { params: { id } });
  queryClient.setQueryData(detailKey(id), detail);
  return detail;
};

function portFor(id: string): Port {
  const userId = useSession.getState().me?.userId ?? "";
  return {
    send: async (patch, text) => {
      if (!(await isStored(id))) return { ok: false, reason: "offline" };
      const at = now();
      try {
        const detail = await mutate(
          "documents.update",
          { params: { id }, body: patch },
          {
            // A document created a moment ago elsewhere may not have arrived here yet.
            optimistic: store.get("documents", id)
              ? [
                  {
                    collection: "documents",
                    id,
                    change: { title: text.title, excerpt: excerpt(text.body), updatedBy: whoIAm(), updatedAt: at },
                  },
                ]
              : [],
            // The document says so itself, next to its title.
            failure: null,
          },
        );
        queryClient.setQueryData(detailKey(id), detail);
        return { ok: true, saved: savedFrom(detail) };
      } catch (error) {
        if (error instanceof ApiError && error.code === "stale") return { ok: false, reason: "stale" };
        if (isUnreachable(error)) return { ok: false, reason: "offline" };
        return { ok: false, reason: "refused", problem: error instanceof Error ? error.message : "" };
      }
    },
    latest: async () => savedFrom(await readDetail(id)),
    keep: (draft) => keepDraft(userId, id, draft),
  };
}

/** The session of a document whose text has arrived. Continues with text an earlier visit could not save. */
export function openSession(id: string, detail: DocumentDetail): DocumentSession {
  const open = sessions.get(id);
  if (open) {
    open.receive(savedFrom(detail));
    return open;
  }
  const session = new DocumentSession(savedFrom(detail), portFor(id));
  sessions.set(id, session);
  for (const { key, draft } of storedDrafts(id)) {
    session.restore(draft);
    // From now on this window keeps it. Without room for a second copy the first one stays.
    if (!session.isAtRisk()) localStorage.removeItem(key);
  }
  useOpened.setState(({ count }) => ({ count: count + 1 }));
  return session;
}
/** Keeps a session while something shows it, and saves when the last one goes. */
export function holdSession(id: string): () => void {
  holders.set(id, (holders.get(id) ?? 0) + 1);
  return () => {
    const left = (holders.get(id) ?? 1) - 1;
    if (left > 0) holders.set(id, left);
    else holders.delete(id);
    const session = sessions.get(id);
    if (left > 0 || !session) return;
    void session.flush().then(() => closeIfDone(id, session));
  };
}
/** An unsaved session stays, and goes on trying, until the server has its text. */
function closeIfDone(id: string, session: DocumentSession): void {
  if (holders.has(id) || sessions.get(id) !== session) return;
  if (session.isSaved) {
    sessions.delete(id);
    return;
  }
  const stop = session.subscribe(() => {
    if (holders.has(id)) stop();
    else if (session.isSaved) {
      stop();
      if (sessions.get(id) === session) sessions.delete(id);
    }
  });
}
export const getSession = (id: string) => sessions.get(id) ?? null;

const nothing = () => () => {};
/** The open session of a document, if there is one. Follows it being opened. */
function useSessionOf(id: string): DocumentSession | null {
  return useSyncExternalStore(
    useOpened.subscribe,
    () => sessions.get(id) ?? null,
    () => null,
  );
}
export function useOpenSession(id: string): { session: DocumentSession; state: SessionState } | null {
  const session = useSessionOf(id);
  const state = useSyncExternalStore(
    session?.subscribe ?? nothing,
    () => session?.getState() ?? null,
    () => null,
  );
  return session && state ? { session, state } : null;
}
/** The title as it is being typed. The rest of HELIX follows when it is saved. */
export function useDocumentTitle(id: string, stored: string): string {
  const session = useSessionOf(id);
  return useSyncExternalStore(
    session?.subscribe ?? nothing,
    () => session?.getState().title ?? stored,
    () => stored,
  );
}
/** The same, outside of rendering. */
export function currentText(id: string): Text | null {
  const state = sessions.get(id)?.getState();
  return state ? { title: state.title, body: state.body } : null;
}
export function renameDocument(id: string, title: string): void {
  const session = sessions.get(id);
  if (session) {
    session.edit({ title });
    void session.flush();
    return;
  }
  const before = store.get("documents", id);
  if (!before || before.title === title) return;
  change(
    "documents.update",
    { params: { id }, body: { title } },
    {
      optimistic: [{ collection: "documents", id, change: { title, updatedAt: now(), updatedBy: whoIAm() } }],
      failure: `rename ${nameOf(before.title)}`,
    },
  );
}

function retryOffline(session: DocumentSession | undefined): void {
  if (session?.getState().phase === "offline") session.retry();
}

/* ── Leaving ── */

/** The last chance to send something. The browser finishes small requests after the page is gone. */
const KEEPALIVE_LIMIT = 60_000;
function sendLast(id: string, session: DocumentSession): void {
  const { title, body, saved, phase } = session.getState();
  if (phase === "saved" || phase === "conflict") return;
  const payload = JSON.stringify({
    ...(title === saved.title ? {} : { title }),
    ...(body === saved.body ? {} : { body }),
    version: saved.version,
  });
  if (payload.length * 3 > KEEPALIVE_LIMIT) return;
  // Not through mutate: nobody is left to hear the answer. The copy on this device stays until it is known.
  void fetch(endpointUrl("documents.update", { params: { id } }), {
    method: "PATCH",
    keepalive: true,
    credentials: "same-origin",
    headers: { "content-type": "application/json", accept: "application/json", ...workspaceHeader() },
    body: payload,
  }).catch(() => {});
}
if (typeof window !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") for (const session of sessions.values()) void session.flush();
  });
  window.addEventListener("pagehide", () => {
    for (const [id, session] of sessions) {
      session.isAtRisk();
      sendLast(id, session);
    }
  });
  window.addEventListener("beforeunload", (event) => {
    if ([...sessions.values()].some((session) => session.isAtRisk())) event.preventDefault();
  });
  window.addEventListener("online", () => {
    for (const session of sessions.values()) retryOffline(session);
  });
  useSession.subscribe((state, before) => {
    if (before.me && !state.me) sessions.clear();
    if (state.connection !== "live" || before.connection === "live") return;
    for (const session of sessions.values()) retryOffline(session);
    void sendLeftovers();
  });
  if (useSession.getState().connection === "live") void sendLeftovers();
}

/** Text from a window that was closed or crashed before it was saved. Another window that is still open saves its own. */
const LEFT_BEHIND = 60_000;
async function sendLeftovers(): Promise<void> {
  for (const { key, documentId, draft } of storedDrafts()) {
    if (Date.now() - draft.keptAt < LEFT_BEHIND || sessions.has(documentId)) continue;
    try {
      const release = holdSession(documentId);
      openSession(documentId, await readDetail(documentId));
      release();
    } catch (error) {
      // Not reachable now: the text stays here, and comes back with the document.
      if (!(error instanceof ApiError) || error.status !== 404) continue;
      // The window was closed before the document itself was stored.
      const { base, title, body } = draft;
      if (base.version > 1 || base.title || base.body) continue;
      const id = newDocument({ title, body });
      localStorage.removeItem(key);
      toast({
        message: `${nameOf(title)} was not saved when you left`,
        detail: "It is back, under Workspace.",
        href: `/knowledge/${id}`,
      });
    }
  }
}
