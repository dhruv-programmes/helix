import { type Bootstrap, SYNC_COLLECTIONS, type SyncCollection, type SyncTables } from "@helix/contracts";
import { type IDBPDatabase, openDB } from "idb";
import { store } from "./store.ts";

/** Bump when a synced row or the header changes shape. Older copies are discarded and fetched again. */
const FORMAT = 2;
const DB_NAME = "helix";
const LAST_KEY = "helix:last-session";

export interface SessionHeader {
  format: number;
  seq: number;
  workspace: Bootstrap["workspace"];
  me: Bootstrap["me"];
  /** Collections of which this is only a part. A list that is not complete has to say so after a reload as well. */
  truncated: Bootstrap["truncated"];
}

/**
 * A copy of the workspace on this device, so HELIX opens with content on screen before the network answers.
 * It is scoped to one person in one workspace and deleted on sign-out. All of it is optional: private windows and
 * full disks fall back to loading from the server.
 */
let database: Promise<IDBPDatabase | null> | null = null;
function open(): Promise<IDBPDatabase | null> {
  database ??= openDB(DB_NAME, 1, {
    upgrade(db) {
      db.createObjectStore("tables");
      db.createObjectStore("headers");
    },
  }).catch(() => null);
  return database;
}

const scopeOf = (header: { workspace: { id: string }; me: { userId: string } }) =>
  `${header.me.userId}/${header.workspace.id}`;

export async function readLocalCopy(): Promise<{ header: SessionHeader; tables: Partial<SyncTables> } | null> {
  try {
    const scope = localStorage.getItem(LAST_KEY);
    const db = scope ? await open() : null;
    if (!scope || !db) return null;
    const tx = db.transaction(["headers", "tables"]);
    const [header, ...rows] = await Promise.all([
      tx.objectStore("headers").get(scope) as Promise<SessionHeader | undefined>,
      ...SYNC_COLLECTIONS.map((name) => tx.objectStore("tables").get(`${scope}/${name}`)),
    ]);
    if (header?.format !== FORMAT || rows.some((table) => !Array.isArray(table))) return null;
    return {
      header,
      tables: Object.fromEntries(SYNC_COLLECTIONS.map((name, i) => [name, rows[i]])) as Partial<SyncTables>,
    };
  } catch {
    return null;
  }
}

/**
 * Keeps the copy up to date, writing only changed collections, while the browser is idle. `onHeader` calls back when
 * something outside the collections changed, such as a preference.
 */
export function startPersisting(
  current: () => Omit<SessionHeader, "format" | "seq"> | null,
  onHeader: (listener: () => void) => () => void,
): () => void {
  const dirty = new Set<SyncCollection>(SYNC_COLLECTIONS);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const save = async () => {
    const session = current();
    const db = await open();
    if (!session || !db || stopped) return;
    const scope = scopeOf(session);
    const names = [...dirty];
    dirty.clear();
    try {
      // Rows and sequence number go into one transaction, so the copy is never newer or older than it claims.
      const tx = db.transaction(["headers", "tables"], "readwrite");
      const header: SessionHeader = { format: FORMAT, seq: store.seq, ...session };
      await Promise.all([
        ...names.map((name) => tx.objectStore("tables").put(store.snapshot(name), `${scope}/${name}`)),
        tx.objectStore("headers").put(header, scope),
        tx.done,
      ]);
      localStorage.setItem(LAST_KEY, scope);
    } catch {
      for (const name of names) dirty.add(name);
    }
  };
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      if ("requestIdleCallback" in window) requestIdleCallback(() => void save(), { timeout: 4000 });
      else void save();
    }, 2000);
  };
  const stop = store.onChange((collection) => {
    dirty.add(collection);
    schedule();
  });
  const stopHeader = onHeader(schedule);
  schedule();
  return () => {
    stopped = true;
    stop();
    stopHeader();
    if (timer) clearTimeout(timer);
  };
}

export async function forgetLocalCopy(): Promise<void> {
  localStorage.removeItem(LAST_KEY);
  try {
    const db = await open();
    await Promise.all([db?.clear("tables"), db?.clear("headers")]);
  } catch {
    // Nothing was stored, or storage is unavailable.
  }
}
